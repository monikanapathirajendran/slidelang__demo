// public/compiler.js
// Compiles one slide spec into DOM on a scaled stage. Mirrors the PowerPoint
// absolute-positioning model: every element is placed by x/y/w/h in 1280x720.

import { CANVAS } from "/shared/schema.js";
import { themeOrDefault, FONTS } from "/shared/themes.js";

function svgChart(el) {
  const { chartType, data } = el;
  const w = el.w, h = el.h;
  const labels = data?.labels || [];
  const values = data?.values || [];
  const max = Math.max(1, ...values);
  const pad = 28;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");

  if (chartType === "pie") {
    const total = values.reduce((a, b) => a + b, 0) || 1;
    const cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2 - pad;
    let a0 = -Math.PI / 2;
    values.forEach((v, i) => {
      const a1 = a0 + (v / total) * Math.PI * 2;
      const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
      const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const p = document.createElementNS(ns, "path");
      p.setAttribute("d", `M${cx},${cy} L${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} Z`);
      p.setAttribute("fill", `var(--c${i % 6})`);
      svg.appendChild(p);
      a0 = a1;
    });
    return svg;
  }

  const plotW = w - pad * 2, plotH = h - pad * 2;
  if (chartType === "line") {
    const step = values.length > 1 ? plotW / (values.length - 1) : plotW;
    const pts = values.map((v, i) => `${pad + i * step},${pad + plotH - (v / max) * plotH}`).join(" ");
    const pl = document.createElementNS(ns, "polyline");
    pl.setAttribute("points", pts);
    pl.setAttribute("fill", "none");
    pl.setAttribute("stroke", "var(--c0)");
    pl.setAttribute("stroke-width", "3");
    svg.appendChild(pl);
  } else {
    // bar (default)
    const n = values.length || 1;
    const bw = (plotW / n) * 0.62;
    const gap = (plotW / n) * 0.38;
    values.forEach((v, i) => {
      const bh = (v / max) * plotH;
      const rect = document.createElementNS(ns, "rect");
      rect.setAttribute("x", pad + i * (bw + gap) + gap / 2);
      rect.setAttribute("y", pad + plotH - bh);
      rect.setAttribute("width", bw);
      rect.setAttribute("height", bh);
      rect.setAttribute("rx", "3");
      rect.setAttribute("fill", `var(--c${i % 6})`);
      svg.appendChild(rect);
    });
  }
  // baseline
  const ax = document.createElementNS(ns, "line");
  ax.setAttribute("x1", pad); ax.setAttribute("y1", pad + plotH);
  ax.setAttribute("x2", pad + plotW); ax.setAttribute("y2", pad + plotH);
  ax.setAttribute("stroke", "var(--hair)"); ax.setAttribute("stroke-width", "1");
  svg.appendChild(ax);
  // labels
  labels.forEach((lab, i) => {
    const t = document.createElementNS(ns, "text");
    const n = labels.length || 1;
    t.setAttribute("x", pad + (i + 0.5) * (plotW / n));
    t.setAttribute("y", h - 6);
    t.setAttribute("text-anchor", "middle");
    t.setAttribute("font-size", "13");
    t.setAttribute("fill", "var(--muted)");
    t.textContent = lab;
    svg.appendChild(t);
  });
  return svg;
}

// Render one element node. `onEdit(el)` is called after inline edits.
function renderElement(el, scale, onEdit, onSelect, theme) {
  const node = document.createElement("div");
  node.className = "el el-" + el.type;
  node.dataset.id = el.id;
  node.style.left = el.x * scale + "px";
  node.style.top = el.y * scale + "px";
  node.style.width = el.w * scale + "px";
  node.style.height = el.h * scale + "px";

  // Enter text-edit mode: make editable, auto-focus, place caret where clicked.
  function enterEdit(commit, clientX, clientY) {
    node.contentEditable = "true";
    node.classList.add("editing");
    node.focus();
    // place the caret at the double-click point (fall back to end of text)
    try {
      const sel = window.getSelection();
      let range = null;
      if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(clientX, clientY);
      else if (document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(clientX, clientY);
        if (p) { range = document.createRange(); range.setStart(p.offsetNode, p.offset); }
      }
      if (range) { range.collapse(true); sel.removeAllRanges(); sel.addRange(range); }
    } catch { /* caret positioning is best-effort */ }
    const onBlur = () => {
      node.contentEditable = "false";
      node.classList.remove("editing");
      node.removeEventListener("blur", onBlur);
      commit();
      onEdit(el);
    };
    node.addEventListener("blur", onBlur);
  }

  if (el.type === "text") {
    node.classList.add(el.role === "title" ? "role-title" : "role-body");
    node.style.fontSize = (el.fontSize || 24) * scale + "px";
    node.style.fontFamily = (el.font && FONTS[el.font]) || (el.role === "title" ? theme.titleFont : theme.bodyFont);
    node.style.color = el.color || (el.role === "title" ? theme.titleColor : theme.ink);
    node.contentEditable = "false";
    node.spellcheck = false;
    node.title = "Double-click to edit · drag to move · corners to resize";
    node.textContent = el.content || "";
    node.addEventListener("dblclick", (e) => enterEdit(() => { el.content = node.textContent; }, e.clientX, e.clientY));
  } else if (el.type === "bullets") {
    node.style.fontSize = (el.fontSize || 24) * scale + "px";
    node.style.fontFamily = (el.font && FONTS[el.font]) || theme.bodyFont;
    node.style.color = el.color || theme.ink;
    node.contentEditable = "false";
    node.spellcheck = false;
    node.title = "Double-click to edit · drag to move · corners to resize";
    const ul = document.createElement("ul");
    (el.items || []).forEach((it) => {
      const li = document.createElement("li");
      li.textContent = it;
      ul.appendChild(li);
    });
    node.appendChild(ul);
    node.addEventListener("dblclick", (e) => enterEdit(() => {
      el.items = Array.from(node.querySelectorAll("li")).map((x) => x.textContent.trim()).filter(Boolean);
    }, e.clientX, e.clientY));
  } else if (el.type === "chart") {
    if (el.title) {
      const cap = document.createElement("div");
      cap.className = "chart-cap"; cap.textContent = el.title;
      cap.style.color = theme.ink;
      node.appendChild(cap);
    }
    node.appendChild(svgChart(el));
  } else if (el.type === "image") {
    if (el.src) {
      node.classList.add("img-real");
      const img = document.createElement("img");
      img.src = el.src; img.alt = el.query || "";
      img.draggable = false;
      node.appendChild(img);
    } else {
      node.classList.add("img-ph");
      node.innerHTML = `<span>🖼️ ${el.query || "image"}</span>`;
    }
  }

  // resize handles (shown only when the element is selected, via CSS)
  for (const pos of ["nw", "ne", "sw", "se"]) {
    const h = document.createElement("div");
    h.className = "rs-handle rs-" + pos;
    h.addEventListener("mousedown", (e) => startResize(e, pos));
    node.appendChild(h);
  }
  function startResize(e, pos) {
    e.stopPropagation(); e.preventDefault();
    onSelect(el.id);
    const stage = node.parentElement, sc = (stage.clientWidth / CANVAS.w) || 1;
    const sx = e.clientX, sy = e.clientY, ox = el.x, oy = el.y, ow = el.w, oh = el.h;
    const move = (ev) => {
      const dx = (ev.clientX - sx) / sc, dy = (ev.clientY - sy) / sc;
      let x = ox, y = oy, w = ow, h = oh;
      if (pos.includes("e")) w = Math.max(40, ow + dx);
      if (pos.includes("s")) h = Math.max(24, oh + dy);
      if (pos.includes("w")) { w = Math.max(40, ow - dx); x = ox + (ow - w); }
      if (pos.includes("n")) { h = Math.max(24, oh - dy); y = oy + (oh - h); }
      el.x = x; el.y = y; el.w = w; el.h = h;
      applyBox(node, el, sc);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      onEdit(el);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  // drag-to-move: threshold so a plain click selects/edits; grid + alignment guides while dragging.
  node.addEventListener("mousedown", (e) => {
    onSelect(el.id);
    if (node.contentEditable === "true") return;          // editing: let the caret work
    if (e.target.classList?.contains("rs-handle")) return; // resizing, not moving
    const stage = node.parentElement, sc = (stage.clientWidth / CANVAS.w) || 1;
    const sx = e.clientX, sy = e.clientY, ox = el.x, oy = el.y;
    let dragging = false;
    const move = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!dragging && Math.hypot(dx, dy) < 6) return;     // 6px threshold
      if (!dragging) { dragging = true; stage.classList.add("dragging"); }
      let nx = ox + dx / sc, ny = oy + dy / sc;
      const snapped = computeGuides(stage, node, el, nx, ny, sc); // align + snap
      el.x = snapped.x; el.y = snapped.y;
      applyBox(node, el, sc);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      stage.classList.remove("dragging");
      clearGuides(stage);
      if (dragging) onEdit(el);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });

  return node;
}

function applyBox(node, el, sc) {
  node.style.left = el.x * sc + "px";
  node.style.top = el.y * sc + "px";
  node.style.width = el.w * sc + "px";
  node.style.height = el.h * sc + "px";
}

function clearGuides(stage) {
  stage.querySelectorAll(".guide").forEach((g) => g.remove());
}

// Compute alignment guides against siblings + canvas center; snap within threshold.
function computeGuides(stage, node, el, nx, ny, sc) {
  clearGuides(stage);
  const TH = 6; // canvas px
  const sibs = [...stage.querySelectorAll(".el")].filter((n) => n !== node).map((n) => ({
    x: n.offsetLeft / sc, y: n.offsetTop / sc, w: n.offsetWidth / sc, h: n.offsetHeight / sc,
  }));
  // candidate X lines: canvas center + each sibling left/center/right
  const xLines = [CANVAS.w / 2, ...sibs.flatMap((s) => [s.x, s.x + s.w / 2, s.x + s.w])];
  const yLines = [CANVAS.h / 2, ...sibs.flatMap((s) => [s.y, s.y + s.h / 2, s.y + s.h])];
  const edgesX = [{ v: nx, off: 0 }, { v: nx + el.w / 2, off: el.w / 2 }, { v: nx + el.w, off: el.w }];
  const edgesY = [{ v: ny, off: 0 }, { v: ny + el.h / 2, off: el.h / 2 }, { v: ny + el.h, off: el.h }];

  let bestX = null;
  for (const e of edgesX) for (const L of xLines) {
    const d = Math.abs(e.v - L);
    if (d <= TH && (!bestX || d < bestX.d)) bestX = { d, line: L, snap: L - e.off };
  }
  let bestY = null;
  for (const e of edgesY) for (const L of yLines) {
    const d = Math.abs(e.v - L);
    if (d <= TH && (!bestY || d < bestY.d)) bestY = { d, line: L, snap: L - e.off };
  }
  if (bestX) { nx = bestX.snap; drawGuide(stage, "v", bestX.line * sc); }
  if (bestY) { ny = bestY.snap; drawGuide(stage, "h", bestY.line * sc); }
  return { x: nx, y: ny };
}

function drawGuide(stage, dir, posPx) {
  const g = document.createElement("div");
  g.className = "guide guide-" + dir;
  if (dir === "v") g.style.left = posPx + "px"; else g.style.top = posPx + "px";
  stage.appendChild(g);
}

// Runtime measurement: inspect the ACTUAL rendered DOM (not spec estimates).
// Returns measured issues in canvas coordinates so the caller can adjust the spec.
//  - overflow:   node.scrollHeight > node.clientHeight  (true text metrics)
//  - out-of-bounds / collision: real getBoundingClientRect geometry
export function measureSlide(stageEl, slideId) {
  const scale = stageEl.clientWidth / CANVAS.w || 1;
  const stageRect = stageEl.getBoundingClientRect();
  const boxes = [...stageEl.querySelectorAll(".el")].map((n) => {
    const r = n.getBoundingClientRect();
    return {
      id: n.dataset.id, node: n,
      overflow: n.scrollHeight > n.clientHeight + 1,
      x: (r.left - stageRect.left) / scale,
      y: (r.top - stageRect.top) / scale,
      w: r.width / scale,
      h: r.height / scale,
    };
  });
  const issues = [];
  for (const b of boxes) {
    if (b.overflow) issues.push({ slideId, elementId: b.id, type: "text-overflow",
      message: "(measured) Text overflows its box." });
    if (b.x < -1 || b.y < -1 || b.x + b.w > CANVAS.w + 1 || b.y + b.h > CANVAS.h + 1)
      issues.push({ slideId, elementId: b.id, type: "out-of-bounds",
        message: "(measured) Element extends off-canvas." });
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], c = boxes[j];
      const overlap = !(a.x + a.w <= c.x || c.x + c.w <= a.x || a.y + a.h <= c.y || c.y + c.h <= a.y);
      if (overlap) issues.push({ slideId, elementId: c.id, type: "overlap",
        message: "(measured) Overlaps another element." });
    }
  return issues;
}
export function compileSlide(slide, stageEl, { onEdit, onSelect, selectedId, issues = [], theme: themeKey }) {
  const theme = themeOrDefault(themeKey);
  const scale = stageEl.clientWidth / CANVAS.w;
  stageEl.style.height = CANVAS.h * scale + "px";
  stageEl.style.backgroundColor = theme.bg;
  theme.chart.forEach((c, i) => stageEl.style.setProperty(`--c${i}`, c));
  stageEl.style.setProperty("--hair", theme.ink + "33");
  stageEl.style.setProperty("--muted", theme.ink + "99");
  stageEl.innerHTML = "";
  const flagged = new Set(issues.filter((i) => i.elementId).map((i) => i.elementId));
  for (const el of slide.elements || []) {
    const node = renderElement(el, scale, onEdit, onSelect, theme);
    if (flagged.has(el.id)) node.classList.add("flagged");
    if (el.id === selectedId) node.classList.add("selected");
    stageEl.appendChild(node);
  }
}
