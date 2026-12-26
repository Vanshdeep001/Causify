/* -------------------------------------------------------
 * projectShare.js — getting a whole project to everyone in a session
 *
 * A folder opened from disk is listed, not read, and files used to reach the
 * session only as the owner opened them: each one was seeded into the shared
 * document on first view. Participants therefore watched the project appear a
 * file at a time. Here the folder is read once and handed over complete.
 *
 * Only the owner's folder is shared. A participant opening a folder of their
 * own is a private act, and an upload replaces the session's project.
 * ------------------------------------------------------- */

import useEditorStore from '../store/useEditorStore';
import { getSessionFiles, uploadProject } from './api';
import { isSocketConnected, sendProjectSync } from './socket';
import { adoptProjectText, liveText } from './collabDoc';

/* The share that has not reached everyone yet. Retried until it does; a newer
 * folder simply takes its place. */
let pending = null;
let retryTimer = null;
const RETRY_MS = 5000;

const isCurrent = (job) => {
  const s = useEditorStore.getState();
  return pending === job && s.sessionId === job.sessionId && s.workspaceRoot === job.root;
};

async function run(job) {
  const contents = await window.electronAPI.workspace.readAll(job.root);
  if (!isCurrent(job)) return;
  const { currentUser, fillWorkspaceContents } = useEditorStore.getState();

  /* Said before anything else changes: whoever keeps the previous project in a
   * folder has to let go of it before text from this one starts arriving. */
  if (job.replace) sendProjectSync(job.sessionId, currentUser?.id, { replace: true, starting: true });

  const files = adoptProjectText(contents, { keepLive: job.keepLive });
  fillWorkspaceContents(job.root, files);
  const list = Object.entries(files).map(([path, content]) => ({ path, content }));
  // An empty read is as likely a failed walk as an empty folder, and an upload
  // clears what the session already holds.
  if (list.length > 0) await uploadProject(job.sessionId, list);
  if (!isCurrent(job)) return;

  // Nobody would hear it: leave the job pending and let the reconnect finish it.
  if (!isSocketConnected()) return;
  sendProjectSync(job.sessionId, currentUser?.id, { replace: job.replace });
  pending = null;
}

function attempt(job) {
  clearTimeout(retryTimer);
  // One at a time: a reconnect can land while an upload is still going.
  if (job.running) return;
  job.running = true;
  run(job)
    .then(() => { if (job.failed && pending !== job) job.onStatus?.(null); })
    .catch((err) => {
      if (!isCurrent(job)) return;
      console.warn('[Causify] Could not share the folder yet:', err.message);
      job.failed = true;
      job.onStatus?.(err);
    })
    .finally(() => {
      job.running = false;
      if (isCurrent(job)) retryTimer = setTimeout(() => attempt(job), RETRY_MS);
    });
}

/**
 * Hand the open folder to everyone in the session. Does nothing unless this
 * user owns the session. A failed attempt is repeated until it succeeds.
 *
 * @param {string|null} previousRoot  the folder that was open before this one
 * @param {(err: Error|null) => void} [onStatus]  an error when an attempt
 *   fails, null once the project has gone out after all
 */
export function shareOpenFolder(previousRoot, onStatus) {
  const { sessionId, userRole, workspaceRoot: root } = useEditorStore.getState();
  if (!sessionId || userRole !== 'owner' || !root || !window.electronAPI?.workspace?.readAll) return;
  const job = {
    onStatus,
    sessionId,
    root,
    // The same folder again: what people have typed since is newer than the disk.
    keepLive: previousRoot === root,
    // A different one: the old project must not linger in anybody's tree.
    replace: Boolean(previousRoot) && previousRoot !== root,
  };
  pending = job;
  attempt(job);
}

/** Finish a share the connection interrupted. */
export function resumeShare(sessionId) {
  const job = pending;
  if (!job || !isCurrent(job) || job.sessionId !== sessionId) return;
  attempt(job);
}

/** The session's project changed: bring this copy in line with it. */
export async function receiveProject({ replace = false, starting = false } = {}) {
  const { sessionId, workspaceRoot } = useEditorStore.getState();
  if (!sessionId) return;
  if (replace && workspaceRoot) useEditorStore.getState().detachWorkspace();
  if (starting) return;

  const files = await getSessionFiles(sessionId);
  // The session may have been left while a large project was downloading.
  if (useEditorStore.getState().sessionId !== sessionId) return;
  // Anything already being edited together is newer than the stored copy.
  useEditorStore.getState().mergeRemoteFiles(
    (files || []).map((f) => ({ ...f, content: liveText(f.path) || f.content })),
    { replace },
  );
}
