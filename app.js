(function () {
  "use strict";

  const DATA = window.MUSIC_DATA;
  const artists = DATA.artists;
  const SVG_NS = "http://www.w3.org/2000/svg";

  const RING = { focus: 0, members: 0.5, first: 1, second: 2, third: 3 };
  const RING_INFO = {
    0.5: { label: "Member", color: "var(--ring-m)", radius: 0.27, size: 9 },
    1: { label: "1st degree", color: "var(--ring-1)", radius: 0.56, size: 11 },
    2: { label: "2nd degree", color: "var(--ring-2)", radius: 0.79, size: 9 },
    3: { label: "3rd degree", color: "var(--ring-3)", radius: 1.0, size: 8 }
  };

  // ---------- Indexes built once from the data ----------
  const collabIndex = {};   // id -> [{ other, text }]
  const coverIndex = {};    // id -> [{ other, text }]
  const bandsOfIndex = {};  // person id -> [band ids]

  function push(index, key, value) { (index[key] = index[key] || []).push(value); }

  for (const [a, b, kind, text] of DATA.links) {
    const index = kind === "cover" ? coverIndex : collabIndex;
    push(index, a, { other: b, text });
    push(index, b, { other: a, text });
  }
  for (const [id, artist] of Object.entries(artists)) {
    for (const m of artist.members || []) push(bandsOfIndex, m, id);
  }

  const collabsOf = (id) => collabIndex[id] || [];
  const coversOf = (id) => coverIndex[id] || [];
  const bandsOf = (id) => bandsOfIndex[id] || [];
  const membersOf = (id) => artists[id].members || [];
  const name = (id) => artists[id].name;

  // ---------- Work out who sits on which ring ----------
  function computeRings(focus) {
    const placed = new Map(); // id -> { ring, reasons: [] }

    function add(id, ring, reason) {
      if (id === focus || !artists[id]) return;
      const entry = placed.get(id);
      if (!entry) {
        placed.set(id, { ring, reasons: [reason] });
      } else {
        if (ring < entry.ring) entry.ring = ring;
        if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
      }
    }

    const f = artists[focus];
    if (f.type === "band") {
      const members = membersOf(focus);
      members.forEach((m) => add(m, RING.members, `${name(m)} was a member of ${f.name}.`));
      collabsOf(focus).forEach((c) => add(c.other, RING.first, c.text));
      for (const m of members) {
        collabsOf(m).forEach((c) => {
          if (!members.includes(c.other)) add(c.other, RING.second, c.text);
        });
        bandsOf(m).forEach((b) => {
          if (b !== focus) add(b, RING.second, `${name(m)} of ${f.name} was also a member of ${name(b)}.`);
        });
      }
      coversOf(focus).forEach((c) => add(c.other, RING.third, c.text));
    } else {
      const bands = bandsOf(focus);
      collabsOf(focus).forEach((c) => add(c.other, RING.first, c.text));
      for (const b of bands) {
        add(b, RING.first, `${f.name} was a member of ${name(b)}.`);
        membersOf(b).forEach((m) => {
          if (m !== focus) add(m, RING.first, `${name(m)} was ${f.name}'s bandmate in ${name(b)}.`);
        });
      }
      coversOf(focus).forEach((c) => add(c.other, RING.third, c.text));
    }
    return placed;
  }

  // ---------- Drawing ----------
  const svg = document.getElementById("graph");
  const tooltip = document.getElementById("tooltip");
  const stage = document.getElementById("stage");
  const backBtn = document.getElementById("back");
  const search = document.getElementById("search");

  const guideLayer = el("g");
  const edgeLayer = el("g");
  const nodeLayer = el("g");
  svg.append(guideLayer, edgeLayer, nodeLayer);

  const nodeEls = new Map(); // id -> <g>
  let currentFocus = null;
  let currentPlaced = new Map();
  const trail = [];

  function el(tag, attrs) {
    const e = document.createElementNS(SVG_NS, tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    return e;
  }

  function size() {
    const r = stage.getBoundingClientRect();
    return { w: r.width, h: r.height, cx: r.width / 2, cy: r.height / 2 + 6, RX: Math.min(r.width / 2 - 80, (r.height / 2) * 1.6), RY: r.height / 2 - 40 };
  }

  function layout(focus, placed) {
    const { cx, cy, RX, RY } = size();
    const positions = new Map();
    positions.set(focus, { x: cx, y: cy, ring: 0 });

    const byRing = {};
    for (const [id, entry] of placed) (byRing[entry.ring] = byRing[entry.ring] || []).push(id);

    for (const ring of Object.keys(byRing)) {
      const ids = byRing[ring].sort((a, b) => name(a).localeCompare(name(b)));
      const info = RING_INFO[ring];
      const n = ids.length;
      // Offset each ring's starting angle so labels on neighbouring rings don't line up.
      const isMembers = Number(ring) === 0.5;
      // Members: keep everyone off the spot straight below the center, where the focus name sits.
      const start = isMembers
        ? -Math.PI / 2 + (n % 2 === 0 ? Math.PI / n : 0)
        : -Math.PI / 2 + (Number(ring) * 0.37);
      // Members sit on a near-circle with a minimum size so their labels stay clear of the center.
      const rx = isMembers ? Math.max(95, RX * 0.16) : RX * info.radius;
      const ry = isMembers ? Math.max(70, RY * 0.17) : RY * info.radius;
      // Stagger alternate nodes in and out when a ring is crowded.
      const crowded = n > 14;
      ids.forEach((id, i) => {
        const angle = start + (2 * Math.PI * i) / n;
        const stagger = crowded ? (i % 2 === 0 ? 1.04 : 0.9) : 1;
        positions.set(id, {
          x: cx + Math.cos(angle) * rx * stagger,
          y: cy + Math.sin(angle) * ry * stagger,
          ring: Number(ring)
        });
      });
    }
    return positions;
  }

  function drawGuides() {
    guideLayer.replaceChildren();
    const { cx, cy, RX, RY } = size();
    for (const ring of [1, 2, 3]) {
      const info = RING_INFO[ring];
      const rx = RX * info.radius;
      const ry = RY * info.radius;
      guideLayer.append(el("ellipse", { class: "guide", cx, cy, rx, ry }));
      const label = el("text", { class: "guide-label", x: cx, y: cy - ry - 6 });
      label.textContent = info.label;
      guideLayer.append(label);
    }
  }

  function makeNode(id) {
    const g = el("g", { class: "node" });
    const circle = el("circle", { r: 8 });
    const text = el("text");
    text.textContent = name(id);
    g.append(circle, text);
    g.addEventListener("mouseenter", (ev) => showTooltip(id, ev));
    g.addEventListener("mousemove", moveTooltip);
    g.addEventListener("mouseleave", hideTooltip);
    g.addEventListener("click", () => { hideTooltip(); setFocus(id, true); });
    nodeLayer.append(g);
    return g;
  }


  // ---------- Label placement: put each name on a side of its circle where it doesn't collide ----------
  function placeLabels(positions, focus) {
    const boxes = [];
    const circles = [];
    const radiusOf = (id, p) => (id === focus ? 20 : RING_INFO[p.ring].size);
    for (const [id, p] of positions) circles.push({ x: p.x, y: p.y, r: radiusOf(id, p) + 2 });
    { // keep names off the "1st/2nd/3rd degree" ring titles
      const { cx, cy, RY } = size();
      for (const ring of [1, 2, 3]) {
        const y = cy - RY * RING_INFO[ring].radius - 6;
        boxes.push({ x1: cx - 32, x2: cx + 32, y1: y - 10, y2: y + 2 });
      }
    }
    const overlap = (b) => {
      let total = 0;
      for (const o of boxes) {
        const w = Math.min(b.x2, o.x2) - Math.max(b.x1, o.x1);
        const h = Math.min(b.y2, o.y2) - Math.max(b.y1, o.y1);
        if (w > 0 && h > 0) total += w * h;
      }
      for (const c of circles) {
        const nx = Math.max(b.x1, Math.min(c.x, b.x2)), ny = Math.max(b.y1, Math.min(c.y, b.y2));
        const d = Math.hypot(c.x - nx, c.y - ny);
        if (d < c.r) total += (c.r - d) * 12;
      }
      const { w: W, h: H } = size();
      if (b.x1 < 2 || b.x2 > W - 2 || b.y1 < 2 || b.y2 > H - 2) total += 5000;
      return total;
    };
    const order = [...positions.keys()].sort((a, b) => positions.get(a).ring - positions.get(b).ring);
    const result = new Map();
    for (const id of order) {
      const p = positions.get(id);
      const r = radiusOf(id, p);
      const isFocus = id === focus;
      const fontW = isFocus ? 10 : p.ring === 0.5 ? 5.6 : 6.1;
      const h = isFocus ? 18 : 12;
      const w = name(id).length * fontW;
      const side = p.x >= size().cx ? 1 : -1; // prefer the side facing away from the center
      const cands = [
        { dx: 0, dy: r + h - 1, anchor: "middle" },
        { dx: 0, dy: -r - 4, anchor: "middle" },
        { dx: side * (r + 4), dy: 4, anchor: side > 0 ? "start" : "end" },
        { dx: -side * (r + 4), dy: 4, anchor: side > 0 ? "end" : "start" },
        { dx: side * (r * 0.7 + 3), dy: r + h - 3, anchor: side > 0 ? "start" : "end" },
        { dx: -side * (r * 0.7 + 3), dy: r + h - 3, anchor: side > 0 ? "end" : "start" },
        { dx: side * (r * 0.7 + 3), dy: -r - 2, anchor: side > 0 ? "start" : "end" },
        { dx: -side * (r * 0.7 + 3), dy: -r - 2, anchor: side > 0 ? "end" : "start" }
      ];
      let best = null;
      for (const c of (isFocus ? cands.slice(0, 1) : cands)) {
        const x1 = p.x + c.dx - (c.anchor === "middle" ? w / 2 : c.anchor === "end" ? w : 0);
        const box = { x1, x2: x1 + w, y1: p.y + c.dy - h + 3, y2: p.y + c.dy + 2 };
        const score = overlap(box);
        if (!best || score < best.score) best = { ...c, box, score };
        if (score === 0) break;
      }
      boxes.push(best.box);
      result.set(id, best);
    }
    return result;
  }

  function render(fromId) {
    const focus = currentFocus;
    const positions = layout(focus, currentPlaced);
    const labels = placeLabels(positions, focus);
    drawGuides();

    // Edges from the focus to each connected artist.
    edgeLayer.replaceChildren();
    const fp = positions.get(focus);
    for (const [id, p] of positions) {
      if (id === focus) continue;
      edgeLayer.append(el("line", {
        class: "edge", "data-id": id,
        x1: fp.x, y1: fp.y, x2: p.x, y2: p.y,
        stroke: RING_INFO[p.ring].color
      }));
    }

    // New nodes start where the clicked artist was (or the center), then glide out.
    const origin = (fromId && nodeEls.has(fromId)) ? nodeEls.get(fromId).__pos : fp;

    for (const [id, g] of nodeEls) {
      if (!positions.has(id)) {
        g.classList.add("leaving");
        g.style.transform = `translate(${fp.x}px, ${fp.y}px)`;
        setTimeout(() => { if (g.classList.contains("leaving")) { g.remove(); nodeEls.delete(id); } }, 650);
      }
    }

    for (const [id, p] of positions) {
      let g = nodeEls.get(id);
      if (!g) {
        g = makeNode(id);
        nodeEls.set(id, g);
        g.style.transition = "none";
        g.style.transform = `translate(${origin.x}px, ${origin.y}px)`;
        g.style.opacity = "0";
        g.getBoundingClientRect(); // apply the starting position before animating
        g.style.transition = "";
      }
      g.classList.remove("leaving");
      g.__pos = p;
      const isFocus = id === focus;
      const info = RING_INFO[p.ring];
      const r = isFocus ? 20 : info.size;
      g.setAttribute("class", "node" + (isFocus ? " focus" : "") + (p.ring === 0.5 ? " members" : ""));
      const circle = g.querySelector("circle");
      circle.setAttribute("r", r);
      circle.style.fill = isFocus ? "var(--focus)" : info.color;
      const text = g.querySelector("text");
      const lab = labels.get(id);
      text.setAttribute("x", lab.dx);
      text.setAttribute("y", lab.dy);
      text.style.textAnchor = lab.anchor;
      requestAnimationFrame(() => {
        g.style.opacity = "1";
        g.style.transform = `translate(${p.x}px, ${p.y}px)`;
      });
    }
    // Keep the focus drawn on top.
    nodeLayer.append(nodeEls.get(focus));
  }

  // ---------- Tooltip ----------
  function showTooltip(id, ev) {
    if (id === currentFocus) {
      const counts = [0, 0, 0];
      for (const e of currentPlaced.values()) if (e.ring >= 1) counts[e.ring - 1]++;
      tooltip.innerHTML = `<div class="tt-name"></div><div class="tt-degree" style="color:var(--focus)">Current focus</div>
        <div>${counts[0]} first-degree, ${counts[1]} second-degree and ${counts[2]} third-degree connections in this dataset.</div>`;
      tooltip.querySelector(".tt-name").textContent = name(id);
    } else {
      const entry = currentPlaced.get(id);
      const info = RING_INFO[entry.ring];
      tooltip.innerHTML = `<div class="tt-name"></div><div class="tt-degree"></div><ul></ul>`;
      tooltip.querySelector(".tt-name").textContent = name(id);
      const deg = tooltip.querySelector(".tt-degree");
      deg.textContent = `${info.label} connection to ${name(currentFocus)}`;
      deg.style.color = info.color;
      const ul = tooltip.querySelector("ul");
      for (const reason of entry.reasons) {
        const li = document.createElement("li");
        li.textContent = reason;
        ul.append(li);
      }
      edgeLayer.querySelectorAll(`[data-id="${id}"]`).forEach((l) => l.classList.add("hot"));
    }
    tooltip.hidden = false;
    moveTooltip(ev);
  }

  function moveTooltip(ev) {
    const r = stage.getBoundingClientRect();
    let x = ev.clientX - r.left + 16;
    let y = ev.clientY - r.top + 16;
    const tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
    if (x + tw > r.width - 8) x = ev.clientX - r.left - tw - 16;
    if (y + th > r.height - 8) y = ev.clientY - r.top - th - 16;
    tooltip.style.left = Math.max(8, x) + "px";
    tooltip.style.top = Math.max(8, y) + "px";
  }

  function hideTooltip() {
    tooltip.hidden = true;
    edgeLayer.querySelectorAll(".hot").forEach((l) => l.classList.remove("hot"));
  }

  // ---------- Focus changes, back button, search ----------
  function setFocus(id, remember) {
    if (!artists[id] || id === currentFocus) return;
    if (remember && currentFocus) trail.push(currentFocus);
    backBtn.disabled = trail.length === 0;
    const previous = currentFocus;
    currentFocus = id;
    currentPlaced = computeRings(id);
    render(previous ? id : null);
    document.title = `${name(id)} · Music Connections`;
    updateStatus(id);
    if (location.hash.slice(1) !== id) window.history.replaceState(null, "", "#" + id);
  }

  function updateStatus(id) {
    const status = document.getElementById("status");
    const counts = { 0.5: 0, 1: 0, 2: 0, 3: 0 };
    for (const e of currentPlaced.values()) counts[e.ring]++;
    const total = counts[1] + counts[2] + counts[3];
    status.innerHTML = "<b></b>: <span class='c'></span> <span class='sparse'></span>";
    status.querySelector("b").textContent = name(id);
    status.querySelector(".c").textContent =
      `${counts[1]} first-degree, ${counts[2]} second-degree and ${counts[3]} third-degree connections.`;
    if (total < 5) {
      status.querySelector(".sparse").textContent =
        "Only a few connections for this artist have been added to the dataset so far.";
    }
  }

  backBtn.addEventListener("click", () => {
    const prev = trail.pop();
    if (prev) setFocus(prev, false);
    backBtn.disabled = trail.length === 0;
  });

  const list = document.getElementById("artist-list");
  const byName = {};
  Object.keys(artists).sort((a, b) => name(a).localeCompare(name(b))).forEach((id) => {
    byName[name(id).toLowerCase()] = id;
    const opt = document.createElement("option");
    opt.value = name(id);
    list.append(opt);
  });
  search.addEventListener("change", () => {
    const id = byName[search.value.trim().toLowerCase()];
    if (id) { setFocus(id, true); search.value = ""; search.blur(); }
  });

  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => render(null), 150);
  });

  const start = location.hash.slice(1);
  setFocus(artists[start] ? start : DATA.startFocus, false);
})();
