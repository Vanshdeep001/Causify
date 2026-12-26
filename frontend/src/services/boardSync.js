/* -------------------------------------------------------
 * boardSync.js — getting whiteboard changes to and from the session
 *
 * Runs whether or not the board is on screen. The socket handler used to live
 * inside the Whiteboard component, so anything a teammate drew while you were
 * in the editor was dropped until the board was next opened — harmless for a
 * sketch, not for links whose status is shown in the editor's header.
 *
 * Outside a session none of this applies: a folder's board is written to the
 * app's data directory by the store.
 * ------------------------------------------------------- */

import useEditorStore from '../store/useEditorStore';
import { getWhiteboard } from './api';
import { sendWhiteboardUpdate } from './socket';
import { applyOp, compactOps, invertOps } from '../utils/board/ops';

/* Changes made while the connection was down, waiting to be sent. */
let outbox = { sessionId: null, ops: [] };
/* Ops that arrive while the board is being fetched. The fetched copy may
 * predate them, so they are played again on top of it. */
let duringFetch = null;
let fetchId = 0;

const board = () => {
  const els = useEditorStore.getState().whiteboardElements;
  return Array.isArray(els) ? els : [];
};

/** Apply ops here and pass them on. Returns the ops that would undo them. */
export function commitOps(ops) {
  const { sessionId, currentUser, setWhiteboardElements } = useEditorStore.getState();
  if (ops.length === 0) return [];
  const before = board();
  const inverse = invertOps(before, ops);
  setWhiteboardElements(ops.reduce(applyOp, before));

  if (sessionId && currentUser) {
    if (outbox.sessionId !== sessionId) outbox = { sessionId, ops: [] };
    ops.forEach((op) => {
      const message = { ...op, userId: currentUser.id };
      if (duringFetch) duringFetch.push(message);
      // Anything already queued has to go first, or an edit could overtake the
      // creation of the shape it edits.
      if (!outbox.ops.length && sendWhiteboardUpdate(sessionId, message)) return;
      if (op.type === 'clear') {
        // Only what was visible here: a teammate may be drawing meanwhile.
        const known = new Set([...before, ...outbox.ops.map((o) => o.element)].map((el) => el?.id).filter(Boolean));
        known.forEach((elementId) => outbox.ops.push({ type: 'delete', elementId, userId: message.userId }));
      } else outbox.ops.push(message);
    });
  }
  return inverse;
}

/** A change from someone else. */
export function receiveBoardOp(op) {
  const { currentUser, setWhiteboardElements } = useEditorStore.getState();
  if (op.userId === currentUser?.id) return; // our own, echoed back
  if (duringFetch) duringFetch.push(op);
  setWhiteboardElements(applyOp(board(), op));
  // Lets the board, if it is open, show who just changed what.
  if (window.onWhiteboardSocketMessage) window.onWhiteboardSocketMessage(op);
}

const seededKey = (sessionId) => `causify-board-seeded:${sessionId}`;

/**
 * Bring the board up to date with the session. Called on every connect,
 * including automatic reconnects.
 */
export async function syncBoard(sessionId) {
  const mine = ++fetchId;
  duringFetch = [];

  const queued = outbox.sessionId === sessionId ? compactOps(outbox.ops) : [];
  outbox = { sessionId, ops: queued.filter((op) => !sendWhiteboardUpdate(sessionId, op)) };

  let fetched;
  try {
    fetched = await getWhiteboard(sessionId);
  } catch (err) {
    console.warn('[Whiteboard] Could not load the board:', err.message);
    if (mine === fetchId) duringFetch = null;
    return;
  }
  // Superseded by a newer connect, or the session was left while waiting.
  if (mine !== fetchId) return;
  const store = useEditorStore.getState();
  const missed = duringFetch;
  duringFetch = null;
  if (store.sessionId !== sessionId) return;

  const remote = Array.isArray(fetched) ? fetched : [];
  const local = board();

  /* A session starts with an empty board, and the owner may have been drawing
   * on this project before sharing it. Their board becomes the session's — it
   * used to be replaced by the empty one, which also overwrote the copy saved
   * for the folder. Once per session only: after that an empty board means
   * somebody cleared it. */
  let seeded = false;
  try { seeded = Boolean(localStorage.getItem(seededKey(sessionId))); } catch { /* private mode */ }
  if (store.userRole === 'owner' && !seeded) {
    try { localStorage.setItem(seededKey(sessionId), '1'); } catch { /* private mode */ }
    if (remote.length === 0 && local.length > 0) {
      useEditorStore.setState({ boardSyncedFor: sessionId });
      local.forEach((element) => {
        const op = { type: 'add', element, userId: store.currentUser?.id };
        if (!sendWhiteboardUpdate(sessionId, op)) outbox.ops.push(op);
      });
      return;
    }
  }

  useEditorStore.setState({ boardSyncedFor: sessionId });
  store.setWhiteboardElements([...queued, ...missed].reduce(applyOp, remote));
}
