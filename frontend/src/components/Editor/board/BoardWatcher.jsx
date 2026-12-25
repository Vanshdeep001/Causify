/* -------------------------------------------------------
 * BoardWatcher.jsx — keeps the board's verdicts current
 *
 * Renders nothing. Mounted with the editor page rather than the whiteboard, so
 * the header can say a drawing has gone stale while you are the one typing the
 * change that made it so.
 * ------------------------------------------------------- */

import { useEffect } from 'react';
import useEditorStore from '../../../store/useEditorStore';
import useBoardHealth from '../../../store/useBoardHealth';
import { projectCtx, loadProject } from '../../../services/boardProject';
import { commitOps } from '../../../services/boardSync';
import { patchOp } from '../../../utils/board/ops';
import { checkLink, clearLinkCache } from '../../../utils/board/links';
import { checkRule } from '../../../utils/board/rules';

const SETTLE_MS = 350;

function evaluate() {
  const state = useEditorStore.getState();
  const elements = Array.isArray(state.whiteboardElements) ? state.whiteboardElements : [];
  const ctx = projectCtx();
  const links = {};
  const rules = {};
  const byId = new Map(elements.map((el) => [el.id, el]));

  // An empty tree means the project has not arrived yet, not that every file is gone.
  if (ctx.paths.length > 0) {
    elements.forEach((el) => { if (el.codeLink) links[el.id] = checkLink(el.codeLink, ctx); });
    elements.forEach((el) => {
      if (el.type === 'arrow' && el.rule === 'forbid') rules[el.id] = checkRule(el, byId, links, ctx);
    });
  }
  useBoardHealth.setState({ links, rules, ctx });

  /* A file that moved without changing is followed automatically. One client
   * does it — the owner — or every person in the session would write the same
   * correction at the same moment. */
  if (state.sessionId && state.userRole !== 'owner') return;
  const moves = elements
    .filter((el) => links[el.id]?.state === 'missing' && links[el.id].moved?.certain)
    .map((el) => patchOp(el, { codeLink: { ...el.codeLink, filePath: links[el.id].moved.path } }));
  if (moves.length) commitOps(moves);
}

const BoardWatcher = () => {
  useEffect(() => {
    let timer = null;
    const hasLinks = () => (useEditorStore.getState().whiteboardElements || []).some?.((el) => el.codeLink);
    const run = async ({ refresh = false } = {}) => {
      if (hasLinks()) await loadProject({ refresh });
      evaluate();
    };
    const schedule = () => { clearTimeout(timer); timer = setTimeout(run, SETTLE_MS); };

    schedule();
    const unsubscribe = useEditorStore.subscribe((s, prev) => {
      if (s.workspaceRoot !== prev.workspaceRoot || s.sessionId !== prev.sessionId) clearLinkCache();
      if (s.files !== prev.files || s.whiteboardElements !== prev.whiteboardElements
        || s.workspaceRoot !== prev.workspaceRoot) schedule();
    });
    // Coming back from another editor is when files on disk may have changed.
    const onFocus = () => { if (hasLinks()) run({ refresh: true }); };
    window.addEventListener('focus', onFocus);
    return () => { clearTimeout(timer); unsubscribe(); window.removeEventListener('focus', onFocus); };
  }, []);
  return null;
};

export default BoardWatcher;
