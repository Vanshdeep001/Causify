/* -------------------------------------------------------
 * Silhouette.jsx — a file drawn from its own code
 *
 * Every bar is a real line: its indent and its length. Files become things you
 * recognise by shape, a linked function is picked out from the rest of its
 * file, and changed lines light up where they actually are.
 * ------------------------------------------------------- */

import React, { useMemo } from 'react';
import useBoardHealth from '../../../store/useBoardHealth';
import { baseName, filesUnder } from '../../../utils/board/links';

const LANGUAGES = [
  [/\.(jsx|tsx)$/i, '#5CCFE6'],
  [/\.(ts|mts)$/i, '#5B9DF5'],
  [/\.(js|mjs|cjs)$/i, '#D9D06A'],
  [/\.py$/i, '#7FB2E5'],
  [/\.(java|kt)$/i, '#E8956B'],
  [/(\.(c|cc|cpp|cxx|h|hpp|cs)|^c\+\+)$/i, '#9A9BF2'],
  [/\.(css|scss|less)$/i, '#C58AF0'],
  [/\.(html?|vue|svelte)$/i, '#F08A74'],
  [/\.(go|rs|rb|php)$/i, '#6FD0C0'],
];
export const tintOf = (path) => LANGUAGES.find(([p]) => p.test(baseName(path)))?.[1] || '#A9AEB6';

const extension = (path) => {
  const name = baseName(path);
  return (name.includes('.') ? name.split('.').pop() : name).slice(0, 4).toUpperCase();
};

/** Up to `rows` bars, each standing for one or more lines of `content`. */
function bars(content, rows) {
  const lines = content.slice(0, 200000).split('\n');
  const step = Math.max(1, lines.length / rows);
  const out = [];
  for (let i = 0; i < Math.min(rows, lines.length); i++) {
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    const line = lines.slice(from, to).find((l) => l.trim()) || '';
    const indent = Math.min(24, line.match(/^\s*/)[0].replace(/\t/g, '  ').length);
    out.push({ from: from + 1, to, x: indent / 48, w: Math.min(1 - indent / 48, line.trim().length / 48) });
  }
  return out;
}

const Silhouette = ({ link, result, width = 34, height = 42 }) => {
  const ctx = useBoardHealth((s) => s.ctx);
  const path = result?.path || link.filePath || '';
  const folder = link.linkType === 'folder';
  const content = folder ? null : ctx.read(path);
  const tint = tintOf(path);
  const rows = Math.floor((height - 10) / 4);
  const inner = width - 12;

  const drawn = useMemo(() => {
    if (folder) {
      // A folder is its files, longest first, each in its own language's colour.
      const changed = new Set((result?.changes || []).map((c) => c.path));
      const files = filesUnder(path, ctx.paths).map((p) => ({ p, n: Math.max(1, (ctx.read(p) || '').length) }))
        .sort((a, b) => b.n - a.n).slice(0, rows);
      const top = Math.log(files[0]?.n + 1 || 2);
      return files.map((f) => ({ x: 0, w: Math.max(0.12, Math.log(f.n + 1) / top), color: tintOf(f.p), hot: changed.has(f.p) }));
    }
    if (typeof content !== 'string' || content.startsWith('data:') || !content.trim()) return [];
    const part = link.linkType === 'symbol' || link.linkType === 'fileRange';
    const spans = (result?.changes || []).filter((c) => c.line).map((c) => [c.line, c.end || c.line]);
    return bars(content, rows).map((b) => {
      const inside = !part || !result?.start || (b.to >= result.start && b.from <= result.end);
      const hot = (part && inside && result?.state === 'changed') || spans.some(([s, e]) => b.to >= s && b.from <= e);
      return { ...b, dim: !inside, hot };
    });
  }, [folder, content, ctx, path, rows, result, link.linkType]);

  // Short files and small folders get thicker, looser bars instead of an empty sheet.
  const top = folder ? 11 : 6;
  const pitch = Math.min(7, Math.max(4, (height - top - 5) / Math.max(1, drawn.length)));
  const thick = pitch * 0.55;

  const outline = folder
    ? `M1 6 V3.5 Q1 1 3.5 1 H${width * 0.42} L${width * 0.42 + 4} 6 H${width - 3.5} Q${width - 1} 6 ${width - 1} 8.5 V${height - 3.5} Q${width - 1} ${height - 1} ${width - 3.5} ${height - 1} H3.5 Q1 ${height - 1} 1 ${height - 3.5} Z`
    : `M3.5 1 H${width - 10} L${width - 1} 10 V${height - 3.5} Q${width - 1} ${height - 1} ${width - 3.5} ${height - 1} H3.5 Q1 ${height - 1} 1 ${height - 3.5} V3.5 Q1 1 3.5 1 Z`;

  return (
    <svg className="wb-sil" width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ '--t': (folder && drawn[0]?.color) || tint }} aria-hidden="true">
      <path d={outline} className="sheet" />
      {!folder && <path d={`M${width - 10} 1 V10 H${width - 1}`} className="fold" />}
      {drawn.map((b, i) => {
        const y = top + i * pitch;
        if (!b.w || y + thick > height - 4) return null;
        const room = !folder && y < 12 ? inner - 7 : inner;
        return <rect key={i} x={6 + b.x * inner} y={y} width={Math.max(thick, Math.min(b.w * inner, room - b.x * inner))} height={thick} rx={thick / 2}
          className={b.hot ? 'hot' : b.dim ? 'dim' : ''} style={b.color && !b.hot ? { fill: b.color } : undefined} />;
      })}
      {drawn.length === 0 && !folder && <text x={width / 2} y={height / 2 + 6}>{extension(path)}</text>}
    </svg>
  );
};

export default Silhouette;
