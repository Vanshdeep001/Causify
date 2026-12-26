/* -------------------------------------------------------
 * diagram.js — from "A -> B" to boxes with positions
 *
 * parseDiagram reads what a model writes: plain arrows, or Mermaid, which most
 * models fall back to whatever they are told. layoutDiagram decides where the
 * boxes go. Pure functions; nothing here touches the board.
 * ------------------------------------------------------- */

export const MAX_BOXES = 40;
const MAX_ARROWS = 80;
const MAX_LABEL = 90;
const MAX_ARROW_LABEL = 24;

const ARROW = /\s*(?:<?[-=.–—]+>|→|⟶|⇒|\s-{3,}\s)\s*(?:\|([^|]*)\|\s*)?/;
const MERMAID_NOISE = /^(?:graph|flowchart)\b(?:\s+(?:TB|TD|BT|LR|RL))?\s*$|^(?:subgraph|classDef|class|style|linkStyle|click|direction|%%)(?:\s|$)/i;
const SHAPES = [
  [/^([\w.-]+)\{+(.+?)\}+$/, 'decision'],
  [/^([\w.-]+)\(\[(.+?)\]\)$/, 'end'],
  [/^([\w.-]+)\(\(+(.+?)\)+\)$/, 'end'],
  [/^([\w.-]+)\[+[(/\\]?(.+?)[)/\\]?\]+$/, 'step'],
];
const ROUND = /^([\w.-]+)\((.+)\)$/;

const clean = (text) => String(text || '')
  .replace(/<br\s*\/?>|\\n/gi, ' ')
  .replace(/^\s*["'`]+|["'`]+\s*$/g, '')
  .replace(/\*\*/g, '')
  .replace(/\s+/g, ' ')
  .trim();

/** @returns {{ boxes: {label: string, kind: 'step'|'decision'|'end'}[], arrows: {from: number, to: number, label: string}[] }} */
export function parseDiagram(source) {
  const text = (Array.isArray(source) ? source.join('\n') : String(source || ''))
    .replace(/```\w*/g, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\\n/g, '\n');
  const mermaid = /^\s*(graph|flowchart)\s/im.test(text) || /(^|\s)\w+(\[[^\]\n]+\]|\{[^}\n]+\})/.test(text);

  const boxes = [];
  const arrows = [];
  const byKey = new Map();
  const box = (raw) => {
    let id = raw.replace(/:::\w+$/, '').trim();
    let label = null;
    let kind = null;
    for (const [shape, is] of SHAPES) {
      const hit = id.match(shape);
      if (hit) { [, id, label] = hit; kind = is; break; }
    }
    const round = label === null && mermaid && id.match(ROUND);
    if (round) [, id, label] = round;
    label = label === null ? null : clean(label);
    id = clean(id);
    if (!id) return -1;
    const key = id.toLowerCase();
    if (!byKey.has(key)) {
      byKey.set(key, boxes.length);
      boxes.push({ label: id, kind: null });
    }
    const at = boxes[byKey.get(key)];
    if (label) at.label = label;
    if (kind) at.kind = kind;
    return byKey.get(key);
  };

  text.split(/\r?\n|;/).forEach((row) => {
    const line = row.trim()
      .replace(/^(?:[-*•]|\d+[.)])\s+/, '')
      // Mermaid's other way of labelling: A -- yes --> B
      .replace(/\s(?:--|==|-\.)\s+([^->|=]+?)\s+(?:-->|==>|\.->)/g, ' -->|$1|');
    if (!line || (mermaid && (MERMAID_NOISE.test(line) || line === 'end'))) return;
    const parts = line.split(ARROW); // box, label, box, label, box…
    const ends = [];
    for (let i = 0; i < parts.length; i += 2) {
      const names = mermaid ? parts[i].split(/\s+&\s+/) : [parts[i]];
      ends.push(names.map((name) => box(name)).filter((n) => n >= 0));
    }
    for (let i = 1; i < ends.length; i += 1) {
      const label = clean(parts[i * 2 - 1]).slice(0, MAX_ARROW_LABEL);
      ends[i - 1].forEach((from) => ends[i].forEach((to) => {
        if (from !== to && !arrows.some((a) => a.from === from && a.to === to)) arrows.push({ from, to, label });
      }));
    }
  });

  if (boxes.length < 2 || arrows.length === 0) {
    throw new Error('No arrows found. Write one per line, like: Build -> Test');
  }
  if (boxes.length > MAX_BOXES || arrows.length > MAX_ARROWS) {
    throw new Error(`That is ${boxes.length} boxes and ${arrows.length} arrows. Keep it to ${MAX_BOXES} boxes and ${MAX_ARROWS} arrows by grouping steps.`);
  }
  boxes.forEach((b) => {
    if (b.label.length > MAX_LABEL) b.label = `${b.label.slice(0, MAX_LABEL - 1)}…`;
    if (!b.kind) b.kind = /\?$/.test(b.label) ? 'decision' : /^(start|end|finish|done|stop)$/i.test(b.label) ? 'end' : 'step';
  });
  return { boxes, arrows };
}

/** How big a box has to be for its words. */
export function boxSize({ label, kind }) {
  const round = kind !== 'step';
  const perLine = round ? 15 : 19;
  let lines = 1;
  let used = 0;
  label.split(' ').forEach((word) => {
    if (used && used + 1 + word.length > perLine) { lines += 1; used = 0; }
    lines += Math.floor(Math.max(0, word.length - 1) / perLine);
    used += (used ? 1 : 0) + (word.length % perLine || perLine);
  });
  return round ? { w: 190, h: Math.max(64, lines * 19 + 44) } : { w: 180, h: Math.max(56, lines * 19 + 26) };
}

/* ── Where the boxes go ── */

/* Roughly what is left for the board between the sidebar and Mario. */
const VIEW = { w: 860, h: 560 };

const random = (seed) => () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Steps from the start, ignoring arrows that loop back. */
function rankBoxes(count, arrows) {
  const next = Array.from({ length: count }, () => []);
  arrows.forEach((a, i) => next[a.from].push(i));
  const state = new Uint8Array(count);
  const back = new Set();
  const order = [];
  const visit = (n) => {
    state[n] = 1;
    next[n].forEach((i) => {
      const to = arrows[i].to;
      if (state[to] === 1) back.add(i);
      else if (!state[to]) visit(to);
    });
    state[n] = 2;
    order.unshift(n);
  };
  const entered = new Set(arrows.map((a) => a.to));
  for (let n = 0; n < count; n += 1) if (!entered.has(n) && !state[n]) visit(n);
  for (let n = 0; n < count; n += 1) if (!state[n]) visit(n);
  const rank = new Array(count).fill(0);
  order.forEach((n) => next[n].forEach((i) => {
    if (!back.has(i)) rank[arrows[i].to] = Math.max(rank[arrows[i].to], rank[n] + 1);
  }));
  return { rank, back };
}

const side = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
const crosses = (a, b, c, d) => side(a.x, a.y, b.x, b.y, c.x, c.y) * side(a.x, a.y, b.x, b.y, d.x, d.y) < 0
  && side(c.x, c.y, d.x, d.y, a.x, a.y) * side(c.x, c.y, d.x, d.y, b.x, b.y) < 0;

/** Does the line a–b pass through a box of half-size (hw, hh) around c? */
function passesThrough(a, b, c, hw, hh) {
  let from = 0;
  let to = 1;
  for (const [start, delta, middle, half] of [[a.x, b.x - a.x, c.x, hw], [a.y, b.y - a.y, c.y, hh]]) {
    if (Math.abs(delta) < 1e-9) { if (Math.abs(start - middle) >= half) return false; continue; }
    const t1 = (middle - half - start) / delta;
    const t2 = (middle + half - start) / delta;
    from = Math.max(from, Math.min(t1, t2));
    to = Math.min(to, Math.max(t1, t2));
    if (from >= to) return false;
  }
  return true;
}

/**
 * Centre points for the boxes.
 *
 * Arrows on the board are straight, so the usual trick of bending them around
 * things is not available. Instead: start from several sensible arrangements
 * (across, down, folded into rows), shuffle each to remove arrows that cross
 * each other or run through a box, and keep the best. The shuffle is seeded, so
 * the same diagram always comes out the same.
 */
export function layoutDiagram(sizes, arrows) {
  const count = sizes.length;
  const longest = Math.max(0, ...arrows.map((a) => (a.label || '').length));
  const boxW = Math.max(...sizes.map((s) => s.w));
  const boxH = Math.max(...sizes.map((s) => s.h));
  const cell = { w: boxW + Math.max(64, longest * 7.5 + 36), h: boxH + 60 };
  // Half-sizes in cells, with a little air so an arrow does not graze a corner.
  const hw = (boxW / 2 + 8) / cell.w;
  const hh = (boxH / 2 + 8) / cell.h;

  const { rank, back } = rankBoxes(count, arrows);
  const ranks = Math.max(...rank) + 1;
  const byRank = Array.from({ length: ranks }, () => []);
  rank.forEach((r, n) => byRank[r].push(n));
  const touching = Array.from({ length: count }, () => []);
  arrows.forEach((a, i) => { touching[a.from].push(i); touching[a.to].push(i); });

  const starts = [];
  const across = (perRow) => {
    const at = [];
    let top = 0;
    for (let first = 0; first < ranks; first += perRow) {
      const row = byRank.slice(first, first + perRow);
      const tall = Math.max(...row.map((r) => r.length));
      const leftwards = (first / perRow) % 2 === 1;
      row.forEach((members, i) => members.forEach((n, lane) => {
        at[n] = { x: leftwards ? perRow - 1 - i : i, y: top + lane + Math.floor(tall - members.length) / 2 };
      }));
      top += tall;
    }
    return at;
  };
  const widest = Math.max(...byRank.map((r) => r.length));
  [1, 2, 3, 4, 5].forEach((rows) => {
    const perRow = Math.ceil(ranks / rows);
    if (rows === 1 || perRow > 1) starts.push(across(perRow));
  });
  const down = [];
  byRank.forEach((members, r) => members.forEach((n, i) => { down[n] = { x: i + Math.floor(widest - members.length) / 2, y: r }; }));
  starts.push(down);
  // One box to many needs distance, or its arrows cut through the nearest ones.
  if (widest > 3) starts.push(across(ranks).map((p) => ({ x: p.x * 2, y: p.y })), down.map((p) => ({ x: p.x, y: p.y * 2 })));

  const arrowCost = (i, at) => {
    const a = at[arrows[i].from];
    const b = at[arrows[i].to];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const slant = Math.min(Math.abs(dx), Math.abs(dy));
    return Math.max(0, Math.hypot(dx, dy) - 1) * 24 + Math.min(1, slant) * 45
      + (back.has(i) ? 0 : (dy < -0.25 ? 50 : 0) + Math.max(0, -dx) * 6);
  };
  /** Everything about the arrangement that depends on box n. */
  const around = (n, at) => {
    let cost = 0;
    for (let m = 0; m < count; m += 1) {
      if (m !== n && Math.abs(at[m].x - at[n].x) < 1 && Math.abs(at[m].y - at[n].y) < 1) cost += 3000;
    }
    arrows.forEach((a, i) => {
      const mine = a.from === n || a.to === n;
      if (!mine) {
        if (passesThrough(at[a.from], at[a.to], at[n], hw, hh)) cost += 500;
        return;
      }
      cost += arrowCost(i, at);
      for (let m = 0; m < count; m += 1) {
        if (m !== a.from && m !== a.to && passesThrough(at[a.from], at[a.to], at[m], hw, hh)) cost += 500;
      }
      arrows.forEach((b) => {
        if (b.from === a.from || b.from === a.to || b.to === a.from || b.to === a.to) return;
        if (crosses(at[a.from], at[a.to], at[b.from], at[b.to])) cost += 130;
      });
    });
    return cost;
  };
  const extent = (at) => {
    let x1 = Infinity, x2 = -Infinity, y1 = Infinity, y2 = -Infinity;
    at.forEach((p) => { x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x); y1 = Math.min(y1, p.y); y2 = Math.max(y2, p.y); });
    return { x1, y1, w: (x2 - x1 + 1) * cell.w, h: (y2 - y1 + 1) * cell.h };
  };
  /** Too big to read once it fits the screen, or not starting at the top left. */
  const overall = (at) => {
    const e = extent(at);
    return Math.max(0, Math.max(e.w / VIEW.w, e.h / VIEW.h) - 1) * 260 + (e.w * e.h) / (cell.w * cell.h) * 2
      + (at[0].y - e.y1) * 12 + (at[0].x - e.x1) * 6;
  };
  const total = (at) => {
    let cost = overall(at);
    for (let n = 0; n < count; n += 1) {
      for (let m = 0; m < n; m += 1) if (Math.abs(at[m].x - at[n].x) < 1 && Math.abs(at[m].y - at[n].y) < 1) cost += 3000;
    }
    arrows.forEach((a, i) => {
      cost += arrowCost(i, at);
      for (let m = 0; m < count; m += 1) if (m !== a.from && m !== a.to && passesThrough(at[a.from], at[a.to], at[m], hw, hh)) cost += 500;
      for (let j = 0; j < i; j += 1) {
        const b = arrows[j];
        if (b.from !== a.from && b.from !== a.to && b.to !== a.from && b.to !== a.to && crosses(at[a.from], at[a.to], at[b.from], at[b.to])) cost += 130;
      }
    });
    return cost;
  };

  const rnd = random(7);
  const STEPS = [[0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5], [1, 0], [-1, 0], [0, 1], [0, -1]];
  const shift = (at, n, [dx, dy]) => {
    const before = around(n, at) + overall(at);
    at[n] = { x: at[n].x + dx, y: at[n].y + dy };
    return around(n, at) + overall(at) - before;
  };
  let best = null;
  starts.forEach((start) => {
    const at = start.map((p) => ({ ...p }));
    let cost = total(at);
    let kept = { cost, at: at.slice() };
    const turns = 1500 + count * 120;
    for (let i = 0; i < turns; i += 1) {
      const n = Math.floor(rnd() * count);
      const was = at[n];
      const change = shift(at, n, STEPS[Math.floor(rnd() * STEPS.length)]);
      const heat = 90 * (1 - i / turns) + 0.5;
      if (change > 0 && rnd() > Math.exp(-change / heat)) { at[n] = was; continue; }
      cost += change;
      if (cost < kept.cost) kept = { cost, at: at.slice() };
    }
    const tidy = kept.at;
    for (let moved = true, pass = 0; moved && pass < 20; pass += 1) {
      moved = false;
      for (let n = 0; n < count; n += 1) {
        for (const move of STEPS) {
          const was = tidy[n];
          if (shift(tidy, n, move) < -0.01) moved = true; else tidy[n] = was;
        }
      }
    }
    const score = total(tidy);
    if (!best || score < best.score) best = { score, at: tidy };
  });

  const e = extent(best.at);
  return best.at.map((p) => ({ x: (p.x - e.x1) * cell.w + boxW / 2, y: (p.y - e.y1) * cell.h + boxH / 2 }));
}
