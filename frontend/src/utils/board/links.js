/* -------------------------------------------------------
 * links.js — tying a shape to code, and noticing when they part ways
 *
 * A link is stored on the element itself, so it travels, persists and syncs
 * exactly as the shape does:
 *
 *   codeLink: {
 *     linkType: 'file' | 'folder' | 'symbol' | 'fileRange' | 'graphNode',
 *     filePath, symbol?, startLine?, endLine?,
 *     baseline: { ...fingerprint of the code, at, by }
 *   }
 *
 * The baseline is what somebody signed off: "this drawing was right when the
 * code looked like this". Everything else — changed, moved, missing — is worked
 * out by comparing it with the project as it stands. That verdict is never
 * stored or broadcast. Everyone in a session holds the same files and the same
 * baseline, so everyone reaches the same answer, and there is no status flag
 * for two people to overwrite.
 *
 * `ctx` is how the project is read:
 *   { paths: string[], read(path) => string | undefined }
 * undefined means "not loaded", which is not the same as empty: a folder opened
 * from disk only holds the files that have been opened.
 * ------------------------------------------------------- */

/* Kept small because the whole element crosses the socket on every change, and
 * the broker drops messages over 64 KB. */
const MAX_TEXT = 4000;
const MAX_SYMBOLS = 120;
const MAX_FOLDER_FILES = 250;
const CONTEXT_LINES = 2;

const IGNORED = /(^|\/)(node_modules|dist|build|target|coverage|\.git|__pycache__|\.venv|venv)(\/|$)/;

export const baseName = (path) => (path || '').split('/').pop();
export const dirName = (path) => (path || '').split('/').slice(0, -1).join('/');

/* ── Fingerprints ── */

const toLines = (text) => String(text ?? '').replace(/\r\n?/g, '\n').split('\n');

/** Trailing spaces, blank lines and line endings are not a change to the code. */
const essence = (text) => toLines(text).map((l) => l.trimEnd()).filter(Boolean).join('\n');

/** cyrb53 — small, fast, and plenty for telling two versions of a file apart. */
export function hashText(text) {
  if (typeof text === 'string' && text.startsWith('data:')) {
    // Images and fonts: a cheap signature, not a walk over megabytes of base64.
    return `b${text.length.toString(36)}${text.slice(-24)}`;
  }
  const str = essence(text);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/* One entry per path, replaced when its content changes: an edit to one file
 * must not re-hash every other file under a linked folder. */
const cache = new Map();
function analysed(path, content) {
  let hit = cache.get(path);
  if (!hit || hit.content !== content) {
    hit = { content };
    cache.set(path, hit);
  }
  return hit;
}
const hashOf = (path, content) => {
  const entry = analysed(path, content);
  return (entry.hash ??= hashText(content));
};
export const symbolsOf = (path, content) => {
  const entry = analysed(path, content);
  return (entry.symbols ??= listSymbols(content));
};
export const clearLinkCache = () => cache.clear();

/* ── Symbols, with the lines they occupy ── */

const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'do', 'try', 'new', 'await', 'typeof', 'super', 'with', 'synchronized', 'throw', 'elif', 'except']);

const DECLARATIONS = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*(?:(?:export|default|public|private|protected|static|final|abstract|sealed|data)\s+)*(?:class|interface|enum|record|struct|trait|object)\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>|function\b|\(\s*(?:\{.*)?$|(?:React\.)?(?:memo|forwardRef|lazy|useCallback)\()/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  /^\s*(?:(?:public|private|protected|static|final|abstract|synchronized|override|async|virtual)\s+)+[\w<>[\],.?\s]+?\s([A-Za-z_$][\w$]*)\s*\(/,
  /^\s*([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?\([^)]*\)\s*=>/,
  /^\s+(?:(?:static|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*\{\s*$/,
];

const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;

/**
 * Where a declaration ends, judged by indentation rather than brace counting:
 * counting needs a real tokenizer to survive strings, regexes and JSX text, and
 * code that is mid-edit has unbalanced braces most of the time anyway.
 */
function blockEnd(lines, start) {
  const base = indentOf(lines[start]);
  let last = start;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (indentOf(line) > base) { last = i; continue; }
    const text = line.trim();
    if (/^[}\])]/.test(text)) {
      // `}) => {` and `):` close a parameter list; the body is still to come.
      if (/(\{|=>|:)$/.test(text)) { last = i; continue; }
      return i;
    }
    if (text.startsWith('{')) { last = i; continue; }
    return last;
  }
  return last;
}

/** Functions, classes and methods in a file: [{ name, start, end }], 1-based. */
export function listSymbols(content) {
  if (typeof content !== 'string' || content.startsWith('data:') || content.length > 400000) return [];
  const lines = toLines(content);
  const seen = new Set();
  const out = [];
  lines.forEach((line, i) => {
    if (line.length > 400 || /^\s*(\/\/|\*|\/\*|#)/.test(line)) return;
    for (const pattern of DECLARATIONS) {
      const name = line.match(pattern)?.[1];
      if (!name || NOT_A_NAME.has(name)) continue;
      if (!seen.has(name)) {
        seen.add(name);
        out.push({ name, start: i + 1, end: blockEnd(lines, i) + 1 });
      }
      break;
    }
  });
  return out;
}

const slice = (content, start, end) => toLines(content).slice(start - 1, end).join('\n');

/* ── Signing off ── */

export const filesUnder = (folder, paths) =>
  paths.filter((p) => (folder === '' || p.startsWith(`${folder}/`)) && !IGNORED.test(p));

/**
 * Record the code a link points at, as it is now. Returns null when the target
 * cannot be read yet — signing off something unseen would be worse than not.
 */
export function signOff(link, ctx, by) {
  const stamp = { at: Date.now(), by: by || 'Someone' };

  if (link.linkType === 'graphNode') return { ...link };

  if (link.linkType === 'folder') {
    const under = filesUnder(link.filePath, ctx.paths);
    if (under.length === 0) return null;
    const files = {};
    under.slice(0, MAX_FOLDER_FILES).forEach((path) => {
      const content = ctx.read(path);
      files[link.filePath ? path.slice(link.filePath.length + 1) : path] = content === undefined ? 0 : hashOf(path, content);
    });
    return { ...link, baseline: { ...stamp, files, count: under.length } };
  }

  const content = ctx.read(link.filePath);
  if (content === undefined) return null;

  if (link.linkType === 'file') {
    const symbols = {};
    symbolsOf(link.filePath, content).slice(0, MAX_SYMBOLS).forEach((s) => {
      symbols[s.name] = hashText(slice(content, s.start, s.end));
    });
    const baseline = { ...stamp, hash: hashOf(link.filePath, content), symbols };
    if (content.length <= MAX_TEXT && !content.startsWith('data:')) baseline.text = content;
    return { ...link, baseline };
  }

  let { startLine, endLine } = link;
  if (link.linkType === 'symbol') {
    const found = symbolsOf(link.filePath, content).find((s) => s.name === link.symbol);
    if (!found) return null;
    startLine = found.start;
    endLine = found.end;
  }
  const lines = toLines(content);
  startLine = Math.min(Math.max(1, startLine || 1), lines.length);
  endLine = Math.min(Math.max(startLine, endLine || startLine), lines.length);
  const text = lines.slice(startLine - 1, endLine).join('\n');
  const baseline = { ...stamp, hash: hashText(text), fileHash: hashOf(link.filePath, content) };
  if (text.length <= MAX_TEXT) baseline.text = text;
  if (link.linkType === 'fileRange') {
    baseline.before = lines.slice(Math.max(0, startLine - 1 - CONTEXT_LINES), startLine - 1).map((l) => l.slice(0, 200));
    baseline.after = lines.slice(endLine, endLine + CONTEXT_LINES).map((l) => l.slice(0, 200));
  }
  return { ...link, startLine, endLine, baseline };
}

/* ── Finding code that has moved ── */

/**
 * Where a linked range is now. Line numbers go stale the moment anybody adds an
 * import, so they are only a hint: an untouched block is found by content, an
 * edited one by the lines around it, then by the lines it still shares.
 */
function locateRange(link, content) {
  const { baseline, startLine, endLine } = link;
  const lines = toLines(content);
  const trimmed = lines.map((l) => l.trim());
  const span = endLine - startLine + 1;
  const nearest = (hits) => hits.sort((a, b) => Math.abs(a - startLine) - Math.abs(b - startLine))[0];

  if (baseline.text) {
    const want = toLines(baseline.text).map((l) => l.trim());
    const hits = [];
    for (let i = 0; i + want.length <= trimmed.length; i++) {
      if (want.every((l, k) => trimmed[i + k] === l)) hits.push(i + 1);
    }
    if (hits.length) { const start = nearest(hits); return { start, end: start + span - 1 }; }
  }

  const matchBlock = (block, from = 0, weakest = 3) => {
    const want = (block || []).map((l) => l.trim());
    if (!want.some((l) => l.length >= weakest)) return [];
    const hits = [];
    for (let i = from; i + want.length <= trimmed.length; i++) {
      if (want.every((l, k) => trimmed[i + k] === l || lines[i + k].slice(0, 200).trim() === l)) hits.push(i + 1);
    }
    return hits;
  };
  const before = matchBlock(baseline.before).map((n) => n + baseline.before.length);
  if (before.length) {
    const start = nearest(before);
    // A lone `}` says nothing on its own, but the first one after a known start does.
    const after = matchBlock(baseline.after, start - 1, 1)[0];
    if (after && after > start && after - start < span * 3 + 60) return { start, end: after - 1 };
  }

  if (baseline.text) {
    const votes = new Map();
    toLines(baseline.text).forEach((l, k) => {
      const want = l.trim();
      if (want.length < 6) return;
      trimmed.forEach((have, i) => { if (have === want) votes.set(i - k, (votes.get(i - k) || 0) + 1); });
    });
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) {
      const start = Math.max(1, best[0] + 1);
      return { start, end: Math.min(lines.length, start + span - 1) };
    }
    return null;
  }
  return startLine <= lines.length ? { start: startLine, end: Math.min(endLine, lines.length) } : null;
}

/** A file that vanished from one path and turned up, unchanged, at another. */
function findMovedFile(link, ctx) {
  const want = link.baseline?.fileHash || link.baseline?.hash;
  const same = want ? ctx.paths.filter((p) => {
    const content = ctx.read(p);
    return typeof content === 'string' && content.length > 20 && hashOf(p, content) === want;
  }) : [];
  if (same.length === 1) return { path: same[0], certain: true };
  const named = ctx.paths.filter((p) => baseName(p) === baseName(link.filePath) && !IGNORED.test(p));
  return named.length === 1 ? { path: named[0], certain: false } : null;
}

function findMovedFolder(link, ctx) {
  const wanted = Object.keys(link.baseline?.files || {});
  if (wanted.length === 0) return null;
  const all = new Set(ctx.paths);
  const roots = new Set();
  ctx.paths.forEach((p) => { if (p.endsWith(`/${wanted[0]}`)) roots.add(p.slice(0, -wanted[0].length - 1)); });
  let best = null;
  roots.forEach((root) => {
    const score = wanted.filter((rel) => all.has(`${root}/${rel}`)).length / wanted.length;
    if (score >= 0.6 && (!best || score > best.score)) best = { path: root, score, certain: false };
  });
  return best;
}

/* ── The verdict ── */

/**
 * Compare a link with the project.
 *
 * state: 'ok'       code matches what was signed off
 *        'changed'  it does not; `changes` says how
 *        'missing'  the target is gone; `moved` suggests where it went
 *        'untracked' linked before sign-offs existed, so there is nothing to compare
 *        'unknown'  the file is not loaded, so no claim is made
 */
export function checkLink(link, ctx) {
  if (link.linkType === 'graphNode') return { state: 'untracked', changes: [] };
  const { baseline } = link;
  const path = link.filePath;

  if (link.linkType === 'folder') {
    const under = filesUnder(path, ctx.paths);
    if (under.length === 0) return { state: 'missing', changes: [], moved: findMovedFolder(link, ctx) };
    if (!baseline) return { state: 'untracked', path, changes: [] };
    const changes = [];
    const now = new Set();
    const complete = baseline.count <= MAX_FOLDER_FILES;
    under.forEach((full) => {
      const rel = path ? full.slice(path.length + 1) : full;
      now.add(rel);
      const was = baseline.files[rel];
      if (was === undefined) { if (complete) changes.push({ kind: 'added', name: rel, path: full }); return; }
      const content = ctx.read(full);
      if (was && content !== undefined && hashOf(full, content) !== was) changes.push({ kind: 'edited', name: rel, path: full });
    });
    Object.keys(baseline.files).forEach((rel) => { if (!now.has(rel)) changes.push({ kind: 'removed', name: rel }); });
    return { state: changes.length ? 'changed' : 'ok', path, changes };
  }

  if (!ctx.paths.includes(path)) {
    return { state: 'missing', changes: [], moved: findMovedFile(link, ctx) };
  }
  const content = ctx.read(path);
  if (content === undefined) return { state: 'unknown', path, changes: [], start: link.startLine, end: link.endLine };
  if (!baseline) return { state: 'untracked', path, changes: [], start: link.startLine, end: link.endLine };

  if (link.linkType === 'file') {
    if (hashOf(path, content) === baseline.hash) return { state: 'ok', path, changes: [] };
    const changes = [];
    const now = new Map();
    symbolsOf(path, content).slice(0, MAX_SYMBOLS).forEach((s) => now.set(s.name, s));
    now.forEach((s, name) => {
      const was = baseline.symbols?.[name];
      if (!was) changes.push({ kind: 'added', name, line: s.start, end: s.end });
      else if (was !== hashText(slice(content, s.start, s.end))) changes.push({ kind: 'edited', name, line: s.start, end: s.end });
    });
    Object.keys(baseline.symbols || {}).forEach((name) => { if (!now.has(name)) changes.push({ kind: 'removed', name }); });
    return { state: 'changed', path, changes, before: baseline.text, after: baseline.text ? content : undefined };
  }

  let at;
  if (link.linkType === 'symbol') {
    const found = symbolsOf(path, content).find((s) => s.name === link.symbol);
    if (!found) return { state: 'missing', path, changes: [{ kind: 'removed', name: link.symbol }] };
    at = found;
  } else {
    at = locateRange(link, content);
    if (!at) return { state: 'missing', path, changes: [] };
  }
  const text = slice(content, at.start, at.end);
  const same = hashText(text) === baseline.hash;
  return {
    state: same ? 'ok' : 'changed',
    path, start: at.start, end: at.end, changes: [],
    before: same ? undefined : baseline.text,
    after: same ? undefined : text,
  };
}

/** A short line diff for the inspector: [{ kind: 'same'|'add'|'del', text }]. */
export function lineDiff(before, after, limit = 14) {
  const a = toLines(before);
  const b = toLines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head].trimEnd() === b[head].trimEnd()) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head
    && a[a.length - 1 - tail].trimEnd() === b[b.length - 1 - tail].trimEnd()) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const rows = [];
  if (x.length * y.length > 250000) {
    x.forEach((text) => rows.push({ kind: 'del', text }));
    y.forEach((text) => rows.push({ kind: 'add', text }));
  } else {
    const lcs = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        lcs[i][j] = x[i].trimEnd() === y[j].trimEnd() ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i].trimEnd() === y[j].trimEnd()) { rows.push({ kind: 'same', text: y[j] }); i++; j++; }
      else if (i < x.length && (j >= y.length || lcs[i + 1][j] >= lcs[i][j + 1])) rows.push({ kind: 'del', text: x[i++] });
      else rows.push({ kind: 'add', text: y[j++] });
    }
  }
  const changed = rows.filter((r) => r.kind !== 'same' && r.text.trim());
  return { rows: changed.slice(0, limit), hidden: Math.max(0, changed.length - limit) };
}

export function describeLink(link) {
  if (!link) return '';
  if (link.linkType === 'graphNode') return link.graphNodeId;
  const name = baseName(link.filePath) || 'Project root';
  if (link.linkType === 'folder') return `${name}/`;
  if (link.linkType === 'symbol') return `${link.symbol}()`;
  if (link.linkType === 'fileRange') return `${name}:${link.startLine}-${link.endLine}`;
  return name;
}
