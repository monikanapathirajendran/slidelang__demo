// shared/validator.js
// THE DEPTH AREA. Detects the failure modes that make AI-generated slides
// "static, brittle, hard to edit", then repairs them deterministically.
//
// validate(deck)  -> { issues: Issue[] }   (read-only, for display)
// repair(deck)    -> { deck, fixes: Fix[] } (returns a NEW, corrected deck)
//
// Issue/Fix = { slideId, elementId?, type, message }

import { CANVAS } from "./schema.js";
import { themeOrDefault, FONTS } from "./themes.js";

// User-configurable defaults. validate()/repair() take an optional config that
// overrides any of these; the UI renders controls straight from this object so
// it stays the single source of truth.
export const VALIDATION_DEFAULTS = {
  minFont: 12,        // hard floor for shrink-to-fit
  minReadable: 14,    // accessibility: smallest comfortable size
  minContrast: 4.5,   // accessibility: WCAG AA for normal text
  maxCategories: 12,  // charts beyond this are unreadable
  maxBullets: 7,      // bullets beyond this trigger auto-split
  overlapPad: 8,      // overlap tolerance (px)
  checks: {           // toggle whole families on/off (validation + smart repairs)
    bounds: true, overlap: true, overflow: true, structure: true,
    charts: true, images: true, accessibility: true, theme: true,
    autoSplit: true, distribute: true,
  },
};

function mergeConfig(config) {
  const c = config || {};
  return {
    ...VALIDATION_DEFAULTS, ...c,
    checks: { ...VALIDATION_DEFAULTS.checks, ...(c.checks || {}) },
  };
}

// --- colour / contrast helpers ---------------------------------------------
function hexToRgb(hex) {
  const h = (hex || "").replace("#", "");
  const n = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const int = parseInt(n || "000000", 16);
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255];
}
function luminance([r, g, b]) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(c1, c2) {
  const l1 = luminance(hexToRgb(c1)), l2 = luminance(hexToRgb(c2));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function effectiveColor(e, theme) {
  if (e.color) return e.color;
  return e.type === "text" && e.role === "title" ? theme.titleColor : theme.ink;
}

// --- geometry helpers -------------------------------------------------------
const box = (e) => ({ x: e.x, y: e.y, w: e.w, h: e.h });
function intersects(a, b, pad = 8) {
  return !(
    a.x + a.w <= b.x + pad ||
    b.x + b.w <= a.x + pad ||
    a.y + a.h <= b.y + pad ||
    b.y + b.h <= a.y + pad
  );
}

// crude but stable text-fit estimate: avg glyph ~0.52*fontSize wide, line ~1.3*fontSize tall
function estimateTextHeight(text, w, fontSize) {
  const charsPerLine = Math.max(1, Math.floor(w / (fontSize * 0.52)));
  const lines = text
    .split("\n")
    .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
  return lines * fontSize * 1.3;
}

function elementText(e) {
  if (e.type === "text") return e.content || "";
  if (e.type === "bullets") return (e.items || []).map((i) => "• " + i).join("\n");
  if (e.type === "chart") return e.title || "";
  return "";
}

function requiresTitle(layout) {
  return layout === "title" || layout === "title-content" || layout === "section";
}

// --- validation -------------------------------------------------------------
export function validate(deck, config) {
  const cfg = mergeConfig(config);
  const on = cfg.checks;
  const issues = [];
  const theme = themeOrDefault(deck.theme);
  for (const slide of deck.slides) {
    const els = slide.elements || [];

    if (on.structure) {
      // missing/empty required title
      if (requiresTitle(slide.layout)) {
        const title = els.find((e) => e.type === "text" && e.role === "title");
        if (!title || !title.content || !title.content.trim()) {
          issues.push({ slideId: slide.id, type: "missing-title",
            message: `Layout "${slide.layout}" requires a non-empty title.` });
        }
      }
      // reading order / layout hierarchy
      const titles = els.filter((e) => e.type === "text" && e.role === "title");
      const bodies = els.filter((e) => (e.type === "text" && e.role !== "title") || e.type === "bullets");
      if (titles.length > 1) {
        issues.push({ slideId: slide.id, elementId: titles[1].id, type: "multiple-titles",
          message: "Slide has more than one title element." });
      }
      if (titles.length === 1 && bodies.length) {
        const title = titles[0];
        if (bodies.find((b) => b.y + b.h <= title.y + 4))
          issues.push({ slideId: slide.id, elementId: title.id, type: "reading-order",
            message: "Body content sits above the title (reading order)." });
        const maxBody = Math.max(...bodies.map((b) => b.fontSize || 24));
        if ((title.fontSize || 40) <= maxBody)
          issues.push({ slideId: slide.id, elementId: title.id, type: "hierarchy",
            message: "Title is not larger than body text (weak hierarchy)." });
      }
    }

    if (on.theme) {
      const fontsUsed = new Set(els.filter((e) => e.type === "text" || e.type === "bullets")
        .map((e) => e.font || "default"));
      if (fontsUsed.size > 2)
        issues.push({ slideId: slide.id, type: "font-mix",
          message: `Slide mixes ${fontsUsed.size} fonts (inconsistent).` });
    }

    for (const e of els) {
      if (on.bounds && (e.x < 0 || e.y < 0 || e.x + e.w > CANVAS.w || e.y + e.h > CANVAS.h)) {
        issues.push({ slideId: slide.id, elementId: e.id, type: "out-of-bounds",
          message: "Element extends outside the slide canvas." });
      }
      if (e.type === "text" || e.type === "bullets") {
        if (on.overflow) {
          const needed = estimateTextHeight(elementText(e), e.w, e.fontSize || 24);
          if (needed > e.h + 2)
            issues.push({ slideId: slide.id, elementId: e.id, type: "text-overflow",
              message: "Text is taller than its box and will clip." });
        }
        if (on.theme && e.font && !FONTS[e.font])
          issues.push({ slideId: slide.id, elementId: e.id, type: "font-invalid",
            message: `Font "${e.font}" is not in the theme set.` });
        if (on.accessibility) {
          if ((e.fontSize || 24) < cfg.minReadable)
            issues.push({ slideId: slide.id, elementId: e.id, type: "tiny-font",
              message: `Text is ${e.fontSize}px (below ${cfg.minReadable}px readable minimum).` });
          if (contrast(effectiveColor(e, theme), theme.bg) < cfg.minContrast)
            issues.push({ slideId: slide.id, elementId: e.id, type: "low-contrast",
              message: "Text contrast is below the accessibility minimum." });
        }
      }
      if (on.charts && e.type === "chart") {
        const d = e.data || {};
        if (!d.values || d.values.length === 0 || !d.labels || d.labels.length !== d.values.length) {
          issues.push({ slideId: slide.id, elementId: e.id, type: "bad-chart-data",
            message: "Chart has missing or mismatched labels/values." });
        } else {
          if (d.values.some((v) => typeof v !== "number" || !isFinite(v)))
            issues.push({ slideId: slide.id, elementId: e.id, type: "chart-nonnumeric",
              message: "Chart contains non-numeric values." });
          if (d.values.every((v) => v === 0))
            issues.push({ slideId: slide.id, elementId: e.id, type: "chart-empty",
              message: "All chart values are zero." });
          if (d.labels.length > cfg.maxCategories)
            issues.push({ slideId: slide.id, elementId: e.id, type: "chart-too-many",
              message: `Chart has ${d.labels.length} categories (hard to read).` });
        }
      }
      if (on.images && e.type === "image") {
        if (!e.src)
          issues.push({ slideId: slide.id, elementId: e.id, type: "image-unfilled",
            message: "Image placeholder has no picture yet." });
        if (!e.query || !e.query.trim())
          issues.push({ slideId: slide.id, elementId: e.id, type: "image-no-alt",
            message: "Image has no description/alt text (accessibility)." });
        const aspect = e.w / e.h;
        if (aspect < 0.2 || aspect > 5)
          issues.push({ slideId: slide.id, elementId: e.id, type: "image-aspect",
            message: "Image box has an extreme aspect ratio (will crop heavily)." });
      }
    }

    if (on.overlap) {
      for (let i = 0; i < els.length; i++) {
        for (let j = i + 1; j < els.length; j++) {
          if (intersects(box(els[i]), box(els[j]), cfg.overlapPad)) {
            issues.push({ slideId: slide.id, elementId: els[j].id, type: "overlap",
              message: `Overlaps "${els[i].id}".` });
          }
        }
      }
    }
  }
  return { issues };
}

// Split a slide that is too dense: if a bullets element has more items than fit
// (or exceeds maxBullets), spread the items across cloned slides. Non-bullets
// elements stay on the first slide. Returns an array of slides (1 or more).
function splitDenseSlide(slide, cfg) {
  const bullets = (slide.elements || []).filter((e) => e.type === "bullets");
  if (bullets.length !== 1) return [slide]; // only the simple, safe case
  const b = bullets[0];
  const items = b.items || [];
  const perSlide = Math.max(2, Math.min(cfg.maxBullets,
    Math.floor(b.h / ((b.fontSize || 24) * 1.5)) || cfg.maxBullets));
  if (items.length <= perSlide) return [slide];

  const chunks = [];
  for (let i = 0; i < items.length; i += perSlide) chunks.push(items.slice(i, i + perSlide));
  const titleEl = slide.elements.find((e) => e.type === "text" && e.role === "title");
  const others = slide.elements.filter((e) => e !== b && e !== titleEl);

  return chunks.map((chunk, idx) => {
    const els = [];
    if (titleEl) {
      const t = JSON.parse(JSON.stringify(titleEl));
      t.id = titleEl.id + "_c" + idx;
      if (idx > 0) t.content = (titleEl.content || "Slide") + " (cont.)";
      els.push(t);
    }
    if (idx === 0) others.forEach((o) => els.push(JSON.parse(JSON.stringify(o)))); // extras on first only
    els.push({ ...JSON.parse(JSON.stringify(b)), id: b.id + "_c" + idx, items: chunk });
    return { id: slide.id + "_s" + idx, layout: slide.layout, elements: els };
  });
}

// Center the block of non-title content vertically in the area below the title.
function centerContentVertically(slide) {
  const els = slide.elements || [];
  const title = els.find((e) => e.type === "text" && e.role === "title");
  const content = els.filter((e) => e !== title);
  if (!content.length) return false;
  const top = title ? Math.min(CANVAS.h - 80, title.y + title.h + 24) : 40;
  const minY = Math.min(...content.map((e) => e.y));
  const maxY = Math.max(...content.map((e) => e.y + e.h));
  const blockH = maxY - minY;
  const avail = CANVAS.h - top - 40;
  const targetTop = top + Math.max(0, (avail - blockH) / 2);
  const delta = Math.round(targetTop - minY);
  if (Math.abs(delta) < 4) return false;
  content.forEach((e) => { e.y = Math.max(0, Math.min(CANVAS.h - e.h, e.y + delta)); });
  return true;
}

// --- repair -----------------------------------------------------------------
// Returns a NEW deck (does not mutate input) plus a log of what changed.
export function repair(deck, config) {
  const cfg = mergeConfig(config);
  const on = cfg.checks;
  const fixes = [];
  const out = JSON.parse(JSON.stringify(deck));
  const theme = themeOrDefault(out.theme);

  for (const slide of out.slides) {
    const els = slide.elements || (slide.elements = []);

    if (on.structure) {
      // 1. inject a placeholder title where required
      if (requiresTitle(slide.layout)) {
        let title = els.find((e) => e.type === "text" && e.role === "title");
        if (!title) {
          title = { id: `title_${slide.id}`, type: "text", role: "title",
            content: "Untitled", x: 80, y: 60, w: 1120, h: 90, fontSize: 44 };
          els.unshift(title);
          fixes.push({ slideId: slide.id, elementId: title.id, type: "missing-title",
            message: "Inserted placeholder title." });
        } else if (!title.content || !title.content.trim()) {
          title.content = "Untitled";
          fixes.push({ slideId: slide.id, elementId: title.id, type: "missing-title",
            message: "Filled empty title with placeholder." });
        }
      }
      // demote extra titles to body, then fix hierarchy so the title is largest
      const titles = els.filter((e) => e.type === "text" && e.role === "title");
      for (const extra of titles.slice(1)) {
        extra.role = "body";
        fixes.push({ slideId: slide.id, elementId: extra.id, type: "multiple-titles",
          message: "Demoted a second title to body text." });
      }
      const title = els.find((e) => e.type === "text" && e.role === "title");
      const bodies = els.filter((e) => (e.type === "text" && e.role !== "title") || e.type === "bullets");
      if (title && bodies.length) {
        const maxBody = Math.max(...bodies.map((b) => b.fontSize || 24));
        if ((title.fontSize || 40) <= maxBody) {
          title.fontSize = maxBody + 6;
          fixes.push({ slideId: slide.id, elementId: title.id, type: "hierarchy",
            message: `Raised title to ${title.fontSize}px for clear hierarchy.` });
        }
      }
    }

    for (const e of els) {
      // 2. clamp into bounds
      if (on.bounds) {
        e.w = Math.min(e.w, CANVAS.w - 2 * 16);
        e.h = Math.min(e.h, CANVAS.h - 2 * 16);
        const nx = Math.max(0, Math.min(e.x, CANVAS.w - e.w));
        const ny = Math.max(0, Math.min(e.y, CANVAS.h - e.h));
        if (nx !== e.x || ny !== e.y) {
          e.x = nx; e.y = ny;
          fixes.push({ slideId: slide.id, elementId: e.id, type: "out-of-bounds",
            message: "Moved element back inside the canvas." });
        }
      }

      if (e.type === "text" || e.type === "bullets") {
        if (on.theme && e.font && !FONTS[e.font]) {
          delete e.font;
          fixes.push({ slideId: slide.id, elementId: e.id, type: "font-invalid",
            message: "Reset unknown font to theme default." });
        }
        if (on.accessibility && (e.fontSize || 24) < cfg.minReadable) {
          e.fontSize = cfg.minReadable;
          fixes.push({ slideId: slide.id, elementId: e.id, type: "tiny-font",
            message: `Raised text to ${cfg.minReadable}px for readability.` });
        }
        if (on.accessibility && e.color && contrast(e.color, theme.bg) < cfg.minContrast) {
          delete e.color;
          fixes.push({ slideId: slide.id, elementId: e.id, type: "low-contrast",
            message: "Reset low-contrast colour to theme default." });
        }
        // 3. shrink font until text fits (down to the configured floor)
        if (on.overflow) {
          let fs = e.fontSize || 24;
          const txt = elementText(e);
          while (fs > cfg.minFont && estimateTextHeight(txt, e.w, fs) > e.h) fs -= 1;
          if (fs !== (e.fontSize || 24)) {
            e.fontSize = fs;
            fixes.push({ slideId: slide.id, elementId: e.id, type: "text-overflow",
              message: `Reduced font size to ${fs}px to fit.` });
          }
        }
      }

      // 4. drop obviously broken chart data so the compiler can render a stub
      if (on.charts && e.type === "chart") {
        const d = e.data || {};
        if (!d.values || !d.labels || d.labels.length !== d.values.length ||
            d.values.some((v) => typeof v !== "number" || !isFinite(v))) {
          e.data = { labels: ["A", "B", "C"], values: [3, 5, 2] };
          fixes.push({ slideId: slide.id, elementId: e.id, type: "bad-chart-data",
            message: "Replaced invalid chart data with a safe placeholder." });
        }
      }
    }

    // 5. nudge overlapping elements downward until clear (bounded passes)
    if (on.overlap) for (let pass = 0; pass < 6; pass++) {
      let moved = false;
      for (let i = 0; i < els.length; i++) {
        for (let j = i + 1; j < els.length; j++) {
          if (intersects(box(els[i]), box(els[j]), cfg.overlapPad)) {
            const push = els[i].y + els[i].h + 12;
            const ny = Math.min(push, CANVAS.h - els[j].h);
            if (ny !== els[j].y) {
              els[j].y = ny;
              moved = true;
              fixes.push({ slideId: slide.id, elementId: els[j].id, type: "overlap",
                message: "Repositioned to remove overlap." });
            }
          }
        }
      }
      if (!moved) break;
    }
  }

  // smart repair: auto-split dense slides, then center content vertically
  if (on.autoSplit) {
    const rebuilt = [];
    for (const slide of out.slides) {
      const pieces = splitDenseSlide(slide, cfg);
      if (pieces.length > 1)
        fixes.push({ slideId: slide.id, type: "auto-split",
          message: `Split a dense slide into ${pieces.length} slides.` });
      rebuilt.push(...pieces);
    }
    out.slides = rebuilt;
  }
  if (on.distribute) {
    for (const slide of out.slides) {
      if (centerContentVertically(slide))
        fixes.push({ slideId: slide.id, type: "distribute",
          message: "Centered content vertically." });
    }
  }

  return { deck: out, fixes };
}
