/* -------------------------------------------------------
 * changes.js — the changes Mario prepares, and carrying them out
 *
 * While he works nothing is written. Each change is added to a draft, and
 * project.js shows him the project as if it had already happened, so he can
 * build on a file he has just created. The user sees the whole set and applies
 * it in one go; Undo runs the same list backwards.
 *
 * A change is one of:
 *   { op: 'write',  path, before, after, raw }   before null: a new file
 *   { op: 'delete', path, folder, files }        files: { path: text, or null if not text }
 *   { op: 'move',   path, to, folder }
 *   { op: 'folder', path }
 * ------------------------------------------------------- */

import useEditorStore from '../../store/useEditorStore';
import { deleteFile, saveFile } from '../api';
import { replaceFileText } from '../collabDoc';
import { sendCodeChange, sendFileDelete } from '../socket';
import { allPaths, currentText, findPath, isBinary, isSecretFile } from './project';

const MAX_FILE = 400000;
const lf = (text) => String(text ?? '').replace(/\r\n?/g, '\n');
const within = (path, folder) => path === folder || path.startsWith(`${folder}/`);
const lineCount = (text) => (text ? text.replace(/\n$/, '').split('\n').length : 0);

/** `files` is the project as it will be: text, null for gone, { at } for a file that only moved. */
export const newDraft = () => ({ changes: [], files: new Map(), base: new Map() });

/* ── What may be touched ── */

function place(wanted) {
  const path = String(wanted || '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  const parts = path.split('/');
  if (!path || /^([a-z]:|\/)/i.test(path)) throw new Error(`"${wanted}" is not a path inside the project. Use one like src/App.jsx.`);
  if (parts.some((p) => !p || p === '.' || p === '..' || p.length > 120 || /[<>:"|?*\u0000-\u001f]|[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) {
    throw new Error(`"${wanted}" is not a valid path.`);
  }
  if (parts.some((p) => /^(\.git|node_modules)$/i.test(p))) throw new Error('Files inside .git and node_modules are left alone.');
  return path;
}

function guard(paths) {
  const store = useEditorStore.getState();
  if (!store.canCurrentUserEdit()) throw new Error('The user has view-only access to this session, so nothing can be changed.');
  if (store.isReplaying) throw new Error('The user is replaying history. Files can be changed once they leave it.');
  const locked = paths.find((p) => store.isPathLockedForMe(p));
  if (locked) throw new Error(`${locked} is locked by the session owner.`);
}

/** Remember a file as it is now, to notice if somebody changes it before the draft is applied. */
async function remember(draft, path) {
  if (draft.files.has(path) || draft.base.has(path)) return;
  draft.base.set(path, isBinary(path) ? undefined : await currentText(path));
}

const folderFiles = (folder) => allPaths().filter((p) => within(p, folder) && p !== folder);

/** The folder the model means, in the project's own spelling. */
function findFolder(wanted) {
  const inside = allPaths().find((p) => p.toLowerCase().startsWith(`${wanted.toLowerCase()}/`));
  return inside ? inside.slice(0, wanted.length) : null;
}

/* ── Preparing ── */

export async function draftWrite(draft, wanted, text, { append = false } = {}) {
  const asked = place(wanted);
  // Exact path only: a bare "index.js" means a new file at the root, not whichever one exists.
  const path = allPaths().find((p) => p.toLowerCase() === asked.toLowerCase()) || asked;
  guard([path]);
  if (isBinary(path)) throw new Error(`${path} is not a text file, so it cannot be written.`);
  if (findFolder(path)) throw new Error(`${path} is a folder.`);
  const parent = path.split('/').slice(0, -1).find((_, i, parts) => allPaths().includes(parts.slice(0, i + 1).join('/')));
  if (parent) throw new Error(`${path} cannot be created: part of that path is a file, not a folder.`);

  const exists = allPaths().includes(path);
  if (exists && isSecretFile(path)) throw new Error(`${path} may hold passwords or keys, so it is never read or changed. Tell the user what to put in it.`);
  const raw = exists ? await currentText(path) : null;
  const before = raw === null ? null : lf(raw);
  const after = append ? (before || '') + lf(text) : lf(text);
  if (after.length > MAX_FILE) throw new Error('That file would be too large.');
  // Keys are blanked out of what he reads. Writing the blank back would destroy them.
  if (after.split('[hidden]').length > (before || '').split('[hidden]').length) {
    throw new Error('The text contains "[hidden]", which stands for a key you are not shown. Use edit_file and leave that line alone.');
  }
  if (before === after) return { path, change: null, note: 'It already says exactly that, so nothing changed.' };

  if (exists) await remember(draft, path);
  else if (!draft.base.has(path)) draft.base.set(path, null);
  const last = draft.changes.map((c) => c.op !== 'folder' && (within(path, c.path) || within(path, c.to || c.path))).lastIndexOf(true);
  const merge = draft.changes[last]?.op === 'write' ? draft.changes[last] : null;
  const change = merge ? { ...merge, after } : { op: 'write', path, before, after, raw };
  if (merge) draft.changes[last] = change; else draft.changes.push(change);
  draft.files.set(path, after);
  return { path, change, lines: lineCount(after), created: change.before === null };
}

/** Find `find` in the text, forgiving the indentation small models get wrong. */
function locate(text, find) {
  const hits = [];
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + find.length)) hits.push([at, at + find.length]);
  if (hits.length) return hits;
  const lines = text.split('\n');
  const want = find.replace(/^\n+|\n+$/g, '').split('\n').map((l) => l.trim());
  if (!want.some(Boolean)) return [];
  const starts = [0];
  lines.forEach((l) => starts.push(starts[starts.length - 1] + l.length + 1));
  for (let i = 0; i + want.length <= lines.length; i += 1) {
    if (want.every((l, k) => lines[i + k].trim() === l)) hits.push([starts[i], starts[i + want.length] - 1]);
  }
  return hits;
}

export async function draftEdit(draft, wanted, find, replace) {
  const path = findPath(wanted);
  if (!path) throw new Error(`There is no file "${wanted}". Use write_file to create it.`);
  if (isSecretFile(path)) throw new Error(`${path} may hold passwords or keys, so it is never read or changed.`);
  const text = lf(await currentText(path));
  const old = lf(find);
  if (!old.trim()) throw new Error('Put the exact existing text in "find". To write a whole file, use write_file.');
  const hits = locate(text, old);
  if (hits.length === 0) throw new Error(`That text is not in ${path}. Read the file again and copy the lines exactly, without the line numbers.`);
  if (hits.length > 1) throw new Error(`That text appears ${hits.length} times in ${path}. Include more of the lines around it.`);
  const [from, to] = hits[0];
  return draftWrite(draft, path, text.slice(0, from) + lf(replace) + text.slice(to));
}

export async function draftDelete(draft, wanted) {
  const asked = place(wanted);
  const file = allPaths().find((p) => p.toLowerCase() === asked.toLowerCase());
  const path = file || findFolder(asked);
  if (!path) throw new Error(`There is no file or folder "${wanted}".`);
  const paths = file ? [file] : folderFiles(path);
  guard(paths);

  // Something he made a moment ago simply never happens.
  const made = file && draft.base.get(file) === null ? draft.changes.findIndex((c) => c.op === 'write' && c.path === file && c.before === null) : -1;
  if (made >= 0 && !draft.changes.slice(made + 1).some((c) => within(file, c.path) || within(file, c.to || c.path))) {
    draft.changes.splice(made, 1);
    draft.files.delete(file);
    draft.base.delete(file);
    return { path, count: 0 };
  }

  const files = {};
  for (const p of paths) {
    await remember(draft, p);
    files[p] = isBinary(p) ? null : await currentText(p);
  }
  paths.forEach((p) => draft.files.set(p, null));
  draft.changes.push({ op: 'delete', path, folder: !file, files });
  return { path, folder: !file, count: paths.length };
}

export async function draftMove(draft, wantedFrom, wantedTo) {
  const asked = place(wantedFrom);
  const file = allPaths().find((p) => p.toLowerCase() === asked.toLowerCase());
  const path = file || findFolder(asked);
  if (!path) throw new Error(`There is no file or folder "${wantedFrom}".`);
  const to = place(wantedTo);
  if (to.toLowerCase() === path.toLowerCase()) throw new Error('The new name is the same as the old one.');
  if (!file && within(to, path)) throw new Error('A folder cannot be moved into itself.');
  if (findFolder(to) || allPaths().some((p) => p.toLowerCase() === to.toLowerCase())) throw new Error(`${to} already exists.`);
  const paths = file ? [file] : folderFiles(path);
  guard(paths);
  for (const p of paths) await remember(draft, p);
  paths.forEach((p) => {
    const next = to + p.slice(path.length);
    const held = draft.files.get(p);
    if (!draft.files.has(next) && !draft.base.has(next)) draft.base.set(next, null);
    draft.files.set(next, held ?? { at: p });
    draft.files.set(p, null);
  });
  draft.changes.push({ op: 'move', path, to, folder: !file, count: paths.length });
  return { path, to, count: paths.length };
}

export async function draftFolder(draft, wanted) {
  const path = place(wanted);
  guard([]);
  if (findFolder(path) || allPaths().includes(path)) throw new Error(`${path} already exists.`);
  draft.files.set(`${path}/.keep`, '');
  draft.base.set(`${path}/.keep`, null);
  draft.changes.push({ op: 'folder', path });
  return { path };
}

/* ── Carrying out ── */

const disk = () => {
  const { workspaceRoot, absolutePathFor } = useEditorStore.getState();
  const api = window.electronAPI?.workspace;
  return workspaceRoot && api ? { api, at: absolutePathFor } : null;
};

/* The copy on disk, or on the session's server, decides whether a change
 * worked. Telling teammates' open windows follows from it. */

async function putFile(path, text, { fresh }) {
  const store = useEditorStore.getState();
  const { sessionId, currentUser, activePath } = store;
  const local = disk();
  if (local) {
    // Refuses if the file is there after all, for instance one too big to be listed.
    if (fresh) await local.api.create(local.at(path), false);
    await local.api.write(local.at(path), text);
    if (sessionId) await saveFile(sessionId, path, text).catch(() => {});
  } else if (sessionId) await saveFile(sessionId, path, text);

  const shared = replaceFileText(path, text);
  if (path === activePath && !fresh) store.setCode(text);
  else {
    useEditorStore.setState((s) => ({ files: { ...s.files, [path]: text } }));
    // Nothing to share means the shared copy already matched, or there is no text in it.
    if (fresh && sessionId && currentUser && !shared && text.length < 60000) sendCodeChange(sessionId, currentUser.id, path, text);
  }
  useEditorStore.setState((s) => ({ loadedPaths: { ...s.loadedPaths, [path]: true } }));
  store.markFileSaved(path, text);
  if (local) store.recordLocalSnapshot(path, text);
}

/** Many files at once: the window is redrawn after every update, so there is only one. */
async function restoreFiles(entries) {
  const { sessionId, currentUser } = useEditorStore.getState();
  const local = disk();
  const waiting = [...entries];
  await Promise.all(Array.from({ length: 12 }, async () => {
    while (waiting.length > 0) {
      const [path, text] = waiting.pop();
      if (local) {
        await local.api.create(local.at(path), false);
        await local.api.write(local.at(path), text);
      }
      if (sessionId) await saveFile(sessionId, path, text).catch((err) => { if (!local) throw err; });
    }
  }));
  const texts = Object.fromEntries(entries);
  const ready = Object.fromEntries(entries.map(([path]) => [path, true]));
  useEditorStore.setState((s) => ({
    files: { ...s.files, ...texts }, savedContents: { ...s.savedContents, ...texts }, loadedPaths: { ...s.loadedPaths, ...ready },
  }));
  if (sessionId && currentUser) {
    entries.forEach(([path, text]) => {
      if (!replaceFileText(path, text) && text.length < 60000) sendCodeChange(sessionId, currentUser.id, path, text);
    });
  }
}

async function dropPath(path) {
  const { sessionId, currentUser, removeFile } = useEditorStore.getState();
  const local = disk();
  if (local) {
    const result = await local.api.remove(local.at(path), { confirmed: true });
    if (!result?.deleted && result?.reason !== 'missing') throw new Error(`${path} was not deleted.`);
    if (sessionId) await deleteFile(sessionId, path).catch(() => {});
  } else if (sessionId) await deleteFile(sessionId, path);
  removeFile(path);
  if (sessionId && currentUser) sendFileDelete(sessionId, currentUser.id, path);
}

async function makeFolder(path) {
  const { sessionId, currentUser } = useEditorStore.getState();
  const keep = `${path}/.keep`;
  const local = disk();
  if (local) await local.api.create(local.at(path), true);
  if (sessionId) await saveFile(sessionId, keep, '').catch((err) => { if (!local) throw err; });
  // The placeholder is what keeps an empty folder visible in the explorer.
  useEditorStore.setState((s) => ({ files: { ...s.files, [keep]: '' }, loadedPaths: { ...s.loadedPaths, [keep]: true } }));
  if (sessionId && currentUser) sendCodeChange(sessionId, currentUser.id, keep, '');
}

async function movePath(from, to) {
  const store = useEditorStore.getState();
  const { sessionId, currentUser } = store;
  const paths = Object.keys(store.files).filter((p) => within(p, from));
  const moved = (p) => to + p.slice(from.length);
  const local = disk();
  // Teammates and the server only know files by content, so it has to be read first.
  const texts = {};
  if (sessionId) for (const p of paths) texts[p] = await currentText(p);
  if (local) await local.api.rename(local.at(from), local.at(to));
  if (sessionId) {
    for (const p of paths) await saveFile(sessionId, moved(p), texts[p]).catch((err) => { if (!local) throw err; });
    await deleteFile(sessionId, from).catch((err) => { if (!local) throw err; });
  }

  const wasOpen = store.activePath;
  const rekey = (map) => Object.fromEntries(Object.entries(map || {}).map(([p, v]) => [within(p, from) ? moved(p) : p, v]));
  useEditorStore.setState((s) => ({
    files: rekey(s.files), savedContents: rekey(s.savedContents), loadedPaths: rekey(s.loadedPaths), fileSavedPaths: rekey(s.fileSavedPaths),
    ...(within(wasOpen, from) && { activePath: moved(wasOpen), language: s.detectLanguage(moved(wasOpen)) }),
  }));
  if (sessionId && currentUser) {
    paths.forEach((p) => {
      if (!replaceFileText(moved(p), texts[p]) && texts[p].length < 60000) sendCodeChange(sessionId, currentUser.id, moved(p), texts[p]);
    });
    sendFileDelete(sessionId, currentUser.id, from);
  }
}

const crlf = (raw) => /\r\n/.test(raw || '');

async function run(change) {
  if (change.op === 'write') await putFile(change.path, crlf(change.raw) ? change.after.replace(/\n/g, '\r\n') : change.after, { fresh: change.before === null });
  else if (change.op === 'delete') await dropPath(change.path);
  else if (change.op === 'move') await movePath(change.path, change.to);
  else await makeFolder(change.path);
}

/** @returns {Promise<number>} files that could not be put back because they are not text */
async function reverse(change) {
  if (change.op === 'write' && change.before !== null) await putFile(change.path, change.raw, { fresh: false });
  else if (change.op === 'move') await movePath(change.to, change.path);
  else if (change.op === 'delete') {
    const texts = Object.entries(change.files).filter(([, text]) => text !== null);
    await restoreFiles(texts);
    return Object.keys(change.files).length - texts.length;
  } else await dropPath(change.path);
  return 0;
}

/** Files that no longer match what the draft expects. */
async function outOfDate(expected) {
  const files = useEditorStore.getState().files || {};
  const wrong = [];
  for (const [path, text] of expected) {
    if (text === null) { if (path in files) wrong.push(path); continue; }
    if (!(path in files)) { wrong.push(path); continue; }
    if (typeof text === 'string' && lf(await currentText(path)) !== lf(text)) wrong.push(path);
  }
  return wrong;
}
const list = (paths) => paths.slice(0, 3).join(', ') + (paths.length > 3 ? ` and ${paths.length - 3} more` : '');

/** Deleting the open file moves the editor to another one, which may not have been read yet. */
async function settle() {
  const { workspaceRoot, activePath, loadedPaths, loadLocalFile } = useEditorStore.getState();
  if (workspaceRoot && activePath && !loadedPaths[activePath]) await loadLocalFile(activePath);
}

/** Carry out the draft. All of it happens, or none of it. */
export async function applyDraft(draft) {
  const paths = [...new Set([...draft.base.keys(), ...draft.files.keys()])];
  guard(paths);
  const wrong = await outOfDate(draft.base);
  if (wrong.length) throw new Error(`${list(wrong)} changed after I prepared this. Ask me again and I will work from the new version.`);

  const done = [];
  try {
    for (const change of draft.changes) { await run(change); done.push(change); }
  } catch (err) {
    let undone = true;
    for (const change of done.reverse()) await reverse(change).catch(() => { undone = false; });
    const why = err.response?.data?.message || err.message || 'Something went wrong';
    throw new Error(`${why.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')}. ${undone ? 'Nothing was changed.' : 'Some changes could not be taken back. Check the files.'}`);
  }

  // Show the result: the first file that is new or different.
  const first = draft.changes.find((c) => c.op === 'write' && c.path in useEditorStore.getState().files);
  if (first) { useEditorStore.getState().setActiveView('code'); useEditorStore.getState().openFile(first.path); }
  await settle();
}

/** Put everything back. Refuses when somebody has worked on those files since. */
export async function undoDraft(draft) {
  const paths = [...draft.files.keys()];
  guard(paths);
  const expected = [...draft.files].map(([path, text]) => [path, text && typeof text === 'object' ? undefined : text]);
  const wrong = await outOfDate(expected);
  if (wrong.length) throw new Error(`${list(wrong)} changed since, so undoing would lose that work.`);
  let lost = 0;
  for (const change of [...draft.changes].reverse()) lost += await reverse(change);
  await settle();
  return lost;
}

/** One line per change, for the model's memory of the conversation. */
export const describeChanges = (changes) => changes.map((c) => (
  c.op === 'write' ? `${c.before === null ? 'created' : 'edited'} ${c.path}`
    : c.op === 'move' ? `moved ${c.path} to ${c.to}`
      : c.op === 'folder' ? `created folder ${c.path}` : `deleted ${c.path}`)).join(', ');
