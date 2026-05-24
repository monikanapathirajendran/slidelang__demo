// server.js
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";

import { SPEC_CONTRACT } from "./shared/schema.js";
import { validate, repair } from "./shared/validator.js";
import { fallbackDeck, fallbackRevise } from "./shared/generator.js";
import { outlineFor } from "./shared/templates.js";
import { DEFAULT_THEME, THEMES } from "./shared/themes.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: "12mb" })); // room for base64-encoded PDFs

// Resolve a source file into plain text. Handles:
//  - text files sent as { content }
//  - PDFs (and other binaries) sent as { dataBase64 }
// Guards against PDF *bytes* arriving in the text field (the old failure mode).
async function extractText(sourceFile) {
  if (!sourceFile) return null;
  const looksLikePdf =
    /\.pdf$/i.test(sourceFile.name || "") ||
    (sourceFile.type || "").includes("pdf") ||
    (sourceFile.content || "").startsWith("%PDF") ||
    !!sourceFile.dataBase64;

  if (looksLikePdf) {
    if (!sourceFile.dataBase64) {
      // PDF text leaked into the text path — refuse rather than emit garbage.
      throw new Error("PDF must be sent as binary data, not text.");
    }
    // Lazy-load the PDF extractor so a PDF problem can never crash server boot.
    const { extractText: pdfExtract, getDocumentProxy } = await import("unpdf");
    const bytes = new Uint8Array(Buffer.from(sourceFile.dataBase64, "base64"));
    const pdf = await getDocumentProxy(bytes);
    const { text } = await pdfExtract(pdf, { mergePages: true });
    const clean = (text || "").trim();
    if (!clean) throw new Error("No extractable text (scanned/image PDF?).");
    return clean;
  }
  return (sourceFile.content || "").trim() || null;
}

// Serve the frontend and the shared ES modules (browser imports the same code the server uses)
app.use(express.static(path.join(__dirname, "public")));
app.use("/shared", express.static(path.join(__dirname, "shared")));

const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-4-6";

// Report what's configured so the UI can show planner availability.
app.get("/api/status", (req, res) => {
  res.json({
    anthropic: !!process.env.ANTHROPIC_API_KEY,
    openai: !!process.env.OPENAI_API_KEY,
    model: MODEL,
  });
});

// --- AI planner: prompt -> deck spec ---------------------------------------
async function planWithClaude(prompt, sourceFile, outline) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null; // signal fallback

  const structure = outline && outline.length
    ? "Organize the deck to follow this structure, one or more slides per item: " +
      outline.join(" → ") + ". "
    : "";

  const system =
    "You are a deck planner. Convert the user's request into a slide deck spec. " +
    structure +
    "If source material is provided, build the deck from that content — use its " +
    "facts, figures, structure, and headings; do not invent data that contradicts it. " +
    SPEC_CONTRACT;

  // Cap source material so the request stays bounded.
  const material = sourceFile?.content
    ? `\n\n--- SOURCE MATERIAL (file: ${sourceFile.name || "upload"}) ---\n` +
      sourceFile.content.slice(0, 12000)
    : "";
  const ask = material
    ? `Create a 5-9 slide deck from the source material below, guided by this instruction: ${prompt}${material}`
    : `Create a 5-7 slide deck about: ${prompt}`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 4000,
      system,
      messages: [{ role: "user", content: ask }],
    }),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Anthropic API ${res.status}: ${detail.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = (data.content || []).map((b) => b.text || "").join("");
  const jsonStr = text.replace(/^```json\s*/i, "").replace(/```$/g, "").trim();
  return JSON.parse(jsonStr);
}

// --- routes -----------------------------------------------------------------
app.post("/api/generate", async (req, res) => {
  const { prompt, sourceFile, structure, theme, forceFallback } = req.body || {};
  const outline = outlineFor(structure);
  const themeKey = THEMES[theme] ? theme : DEFAULT_THEME;

  // Resolve the file (incl. PDF) to plain text up front.
  let material = null;
  try {
    material = await extractText(sourceFile);
  } catch (err) {
    return res.status(415).json({ error: "Could not read file: " + err.message });
  }

  const hasFile = !!material;
  if ((!prompt || !prompt.trim()) && !hasFile)
    return res.status(400).json({ error: "prompt or source file required" });

  // Normalize to a text source for both planner and fallback.
  const textSource = hasFile ? { name: sourceFile.name, content: material } : null;

  let deck, source;
  try {
    const planned = forceFallback ? null : await planWithClaude(prompt || "Summarize the source material", textSource, outline);
    if (planned) {
      deck = planned;
      source = hasFile ? "claude (from file)" : "claude";
    } else {
      deck = fallbackDeck(prompt, textSource, outline);
      source = hasFile ? "fallback (from file)" : "fallback";
    }
  } catch (err) {
    // Graceful degradation: if the model call or JSON parse fails, still ship a deck.
    console.error("planner error:", err.message);
    deck = fallbackDeck(prompt, textSource, outline);
    source = "fallback (planner error: " + err.message.slice(0, 120) + ")";
  }

  deck.theme = themeKey; // visual theme is a render hint, not content

  const { issues } = validate(deck);
  res.json({ deck, source, issues });
});

async function reviseWithClaude(deck, instruction) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const system =
    "You edit an existing slide deck spec. Apply the user's instruction and return the " +
    "COMPLETE updated deck as JSON only (same schema). Keep element ids stable for unchanged " +
    "elements, keep everything within the 1280x720 canvas, and return only the JSON object. " +
    SPEC_CONTRACT;
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: MODEL, max_tokens: 4000, system,
      messages: [{ role: "user", content: `Instruction: ${instruction}\n\nCurrent deck JSON:\n${JSON.stringify(deck)}` }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const text = (data.content || []).map((b) => b.text || "").join("");
  return JSON.parse(text.replace(/^```json\s*/i, "").replace(/```$/g, "").trim());
}

app.post("/api/revise", async (req, res) => {
  const { deck, instruction, forceFallback } = req.body || {};
  if (!deck || !instruction || !instruction.trim())
    return res.status(400).json({ error: "deck and instruction required" });
  let out, note;
  try {
    const revised = forceFallback ? null : await reviseWithClaude(deck, instruction);
    if (revised) { out = revised; note = "claude"; }
    else { const f = fallbackRevise(deck, instruction); out = f.deck; note = "fallback: " + f.note; }
  } catch (err) {
    console.error("revise error:", err.message);
    const f = fallbackRevise(deck, instruction); out = f.deck;
    note = "fallback (revise error): " + f.note;
  }
  if (deck.theme && !out.theme) out.theme = deck.theme; // preserve theme
  res.json({ deck: out, note, issues: validate(out).issues });
});

// Image via web search — Openverse (Creative-Commons, no API key required).
app.post("/api/image-search", async (req, res) => {
  const { query } = req.body || {};
  if (!query || !query.trim()) return res.status(400).json({ error: "query required" });
  try {
    const url = "https://api.openverse.org/v1/images/?format=json&page_size=1&license_type=commercial&q=" + encodeURIComponent(query);
    const r = await fetch(url, { headers: { "User-Agent": "Slidelang/0.1 (deck tool)" } });
    if (!r.ok) throw new Error("openverse " + r.status);
    const data = await r.json();
    const hit = data.results && data.results[0];
    if (!hit) return res.status(404).json({ error: "no image found for that query" });
    // Fetch the bytes so display and .pptx export both use a stable data URL.
    try {
      const ir = await fetch(hit.url, { headers: { "User-Agent": "Slidelang/0.1" } });
      const ct = ir.headers.get("content-type") || "image/jpeg";
      const b64 = Buffer.from(await ir.arrayBuffer()).toString("base64");
      return res.json({ dataUrl: `data:${ct};base64,${b64}`, attribution: hit.creator || hit.source });
    } catch {
      return res.json({ url: hit.url, attribution: hit.creator || hit.source });
    }
  } catch (err) {
    return res.status(502).json({ error: "image search failed: " + err.message });
  }
});

// Image via LLM generation — OpenAI Images (needs OPENAI_API_KEY).
app.post("/api/image-generate", async (req, res) => {
  const { prompt } = req.body || {};
  if (!prompt || !prompt.trim()) return res.status(400).json({ error: "prompt required" });
  const key = process.env.OPENAI_API_KEY;
  if (!key) return res.status(400).json({ error: "image generation needs OPENAI_API_KEY set on the server" });
  try {
    const r = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
      body: JSON.stringify({ model: "gpt-image-1", prompt, size: "1024x1024", n: 1 }),
    });
    if (!r.ok) throw new Error("openai " + r.status + ": " + (await r.text()).slice(0, 150));
    const data = await r.json();
    const b64 = data.data?.[0]?.b64_json;
    const url = data.data?.[0]?.url;
    if (b64) return res.json({ dataUrl: "data:image/png;base64," + b64 });
    if (url) return res.json({ url });
    throw new Error("no image returned");
  } catch (err) {
    return res.status(502).json({ error: "image generation failed: " + err.message });
  }
});

app.post("/api/validate", (req, res) => {
  const { deck, config } = req.body || {};
  if (!deck) return res.status(400).json({ error: "deck required" });
  res.json(validate(deck, config));
});

app.post("/api/repair", (req, res) => {
  const { deck, config } = req.body || {};
  if (!deck) return res.status(400).json({ error: "deck required" });
  const result = repair(deck, config);
  result.issues = validate(result.deck, config).issues; // re-validate after repair
  res.json(result);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n  Slidelang MVP running:  http://localhost:${PORT}`);
  console.log(
    `  AI planner: ${process.env.ANTHROPIC_API_KEY ? "Claude (" + MODEL + ")" : "fallback (no ANTHROPIC_API_KEY set)"}\n`
  );
});
