/* -------------------------------------------------------
 * ops.js — whiteboard operations, as pure functions
 *
 * Every change to the board is one of these:
 *
 *   add     { element }
 *   update  { element, patch: ['x', 'y'] }
 *   delete  { elementId }
 *   clear   { }
 *
 * `patch` names the fields that actually changed. Without it an update replaces
 * the whole element, so one person dragging a shape while another links it to a
 * file would silently erase the link. A named field missing from `element`
 * means "remove it". The full element still travels, so a client or host
 * running an older version keeps working — it just merges more coarsely.
 * ------------------------------------------------------- */

/** Merge only the named fields of `incoming` into `current`. */
export function mergePatch(current, incoming, patch) {
  if (!Array.isArray(patch)) return incoming;
  const next = { ...current };
  patch.forEach((key) => {
    if (key === 'id') return;
    if (incoming[key] === undefined || incoming[key] === null) delete next[key];
    else next[key] = incoming[key];
  });
  return next;
}

export function applyOp(elements, op) {
  switch (op?.type) {
    case 'add':
    case 'update': {
      const element = op.element;
      if (!element?.id) return elements;
      const exists = elements.some((el) => el.id === element.id);
      if (exists) {
        return elements.map((el) => (el.id === element.id ? mergePatch(el, element, op.patch) : el));
      }
      // A partial change to something already deleted must not bring it back.
      if (Array.isArray(op.patch)) return elements;
      return [...elements, element];
    }
    case 'delete':
      return elements.filter((el) => el.id !== op.elementId);
    case 'clear':
      return [];
    default:
      return elements;
  }
}

/**
 * Reduce queued ops to at most one per element.
 *
 * The server handles messages on several threads, so a burst sent on reconnect
 * may be applied out of order: an edit could reach it before the shape it edits
 * exists, and be dropped. With one op per element there is no order to get
 * wrong. Expects no 'clear' — queue those as deletes.
 */
export function compactOps(ops) {
  const byId = new Map();
  ops.forEach((op) => {
    const id = op.elementId || op.element?.id;
    const prev = byId.get(id);
    if (op.type !== 'update' || !prev || !Array.isArray(op.patch)) byId.set(id, op);
    else if (prev.type === 'delete') return;
    else {
      byId.set(id, {
        ...prev,
        element: mergePatch(prev.element, op.element, op.patch),
        ...(Array.isArray(prev.patch) && { patch: [...new Set([...prev.patch, ...op.patch])] }),
      });
    }
  });
  return [...byId.values()];
}

/** Build an update op from a { field: value } object; null removes a field. */
export function patchOp(element, changes) {
  const next = { ...element };
  Object.entries(changes).forEach(([key, value]) => {
    if (value === undefined || value === null) delete next[key];
    else next[key] = value;
  });
  return { type: 'update', element: next, patch: Object.keys(changes) };
}

/**
 * The ops that would undo `ops`, given the board they are about to act on.
 *
 * Inverses touch only what this user changed, so undoing your own move never
 * rolls back what somebody else did to the same shape in the meantime.
 */
export function invertOps(elements, ops) {
  let board = elements;
  const inverse = [];
  ops.forEach((op) => {
    const id = op.elementId || op.element?.id;
    const before = board.find((el) => el.id === id);
    if (op.type === 'clear') board.forEach((el) => inverse.push({ type: 'add', element: el }));
    else if (op.type === 'delete' && before) inverse.push({ type: 'add', element: before });
    else if (op.type === 'add' && !before) inverse.push({ type: 'delete', elementId: id });
    else if (before) {
      inverse.push({ type: 'update', element: before, patch: op.patch || Object.keys({ ...before, ...op.element }) });
    }
    board = applyOp(board, op);
  });
  return inverse.reverse();
}
