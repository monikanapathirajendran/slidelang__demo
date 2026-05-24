// public/app.js
import { compileSlide, measureSlide } from "/compiler.js";
import { emptySlide, uid } from "/shared/schema.js";
import { themeOrDefault, FONTS } from "/shared/themes.js";
import { VALIDATION_DEFAULTS } from "/shared/validator.js";

const FONT_FACE = { sans: "IBM Plex Sans", serif: "Instrument Serif", mono: "IBM Plex Mono", fraunces: "Fraunces", grotesk: "Space Grotesk" };

const $ = (s) => document.querySelector(s);
const state = { deck: null, current: 0, issues: [], selectedId: null, source: "", sourceFile: null,
  config: JSON.parse(JSON.stringify(VALIDATION_DEFAULTS)) };

// ---- API ----
async function api(path, body) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error((await r.json()).error || r.statusText);
  return r.json();
}

// AI-generated specs sometimes omit element/slide ids; assign stable ones so
// selection, flagging, undo, and the repair diff all work.
function ensureIds(deck) {
  if (!deck || !Array.isArray(deck.slides)) return deck;
  for (const s of deck.slides) {
    if (!s.id) s.id = uid("slide");
    for (const e of s.elements || []) if (!e.id) e.id = uid();
  }
  return deck;
}

// ---- undo / redo history ----
const history = { stack: [], i: -1 };
const snapshot = () => JSON.parse(JSON.stringify(state.deck));
function resetHistory() { history.stack = [snapshot()]; history.i = 0; updateHistoryButtons(); }
function record() {
  if (!state.deck) return;
  history.stack = history.stack.slice(0, history.i + 1); // drop redo tail
  history.stack.push(snapshot());
  if (history.stack.length > 80) history.stack.shift();   // cap memory
  history.i = history.stack.length - 1;
  updateHistoryButtons();
}
function undo() { if (history.i > 0) { history.i--; restoreHistory(); } }
function redo() { if (history.i < history.stack.length - 1) { history.i++; restoreHistory(); } }
function restoreHistory() {
  state.deck = JSON.parse(JSON.stringify(history.stack[history.i]));
  // keep selection only if the element still exists
  const slide = state.deck.slides[state.current] || state.deck.slides[state.current = 0];
  if (slide && !slide.elements.some((e) => e.id === state.selectedId)) state.selectedId = null;
  revalidate(); render(); populateInspector(); updateHistoryButtons();
}
function updateHistoryButtons() {
  $("#undoBtn").disabled = history.i <= 0;
  $("#redoBtn").disabled = history.i >= history.stack.length - 1;
}

function compileOpts(slide) {
  return {
    onEdit: () => { record(); revalidate(); renderThumbs(); },
    onSelect: (id) => {
      state.selectedId = id;
      // Update selection highlight in place — do NOT re-render, or the node would
      // be destroyed between the two clicks of a double-click and editing would break.
      const stage = $("#stage");
      stage.querySelectorAll(".el.selected").forEach((n) => n.classList.remove("selected"));
      const node = stage.querySelector('.el[data-id="' + id + '"]');
      if (node) node.classList.add("selected");
      populateInspector();
    },
    selectedId: state.selectedId,
    issues: state.issues.filter((i) => i.slideId === slide.id),
    theme: state.deck.theme,
  };
}

// ---- render ----
function render() {
  if (!state.deck) return;
  $("#deckTitle").textContent = state.deck.title || "Untitled";
  $("#sourceTag").textContent = state.source ? "planner: " + state.source : "";
  renderThumbs();
  const slide = state.deck.slides[state.current];
  if (slide) compileSlide(slide, $("#stage"), compileOpts(slide));
  applyMeasured();   // refine current-slide geometry from real rendered DOM
  $("#slidePos").textContent = `${state.current + 1} / ${state.deck.slides.length}`;
  $("#reviseBtn").disabled = !state.deck;
  if (!state.selectedId) $("#inspector").hidden = true;
}

// Replace the visible slide's estimated geometry issues with REAL measured ones
// (run after compile, so the DOM reflects the current spec), then flag in place.
function applyMeasured() {
  const slide = state.deck?.slides[state.current];
  if (slide) {
    const c = state.config.checks;
    const measured = measureSlide($("#stage"), slide.id).filter((m) =>
      (m.type === "text-overflow" && c.overflow) ||
      (m.type === "out-of-bounds" && c.bounds) ||
      (m.type === "overlap" && c.overlap));
    state.issues = state.issues.filter((i) => !(i.slideId === slide.id && GEO.has(i.type))).concat(measured);
  }
  renderIssues(); reflag();
}

// ---- element style inspector ----
function currentElement() {
  const slide = state.deck?.slides[state.current];
  return slide?.elements.find((e) => e.id === state.selectedId) || null;
}
function populateInspector() {
  const el = currentElement();
  const box = $("#inspector");
  if (!el) { box.hidden = true; return; }
  box.hidden = false;
  $("#insType").textContent = el.type;
  const styleable = el.type === "text" || el.type === "bullets";
  $("#insStyles").hidden = !styleable;
  $("#insImage").hidden = el.type !== "image";
  if (el.type === "image") $("#insQuery").value = el.query || "";
  if (styleable) {
    const t = themeOrDefault(state.deck.theme);
    const themeColor = el.type === "text" && el.role === "title" ? t.titleColor : t.ink;
    $("#insFont").value = el.font || "";
    $("#insColor").value = el.color || themeColor;
    $("#insSize").value = el.fontSize || 24;
    $("#insSizeVal").textContent = (el.fontSize || 24) + "px";
  }
}
function deleteElement() {
  const slide = state.deck?.slides[state.current];
  if (!slide || !state.selectedId) return;
  const i = slide.elements.findIndex((e) => e.id === state.selectedId);
  if (i < 0) return;
  slide.elements.splice(i, 1);
  state.selectedId = null;
  $("#inspector").hidden = true;
  record(); revalidate(); render();
}

function addElement(kind) {
  if (!state.deck) return;
  const slide = state.deck.slides[state.current];
  const id = uid();
  let el;
  if (kind === "text") el = { id, type: "text", role: "body", content: "New text", x: 140, y: 140, w: 600, h: 90, fontSize: 28 };
  else if (kind === "bullets") el = { id, type: "bullets", items: ["First point", "Second point", "Third point"], x: 140, y: 240, w: 900, h: 320, fontSize: 26 };
  else el = { id, type: "image", query: "a relevant image", x: 740, y: 180, w: 440, h: 320 };
  slide.elements.push(el);
  state.selectedId = id;
  record(); revalidate(); render(); populateInspector();
}

// ---- image sources for a selected image element ----
function selectedImage() {
  const el = currentElement();
  return el && el.type === "image" ? el : null;
}
async function uploadImage(file) {
  const el = selectedImage(); if (!el || !file) return;
  if (file.size > 8 * 1024 * 1024) { alert("Image must be under 8 MB."); return; }
  const reader = new FileReader();
  reader.onload = () => { el.src = reader.result; delete el._err; record(); render(); };
  reader.readAsDataURL(file);
}
async function searchImage() {
  const el = selectedImage(); if (!el) return;
  const query = $("#insQuery").value.trim() || el.query;
  if (!query) return;
  setBusy(true, "Searching for an image…");
  try {
    const r = await api("/api/image-search", { query });
    el.src = r.dataUrl || r.url; el.query = query;
    record(); render();
  } catch (e) { alert("Image search failed: " + e.message); }
  setBusy(false);
}
async function generateImage() {
  const el = selectedImage(); if (!el) return;
  const prompt = $("#insQuery").value.trim() || el.query;
  if (!prompt) return;
  setBusy(true, "Generating an image…");
  try {
    const r = await api("/api/image-generate", { prompt });
    el.src = r.dataUrl || r.url; el.query = prompt;
    record(); render();
  } catch (e) { alert("Image generation failed: " + e.message); }
  setBusy(false);
}

function renderThumbs() {
  const wrap = $("#thumbs");
  wrap.innerHTML = "";
  state.deck.slides.forEach((s, i) => {
    const t = document.createElement("button");
    t.className = "thumb" + (i === state.current ? " active" : "");
    const title = (s.elements.find((e) => e.type === "text" && e.role === "title") || {}).content;
    const hasIssue = state.issues.some((is) => is.slideId === s.id);
    t.innerHTML = `<span class="thumb-n">${i + 1}</span><span class="thumb-t">${title || "(" + s.layout + ")"}</span>${hasIssue ? '<span class="thumb-dot"></span>' : ""}`;
    t.onclick = () => { state.current = i; state.selectedId = null; render(); };
    wrap.appendChild(t);
  });
}

function renderIssues() {
  const box = $("#issues");
  const n = state.issues.length;
  $("#issueCount").textContent = n;
  $("#issueCount").className = "badge " + (n ? "bad" : "ok");
  box.innerHTML = "";
  if (!n) { box.innerHTML = '<li class="ok-row">No layout issues detected.</li>'; return; }
  state.issues.forEach((i) => {
    const li = document.createElement("li");
    const idx = state.deck.slides.findIndex((s) => s.id === i.slideId);
    li.innerHTML = `<code>${i.type}</code> <span>slide ${idx + 1}: ${i.message}</span>`;
    li.onclick = () => { if (idx >= 0) { state.current = idx; state.selectedId = i.elementId || null; render(); } };
    box.appendChild(li);
  });
}

// ---- actions ----
// ---- measured auto-fit (runtime, DOM-based) ----
function autoFit() {
  if (!state.deck) return;
  const slide = state.deck.slides[state.current];
  const stage = $("#stage");
  const log = [];
  let pass = 0;
  for (; pass < 12; pass++) {
    compileSlide(slide, stage, compileOpts(slide)); // render current spec
    const issues = measureSlide(stage, slide.id);    // measure real geometry
    if (!issues.length) break;
    for (const is of issues) {
      const el = slide.elements.find((e) => e.id === is.id || e.id === is.elementId);
      if (!el) continue;
      if (is.type === "text-overflow" && (el.type === "text" || el.type === "bullets")) {
        el.fontSize = Math.max(12, (el.fontSize || 24) - 2); // shrink to measured fit
        log.push(`shrank text on "${(el.content || "bullets").slice(0, 20)}" to ${el.fontSize}px`);
      } else if (is.type === "out-of-bounds") {
        el.w = Math.min(el.w, 1280 - 32); el.h = Math.min(el.h, 720 - 32);
        el.x = Math.max(0, Math.min(el.x, 1280 - el.w));
        el.y = Math.max(0, Math.min(el.y, 720 - el.h));
        log.push("moved an element back on-canvas");
      } else if (is.type === "overlap") {
        const others = slide.elements.filter((e) => e.id !== el.id);
        const above = others.filter((o) => o.y <= el.y).sort((a, b) => (b.y + b.h) - (a.y + a.h))[0];
        if (above) { el.y = Math.min(720 - el.h, above.y + above.h + 12); log.push("separated overlapping elements"); }
      }
    }
  }
  if (log.length) record();
  revalidate(); render();
  $("#fixlog").innerHTML = log.length
    ? `<strong>Auto-fit (measured): ${log.length} adjustment(s) over ${pass} pass(es)</strong><br>` +
      [...new Set(log)].slice(0, 6).map((l) => "• " + l).join("<br>")
    : "Measured the rendered layout — everything already fits. Nothing to adjust.";
}

async function revise() {
  if (!state.deck) return;
  const instruction = $("#reviseInput").value.trim();
  if (!instruction) return;
  setBusy(true, "Revising deck…");
  try {
    const { deck, note, issues } = await api("/api/revise", { deck: state.deck, instruction, forceFallback: $("#plannerSel").value === "fallback" });
    state.deck = ensureIds(deck); state.issues = issues;
    if (!state.deck.slides.some((s) => s.elements.some((e) => e.id === state.selectedId))) state.selectedId = null;
    record();
    $("#fixlog").innerHTML = "<strong>Revision applied</strong><br>" + note;
    $("#reviseInput").value = "";
    render();
  } catch (e) { alert("Revise failed: " + e.message); }
  setBusy(false);
}

async function generate() {
  const prompt = $("#prompt").value.trim();
  if (!prompt && !state.sourceFile) return;
  setBusy(true, state.sourceFile ? "Reading file & planning…" : "Planning deck…");
  try {
    const { deck, source, issues } = await api("/api/generate", {
      prompt, sourceFile: state.sourceFile,
      theme: $("#themeSel").value,
      forceFallback: $("#plannerSel").value === "fallback",
    });
    state.deck = ensureIds(deck); state.source = source; state.issues = issues;
    state.current = 0; state.selectedId = null;
    resetHistory();
    render();
  } catch (e) { alert("Generate failed: " + e.message); }
  setBusy(false);
}

const GEO = new Set(["text-overflow", "out-of-bounds", "overlap"]);
function reflag() {
  const slide = state.deck?.slides[state.current];
  if (!slide) return;
  const flagged = new Set(state.issues.filter((i) => i.slideId === slide.id && i.elementId).map((i) => i.elementId));
  $("#stage").querySelectorAll(".el").forEach((n) => n.classList.toggle("flagged", flagged.has(n.dataset.id)));
}

async function revalidate() {
  if (!state.deck) return;
  const { issues } = await api("/api/validate", { deck: state.deck, config: state.config });
  state.issues = issues;     // estimate base for all slides
  render();                  // render() applies real measured geometry for the visible slide
}

async function repairDeck() {
  if (!state.deck) return;
  setBusy(true, "Repairing…");
  try {
    const before = JSON.parse(JSON.stringify(state.deck)); // for the diff
    const { deck, fixes, issues } = await api("/api/repair", { deck: state.deck, config: state.config });
    state.deck = deck; state.issues = issues;
    if (!state.deck.slides.some((s) => s.elements.some((e) => e.id === state.selectedId))) state.selectedId = null;
    record();
    render();
    await revalidate();       // measured re-check of the result
    showRepairDiff(before, deck, fixes);
  } catch (e) { alert("Repair failed: " + e.message); }
  setBusy(false);
}

// Before/after: a compact property-level diff of what repair changed.
function showRepairDiff(before, after, fixes) {
  const log = $("#fixlog");
  if (!fixes || !fixes.length) { log.textContent = "Nothing to repair — deck was already clean."; return; }
  const beforeEls = new Map();
  before.slides.forEach((s) => s.elements.forEach((e) => beforeEls.set(e.id, e)));
  const lines = [];
  const props = ["x", "y", "w", "h", "fontSize", "font", "color", "role"];
  for (const s of after.slides) {
    for (const e of s.elements) {
      if (!e.id) continue;
      const b = beforeEls.get(e.id);
      if (!b) continue;
      const changed = props.filter((p) => (b[p] ?? "—") !== (e[p] ?? "—"))
        .map((p) => `${p} ${Math.round(b[p] ?? 0) || b[p] || "—"}→${Math.round(e[p] ?? 0) || e[p] || "—"}`);
      if (e.type === "bullets" && (b.items || []).length !== (e.items || []).length)
        changed.push(`bullets ${(b.items || []).length}→${(e.items || []).length}`);
      if (changed.length) lines.push(`<code>${String(e.id).slice(0, 14)}</code> ${changed.join(", ")}`);
    }
  }
  const structural = fixes.filter((f) => f.type === "auto-split" || f.type === "distribute");
  log.innerHTML =
    `<strong>Repaired ${fixes.length} issue(s) — before → after:</strong><br>` +
    (structural.length ? structural.map((f) => "• " + f.message).join("<br>") + "<br>" : "") +
    (lines.length ? lines.slice(0, 8).join("<br>") : "(structural changes only)") +
    (lines.length > 8 ? `<br>…and ${lines.length - 8} more` : "");
}

function flashLog(fixes) {
  const log = $("#fixlog");
  if (!fixes || !fixes.length) { log.textContent = "Nothing to repair — deck was already clean."; return; }
  log.innerHTML = "<strong>Repaired " + fixes.length + " issue(s):</strong><br>" +
    fixes.map((f) => `• [${f.type}] ${f.message}`).join("<br>");
}

function addSlide() {
  state.deck.slides.splice(state.current + 1, 0, emptySlide("title-content"));
  state.current += 1; state.selectedId = null;
  record(); revalidate(); render();
}
function deleteSlide() {
  if (state.deck.slides.length <= 1) return;
  state.deck.slides.splice(state.current, 1);
  state.current = Math.max(0, state.current - 1);
  record(); revalidate(); render();
}

function exportJSON() {
  const blob = new Blob([JSON.stringify(state.deck, null, 2)], { type: "application/json" });
  download(blob, (state.deck.title || "deck") + ".json");
}

// Export to a real .pptx using pptxgenjs (loaded via CDN in index.html).
function exportPPTX() {
  if (!window.PptxGenJS) { alert("PowerPoint export library failed to load. Reload the page; if it persists, check that /vendor/pptxgen.bundle.js is being served."); return; }
  const theme = themeOrDefault(state.deck.theme);
  const hex = (c) => (c || "#000000").replace("#", "");
  const pptx = new window.PptxGenJS();
  pptx.defineLayout({ name: "S", width: 13.333, height: 7.5 });
  pptx.layout = "S";
  const SX = 13.333 / 1280, SY = 7.5 / 720; // px -> inches
  for (const s of state.deck.slides) {
    const slide = pptx.addSlide();
    slide.background = { color: hex(theme.bg) };
    for (const el of s.elements) {
      const pos = { x: el.x * SX, y: el.y * SY, w: el.w * SX, h: el.h * SY };
      if (el.type === "text") {
        slide.addText(el.content || "", { ...pos, fontSize: (el.fontSize || 24) * 0.75,
          bold: el.role === "title",
          fontFace: el.font ? FONT_FACE[el.font] : undefined,
          color: hex(el.color || (el.role === "title" ? theme.titleColor : theme.ink)),
          valign: "top" });
      } else if (el.type === "bullets") {
        slide.addText((el.items || []).map((t) => ({ text: t, options: { bullet: true } })),
          { ...pos, fontSize: (el.fontSize || 24) * 0.75,
            fontFace: el.font ? FONT_FACE[el.font] : undefined,
            color: hex(el.color || theme.ink), valign: "top" });
      } else if (el.type === "chart") {
        const d = el.data || { labels: [], values: [] };
        const map = { bar: pptx.ChartType.bar, line: pptx.ChartType.line, pie: pptx.ChartType.pie };
        slide.addChart(map[el.chartType] || pptx.ChartType.bar,
          [{ name: el.title || "Series", labels: d.labels, values: d.values }],
          { ...pos, chartColors: theme.chart.map(hex) });
      } else if (el.type === "image") {
        if (el.src && el.src.startsWith("data:")) {
          slide.addImage({ data: el.src, ...pos });
        } else if (el.src) {
          slide.addImage({ path: el.src, ...pos });
        } else {
          slide.addText("[image: " + (el.query || "") + "]", { ...pos, fontSize: 12, align: "center", valign: "middle", fill: { color: "EEEEEE" } });
        }
      }
    }
  }
  pptx.writeFile({ fileName: (state.deck.title || "deck") + ".pptx" });
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}

function setBusy(b, msg) {
  $("#busy").style.display = b ? "flex" : "none";
  if (msg) $("#busyMsg").textContent = msg;
  $("#genBtn").disabled = b;
}

// ---- wire up ----
const fileInput = $("#fileInput"), fileBtn = $("#fileBtn"), fileClear = $("#fileClear"), fileName = $("#fileName");
fileBtn.onclick = () => fileInput.click();
fileInput.onchange = async () => {
  const f = fileInput.files[0];
  if (!f) return;
  if (f.size > 10 * 1024 * 1024) { alert("Please choose a file under 10 MB."); fileInput.value = ""; return; }
  const isPdf = /\.pdf$/i.test(f.name) || f.type === "application/pdf";
  if (isPdf) {
    const buf = await f.arrayBuffer();
    let bin = "";
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    state.sourceFile = { name: f.name, type: "application/pdf", dataBase64: btoa(bin) };
  } else {
    state.sourceFile = { name: f.name, content: await f.text() };
  }
  fileName.textContent = `📄 ${f.name} (${(f.size / 1024).toFixed(1)} KB)${isPdf ? " — PDF, text will be extracted" : " — deck will be built from this"}`;
  fileClear.hidden = false;
  if (!$("#prompt").value.trim()) $("#prompt").value = "Build a deck from this file";
};
fileClear.onclick = () => {
  state.sourceFile = null; fileInput.value = "";
  fileName.textContent = ""; fileClear.hidden = true;
};

// ---- validation rules panel ----
function buildRulesPanel() {
  const wrap = $("#ruleChecks");
  wrap.innerHTML = "";
  for (const key of Object.keys(state.config.checks)) {
    const lab = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = state.config.checks[key];
    cb.onchange = () => { state.config.checks[key] = cb.checked; if (state.deck) revalidate(); };
    lab.appendChild(cb); lab.appendChild(document.createTextNode(" " + key));
    wrap.appendChild(lab);
  }
  $("#ruleMinReadable").value = state.config.minReadable;
  $("#ruleMinContrast").value = state.config.minContrast;
  $("#ruleMaxCat").value = state.config.maxCategories;
  $("#ruleOverlapPad").value = state.config.overlapPad;
}
function bindRuleNum(id, key) {
  $(id).onchange = () => { const v = parseFloat($(id).value); if (!isNaN(v)) { state.config[key] = v; if (state.deck) revalidate(); } };
}

function renderThemeSwatch() {
  const t = themeOrDefault($("#themeSel").value);
  const chips = [t.bg, t.titleColor, t.accent, ...t.chart.slice(0, 3)];
  $("#themeSwatch").innerHTML =
    chips.map((c) => `<span class="swatch" style="background:${c}"></span>`).join("") +
    `<span class="swatch-name">${t.name}</span>`;
}

$("#genBtn").onclick = generate;
$("#reviseBtn").onclick = revise;
$("#reviseInput").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) revise(); });
// inspector controls — live preview on input, history commit on change
$("#insFont").onchange = () => { const el = currentElement(); if (!el) return; const v = $("#insFont").value; if (v) el.font = v; else delete el.font; render(); record(); };
$("#insColor").oninput = () => { const el = currentElement(); if (!el) return; el.color = $("#insColor").value; render(); };
$("#insColor").onchange = () => { if (currentElement()) record(); };
$("#insColorReset").onclick = () => { const el = currentElement(); if (!el) return; delete el.color; populateInspector(); render(); record(); };
$("#insSize").oninput = () => { const el = currentElement(); if (!el) return; el.fontSize = +$("#insSize").value; $("#insSizeVal").textContent = el.fontSize + "px"; render(); };
$("#insSize").onchange = () => { if (currentElement()) record(); };
$("#undoBtn").onclick = undo;
$("#redoBtn").onclick = redo;
$("#insDelete").onclick = deleteElement;
$("#addText").onclick = () => addElement("text");
$("#addBullets").onclick = () => addElement("bullets");
$("#addImage").onclick = () => addElement("image");
$("#insUpload").onclick = () => $("#insImgFile").click();
$("#insImgFile").onchange = (e) => uploadImage(e.target.files[0]);
$("#insSearchImg").onclick = searchImage;
$("#insGenImg").onclick = generateImage;
$("#insQuery").onchange = () => { const el = selectedImage(); if (el) { el.query = $("#insQuery").value; record(); } };
$("#themeSel").onchange = () => {
  renderThemeSwatch();
  if (state.deck) { state.deck.theme = $("#themeSel").value; render(); record(); }
};
renderThemeSwatch();
$("#prompt").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) generate(); });
$("#validateBtn").onclick = revalidate;
$("#repairBtn").onclick = repairDeck;
$("#autofitBtn").onclick = autoFit;
$("#rulesToggle").onclick = () => { $("#rulesPanel").hidden = !$("#rulesPanel").hidden; };
$("#ruleReset").onclick = () => { state.config = JSON.parse(JSON.stringify(VALIDATION_DEFAULTS)); buildRulesPanel(); if (state.deck) revalidate(); };
bindRuleNum("#ruleMinReadable", "minReadable");
bindRuleNum("#ruleMinContrast", "minContrast");
bindRuleNum("#ruleMaxCat", "maxCategories");
bindRuleNum("#ruleOverlapPad", "overlapPad");
buildRulesPanel();
$("#addBtn").onclick = addSlide;
$("#delBtn").onclick = deleteSlide;
$("#prevBtn").onclick = () => { if (state.current > 0) { state.current--; state.selectedId = null; render(); } };
$("#nextBtn").onclick = () => { if (state.current < state.deck.slides.length - 1) { state.current++; state.selectedId = null; render(); } };
$("#jsonBtn").onclick = exportJSON;
$("#pptxBtn").onclick = exportPPTX;
window.addEventListener("resize", () => render());
window.addEventListener("keydown", (e) => {
  const ae = document.activeElement;
  const editing = ae && (ae.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(ae.tagName));
  if (editing) return; // let the browser handle text undo while typing
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
  else if ((e.key === "Delete" || e.key === "Backspace") && state.selectedId) { e.preventDefault(); deleteElement(); }
});

// seed with an example so the canvas isn't empty on load
$("#prompt").value = "A 5-slide pitch for a deck-as-code authoring platform";

// reflect which planner is available based on server config
(async function initStatus() {
  try {
    const s = await (await fetch("/api/status")).json();
    const sel = $("#plannerSel"), status = $("#plannerStatus");
    if (s.anthropic) {
      status.textContent = "key detected";
      sel.value = "ai";
    } else {
      status.textContent = "no key — using fallback";
      sel.value = "fallback";
      sel.querySelector('option[value="ai"]').textContent = "AI (Claude) — no key set";
    }
  } catch { /* status is best-effort */ }
})();
