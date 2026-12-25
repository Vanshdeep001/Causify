/* cards.js — creating elements */

import { getBounds } from './geometry';

export const newId = (type) => `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

export const CARD = { width: 244, height: 88 };

export const authored = (user) => ({
  createdBy: user?.username || 'You',
  createdColor: user?.color || '#6366f1',
});

/** A code card at (x, y), nudged clear of whatever is already there. */
export function newCard(codeLink, x, y, elements, user) {
  const taken = elements.filter((el) => ['code', 'sticky', 'text'].includes(el.type)).map((el) => getBounds(el));
  const clash = (px, py) => taken.some((b) => px < b.x + b.w + 16 && px + CARD.width + 16 > b.x
    && py < b.y + b.h + 28 && py + CARD.height + 28 > b.y);
  let px = x;
  let py = y;
  for (let i = 0; clash(px, py) && i < 60; i++) {
    const column = i % 4;
    px = x + column * (CARD.width + 32);
    py = y + Math.floor(i / 4) * (CARD.height + 44);
  }
  return { id: newId('code'), type: 'code', x: px, y: py, ...CARD, codeLink, ...authored(user) };
}
