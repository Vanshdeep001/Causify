/* -------------------------------------------------------
 * BlockFrame.jsx — the ring of blocks around a shape that needs a look
 *
 *   changed  gold blocks with a ? in each corner: something to check
 *   missing  red bricks with gaps: the code it stood on is gone
 *
 * Drawn as a few paths rather than one node per block, since a busy board can
 * have dozens of these up at once.
 * ------------------------------------------------------- */

import React, { useMemo } from 'react';

/* A "?" on an 8×8 grid: [x, y, w, h]. */
const MARK = [[3, 1, 3, 1], [2, 2, 1, 1], [5, 2, 1, 2], [4, 4, 1, 1], [4, 6, 1, 1]];

/** Blocks around the bounds `b`, stretched slightly so every side divides evenly. */
function layout(b, pad, size) {
  const x = b.x - pad - size, y = b.y - pad - size;
  const w = b.w + (pad + size) * 2, h = b.h + (pad + size) * 2;
  const across = Math.max(1, Math.round((w - size * 2) / size));
  const down = Math.max(1, Math.round((h - size * 2) / size));
  const tw = (w - size * 2) / across, th = (h - size * 2) / down;
  const sides = [];
  for (let i = 0; i < across; i++) sides.push([x + size + i * tw, y, tw, size], [x + size + i * tw, y + h - size, tw, size]);
  for (let i = 0; i < down; i++) sides.push([x, y + size + i * th, size, th], [x + w - size, y + size + i * th, size, th]);
  const corners = [[x, y], [x + w - size, y], [x, y + h - size], [x + w - size, y + h - size]];
  return { sides, corners: corners.map(([cx, cy]) => [cx, cy, size, size]) };
}

const box = ([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}z`;

const BlockFrame = ({ bounds, state = 'changed', pad = 11, size = 13 }) => {
  const { x, y, w, h } = bounds;
  const d = useMemo(() => {
    const { sides, corners } = layout({ x, y, w, h }, pad, size);
    const missing = state === 'missing';
    const kept = missing ? sides.filter((_, i) => i % 7 !== 3 && i % 11 !== 6) : sides;
    const u = size / 8;
    const all = missing ? [...kept, ...corners] : kept;
    return {
      blocks: all.map(box).join(''),
      shine: all.map(([bx, by, bw]) => box([bx + u, by + u, bw - u * 2, u])).join(''),
      corners: missing ? '' : corners.map(box).join(''),
      marks: missing ? '' : corners.map(([cx, cy]) => MARK.map(([mx, my, mw, mh]) => box([cx + mx * u, cy + my * u, mw * u, mh * u])).join('')).join(''),
    };
  }, [x, y, w, h, state, pad, size]);

  return (
    <g className={`wb-blocks is-${state}`} strokeWidth={size / 9}>
      <path d={d.blocks} className="block" />
      <path d={d.shine} className="shine" />
      {d.corners && <path d={d.corners} className="corner" />}
      {d.marks && <path d={d.marks} className="mark" />}
    </g>
  );
};

export default BlockFrame;
