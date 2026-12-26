/* -------------------------------------------------------
 * project.js — what Mario can see of the project
 *
 * Everything he reads goes to the user's AI provider, so this is also the one
 * place that decides what must not. Files that usually hold credentials are
 * refused outright, and anything shaped like a key is blanked out of the rest.
 *
 * Paths are only ever looked up in the project's own file list. A path that is
 * not in it does not exist here, whatever it looks like.
 * ------------------------------------------------------- */

import useEditorStore from '../../store/useEditorStore';
import { buildDependencyMap } from '../../utils/dependencyParser';

const SECRET_FILE = new RegExp([
  '(^|/)\\.env($|\\.(?!example$|sample$|template$))',
  '\\.(pem|key|p12|pfx|jks|keystore)$',
  '(^|/)id_(rsa|dsa|ecdsa|ed25519)$',
  '(^|/)\\.(npmrc|netrc|pgpass|git-credentials)$',
  '(^|/)(credentials|secrets?|service-?account)[^/]*\\.(json|ya?ml|toml|txt|ini)$',
].join('|'), 'i');

const SECRET_TEXT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(sk-[A-Za-z0-9_-]{20,}|gsk_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16}|ABSK[A-Za-z0-9+/=]{30,})/g,
  /(?<=\b[a-z][a-z0-9+]*:\/\/[^\s:/@]*:)[^\s@/]+(?=@)/gi, // the password in user:password@host
];

const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|svgz|woff2?|ttf|otf|eot|pdf|zip|gz|jar|class|exe|dll|mp[34]|wav|webm)$/i;
const NOISE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock)$|\.min\.(js|css)$|\.map$/i;

export const isSecretFile = (path) => SECRET_FILE.test(path);

export const redact = (text) => SECRET_TEXT.reduce((t, re) => t.replace(re, '[hidden]'), text);

export const projectKey = () => {
  const { workspaceRoot, sessionId } = useEditorStore.getState();
  return workspaceRoot || sessionId || '';
};

/* Changes Mario has prepared but the user has not applied. Everything below
 * answers as if they had happened. See changes.js. */
let draft = null;
export const showDraft = (next) => { draft = next; };

export function allPaths() {
  const paths = new Set(Object.keys(useEditorStore.getState().files || {}));
  draft?.files.forEach((text, path) => { if (text === null) paths.delete(path); else paths.add(path); });
  return [...paths].sort();
}

/** The project's own spelling of a path the model wrote, or null. */
export function findPath(wanted) {
  const paths = allPaths();
  const clean = String(wanted || '').trim().replace(/\\/g, '/').replace(/^(\.?\/)+/, '').replace(/:\d+(-\d+)?$/, '');
  if (!clean) return null;
  if (paths.includes(clean)) return clean;

  const lower = clean.toLowerCase();
  const same = paths.find((p) => p.toLowerCase() === lower);
  if (same) return same;
  // A bare file name is fine as long as it can only mean one file.
  const tail = paths.filter((p) => p.toLowerCase().endsWith(`/${lower}`));
  return tail.length === 1 ? tail[0] : null;
}

/** File contents as the user sees them, unsaved edits included. */
export async function currentText(path) {
  const drafted = draft?.files.get(path);
  if (typeof drafted === 'string') return drafted;
  if (drafted?.at) return storedText(drafted.at);
  return storedText(path);
}

async function storedText(path) {
  const { files, workspaceRoot, loadedPaths, absolutePathFor } = useEditorStore.getState();
  if (workspaceRoot && !loadedPaths[path]) {
    // Read without adopting it: looking at a file should not count as opening it.
    const result = await window.electronAPI?.workspace?.read(absolutePathFor(path));
    return String(result?.content ?? '');
  }
  return String(files[path] ?? '');
}

export const isBinary = (path) => BINARY.test(path);
const NOTHING_TO_READ = (path) => BINARY.test(path) || isSecretFile(path);

export async function readText(path) {
  if (isSecretFile(path)) throw new Error(`${path} may hold passwords or keys, so it is never read.`);
  if (BINARY.test(path)) throw new Error(`${path} is not a text file.`);
  return redact((await currentText(path)).replace(/\r\n/g, '\n'));
}

/* Reading a large folder is one round trip per file, so keep what was read for
 * the length of one task. Not longer: the user is editing meanwhile. */
const MAX_SEARCHED = 3000;

export async function readAll(cache, signal) {
  const paths = allPaths().filter((p) => !NOTHING_TO_READ(p) && !NOISE.test(p)).slice(0, MAX_SEARCHED);
  const waiting = paths.filter((p) => !cache.has(p));
  const worker = async () => {
    while (waiting.length > 0) {
      if (signal?.aborted) return;
      const path = waiting.pop();
      try { cache.set(path, await readText(path)); } catch { cache.set(path, ''); }
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  signal?.throwIfAborted();
  return new Map(paths.map((p) => [p, cache.get(p) ?? '']));
}

export async function linksOf(path, cache, signal) {
  const contents = await readAll(cache, signal);
  const node = buildDependencyMap(Object.fromEntries(contents)).nodes.get(path);
  return { imports: [...(node?.imports || [])], importedBy: [...(node?.importedBy || [])] };
}

/**
 * An indented listing that stays short: folders past the limit are summarised
 * by how many files they hold rather than being cut off.
 */
export function tree(prefix = '', maxLines = 150) {
  const root = {};
  allPaths().filter((p) => !prefix || p === prefix || p.startsWith(`${prefix}/`)).forEach((p) => {
    let at = root;
    const parts = (prefix ? p.slice(prefix.length + 1) : p).split('/');
    parts.forEach((part, i) => {
      if (i === parts.length - 1) at[part] = null;
      else { at[part] = at[part] || {}; at = at[part]; }
    });
  });

  const count = (node) => Object.values(node).reduce((n, v) => n + (v ? count(v) : 1), 0);
  const render = (depth) => {
    const lines = [];
    const walk = (node, level) => Object.entries(node)
      .sort(([a, x], [b, y]) => (x ? 0 : 1) - (y ? 0 : 1) || a.localeCompare(b))
      .forEach(([name, child]) => {
        const pad = '  '.repeat(level);
        if (!child) lines.push(pad + name);
        else if (level >= depth) lines.push(`${pad}${name}/ (${count(child)} files)`);
        else { lines.push(`${pad}${name}/`); walk(child, level + 1); }
      });
    walk(root, 0);
    return lines;
  };

  let lines = render(0);
  for (let depth = 1; depth < 12; depth += 1) {
    const deeper = render(depth);
    if (deeper.length > maxLines) break;
    lines = deeper;
  }
  return lines.length > maxLines
    ? [...lines.slice(0, maxLines), `… and ${lines.length - maxLines} more`].join('\n')
    : lines.join('\n');
}

/** Show a file in the editor, at a line when one is given. */
export async function openAt(path, line) {
  const store = useEditorStore.getState();
  const real = findPath(path);
  if (!real) return;
  if (store.activeView !== 'code') useEditorStore.setState({ activeView: 'code' });
  if (store.activePath !== real) {
    store.openFile(real);
    if (store.workspaceRoot && !useEditorStore.getState().loadedPaths[real]) await store.loadLocalFile(real);
  }
  if (!line) return;
  // The editor swaps its contents after the store does.
  setTimeout(() => {
    const editor = window.monaco?.editor.getEditors()[0];
    if (!editor) return;
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.focus();
  }, 250);
}

/** What the user is looking at right now, for "this file" and "this function". */
export function currentView() {
  const { activePath, rootCause, error } = useEditorStore.getState();
  const lines = [];
  if (activePath) lines.push(`Open file: ${activePath}`);
  const editor = window.monaco?.editor.getEditors()[0];
  const selection = editor?.getSelection();
  if (activePath && selection && !selection.isEmpty() && !isSecretFile(activePath)) {
    const text = editor.getModel()?.getValueInRange(selection).slice(0, 4000);
    lines.push(`Selected lines ${selection.startLineNumber}-${selection.endLineNumber}:\n${redact(text || '')}`);
  }
  const failure = rootCause?.errorMessage || error;
  if (failure) lines.push(`Last run failed: ${redact(String(failure)).slice(0, 600)}`);
  return lines.join('\n');
}
