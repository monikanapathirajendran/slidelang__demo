# Slidelang — Technical Design Document

Show-your-work technical design for the MVP. The system is built around one idea: **the deck spec is a contract**, the LLM is an untrusted producer of that contract, and everything valuable is the verification and rendering built around it.

---

## 1. Deck spec schema (the DSL)

A deck is plain JSON over a fixed **1280×720** canvas (16:9) — the same absolute-positioning model PowerPoint/Slides use, which is precisely why naive AI output breaks and why we make it explicit and checkable.

```
Deck   = { title, theme, slides: Slide[] }
Slide  = { id, layout, elements: Element[] }
Element = text   { role, content, x,y,w,h, fontSize, font?, color? }
        | bullets{ items[], x,y,w,h, fontSize, font?, color? }
        | chart  { chartType, title, data:{labels[],values[]}, x,y,w,h }
        | image  { query, x,y,w,h }
```

The schema is the single source of truth, consumed by **three** components: the planner emits it, the compiler renders it, the validator checks it. It lives in `shared/schema.js` and ships as the LLM's output contract (`SPEC_CONTRACT`). `font`/`color` are optional per-element overrides; absent ones fall back to the theme.

## 2. AI planning & revision: prompt → deck spec

`POST /api/generate` builds a system prompt = role + optional structure outline + `SPEC_CONTRACT` and calls the Anthropic Messages API (`claude-sonnet-4-6`, configurable), requesting JSON only; the response is fence-stripped and parsed. `POST /api/revise` sends the *current* deck plus an instruction and returns the complete updated spec. Reliability is first-class: no key / API error / parse failure falls back to a deterministic generator (and a deterministic reviser for common commands), so neither endpoint ever fails to return a deck. Generated/revised specs are always validated before returning.

## 3. Compiler architecture

`public/compiler.js` compiles one slide spec into scaled DOM: `scale = stageWidth / 1280`, every element absolutely positioned (`left/top/width/height/fontSize` × scale). Renderers: text/bullets → editable DOM; chart → hand-built inline **SVG** (bar/line/pie, no chart lib); image → labelled placeholder. A theme (palette + fonts, from `shared/themes.js`) is applied at compile time and is a render hint, not content — so themes switch without regenerating.

## 4. Browser editor state model

Single in-memory `state = { deck, current, issues, selectedId, source, sourceFile }`; the deck spec **is** the state. Editing model: single-click selects (opens the style inspector), **double-click enters text edit** (contenteditable + caret), and **drag-with-threshold moves** (a sub-4px movement is treated as a click, not a drag, so editing and moving never collide). The inspector applies per-element font/color/size. After any structural edit the client re-validates so the issues panel and per-element flags stay live. No framework, no browser storage — the same `shared/` modules run on both sides.

## 5. Validation & repair pipeline (depth area)

`shared/validator.js` is pure ES, imported by **both** server and browser, so validation is identical everywhere. `validate(deck) → { issues[] }` detects, in three families: **geometry** — out-of-bounds, overlap, text overflow (estimated lines vs box height); **structure** — missing/duplicate titles, reading-order (body above title), weak hierarchy (title not larger than body), malformed/non-numeric/all-zero/overcrowded charts; and **design & accessibility** — sub-readable font size (<14px), text/background contrast below WCAG AA (4.5:1), font overrides outside the theme set, too many fonts per slide, and image presence/alt-text/aspect. `repair(deck) → { deck, fixes[] }` returns a **new** deck plus a change log and deterministically fixes the safe ones (clamp into canvas, shrink to fit, demote extra titles, raise title for hierarchy, reset invalid fonts, raise tiny fonts, drop low-contrast overrides to the theme colour, sanitize chart data, nudge overlaps apart); ambiguous issues that need human input (reading-order position, empty charts, unfilled images, missing alt text) are flagged but never guessed. The server re-validates the repaired deck; the loop closes on **issues → 0**. Every fix is surfaced; nothing is silently changed.

## 6. Undo/redo

A bounded history stack (cap 80) of deep-copied deck snapshots with a pointer. Discrete commits push a snapshot (truncating the redo tail); continuous controls (size/color) commit once on release. Undo/redo restore a snapshot and re-validate. Because a snapshot is the full deck, undo/redo restores both content and styling. Keyboard: ⌘/Ctrl+Z, ⌘/Ctrl+Shift+Z — suppressed while typing so native text undo works.

## 7. Chart / math / image rendering

Charts render as inline SVG in the browser and map to native `pptxgenjs` chart objects on export (real, editable charts). Image elements carry a `query` and render as placeholders; the slot/position is first-class in the spec so a generation or search backend can fill them later without touching layout. Math is reserved in the schema for a future KaTeX/MathML pass behind the same element interface; not in the MVP.

## 8. Hosted API & publishing flow

A single Node/Express process (`server.js`) serves the static frontend and the `shared/` modules and exposes `POST /api/generate`, `/api/revise`, `/api/validate`, `/api/repair`. PDF source files are extracted server-side via `pdf-parse`; the API key lives server-side in `.env`. **Publishing:** client-side export to `.json` (the round-trippable spec) and `.pptx` via a locally-vendored `pptxgenjs`, mapping the 1280×720 space to PowerPoint inches (13.333×7.5), carrying theme + per-element styling through.

## 9. CLI / plugin integration

Because the spec is the contract and validate/repair/compile are pure modules, a CLI is a thin wrapper: `slidelang build brief.json` → plan → validate → repair → emit `.pptx`, reusing `shared/` verbatim. The same modules back a future plugin or agent tool, letting other agents target the deck spec as an output format. This is the surface that turns Slidelang from an app into a platform. (Designed, not yet built.)

## 10. Stack, trade-offs, and known limits

**Stack:** Node 20+/Express, vanilla ES modules + inline SVG on the client (no build step), `unpdf` (server-safe PDF text extraction, lazy-loaded), locally-vendored `pptxgenjs` (export), Anthropic Messages API (planning/revision), optional OpenAI Images + Openverse (image sources).

**Trade-offs:** shared pure modules over a framework (identical logic both sides, trivially testable); deterministic repair over a model "fix it" call (fast, free, reproducible); fallback generator over hard-failing (always demoable). **Known limits:** text-fit is an estimate, not true font metrics; overlap repair nudges downward only; images are placeholders; no persistence/auth/multiplayer; math not yet rendered; free-form revision needs the API key. Each deferred deliberately so the trust loop was built well first.

## 11. Future validations (roadmap, deliberately deferred)

The validator is a framework, not a fixed list — new checks are pure functions added to the same detect → fix-or-flag → re-verify loop. The current set (geometry, structure, charts, theme, accessibility) proves the pattern; these extend it cleanly and are deferred as roadmap, not core:

- **Layout quality:** safe-area/margin violations, near-miss alignment drift, uneven spacing, slide density / text-coverage ceilings, near-empty slides.
- **Content hygiene:** bullets-per-slide and words-per-line ceilings, paragraph-vs-point detection, over-long or duplicated titles, structure-template completeness (e.g. a "pitch" deck missing its Ask).
- **Charts/data:** pie slice count, single-point line charts, label-vs-bar legibility, value-sign sanity.
- **Accessibility (deeper):** separate large-text contrast threshold (3:1), color-blindness-safe chart palettes, screen-reader reading order, and text-on-image contrast (requires sampling the image region behind the text).
- **Theme/brand:** off-palette colour and type-scale adherence; logo/brand-rule checks once a brand layer exists.
- **Cross-slide / deck-level:** the one architecturally new category — today every check is per-slide; a deck-level pass would catch consistency drift (title sizes, theme, density) and total length vs. intent across the whole deck.

These are intentionally not built: the framework already demonstrates extensibility, and each additional check is incremental value at the cost of more surface to maintain and mis-fire. The deliberate stopping point is itself the engineering decision.
