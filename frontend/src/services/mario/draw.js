/* -------------------------------------------------------
 * draw.js — Mario at the whiteboard
 *
 * What he draws is made of the board's ordinary shapes, so it can be moved,
 * edited, linked and undone like anything drawn by hand, and reaches everybody
 * in a session the same way. Shapes remember which diagram they belong to;
 * drawing again under the same title changes that diagram instead of adding a
 * second one.
 * ------------------------------------------------------- */

import useBoardHealth from '../../store/useBoardHealth';
import useEditorStore from '../../store/useEditorStore';
import { signedLink } from '../boardProject';
import { commitOps } from '../boardSync';
import { CARD, authored, newId } from '../../utils/board/cards';
import { boxSize, layoutDiagram, parseDiagram } from '../../utils/board/diagram';
import { arrowEnds, getBounds } from '../../utils/board/geometry';
import { patchOp } from '../../utils/board/ops';
import { findPath, redact } from './project';
import { INK } from '../../components/Editor/board/palette';

const MARGIN = 120;
const TITLE_SPACE = 44;

const board = () => {
  const elements = useEditorStore.getState().whiteboardElements;
  return Array.isArray(elements) ? elements : [];
};
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const nameOf = (el) => el.codeLink?.filePath || el.label || el.text || '';

/** A box named after a project file becomes a card linked to that file. */
async function linkFor(label) {
  if (!/[./]/.test(label) || /\s/.test(label)) return null;
  const path = findPath(label);
  return path ? signedLink({ linkType: 'file', filePath: path }).catch(() => null) : null;
}

export async function drawDiagram({ title, arrows: source }, signal) {
  const { boxes, arrows } = parseDiagram(source);
  const links = await Promise.all(boxes.map((b) => linkFor(b.label)));
  signal?.throwIfAborted();
  const sizes = boxes.map((b, i) => (links[i] ? { w: CARD.width, h: CARD.height } : boxSize(b)));
  const spots = layoutDiagram(sizes, arrows);

  const elements = board();
  const byId = new Map(elements.map((el) => [el.id, el]));
  const name = String(title || '').trim().slice(0, 80) || 'Diagram';
  const heading = elements.find((el) => el.diagram && el.type === 'text' && same(el.text, name));
  const old = heading ? elements.filter((el) => el.diagram === heading.diagram) : [];
  const oldBoxes = old.filter((el) => el.type !== 'arrow' && el !== heading);
  const diagram = heading?.diagram || newId('diagram');
  const by = authored(useEditorStore.getState().currentUser);

  // The same place when redrawing, otherwise to the right of everything.
  const taken = (oldBoxes.length ? oldBoxes : heading ? [heading] : elements).map((el) => getBounds(el, byId)).filter(Boolean);
  const top = taken.length ? Math.min(...taken.map((b) => b.y)) : TITLE_SPACE;
  const left = !taken.length ? 0
    : heading ? Math.min(...taken.map((b) => b.x)) : Math.max(...taken.map((b) => b.x + b.w)) + MARGIN;

  const ops = [];
  if (!heading) ops.push({ type: 'add', element: { id: newId('text'), type: 'text', x: left, y: top - TITLE_SPACE + 15, text: name, color: INK, diagram, ...by } });

  const kept = new Set();
  const placed = boxes.map((b, i) => {
    const { w, h } = sizes[i];
    const x = Math.round(left + spots[i].x - w / 2);
    const y = Math.round(top + spots[i].y - h / 2);
    const type = links[i] ? 'code' : b.kind === 'step' ? 'rect' : 'ellipse';
    const place = type === 'ellipse' ? { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2 } : { x, y, width: w, height: h };
    // Keep the shape itself when it is still wanted: links and arrows somebody added to it stay.
    const before = oldBoxes.find((el) => !kept.has(el.id) && el.type === type && same(nameOf(el), links[i]?.filePath || b.label));
    if (before) {
      kept.add(before.id);
      ops.push(patchOp(before, place));
      return { ...before, ...place };
    }
    const element = { id: newId(type), type, ...place, color: INK, diagram, ...by, ...(links[i] ? { codeLink: links[i] } : { label: b.label }) };
    ops.push({ type: 'add', element });
    return element;
  });

  const gone = new Set(old.filter((el) => el !== heading && !kept.has(el.id)).map((el) => el.id));
  // An arrow somebody else attached to a box that is going comes loose where it is.
  elements.filter((el) => el.type === 'arrow' && !gone.has(el.id) && (gone.has(el.from) || gone.has(el.to))).forEach((el) => {
    ops.push(el.rule ? { type: 'delete', elementId: el.id } : patchOp(el, {
      ...arrowEnds(el, byId), ...(gone.has(el.from) && { from: null }), ...(gone.has(el.to) && { to: null }),
    }));
  });
  gone.forEach((elementId) => ops.push({ type: 'delete', elementId }));

  const centre = (el) => { const b = getBounds(el); return [b.x + b.w / 2, b.y + b.h / 2]; };
  arrows.forEach((a) => {
    const [x1, y1] = centre(placed[a.from]);
    const [x2, y2] = centre(placed[a.to]);
    ops.push({ type: 'add', element: {
      id: newId('arrow'), type: 'arrow', x1, y1, x2, y2, from: placed[a.from].id, to: placed[a.to].id,
      color: INK, diagram, ...by, ...(a.label && { label: a.label }),
    } });
  });

  const undo = commitOps(ops);
  // The board picks this up to show the diagram and to be able to undo it.
  useBoardHealth.setState((s) => ({ drawn: { diagram, undo: [...(s.drawn?.undo || []), undo] } }));
  useEditorStore.getState().setActiveView('whiteboard');
  return { name, boxes: boxes.length, arrows: arrows.length, linked: links.filter(Boolean).length, updated: Boolean(heading) };
}

/** The board as text, so "add a step to that" has something to refer to. */
export function describeBoard(limit = 4000) {
  const elements = board();
  const byId = new Map(elements.map((el) => [el.id, el]));
  const said = new Set();
  const groups = new Map();
  elements.filter((el) => el.type === 'arrow' && byId.has(el.from) && byId.has(el.to)).forEach((el) => {
    const key = el.diagram || '';
    if (!groups.has(key)) groups.set(key, []);
    said.add(el.from).add(el.to);
    groups.get(key).push(`${nameOf(byId.get(el.from))} ->${el.label ? `|${el.label}|` : ''} ${nameOf(byId.get(el.to))}`);
  });
  const lines = [];
  groups.forEach((rows, key) => {
    const heading = key && elements.find((el) => el.diagram === key && el.type === 'text');
    if (heading) said.add(heading.id);
    lines.push(heading ? `Diagram "${heading.text}":` : 'Arrows:', ...rows);
  });
  const loose = elements.filter((el) => el.type !== 'arrow' && !said.has(el.id) && nameOf(el)).map((el) => nameOf(el));
  if (loose.length) lines.push(`Other shapes: ${loose.join('; ')}`);
  return redact(lines.join('\n')).slice(0, limit);
}
