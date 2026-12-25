/* -------------------------------------------------------
 * rules.js — "must not import" arrows, checked against real imports
 *
 * A rule is an arrow with rule: 'forbid' between two linked shapes. It is broken
 * when any file behind the first shape directly imports any file behind the
 * second. Direct only, on purpose: UI -> service -> database is usually the
 * architecture somebody wants, and flagging it would make the rule useless.
 * ------------------------------------------------------- */

import { buildDependencyMap } from '../dependencyParser';
import { filesUnder } from './links';

const WEB = /\.(jsx?|tsx?|mjs|css|scss|less|html?)$/i;
const JAVA = /\.java$/i;
const PYTHON = /\.py$/i;
const READABLE = (p) => WEB.test(p) || JAVA.test(p) || PYTHON.test(p);

/** Files a linked shape stands for. */
export function scopeOf(link, paths) {
  if (!link?.filePath && link?.linkType !== 'folder') return [];
  if (link.linkType === 'folder') return filesUnder(link.filePath, paths);
  return paths.includes(link.filePath) ? [link.filePath] : [];
}

/* `import axios from 'axios'` is a package. The dependency graph resolves bare
 * names by file name too, which is fine for a drawing but not for an accusation:
 * a project with its own axios.js would be told it broke a rule it did not. */
const isPackageName = (edge) => {
  const s = edge.specifier;
  return Boolean(s) && !/^html|^css/.test(edge.type) && !/^[./]|^[@~#]\//.test(s) && !s.includes('/');
};

function javaTargets(content, paths) {
  const out = [];
  for (const m of content.matchAll(/^\s*import\s+(static\s+)?([\w.]+)(\.\*)?\s*;/gm)) {
    const parts = m[2].split('.');
    if (m[3] && !m[1]) {
      const dir = `${parts.join('/')}/`;
      paths.forEach((p) => {
        const at = `/${p}`.lastIndexOf(`/${dir}`);
        if (JAVA.test(p) && at !== -1 && !`/${p}`.slice(at + dir.length + 1).includes('/')) out.push([p, m[2]]);
      });
      continue;
    }
    // Static imports name a member; walk back until a class file matches.
    for (let n = parts.length; n > 1; n--) {
      const tail = `/${parts.slice(0, n).join('/')}.java`;
      const hit = paths.find((p) => `/${p}`.endsWith(tail));
      if (hit) { out.push([hit, m[2]]); break; }
    }
  }
  return out;
}

function pythonTargets(file, content, paths) {
  const all = new Set(paths);
  const out = [];
  const resolve = (module, names, spec) => {
    const dots = module.match(/^\.*/)[0].length;
    const parts = module.slice(dots).split('.').filter(Boolean);
    const here = file.split('/').slice(0, -1);
    // Relative imports name one place. Absolute ones may be rooted at any folder above the file.
    const bases = dots
      ? [here.slice(0, here.length - (dots - 1))]
      : Array.from({ length: here.length + 1 }, (_, i) => here.slice(0, here.length - i));
    for (const base of bases) {
      const stem = [...base, ...parts].join('/');
      const hits = names.flatMap((n) => [`${stem}/${n}.py`, `${stem}/${n}/__init__.py`]).filter((p) => all.has(p));
      const own = parts.length ? [`${stem}.py`, `${stem}/__init__.py`].filter((p) => all.has(p)) : [];
      const found = hits.length ? hits : own;
      if (found.length) { found.forEach((p) => out.push([p, spec])); return; }
    }
  };
  for (const m of content.matchAll(/^\s*from\s+([.\w]+)\s+import\s+(\([^)]*\)|[^\n#]+)/gm)) {
    const names = m[2].replace(/[()\s]+/g, ' ').split(',').map((n) => n.trim().split(' ')[0]).filter(Boolean);
    resolve(m[1], names, m[1]);
  }
  for (const m of content.matchAll(/^\s*import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)/gm)) {
    m[1].split(',').forEach((n) => { const mod = n.trim().split(/\s/)[0]; resolve(mod, [], mod); });
  }
  return out;
}

const lineOf = (content, specifier) => {
  if (!specifier) return 1;
  const lines = content.split('\n');
  const i = lines.findIndex((l) => l.includes(specifier) && /import|require|from|src|href/.test(l));
  return i === -1 ? 1 : i + 1;
};

/** Direct imports made by `sources`: [{ source, target, line }]. */
export function importsOf(sources, ctx) {
  const edges = [];
  const web = sources.filter((p) => WEB.test(p) && ctx.read(p) !== undefined);
  if (web.length) {
    // Every path is needed to resolve against; only the sources need parsing.
    const files = {};
    ctx.paths.forEach((p) => { files[p] = ''; });
    web.forEach((p) => { files[p] = ctx.read(p); });
    buildDependencyMap(files).edges.forEach((e) => {
      if (!isPackageName(e)) edges.push({ source: e.source, target: e.target, specifier: e.specifier });
    });
  }
  sources.forEach((p) => {
    const content = ctx.read(p);
    if (typeof content !== 'string') return;
    const found = JAVA.test(p) ? javaTargets(content, ctx.paths)
      : PYTHON.test(p) ? pythonTargets(p, content, ctx.paths) : [];
    found.forEach(([target, specifier]) => edges.push({ source: p, target, specifier }));
  });
  const seen = new Set();
  return edges.filter((e) => {
    const key = `${e.source}>${e.target}`;
    if (e.source === e.target || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((e) => ({ source: e.source, target: e.target, line: lineOf(ctx.read(e.source) || '', e.specifier) }));
}

/**
 * state: 'ok' | 'broken' (see `violations`)
 *        'unbound'     an end is not attached to a linked shape
 *        'unsupported' imports cannot be read in this language
 *        'unknown'     files are not loaded yet
 *
 * Anything that could not be checked says so. A rule that looks satisfied
 * because nobody could read the file is worse than having no rule.
 */
export function checkRule(arrow, byId, links, ctx) {
  const side = (id) => {
    const link = byId.get(id)?.codeLink;
    if (!link || link.linkType === 'graphNode') return null;
    const path = links[id]?.path ?? link.filePath;
    return scopeOf({ ...link, filePath: path }, ctx.paths);
  };
  const from = side(arrow.from);
  const to = side(arrow.to);
  if (!from || !to || !from.length || !to.length) return { state: 'unbound', violations: [] };

  const targets = new Set(to);
  const sources = from.filter((p) => !targets.has(p));
  const readable = sources.filter(READABLE);
  if (readable.length === 0) return { state: 'unsupported', violations: [] };

  const violations = importsOf(readable, ctx).filter((e) => targets.has(e.target));
  if (violations.length) return { state: 'broken', violations };
  if (readable.some((p) => ctx.read(p) === undefined)) return { state: 'unknown', violations: [] };
  return { state: 'ok', violations: [] };
}
