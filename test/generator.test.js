// Tests for shared/generator.js (the deterministic, no-API-key fallbacks)
import { test } from "node:test";
import assert from "node:assert/strict";
import { fallbackDeck, fallbackRevise } from "../shared/generator.js";

test("fallbackDeck builds a valid multi-slide deck from a prompt", () => {
  const d = fallbackDeck("Quarterly review");
  assert.equal(typeof d.title, "string");
  assert.ok(Array.isArray(d.slides) && d.slides.length >= 2);
  // first slide is a title slide with a title element
  assert.ok(d.slides[0].elements.some((e) => e.type === "text" && e.role === "title"));
});

test("fallbackDeck builds slides from a structure outline when no file", () => {
  const d = fallbackDeck("Acme", null, ["Title", "Problem", "Solution", "Ask"]);
  const titles = d.slides.map((s) => (s.elements.find((e) => e.role === "title") || {}).content);
  assert.ok(titles.includes("Problem"));
  assert.ok(titles.includes("Solution"));
});

test("fallbackDeck parses headings from file content into slides", () => {
  const content = "# My Deck\n## Highlights\n- grew 38%\n- 12 logos\n## Asks\n- two hires";
  const d = fallbackDeck("", { name: "brief.md", content }, null);
  const titles = d.slides.map((s) => (s.elements.find((e) => e.role === "title") || {}).content);
  assert.ok(titles.some((t) => /Highlights/.test(t)));
  assert.ok(titles.some((t) => /Asks/.test(t)));
});

test("fallbackRevise: add a slide", () => {
  const base = fallbackDeck("Topic");
  const n = base.slides.length;
  const { deck, note } = fallbackRevise(base, "add a slide about pricing");
  assert.equal(deck.slides.length, n + 1);
  assert.match(note, /pricing/);
});

test("fallbackRevise: make titles bigger", () => {
  const base = fallbackDeck("Topic");
  const before = base.slides[0].elements.find((e) => e.role === "title").fontSize;
  const { deck } = fallbackRevise(base, "make the titles bigger");
  const after = deck.slides[0].elements.find((e) => e.role === "title").fontSize;
  assert.ok(after > before);
});

test("fallbackRevise: remove last slide", () => {
  const base = fallbackDeck("Topic");
  const n = base.slides.length;
  const { deck } = fallbackRevise(base, "remove the last slide");
  assert.equal(deck.slides.length, n - 1);
});

test("fallbackRevise: unsupported instruction is reported, not silently applied", () => {
  const base = fallbackDeck("Topic");
  const { deck, note } = fallbackRevise(base, "rewrite everything in pirate speak");
  assert.equal(deck.slides.length, base.slides.length);
  assert.match(note, /API key|couldn't/i);
});

test("fallbackRevise does not mutate the input deck", () => {
  const base = fallbackDeck("Topic");
  const snapshot = JSON.parse(JSON.stringify(base));
  fallbackRevise(base, "add a slide about pricing");
  assert.deepEqual(base, snapshot);
});
