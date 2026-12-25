/* -------------------------------------------------------
 * geometry.js — where whiteboard elements are, and how they move
 * ------------------------------------------------------- */

export const isBox = (el) => ['rect', 'sticky', 'code'].includes(el?.type);
export const isResizable = (el) => isBox(el) || el?.type === 'ellipse';
/** Things an arrow can attach to. */
export const isAnchorable = (el) => isResizable(el) || el?.type === 'text';

const TEXT_MAX_WIDTH = 320;

export function getBounds(el, byId) {
  if (!el) return null;
  if (el.type === 'pen' && el.points?.length) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    el.points.forEach((p) => {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    });
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  if (isBox(el)) {
    const w = el.width ?? 150;
    const h = el.height ?? 150;
    return { x: w < 0 ? el.x + w : el.x, y: h < 0 ? el.y + h : el.y, w: Math.abs(w), h: Math.abs(h) };
  }
  if (el.type === 'ellipse') return { x: el.cx - el.rx, y: el.cy - el.ry, w: el.rx * 2, h: el.ry * 2 };
  if (el.type === 'arrow') {
    const p = arrowEnds(el, byId);
    return { x: Math.min(p.x1, p.x2), y: Math.min(p.y1, p.y2), w: Math.abs(p.x2 - p.x1), h: Math.abs(p.y2 - p.y1) };
  }
  if (el.type === 'text') {
    const lines = (el.text || 'Double click to edit').split('\n');
    const widest = Math.max(...lines.map((l) => l.length * 8 + 12), 48);
    const w = Math.min(widest, TEXT_MAX_WIDTH);
    const rows = lines.reduce((n, l) => n + Math.max(1, Math.ceil((l.length * 8 + 12) / TEXT_MAX_WIDTH)), 0);
    return { x: el.x, y: el.y - 15, w, h: rows * 19 + 8 };
  }
  return null;
}

const round = (n) => Math.round(n * 10) / 10;
const MAX_POINTS = 1200;

/**
 * A finished stroke, light enough to send. The broker refuses messages over
 * 64 KB, and a long scribble at full precision is well past that — it would be
 * drawn on this screen and silently saved nowhere.
 */
export function tidyStroke(points, spacing = 1.5) {
  const kept = points.filter((p, i) => i === 0 || i === points.length - 1
    || Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) >= spacing);
  const every = Math.ceil(kept.length / MAX_POINTS);
  return kept.filter((_, i) => i % every === 0 || i === kept.length - 1).map((p) => ({ x: round(p.x), y: round(p.y) }));
}

/** The fields that change when `el` moves by (dx, dy). */
export function moveBy(el, dx, dy) {
  if (el.type === 'pen') return { points: el.points.map((p) => ({ x: round(p.x + dx), y: round(p.y + dy) })) };
  if (el.type === 'ellipse') return { cx: el.cx + dx, cy: el.cy + dy };
  if (el.type === 'arrow') return { x1: el.x1 + dx, y1: el.y1 + dy, x2: el.x2 + dx, y2: el.y2 + dy };
  return { x: el.x + dx, y: el.y + dy };
}

const MIN_SIZE = { rect: [24, 24], ellipse: [24, 24], sticky: [90, 70], code: [170, 72] };

/** The fields that change when a corner ('nw' | 'ne' | 'sw' | 'se') is dragged to `p`. */
export function resizeTo(el, corner, p) {
  const b = getBounds(el);
  const [minW, minH] = MIN_SIZE[el.type] || [24, 24];
  const right = b.x + b.w;
  const bottom = b.y + b.h;
  const west = corner.includes('w');
  const north = corner.includes('n');
  const w = Math.max(minW, west ? right - p.x : p.x - b.x);
  const h = Math.max(minH, north ? bottom - p.y : p.y - b.y);
  const x = west ? right - w : b.x;
  const y = north ? bottom - h : b.y;
  if (el.type === 'ellipse') return { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2 };
  return { x, y, width: w, height: h };
}

/** Topmost thing under a point that an arrow may attach to; inner shapes win. */
export function anchorAt(elements, p, pad = 6) {
  let best = null;
  let bestArea = Infinity;
  elements.forEach((el) => {
    if (!isAnchorable(el)) return;
    const b = getBounds(el);
    if (p.x < b.x - pad || p.x > b.x + b.w + pad || p.y < b.y - pad || p.y > b.y + b.h + pad) return;
    if (b.w * b.h <= bestArea) { best = el; bestArea = b.w * b.h; }
  });
  return best;
}

/** Where the line from an element's centre towards `target` leaves its edge. */
function edgePoint(el, target, gap = 5) {
  const b = getBounds(el);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const dx = target.x - cx;
  const dy = target.y - cy;
  const len = Math.hypot(dx, dy);
  if (len < 1) return { x: cx, y: cy };
  const hw = Math.max(b.w / 2, 1);
  const hh = Math.max(b.h / 2, 1);
  const t = el.type === 'ellipse'
    ? 1 / Math.hypot(dx / hw, dy / hh)
    : Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return { x: cx + dx * t + (dx / len) * gap, y: cy + dy * t + (dy / len) * gap };
}

const centre = (el) => {
  const b = getBounds(el);
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
};

/**
 * An arrow's endpoints right now.
 *
 * Attached ends are computed from the shape they point at rather than stored,
 * so moving a shape never has to publish a second change for its arrows — and
 * two people moving both ends cannot disagree about where the line goes. The
 * stored coordinates are the fallback for an end that is loose, or whose shape
 * is gone.
 */
export function arrowEnds(el, byId) {
  const from = el.from && byId?.get(el.from);
  const to = el.to && byId?.get(el.to);
  const a = from ? centre(from) : { x: el.x1, y: el.y1 };
  const b = to ? centre(to) : { x: el.x2, y: el.y2 };
  const start = from ? edgePoint(from, b) : a;
  const end = to ? edgePoint(to, a) : b;
  return { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
}
