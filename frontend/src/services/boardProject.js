/* -------------------------------------------------------
 * boardProject.js — reading the project on behalf of the whiteboard
 *
 * A folder opened from disk is seeded paths-only, with contents filled in as
 * files are opened. The board has to compare files nobody has opened yet, so
 * those are read here and kept out of the store — putting them in it would
 * defeat the lazy loading everything else relies on. In-memory content always
 * wins, so unsaved edits count.
 * ------------------------------------------------------- */

import useEditorStore from '../store/useEditorStore';
import { signOff } from '../utils/board/links';

let disk = { root: null, contents: {} };
let reading = null;

export function projectCtx() {
  const { files, workspaceRoot } = useEditorStore.getState();
  const contents = disk.root === workspaceRoot ? disk.contents : {};
  return {
    paths: Object.keys(files || {}),
    read: (path) => files?.[path] ?? (workspaceRoot ? contents[path] : undefined) ?? undefined,
  };
}

/** Read whatever is missing. Cheap to call: does nothing once all is loaded. */
export async function loadProject({ refresh = false } = {}) {
  const { files, workspaceRoot } = useEditorStore.getState();
  const api = typeof window !== 'undefined' ? window.electronAPI?.workspace : null;
  if (!workspaceRoot || !api?.readAll) return false;
  const ctx = projectCtx();
  if (!refresh && Object.keys(files || {}).every((p) => ctx.read(p) !== undefined || disk.tried?.has(p))) return false;
  if (reading) return reading;
  reading = api.readAll(workspaceRoot)
    .then((contents) => {
      // Remember what came back empty-handed, so an unreadable file is not retried forever.
      disk = { root: workspaceRoot, contents: contents || {}, tried: new Set(Object.keys(files || {})) };
      return true;
    })
    .catch((err) => {
      console.warn('[Whiteboard] Could not read the project:', err.message);
      disk = { ...disk, tried: new Set(Object.keys(files || {})) };
      return false;
    })
    .finally(() => { reading = null; });
  return reading;
}

/** A link plus the fingerprint of the code it points at, or null if unreadable. */
export async function signedLink(link) {
  await loadProject();
  const by = useEditorStore.getState().currentUser?.username || 'You';
  return signOff(link, projectCtx(), by);
}
