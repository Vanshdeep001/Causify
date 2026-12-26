/* -------------------------------------------------------
 * useBoardHealth.js — is the drawing still true?
 *
 * Holds the verdicts BoardWatcher works out. Kept apart from the editor store
 * because everything in here is derived: it must never be persisted, and it
 * must never be sent to anyone.
 * ------------------------------------------------------- */

import { create } from 'zustand';

const useBoardHealth = create(() => ({
  links: {},   // { [elementId]: result of checkLink }
  rules: {},   // { [arrowId]: result of checkRule }
  ctx: { paths: [], read: () => undefined },
  focusId: null, // element the board should bring into view when it next can
  drawn: null,   // { diagram, undo: ops[][] } drawn from outside the board, for it to show and undo
}));

export const isLinkFlagged = (r) => r?.state === 'changed' || r?.state === 'missing';

export default useBoardHealth;
