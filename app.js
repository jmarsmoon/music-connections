(function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const DATA_DIR = "data/";

  const RING = { focus: 0, members: 0.5, first: 1, second: 2, third: 3 };
  const RING_KEYS = { m: 0.5, 1: 1, 2: 2, 3: 3 };
  const RING_INFO = {
    0.5: { label: "Member", color: "var(--ring-m)", radius: 0.27, size: 9 },
    1: { label: "1st degree", color: "var(--ring-1)", radius: 0.56, size: 11 },
    2: { label: "2nd degree", color: "var(--ring-2)", radius: 0.79, size: 9 },
    3: { label: "3rd degree", color: "var(--ring-3)", radius: 1.0, size: 8 }
  };

  // Cover direction, from the focus artist's point of view.
  const COVER = {
    o: { color: "var(--cover-out)", text: (f) => `${f} covered their song` },
    i: { color: "var(--cover-in)", text: (f) => `They covered a song by ${f}` },
    b: { color: "var(--cover-both)", text: (f) => `They and ${f} covered each other's songs` }
  };

  // ---------- Data loading ----------
  // index.json lists every artist: [key, name, "b"|"p", disambiguation].
  // Each artist's rings live in one of the gzip-compressed shard files in data/s/.
  let INDEX = null;
  const keyPos = new Map();
  const shardCache = new Map();
  let expanded = false;

  const name = (key) => INDEX.artists[keyPos.get(key)][1];
  const comment = (key) => INDEX.artists[keyPos.get(key)][3];

  async function loadIndex() {
    const res = await fetch(DATA_DIR + "index.json");
    INDEX = await res.json();
    INDEX.artists.forEach((a, i) => keyPos.set(a[0], i));
  }

  async function loadShard(n) {
    if (!shardCache.has(n)) {
      shardCache.set(n, (async () => {
        // Shards are gzip-compressed JSON, stored as base64 text.
        const res = await fetch(`${DATA_DIR}s/${String(n).padStart(3, "0")}.txt`);
        if (!res.ok) throw new Error("shard " + n);
        const bytes = Uint8Array.from(atob(await res.text()), (c) => c.charCodeAt(0));
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
        return JSON.parse(await new Response(stream).text());
      })());
    }
    return shardCache.get(n);
  }

  async function loadRings(key) {
    const shard = await loadShard(keyPos.get(key) % INDEX.shards);
    const rec = shard[key] || {};
    const placed = new Map();
    const totals = { 0.5: 0, 1: 0, 2: 0, 3: 0 };
    const hidden = { 0.5: 0, 1: 0, 2: 0, 3: 0 };
    for (const [rk, ring] of Object.entries(RING_KEYS)) {
      const entries = rec[rk] || [];
      const limit = INDEX.show[rk];
      totals[ring] = entries.length;
      hidden[ring] = Math.max(0, entries.length - limit);
      // "Show more" swaps the first set for the additional connections; band members always stay.
      const shown = rk === "m" ? entries : expanded ? entries.slice(limit) : entries.slice(0, limit);
      for (const entry of shown) {
        const [pos, ...rest] = entry;
        const dir = rk === "3" ? rest.shift() : null;
        placed.set(INDEX.artists[pos][0], { ring, reasons: rest, dir });
      }
    }
    return { placed, totals, hidden };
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

    // Covers: left half = songs the focus covered, right half = artists who covered the focus.
    if (byRing[3]) {
      const out = [], inn = [], both = [];
      for (const id of byRing[3]) ({ o: out, i: inn, b: both })[placed.get(id).dir || "b"].push(id);
      (out.length <= inn.length ? out : inn).push(...both);
      const info = RING_INFO[3];
      const gap = 0.3; // radians kept clear at the top and bottom, where the halves meet
      const place = (ids, from, to) => {
        ids.sort((a, b) => name(a).localeCompare(name(b)));
        const n = ids.length;
        ids.forEach((id, i) => {
          const t = n === 1 ? 0.5 : i / (n - 1);
          const angle = from + gap + t * (to - from - 2 * gap);
          const stagger = n > 10 ? (i % 2 === 0 ? 1.03 : 0.91) : 1;
          positions.set(id, { x: cx + Math.cos(angle) * RX * info.radius * stagger,
                              y: cy + Math.sin(angle) * RY * info.radius * stagger, ring: 3 });
        });
      };
      place(inn, -Math.PI / 2, Math.PI / 2);          // right half
      place(out, Math.PI / 2, (3 * Math.PI) / 2);     // left half
      delete byRing[3];
    }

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

  const HALF_Y = 28;
  let halfBoxes = [];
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
    // Split marks on the covers ring, with a title for each half.
    const ry3 = RY * RING_INFO[3].radius, rx3 = RX * RING_INFO[3].radius;
    guideLayer.append(el("line", { class: "split", x1: cx, y1: cy - ry3 + 4, x2: cx, y2: cy - ry3 + 22 }));
    guideLayer.append(el("line", { class: "split", x1: cx, y1: cy + ry3 - 14, x2: cx, y2: cy + ry3 + 14 }));
    if (currentFocus) {
      // Titles for the two halves sit in the top corners, clear of the rings.
      const f = name(currentFocus);
      const { w: W } = size();
      // Halfway between the corners and the top of the ring, a little lower than the very top.
      const lw = (`Songs ${f} covered`.length + 2) * 8.6;
      const rw = (`Artists who covered ${f}`.length + 2) * 8.6;
      const lx = Math.max(16, (16 + (cx - 40 - lw)) / 2);
      const rx = Math.min(W - 16 - rw, ((W - 16 - rw) + (cx + 40)) / 2);
      const left = el("text", { class: "half-label", x: lx, y: HALF_Y, fill: "var(--cover-out)" });
      left.textContent = `\u2190 Songs ${f} covered`;
      left.style.textAnchor = "start";
      const right = el("text", { class: "half-label", x: rx, y: HALF_Y, fill: "var(--cover-in)" });
      right.textContent = `Artists who covered ${f} \u2192`;
      right.style.textAnchor = "start";
      halfBoxes = [{ x1: lx, x2: lx + lw, y1: HALF_Y - 16, y2: HALF_Y + 5 }, { x1: rx, x2: rx + rw, y1: HALF_Y - 16, y2: HALF_Y + 5 }];
      guideLayer.append(left, right);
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
      if (currentFocus) { // the two titles of the covers ring
        boxes.push(...halfBoxes);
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
    drawGuides();
    const labels = placeLabels(positions, focus);

    // Edges from the focus to each connected artist.
    edgeLayer.replaceChildren();
    const fp = positions.get(focus);
    for (const [id, p] of positions) {
      if (id === focus) continue;
      edgeLayer.append(el("line", {
        class: "edge", "data-id": id,
        x1: fp.x, y1: fp.y, x2: p.x, y2: p.y,
        stroke: p.ring === 3 ? COVER[currentPlaced.get(id)?.dir || "b"].color : RING_INFO[p.ring].color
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
      const cdir = !isFocus && p.ring === 3 ? (currentPlaced.get(id)?.dir || "b") : null;
      circle.style.fill = isFocus ? "var(--focus)" : cdir ? COVER[cdir].color : info.color;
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
      deg.textContent = entry.ring === 3
        ? `${info.label}: ${COVER[entry.dir || "b"].text(name(currentFocus))}`
        : `${info.label} connection to ${name(currentFocus)}`;
      deg.style.color = entry.ring === 3 ? COVER[entry.dir || "b"].color : info.color;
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
  let focusToken = 0;
  async function setFocus(id, remember, keepView) {
    if (!keyPos.has(id) || (id === currentFocus && !keepView)) return;
    const token = ++focusToken;
    if (!keepView) expanded = false;
    let result;
    try {
      result = await loadRings(id);
    } catch (err) {
      document.getElementById("status").textContent = "Couldn't load the data for this artist. Please refresh the page.";
      return;
    }
    if (token !== focusToken) return; // a newer click won
    if (remember && currentFocus && currentFocus !== id) trail.push(currentFocus);
    backBtn.disabled = trail.length === 0;
    const previous = currentFocus;
    currentFocus = id;
    currentPlaced = result.placed;
    currentTotals = result;
    render(previous && previous !== id ? id : null);
    document.title = `${name(id)} · Music Connections`;
    updateStatus(id);
    if (location.hash.slice(1) !== id) window.history.replaceState(null, "", "#" + id);
  }
  let currentTotals = null;

  function updateStatus(id) {
    const status = document.getElementById("status");
    const counts = { 0.5: 0, 1: 0, 2: 0, 3: 0 };
    for (const e of currentPlaced.values()) counts[e.ring]++;
    const t = currentTotals.totals, hidden = currentTotals.hidden;
    const total = t[1] + t[2] + t[3];
    const hiddenTotal = hidden[0.5] + hidden[1] + hidden[2] + hidden[3];
    status.innerHTML = "<b></b><span class='cm'></span>: <span class='c'></span> <button id='more' hidden></button> <span class='sparse'></span>";
    status.querySelector("b").textContent = name(id);
    status.querySelector(".cm").textContent = comment(id) ? ` (${comment(id)})` : "";
    status.querySelector(".c").textContent =
      `showing ${counts[1]} first-degree, ${counts[2]} second-degree and ${counts[3]} third-degree connections.`;
    const more = status.querySelector("#more");
    if (hiddenTotal > 0 || expanded) {
      more.hidden = false;
      more.textContent = expanded ? "Show original" : `Show ${hiddenTotal} more`;
      more.addEventListener("click", () => { expanded = !expanded; setFocus(id, false, true); });
    }
    if (total < 3) {
      status.querySelector(".sparse").textContent =
        "The music databases we use don't record many connections for this artist yet.";
    }
  }

  backBtn.addEventListener("click", () => {
    const prev = trail.pop();
    if (prev) setFocus(prev, false);
    backBtn.disabled = trail.length === 0;
  });

  // Search: type part of a name, pick from the matches.
  const results = document.getElementById("search-results");
  let normNames = null;
  const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  function showResults() {
    const qv = norm(search.value.trim());
    results.replaceChildren();
    if (!qv || !INDEX) { results.hidden = true; return; }
    if (!normNames) normNames = INDEX.artists.map((a) => norm(a[1]));
    const starts = [], contains = [];
    for (let i = 0; i < normNames.length && starts.length < 12; i++) {
      const n = normNames[i];
      if (n.startsWith(qv)) starts.push(i);
      else if (contains.length < 12 && n.includes(qv)) contains.push(i);
    }
    const hits = starts.concat(contains).slice(0, 12); // index is already sorted by popularity
    for (const i of hits) {
      const [key, nm, , cm] = INDEX.artists[i];
      const li = document.createElement("li");
      li.textContent = nm;
      li.dataset.key = key;
      if (cm) { const s = document.createElement("span"); s.textContent = ` (${cm})`; li.append(s); }
      li.addEventListener("mousedown", (ev) => { ev.preventDefault(); pick(key); });
      results.append(li);
    }
    results.hidden = hits.length === 0;
  }
  function pick(key) {
    search.value = ""; results.hidden = true; search.blur();
    setFocus(key, true);
  }
  search.addEventListener("input", showResults);
  search.addEventListener("blur", () => { results.hidden = true; });
  search.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && results.firstChild) {
      pick(results.firstChild.dataset.key);
    }
  });

  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => render(null), 150);
  });

  (async () => {
    try {
      await loadIndex();
    } catch (err) {
      document.getElementById("status").textContent = "Couldn't load the artist data. If you opened this file directly, use the website link instead.";
      return;
    }
    const start = location.hash.slice(1);
    setFocus(keyPos.has(start) ? start : INDEX.start, false);
  })();
})();
