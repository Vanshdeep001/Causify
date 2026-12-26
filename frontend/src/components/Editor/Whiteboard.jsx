/* -------------------------------------------------------
 * Whiteboard.jsx — the shared drawing board
 *
 * Shapes can be linked to files, folders and functions. When the code behind a
 * shape changes, the shape is ringed with blocks until somebody
 * confirms the drawing is still right; when an import crosses a "must not
 * import" arrow, the arrow says which file did it.
 *
 * How the pieces divide:
 *   utils/board/*          what elements, links and rules mean — no React
 *   services/boardSync     sending and receiving changes
 *   board/BoardWatcher     comparing links and rules with the project
 *   board/*                how it looks
 *
 * Moves and resizes are previewed locally and published once, on release, as
 * just the fields that changed. A teammate's edit to the same shape lands
 * underneath the preview instead of fighting it.
 * ------------------------------------------------------- */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useEditorStore from '../../store/useEditorStore';
import useBoardHealth from '../../store/useBoardHealth';
import { sendCursorPosition } from '../../services/socket';
import { commitOps } from '../../services/boardSync';
import { diagramOf, fileNameFor, saveDrawing } from '../../services/boardExport';
import { signedLink } from '../../services/boardProject';
import { patchOp } from '../../utils/board/ops';
import { anchorAt, arrowEnds, getBounds, isResizable, moveBy, resizeTo, tidyStroke } from '../../utils/board/geometry';
import { authored, CARD, newCard, newId } from '../../utils/board/cards';
import ShapeView from './board/ShapeView';
import Inspector from './board/Inspector';
import CodePicker, { DRAG_TYPE } from './board/CodePicker';
import EmptyBoard from './board/EmptyBoard';
import SaveMenu from './board/SaveMenu';
import { INK, INKS, STICKIES } from './board/palette';
import './board/board.css';

const TOOLS = [
  { id: 'select', key: 'V', label: 'Select and move', icon: 'M5 3l14 9-7 2 4 5-2 1-4-5-5 2V3z' },
  { id: 'code', key: 'K', label: 'Add code', icon: 'M8 6l-6 6 6 6M16 6l6 6-6 6' },
  null,
  { id: 'rect', key: 'R', label: 'Box', icon: 'M4 5h16v14H4z' },
  { id: 'ellipse', key: 'O', label: 'Ellipse', icon: 'M12 5c5 0 9 3.1 9 7s-4 7-9 7-9-3.1-9-7 4-7 9-7z' },
  { id: 'arrow', key: 'A', label: 'Arrow', icon: 'M4 20L20 4M10 4h10v10' },
  { id: 'rule', key: 'X', label: 'Must not import', icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12h8' },
  null,
  { id: 'pen', key: 'P', label: 'Pen', icon: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z' },
  { id: 'text', key: 'T', label: 'Text', icon: 'M5 7V5h14v2M9 19h6M12 5v14' },
  { id: 'sticky', key: 'N', label: 'Sticky note', icon: 'M4 4h16v10l-6 6H4V4zM14 20v-6h6' },
  { id: 'eraser', key: 'E', label: 'Eraser', icon: 'M20 20H8l-5-5 11-11 7 7-9 9' },
];

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 8;
const clampZoom = (z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
const CURSOR_INTERVAL = 40;
const MAX_UNDO = 100;

const readTheme = () => { try { return localStorage.getItem('causify-board-theme') || 'night'; } catch { return 'night'; } };
const Icon = ({ d }) => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);

const Whiteboard = () => {
  const sessionId = useEditorStore((s) => s.sessionId);
  const currentUser = useEditorStore((s) => s.currentUser);
  const rawElements = useEditorStore((s) => s.whiteboardElements);
  const elements = useMemo(() => (Array.isArray(rawElements) ? rawElements : []), [rawElements]);
  const cursors = useEditorStore((s) => s.whiteboardCursors);
  const filePresence = useEditorStore((s) => s.filePresence);
  const canEdit = useEditorStore((s) => s.canCurrentUserEdit());
  const pan = useEditorStore((s) => s.whiteboardPan) || { x: 0, y: 0 };
  // Older builds could store something that is not a number here.
  const zoom = clampZoom(Number(useEditorStore((s) => s.whiteboardZoom)) || 1);
  const setPan = useEditorStore((s) => s.setWhiteboardPan);
  const setZoom = useEditorStore((s) => s.setWhiteboardZoom);

  const links = useBoardHealth((s) => s.links);
  const focusId = useBoardHealth((s) => s.focusId);
  const drawn = useBoardHealth((s) => s.drawn);

  const [tool, setTool] = useState('select');
  const [color, setColor] = useState(INK);
  const [stickyId, setStickyId] = useState('yellow');
  const [theme, setTheme] = useState(readTheme);
  const [selectedId, setSelectedId] = useState(null);
  const [hoveredId, setHoveredId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [drawing, setDrawing] = useState(null);      // element being drawn
  const [preview, setPreview] = useState(null);      // { id, changes } while moving or resizing
  const [panning, setPanning] = useState(false);
  const [picker, setPicker] = useState(null);        // null | { id?: element being linked }
  const [hint, setHint] = useState('');
  const [saveOpen, setSaveOpen] = useState(false);
  const [authors, setAuthors] = useState({});        // who just changed what, fades after 4s
  const [history, setHistory] = useState({ undo: [], redo: [] });

  const stage = useRef(null);
  const svg = useRef(null);
  const action = useRef(null);   // the pointer gesture in progress
  const draft = useRef(null);    // { id, value } while typing
  const lastCursor = useRef(0);

  const shown = useMemo(() => elements.map((el) => (preview?.id === el.id ? { ...el, ...preview.changes } : el)), [elements, preview]);
  const byId = useMemo(() => new Map(shown.map((el) => [el.id, el])), [shown]);
  const selected = byId.get(selectedId) || null;

  /* Boxes go underneath, largest first, so a frame drawn around existing shapes
   * does not swallow clicks meant for them. */
  const layered = useMemo(() => {
    const area = (el) => { const b = getBounds(el); return b ? b.w * b.h : 0; };
    const frame = (el) => el.type === 'rect' || el.type === 'ellipse';
    return [...shown.filter(frame).sort((a, b) => area(b) - area(a)), ...shown.filter((el) => !frame(el))];
  }, [shown]);

  /* ── Changing the board ── */

  const run = useCallback((ops) => {
    if (!ops.length || !useEditorStore.getState().canCurrentUserEdit()) return;
    const undo = commitOps(ops);
    setHistory((h) => ({ undo: [...h.undo, undo].slice(-MAX_UNDO), redo: [] }));
  }, []);

  const step = (from, to) => {
    const ops = history[from][history[from].length - 1];
    if (!ops || !canEdit) return;
    const inverse = commitOps(ops);
    setHistory((h) => ({ ...h, [from]: h[from].slice(0, -1), [to]: [...h[to], inverse] }));
  };

  const change = useCallback((el, changes) => {
    const user = useEditorStore.getState().currentUser;
    run([patchOp(el, { ...changes, updatedBy: user?.username || 'You', updatedColor: user?.color || '#6366f1' })]);
  }, [run]);

  const remove = (id) => {
    // Arrows attached to it come loose where they are; a rule with one end means nothing.
    const attached = elements.filter((el) => el.type === 'arrow' && el.id !== id && (el.from === id || el.to === id));
    run([
      ...attached.map((el) => (el.rule
        ? { type: 'delete', elementId: el.id }
        : patchOp(el, { ...arrowEnds(el, byId), ...(el.from === id ? { from: null } : { to: null }) }))),
      { type: 'delete', elementId: id },
    ]);
    setSelectedId(null);
  };

  const duplicate = (el) => {
    const { updatedBy, updatedColor, ...rest } = el;
    const copy = { ...rest, ...moveBy(el, 28, 28), id: newId(el.type), ...authored(currentUser) };
    run([{ type: 'add', element: copy }]);
    setSelectedId(copy.id);
  };

  const clearBoard = () => {
    const everyone = sessionId ? ' for everyone in the session' : '';
    if (window.confirm(`Clear the whole whiteboard${everyone}? You can undo this until you leave the board.`)) {
      run([{ type: 'clear' }]);
      setSelectedId(null);
    }
  };

  const say = useCallback((text) => {
    setHint(text);
    clearTimeout(say.timer);
    say.timer = setTimeout(() => setHint(''), 4500);
  }, []);

  /* ── Saving to a file ── */

  const closeSave = useCallback(() => setSaveOpen(false), []);
  const openSave = () => {
    if (editingId) finishEditing();
    if (elements.length > 0) setSaveOpen((open) => !open);
  };
  const save = async (format, narrow) => {
    setSaveOpen(false);
    const list = narrow ? diagramOf(selectedId, elements) : elements;
    try {
      const name = await saveDrawing(stage.current, {
        format, only: narrow ? new Set(list.map((el) => el.id)) : null,
        name: fileNameFor(list, useEditorStore.getState().workspaceName),
      });
      if (name) say(`Saved as ${name}`);
    } catch (err) {
      console.error('[Whiteboard] Could not save the drawing:', err);
      say(`Could not save the drawing. ${err.message}`);
    }
  };

  /* ── Typing ── */

  const finishEditing = () => {
    const d = draft.current;
    draft.current = null;
    setEditingId(null);
    if (!d) return;
    const el = useEditorStore.getState().whiteboardElements.find((e) => e.id === d.id);
    if (!el) return;
    if (el.type === 'text' && !d.value.trim()) { run([{ type: 'delete', elementId: el.id }]); return; }
    const field = el.type === 'rect' || el.type === 'ellipse' ? 'label' : 'text';
    const value = field === 'label' ? d.value.trim() : d.value;
    if (value !== (el[field] || '')) change(el, { [field]: value });
  };

  const edit = (id) => { draft.current = null; setSelectedId(id); setEditingId(id); };

  /* ── Links ── */

  const openCode = (el, path, line) => {
    const link = el.codeLink;
    const store = useEditorStore.getState();
    if (!path && link?.linkType === 'graphNode') {
      store.setActiveView('code');
      store.setTerminalActiveTab('graph');
      useEditorStore.setState({ isTerminalOpen: true });
      return;
    }
    const result = links[el.id];
    let target = path || result?.path || link?.filePath;
    if (!path && link?.linkType === 'folder') {
      const inside = result?.changes?.find((c) => c.path)?.path
        || Object.keys(store.files || {}).filter((p) => p.startsWith(`${target}/`)).sort()[0];
      target = inside;
    }
    if (!target || !(target in (store.files || {}))) { say('That file is not in the project any more.'); return; }
    const start = line || (path ? null : result?.start || link?.startLine);
    const end = line || (path ? null : result?.end || link?.endLine) || start;
    store.setActiveView('code');
    store.openFile(target);
    if (!start) return;
    // The editor mounts, then a file opened from disk may still be loading.
    let tries = 0;
    const reveal = () => {
      const ed = window.monaco?.editor.getEditors()[0];
      const model = ed?.getModel();
      if (!model || model.getLineCount() < start) { if (tries++ < 20) setTimeout(reveal, 100); return; }
      const last = Math.min(end, model.getLineCount());
      ed.revealLineInCenter(start);
      ed.setSelection(new window.monaco.Range(start, 1, last, model.getLineMaxColumn(last)));
      ed.focus();
    };
    setTimeout(reveal, 300);
  };

  const latest = (id) => useEditorStore.getState().whiteboardElements.find((e) => e.id === id);

  const signOffLink = async (el) => {
    const link = await signedLink({ ...el.codeLink, filePath: links[el.id]?.path || el.codeLink.filePath,
      startLine: links[el.id]?.start ?? el.codeLink.startLine, endLine: links[el.id]?.end ?? el.codeLink.endLine });
    const current = latest(el.id);
    if (!link) say('That code could not be read, so it was not marked as checked.');
    else if (current) change(current, { codeLink: link });
  };

  const viewCentre = () => {
    const r = stage.current.getBoundingClientRect();
    return { x: (r.width / 2 - pan.x) / zoom, y: (r.height / 2 - pan.y) / zoom };
  };

  const pickCode = async (target, at) => {
    const link = await signedLink(target);
    if (!link) { say('That file could not be read, so it was not linked.'); return; }
    if (picker?.id) {
      const el = latest(picker.id);
      if (el) change(el, { codeLink: link });
      return;
    }
    const p = at || viewCentre();
    const card = newCard(link, p.x - CARD.width / 2, p.y - CARD.height / 2, useEditorStore.getState().whiteboardElements, currentUser);
    run([{ type: 'add', element: card }]);
    setSelectedId(card.id);
  };

  /* ── The view ── */

  const toCanvas = (e) => {
    const r = svg.current.getBoundingClientRect();
    return { x: (e.clientX - r.left - pan.x) / zoom, y: (e.clientY - r.top - pan.y) / zoom };
  };

  const zoomAt = (next, px, py) => {
    const z = clampZoom(next);
    setPan({ x: px - (px - pan.x) * (z / zoom), y: py - (py - pan.y) * (z / zoom) });
    setZoom(z);
  };
  const zoomBy = (factor) => {
    const r = stage.current.getBoundingClientRect();
    zoomAt(zoom * factor, r.width / 2, r.height / 2);
  };

  const frame = (list, maxZoom = 1.2, inset = { left: 110, right: 110, top: 100, bottom: 100 }) => {
    const r = stage.current?.getBoundingClientRect();
    const boxes = list.map((el) => getBounds(el, byId)).filter(Boolean);
    if (!r || !boxes.length) { setPan({ x: 0, y: 0 }); setZoom(1); return; }
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    const w = Math.max(...boxes.map((b) => b.x + b.w)) - x;
    const h = Math.max(...boxes.map((b) => b.y + b.h)) - y;
    const roomX = r.width - inset.left - inset.right;
    const roomY = r.height - inset.top - inset.bottom;
    const z = clampZoom(Math.min(maxZoom, roomX / Math.max(w, 1), roomY / Math.max(h, 1)));
    setZoom(z);
    setPan({ x: inset.left + roomX / 2 - (x + w / 2) * z, y: inset.top + roomY / 2 - (y + h / 2) * z });
  };

  const goTo = (id) => {
    const el = byId.get(id);
    if (!el) return;
    setTool('select');
    setSelectedId(id);
    const b = getBounds(el, byId);
    const r = stage.current.getBoundingClientRect();
    setPan({ x: r.width / 2 - (b.x + b.w / 2) * zoom, y: r.height / 2 - (b.y + b.h / 2) * zoom });
  };

  // The header asked for a particular shape to be shown.
  useEffect(() => {
    if (!focusId || !byId.has(focusId)) return;
    goTo(focusId);
    useBoardHealth.setState({ focusId: null });
  });

  // Mario drew something: show it, and let Undo here take it back.
  useEffect(() => {
    if (!drawn || useBoardHealth.getState().drawn !== drawn) return;
    useBoardHealth.setState({ drawn: null });
    setHistory((h) => ({ undo: [...h.undo, ...drawn.undo].slice(-MAX_UNDO), redo: [] }));
    setTool('select');
    setSelectedId(null);
    // Clear of the tools on the left and the bar along the bottom.
    frame(elements.filter((el) => el.diagram === drawn.diagram), 1, { left: 78, right: 24, top: 24, bottom: 76 });
  });

  /* ── Pointer ── */

  const onPointerDown = (e, el) => {
    if (editingId) finishEditing();
    if (e.target.closest?.('.wb-edit')) return;
    const p = toCanvas(e);
    const startPan = () => {
      action.current = { kind: 'pan', x: e.clientX - pan.x, y: e.clientY - pan.y, clicked: e.button === 0 && !el };
      setPanning(true);
    };

    if (e.button !== 0 || e.shiftKey) {
      if (e.button === 2 && el) { setTool('select'); setSelectedId(el.id); return; }
      startPan();
      return;
    }
    if (tool === 'select') {
      if (!el) { startPan(); return; }
      setSelectedId(el.id);
      const fixed = el.type === 'arrow' && (el.from || el.to);
      if (canEdit && !fixed) action.current = { kind: 'move', id: el.id, from: p };
      return;
    }
    if (!canEdit) return;
    if (tool === 'eraser') {
      if (el) remove(el.id);
      action.current = { kind: 'erase' };
      return;
    }

    const base = { color, ...authored(currentUser) };
    const begin = (element, extra) => { action.current = { kind: 'draw', from: p, ...extra }; setDrawing(element); setSelectedId(null); };
    if (tool === 'pen') begin({ id: newId('pen'), type: 'pen', points: [p], thickness: 3, ...base });
    if (tool === 'rect') begin({ id: newId('rect'), type: 'rect', x: p.x, y: p.y, width: 0, height: 0, fill: false, ...base });
    if (tool === 'ellipse') begin({ id: newId('ellipse'), type: 'ellipse', cx: p.x, cy: p.y, rx: 0, ry: 0, fill: false, ...base });
    if (tool === 'arrow' || tool === 'rule') {
      const at = anchorAt(elements, p);
      if (tool === 'rule' && !at) { say('Start on a shape that is linked to code, then drag to the one it must not import.'); return; }
      begin({ id: newId('arrow'), type: 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y, ...base, ...(at && { from: at.id }), ...(tool === 'rule' && { rule: 'forbid' }) });
    }
    if (tool === 'text' || tool === 'sticky') {
      e.preventDefault(); // keep focus for the editor about to open
      const note = STICKIES.find((s) => s.id === stickyId);
      const element = tool === 'text'
        ? { id: newId('text'), type: 'text', x: p.x, y: p.y, text: '', ...base }
        : { id: newId('sticky'), type: 'sticky', x: p.x - 80, y: p.y - 70, width: 160, height: 140, text: '', bgColor: note.bg, textColor: note.text, ...authored(currentUser) };
      run([{ type: 'add', element }]);
      setTool('select');
      edit(element.id);
    }
  };

  const onMove = (e) => {
    const a = action.current;
    if (!a) return;
    if (a.kind === 'pan') {
      a.moved = true;
      setPan({ x: e.clientX - a.x, y: e.clientY - a.y });
      return;
    }
    const p = toCanvas(e);
    if (a.kind === 'move' || a.kind === 'resize') {
      const el = elements.find((x) => x.id === a.id);
      if (!el) { action.current = null; setPreview(null); return; } // deleted by someone else
      if (a.kind === 'move' && !a.moved && Math.hypot(p.x - a.from.x, p.y - a.from.y) * zoom < 3) return;
      a.moved = true;
      setPreview({ id: el.id, changes: a.kind === 'move' ? moveBy(el, p.x - a.from.x, p.y - a.from.y) : resizeTo(el, a.corner, p) });
      return;
    }
    if (a.kind === 'draw') {
      setDrawing((d) => {
        if (!d) return d;
        if (d.type === 'pen') return { ...d, points: [...d.points, p] };
        if (d.type === 'rect') return { ...d, x: Math.min(a.from.x, p.x), y: Math.min(a.from.y, p.y), width: Math.abs(p.x - a.from.x), height: Math.abs(p.y - a.from.y) };
        if (d.type === 'ellipse') return { ...d, cx: (a.from.x + p.x) / 2, cy: (a.from.y + p.y) / 2, rx: Math.abs(p.x - a.from.x) / 2, ry: Math.abs(p.y - a.from.y) / 2 };
        const at = anchorAt(elements, p);
        return { ...d, x2: p.x, y2: p.y, to: at && at.id !== d.from ? at.id : undefined };
      });
    }
  };

  const onUp = () => {
    const a = action.current;
    action.current = null;
    if (!a) return;
    setPanning(false);
    if (a.kind === 'pan' && a.clicked && !a.moved) setSelectedId(null);
    if (preview && a.moved) {
      const el = elements.find((x) => x.id === preview.id);
      if (el) change(el, preview.changes);
    }
    setPreview(null);
    if (a.kind !== 'draw' || !drawing) return;
    setDrawing(null);
    const b = getBounds(drawing);
    if (drawing.rule && !drawing.to) { say('Finish the rule on the shape it must not import.'); return; }
    if (drawing.type === 'pen' ? drawing.points.length < 2 : Math.max(b.w, b.h) < 6) return;
    const element = { ...drawing };
    if (element.type === 'pen') element.points = tidyStroke(element.points, 0.8 / zoom);
    if (!element.to) delete element.to;
    run([{ type: 'add', element }]);
    if (element.type === 'pen') return;
    setTool('select');
    if (element.type === 'arrow') setSelectedId(element.id); else edit(element.id);
  };

  const onHoverMove = (e) => {
    const now = Date.now();
    if (!sessionId || !currentUser || now - lastCursor.current < CURSOR_INTERVAL) return;
    lastCursor.current = now;
    const p = toCanvas(e);
    sendCursorPosition(sessionId, currentUser.id, {
      x: p.x, y: p.y, onWhiteboard: true, username: currentUser.username, color: currentUser.color || '#6366f1',
    });
  };

  const onWheel = (e) => {
    e.preventDefault();
    const r = svg.current.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? zoom * 1.1 : zoom / 1.1, e.clientX - r.left, e.clientY - r.top);
  };

  const onKey = (e) => {
    const t = e.target;
    if (t.closest?.('input, textarea, select, [contenteditable="true"], .monaco-editor, .xterm')) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) step('redo', 'undo'); else step('undo', 'redo'); return; }
    if (mod && key === 's') { e.preventDefault(); openSave(); return; }
    if (mod && key === 'y') { e.preventDefault(); step('redo', 'undo'); return; }
    if (mod && key === 'd' && selected && canEdit && selected.type !== 'arrow') { e.preventDefault(); duplicate(selected); return; }
    if (mod || e.altKey) return;
    if (key === 'escape') { setTool('select'); setSelectedId(null); setPicker(null); return; }
    if ((key === 'delete' || key === 'backspace') && selected && canEdit) { e.preventDefault(); remove(selected.id); return; }
    const hit = TOOLS.find((x) => x?.key.toLowerCase() === key);
    if (hit) { e.preventDefault(); chooseTool(hit.id); }
  };

  const chooseTool = (id) => {
    if (editingId) finishEditing();
    if (id !== 'select' && !canEdit) return;
    if (id === 'code') { setPicker((p) => (p && !p.id ? null : {})); setTool('select'); return; }
    setTool(id);
  };

  /* Gestures are followed on the window, so leaving the board mid-drag does not
   * strand one half finished. The handlers change every render; the listeners
   * should not. */
  const handlers = useRef({});
  handlers.current = { onMove, onUp, onWheel, onKey };
  useEffect(() => {
    const move = (e) => handlers.current.onMove(e);
    const up = () => handlers.current.onUp();
    const key = (e) => handlers.current.onKey(e);
    const wheel = (e) => handlers.current.onWheel(e);
    const node = svg.current;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('keydown', key);
    node.addEventListener('wheel', wheel, { passive: false });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('keydown', key);
      node.removeEventListener('wheel', wheel);
    };
  }, []);

  /* ── Teammates ── */

  useEffect(() => {
    const timers = new Set();
    window.onWhiteboardSocketMessage = ({ type, element, userId }) => {
      if (!element || (type !== 'add' && type !== 'update')) return;
      const user = useEditorStore.getState().connectedUsers.find((u) => u.id === userId);
      const at = Date.now();
      setAuthors((a) => ({ ...a, [element.id]: { name: user?.username || 'Someone', color: user?.color || '#6366f1', at } }));
      const timer = setTimeout(() => {
        timers.delete(timer);
        setAuthors((a) => {
          if (a[element.id]?.at !== at) return a;
          const { [element.id]: _, ...rest } = a;
          return rest;
        });
      }, 4000);
      timers.add(timer);
    };
    window.onWhiteboardCursorMessage = (event) => {
      const s = useEditorStore.getState();
      if (event.userId !== s.currentUser?.id && event.onWhiteboard) s.updateWhiteboardCursor(event.userId, event);
    };
    return () => {
      timers.forEach(clearTimeout);
      window.onWhiteboardSocketMessage = null;
      window.onWhiteboardCursorMessage = null;
    };
  }, []);

  // Text left open when switching to the editor is kept, not lost.
  const finishRef = useRef(finishEditing);
  finishRef.current = finishEditing;
  useEffect(() => () => { if (draft.current) finishRef.current(); }, []);

  const peopleIn = (el) => {
    const link = el.codeLink;
    if (!link?.filePath) return [];
    const path = links[el.id]?.path || link.filePath;
    return Object.entries(filePresence || {})
      .filter(([id, p]) => id !== currentUser?.id && p.path && (link.linkType === 'folder' ? p.path.startsWith(`${path}/`) : p.path === path))
      .map(([id, p]) => ({ id, ...p }));
  };

  const toggleTheme = () => {
    const next = theme === 'night' ? 'paper' : 'night';
    setTheme(next);
    try { localStorage.setItem('causify-board-theme', next); } catch { /* private mode */ }
  };

  const grid = 24 * zoom * (zoom < 0.5 ? 4 : 1);
  const selectedBounds = selected && getBounds(selected, byId);
  const showSwatches = ['pen', 'rect', 'ellipse', 'arrow', 'text'].includes(tool);
  const isEmpty = elements.length === 0 && !drawing && tool === 'select';

  return (
    <div
      ref={stage} className={`wb wb-${theme}`}
      onDragOver={(e) => { if (canEdit && e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault(); }}
      onDrop={(e) => {
        const data = e.dataTransfer.getData(DRAG_TYPE);
        if (!data || !canEdit) return;
        e.preventDefault();
        pickCode(JSON.parse(data), toCanvas(e));
      }}
    >
      <svg
        ref={svg} className={`wb-canvas ${panning ? 'is-panning' : ''} t-${tool}`}
        onPointerDown={(e) => onPointerDown(e, null)}
        onPointerMove={onHoverMove}
        onContextMenu={(e) => e.preventDefault()}
      >
        <defs>
          <pattern id="wb-dots" width={grid} height={grid} patternUnits="userSpaceOnUse" x={pan.x} y={pan.y}>
            <circle cx="1" cy="1" r="1" className="wb-dot" />
          </pattern>
          <pattern id="wb-marks" width={grid * 8} height={grid * 8} patternUnits="userSpaceOnUse" x={pan.x} y={pan.y}>
            <path d="M 1 0 V 8 M 0 1 H 8" className="wb-mark" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#wb-dots)" />
        <rect width="100%" height="100%" fill="url(#wb-marks)" />

        <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
          {layered.map((el) => (
            <g
              key={el.id} data-id={el.id}
              className={`wb-el ${selectedId === el.id ? 'is-selected' : ''}`}
              onPointerDown={(e) => { e.stopPropagation(); onPointerDown(e, el); }}
              onPointerEnter={() => { setHoveredId(el.id); if (action.current?.kind === 'erase') remove(el.id); }}
              onPointerLeave={() => setHoveredId((h) => (h === el.id ? null : h))}
              onDoubleClick={() => {
                if (tool !== 'select') return;
                if (el.type === 'code') openCode(el);
                else if (canEdit && ['text', 'sticky', 'rect', 'ellipse'].includes(el.type)) edit(el.id);
              }}
            >
              <ShapeView
                el={el} byId={byId} editing={editingId === el.id} people={peopleIn(el)} onOpen={openCode}
                labelOnTop={(el.type === 'rect' || el.type === 'ellipse') && shown.some((o) => {
                  if (o.id === el.id || o.type === 'arrow') return false;
                  const a = getBounds(el), b = getBounds(o);
                  return b && b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;
                })}
                onDraft={(value) => { draft.current = { id: el.id, value }; }}
                onDone={finishEditing}
              />
            </g>
          ))}

          {drawing && <ShapeView el={drawing} byId={byId} draft />}
          {drawing?.type === 'arrow' && [drawing.from, drawing.to].filter(Boolean).map((id) => {
            const b = byId.has(id) && getBounds(byId.get(id));
            return b && <rect key={id} className="wb-target" x={b.x - 5} y={b.y - 5} width={b.w + 10} height={b.h + 10} rx="9" />;
          })}

          {selectedBounds && !editingId && (
            <g className="wb-selection" style={{ '--z': 1 / zoom }}>
              {selected.type !== 'arrow' && <rect x={selectedBounds.x - 5} y={selectedBounds.y - 5} width={selectedBounds.w + 10} height={selectedBounds.h + 10} rx="8" />}
              {canEdit && isResizable(selected) && ['nw', 'ne', 'sw', 'se'].map((corner) => (
                <circle
                  key={corner} r={6 / zoom} className={corner}
                  cx={selectedBounds.x + (corner.includes('e') ? selectedBounds.w + 5 : -5)}
                  cy={selectedBounds.y + (corner.includes('s') ? selectedBounds.h + 5 : -5)}
                  onPointerDown={(e) => { e.stopPropagation(); action.current = { kind: 'resize', id: selected.id, corner }; }}
                />
              ))}
            </g>
          )}

          {shown.map((el) => {
            const author = authors[el.id];
            const who = author || (hoveredId === el.id && !action.current && selectedId !== el.id && sessionId
              && (el.updatedBy || el.createdBy) && { name: el.updatedBy || el.createdBy, color: el.updatedColor || el.createdColor });
            const b = who && getBounds(el, byId);
            if (!b) return null;
            return (
              <g key={`who-${el.id}`} className="wb-who" style={{ '--c': who.color }}>
                {author && <rect x={b.x - 5} y={b.y - 5} width={b.w + 10} height={b.h + 10} rx="8" />}
                <foreignObject x={b.x - 5} y={b.y - 31} width="200" height="22"><span>{who.name}</span></foreignObject>
              </g>
            );
          })}

          {Object.values(cursors || {}).filter((c) => Date.now() - c.timestamp < 10000).map((c) => (
            <g key={c.userId} className="wb-cursor" transform={`translate(${c.x} ${c.y}) scale(${1 / zoom})`} style={{ '--c': c.color || '#6366f1' }}>
              <path d="M0 0 L13 5 L7.5 7.5 L5 13 Z" />
              <foreignObject x="12" y="11" width="180" height="24"><span>{c.username}</span></foreignObject>
            </g>
          ))}
        </g>
      </svg>

      <nav className="wb-rail" aria-label="Whiteboard tools">
        {TOOLS.map((t, i) => (t ? (
          <button
            key={t.id} className={t.id === 'rule' ? 'is-rule' : ''} disabled={!canEdit && t.id !== 'select'}
            aria-pressed={picker && !picker.id ? t.id === 'code' : tool === t.id}
            aria-label={t.label} data-tip={`${t.label}  ${t.key}`} onClick={() => chooseTool(t.id)}
          >
            <Icon d={t.icon} />
          </button>
        ) : <hr key={i} />))}
      </nav>

      {canEdit && (showSwatches || tool === 'sticky') && (
        <div className="wb-options wb-swatches" role="group" aria-label="Colour">
          {tool === 'sticky'
            ? STICKIES.map((c) => <button key={c.id} title={c.label} aria-label={c.label} aria-pressed={stickyId === c.id} style={{ '--c': c.bg }} onClick={() => setStickyId(c.id)} />)
            : INKS.map((c) => <button key={c.value} title={c.label} aria-label={c.label} aria-pressed={color === c.value} style={{ '--c': c.paint }} onClick={() => setColor(c.value)} />)}
        </div>
      )}

      {picker && (
        <CodePicker key={picker.id || 'new'} linking={Boolean(picker.id)} onPick={pickCode} onClose={() => setPicker(null)} />
      )}

      {/* Out of the way while cards are being added: together the two panels
          cover most of the board you are trying to drop onto. */}
      {selected && !editingId && !drawing && !preview && !(picker && !picker.id) && (
        <Inspector
          el={selected} canEdit={canEdit} onChange={change} onDelete={remove} onDuplicate={duplicate}
          onClose={() => setSelectedId(null)} onOpen={openCode} onSignOff={signOffLink}
          onLink={(id) => setPicker({ id })} onUnlink={(el) => change(el, { codeLink: null })}
          onFollow={(el, path) => change(el, { codeLink: { ...el.codeLink, filePath: path } })}
        />
      )}

      {isEmpty && !picker && (
        <EmptyBoard canEdit={canEdit} onCode={() => setPicker({})} onBox={() => setTool('rect')} onNote={() => setTool('sticky')} />
      )}

      {saveOpen && (
        <SaveMenu
          canNarrow={Boolean(selected) && diagramOf(selectedId, elements).length < elements.length}
          onSave={save} onClose={closeSave}
        />
      )}

      {hint && <div className="wb-hint" role="status">{hint}</div>}

      <div className="wb-view">
        <button onClick={() => step('undo', 'redo')} disabled={!canEdit || !history.undo.length} title="Undo your last change (Ctrl+Z)" aria-label="Undo"><Icon d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" /></button>
        <button onClick={() => step('redo', 'undo')} disabled={!canEdit || !history.redo.length} title="Redo (Ctrl+Y)" aria-label="Redo"><Icon d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3" /></button>
        <i />
        <button onClick={() => zoomBy(1 / 1.2)} title="Zoom out" aria-label="Zoom out">−</button>
        <button className="pct" onClick={() => zoomBy(1 / zoom)} title="Back to 100%">{Math.round(zoom * 100)}%</button>
        <button onClick={() => zoomBy(1.2)} title="Zoom in" aria-label="Zoom in">+</button>
        <button onClick={() => frame(shown)} title="Fit everything" aria-label="Fit everything"><Icon d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></button>
        <i />
        <button onClick={toggleTheme} title={theme === 'night' ? 'Light sheet' : 'Dark sheet'} aria-label={theme === 'night' ? 'Light sheet' : 'Dark sheet'}><Icon d="M12 3a9 9 0 1 0 0 18V3z" /></button>
        <button data-save onClick={openSave} disabled={!elements.length} aria-expanded={saveOpen} title="Save to this computer (Ctrl+S)" aria-label="Save to this computer"><Icon d="M12 4v11M7 10.5l5 5 5-5M4 20h16" /></button>
        <button onClick={clearBoard} disabled={!canEdit || !elements.length} title="Clear the board" aria-label="Clear the board"><Icon d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></button>
      </div>
    </div>
  );
};

export default Whiteboard;
