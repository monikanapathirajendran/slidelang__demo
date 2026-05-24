// Tests for the depth area: shared/validator.js
// Run with: npm test   (uses Node's built-in test runner, no deps)
import { test } from "node:test";
import assert from "node:assert/strict";
import { validate, repair, VALIDATION_DEFAULTS } from "../shared/validator.js";

// helpers
const types = (deck, cfg) => validate(deck, cfg).issues.map((i) => i.type);
const slide = (elements, layout = "title-content", id = "s1") => ({ id, layout, elements });
const deckOf = (elements, layout, theme = "editorial") => ({ theme, slides: [slide(elements, layout)] });
const txt = (o) => ({ id: "t", type: "text", role: "title", content: "T", x: 80, y: 60, w: 1120, h: 90, fontSize: 44, ...o });

test("detects out-of-bounds", () => {
  const d = deckOf([txt(), { id: "e", type: "text", role: "body", content: "x", x: 1000, y: 60, w: 400, h: 80, fontSize: 24 }]);
  assert.ok(types(d).includes("out-of-bounds"));
});

test("detects overlap", () => {
  const d = deckOf([txt(),
    { id: "a", type: "text", role: "body", content: "a", x: 100, y: 200, w: 300, h: 200, fontSize: 24 },
    { id: "c", type: "text", role: "body", content: "c", x: 150, y: 250, w: 300, h: 200, fontSize: 24 }]);
  assert.ok(types(d).includes("overlap"));
});

test("detects text overflow (estimate)", () => {
  const d = deckOf([txt(), { id: "e", type: "text", role: "body",
    content: "This is a fairly long sentence that cannot fit", x: 80, y: 200, w: 200, h: 18, fontSize: 24 }]);
  assert.ok(types(d).includes("text-overflow"));
});

test("detects missing title on a title layout", () => {
  const d = deckOf([{ id: "e", type: "bullets", items: ["a"], x: 80, y: 200, w: 600, h: 200, fontSize: 24 }]);
  assert.ok(types(d).includes("missing-title"));
});

test("detects multiple titles", () => {
  const d = deckOf([txt({ id: "t1", y: 60 }), txt({ id: "t2", y: 160 })]);
  assert.ok(types(d).includes("multiple-titles"));
});

test("detects weak hierarchy (title not larger than body)", () => {
  const d = deckOf([
    txt({ id: "t1", fontSize: 20, y: 60 }),
    { id: "b", type: "bullets", items: ["a", "b"], x: 80, y: 300, w: 600, h: 200, fontSize: 40 }]);
  assert.ok(types(d).includes("hierarchy"));
});

test("detects chart problems: too many + empty", () => {
  const d = deckOf([txt(), { id: "c", type: "chart", chartType: "bar", title: "c",
    data: { labels: Array.from({ length: 15 }, (_, i) => "L" + i), values: Array(15).fill(0) },
    x: 80, y: 200, w: 800, h: 300 }]);
  const t = types(d);
  assert.ok(t.includes("chart-too-many"));
  assert.ok(t.includes("chart-empty"));
});

test("detects image issues: unfilled, no-alt, extreme aspect", () => {
  const d = deckOf([txt(), { id: "i", type: "image", query: "", x: 80, y: 200, w: 1000, h: 30 }]);
  const t = types(d);
  assert.ok(t.includes("image-unfilled"));
  assert.ok(t.includes("image-no-alt"));
  assert.ok(t.includes("image-aspect"));
});

test("detects accessibility: tiny font + low contrast", () => {
  const d = deckOf([txt(), { id: "e", type: "text", role: "body", content: "x",
    x: 80, y: 200, w: 600, h: 200, fontSize: 10, color: "#f2f2f2" }]); // tiny + near-white on white
  const t = types(d);
  assert.ok(t.includes("tiny-font"));
  assert.ok(t.includes("low-contrast"));
});

test("repair fixes geometry and converges to zero repairable issues", () => {
  const d = deckOf([
    txt({ x: 1000 }), // out of bounds
    { id: "e", type: "text", role: "body", content: "A medium length sentence here",
      x: 80, y: 200, w: 300, h: 60, fontSize: 28 }]); // overflow, but box can fit a smaller font
  const before = types(d);
  assert.ok(before.includes("out-of-bounds"));
  assert.ok(before.includes("text-overflow"));
  const { deck: fixed, fixes } = repair(d);
  assert.ok(fixes.length > 0);
  const after = validate(fixed).issues.map((i) => i.type);
  assert.ok(!after.includes("out-of-bounds"));
  assert.ok(!after.includes("text-overflow"));
});

test("repair does not mutate the input deck", () => {
  const d = deckOf([txt({ x: 1000, fontSize: 44 })]);
  const snapshot = JSON.parse(JSON.stringify(d));
  repair(d);
  assert.deepEqual(d, snapshot, "input deck must be unchanged after repair");
});

test("repair fixes tiny font, contrast, and weak hierarchy", () => {
  const d = deckOf([
    txt({ id: "t1", fontSize: 20 }),
    { id: "e", type: "text", role: "body", content: "hi", x: 80, y: 300, w: 600, h: 200, fontSize: 8, color: "#f2f2f2" }]);
  const { deck: fixed } = repair(d);
  const after = validate(fixed).issues.map((i) => i.type);
  assert.ok(!after.includes("tiny-font"));
  assert.ok(!after.includes("low-contrast"));
  assert.ok(!after.includes("hierarchy"));
});

test("config: disabling accessibility suppresses those issues", () => {
  const d = deckOf([txt(), { id: "e", type: "text", role: "body", content: "x",
    x: 80, y: 200, w: 600, h: 200, fontSize: 10 }]);
  assert.ok(types(d).includes("tiny-font"));
  assert.ok(!types(d, { checks: { accessibility: false } }).includes("tiny-font"));
});

test("config: raising maxCategories suppresses chart-too-many", () => {
  const d = deckOf([txt(), { id: "c", type: "chart", chartType: "bar", title: "c",
    data: { labels: Array.from({ length: 15 }, (_, i) => "L" + i), values: Array.from({ length: 15 }, (_, i) => i + 1) },
    x: 80, y: 200, w: 800, h: 300 }]);
  assert.ok(types(d).includes("chart-too-many"));
  assert.ok(!types(d, { maxCategories: 20 }).includes("chart-too-many"));
});

test("smart repair: auto-splits a dense bullet slide into multiple slides", () => {
  const d = deckOf([txt({ content: "Roadmap" }),
    { id: "b", type: "bullets", items: Array.from({ length: 12 }, (_, i) => "Item " + (i + 1)),
      x: 80, y: 180, w: 1120, h: 300, fontSize: 26 }]);
  const { deck: fixed, fixes } = repair(d);
  assert.ok(fixed.slides.length >= 2, "dense slide should split");
  assert.ok(fixes.some((f) => f.type === "auto-split"));
});

test("smart repair: auto-split can be disabled via config", () => {
  const d = deckOf([txt(),
    { id: "b", type: "bullets", items: Array.from({ length: 12 }, (_, i) => "Item " + (i + 1)),
      x: 80, y: 180, w: 1120, h: 300, fontSize: 26 }]);
  const { deck: fixed } = repair(d, { checks: { autoSplit: false } });
  assert.equal(fixed.slides.length, 1);
});

test("defaults are exported and complete", () => {
  assert.ok(VALIDATION_DEFAULTS.checks.bounds);
  assert.equal(typeof VALIDATION_DEFAULTS.minContrast, "number");
  assert.equal(typeof VALIDATION_DEFAULTS.maxBullets, "number");
});
