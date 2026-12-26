/* -------------------------------------------------------
 * CodePicker.jsx — choose the file, folder or function a shape stands for
 *
 * One panel for both jobs: dropping new code cards on the board, and linking a
 * shape that is already there.
 * ------------------------------------------------------- */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import useEditorStore from '../../../store/useEditorStore';
import { projectCtx, loadProject } from '../../../services/boardProject';
import Silhouette from './Silhouette';
import { baseName, dirName, symbolsOf } from '../../../utils/board/links';

const MAX_ROWS = 80;
export const DRAG_TYPE = 'application/x-causify-link';

const CodePicker = ({ linking, onPick, onClose }) => {
  const files = useEditorStore((s) => s.files);
  const activePath = useEditorStore((s) => s.activePath);
  const graphNodes = useEditorStore((s) => s.causalityGraph)?.nodes || [];
  const [query, setQuery] = useState('');
  const [file, setFile] = useState(null);
  const [range, setRange] = useState({ start: '', end: '' });
  const [, setLoaded] = useState(0);
  const input = useRef(null);

  useEffect(() => { input.current?.focus(); }, [file]);
  useEffect(() => { loadProject().then(() => setLoaded((n) => n + 1)); }, []);

  const rows = useMemo(() => {
    const paths = Object.keys(files || {});
    const folders = new Set();
    paths.forEach((p) => { for (let d = dirName(p); d; d = dirName(d)) folders.add(d); });
    const q = query.trim().toLowerCase();
    const all = [
      ...[...folders].map((path) => ({ path, folder: true })),
      ...paths.map((path) => ({ path, folder: false })),
    ].filter((r) => !q || r.path.toLowerCase().includes(q));
    const rank = (r) => (r.path === activePath && !q ? -1 : 0)
      + (q && baseName(r.path).toLowerCase().startsWith(q) ? 0 : 2)
      + (r.folder ? 0 : 1);
    return all.sort((a, b) => rank(a) - rank(b) || a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
  }, [files, query, activePath]);

  const symbols = useMemo(() => {
    if (!file) return [];
    const content = projectCtx().read(file);
    const q = query.trim().toLowerCase();
    return typeof content === 'string' ? symbolsOf(file, content).filter((s) => !q || s.name.toLowerCase().includes(q)) : [];
  }, [file, query]);

  const choose = (link) => { onPick(link); if (linking) onClose(); };
  const dragProps = (link) => (linking ? {} : {
    draggable: true,
    onDragStart: (e) => { e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(link)); e.dataTransfer.effectAllowed = 'copy'; },
  });
  const openFile = (path) => { setFile(path); setQuery(''); };
  const start = parseInt(range.start, 10);
  const end = parseInt(range.end, 10) || start;

  return (
    <aside
      className="wb-panel wb-picker"
      aria-label={linking ? 'Link to code' : 'Add code'}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); if (file) setFile(null); else onClose(); } }}
    >
      <header>
        {file && <button className="wb-icon" onClick={() => setFile(null)} aria-label="Back to files">‹</button>}
        <h2>{file ? baseName(file) : linking ? 'Link to code' : 'Add code'}</h2>
        <button className="wb-icon" onClick={onClose} aria-label="Close">×</button>
      </header>
      <div className="wb-find">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg>
      <input
        ref={input} value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder={file ? 'Find a function or class' : 'Find a file or folder'}
        aria-label={file ? 'Find a function or class' : 'Find a file or folder'}
      />
      </div>
      {file ? (
        <div className="wb-rows">
          <button className="wb-row" onClick={() => choose({ linkType: 'file', filePath: file })} {...dragProps({ linkType: 'file', filePath: file })}>
            <Silhouette link={{ linkType: 'file', filePath: file }} />
            <span><b>Whole file</b><small>{dirName(file) || 'Project root'}</small></span>
          </button>
          {symbols.map((s) => {
            const link = { linkType: 'symbol', filePath: file, symbol: s.name };
            return (
              <button key={s.name} className="wb-row" onClick={() => choose(link)} {...dragProps(link)}>
                <Silhouette link={link} result={{ path: file, start: s.start, end: s.end }} />
                <span><code>{s.name}</code><small>{s.end > s.start ? `Lines ${s.start} to ${s.end}` : `Line ${s.start}`}</small></span>
              </button>
            );
          })}
          <form className="wb-range" onSubmit={(e) => {
            e.preventDefault();
            if (start > 0 && end >= start) choose({ linkType: 'fileRange', filePath: file, startLine: start, endLine: end });
          }}>
            <label>Lines <input className="wb-input" inputMode="numeric" value={range.start} onChange={(e) => setRange({ ...range, start: e.target.value })} aria-label="First line" /></label>
            <label>to <input className="wb-input" inputMode="numeric" value={range.end} onChange={(e) => setRange({ ...range, end: e.target.value })} aria-label="Last line" /></label>
            <button className="wb-btn" disabled={!(start > 0 && end >= start)}>{linking ? 'Link' : 'Add'}</button>
          </form>
        </div>
      ) : (
        <div className="wb-rows">
          {rows.slice(0, MAX_ROWS).map((r) => {
            const link = { linkType: r.folder ? 'folder' : 'file', filePath: r.path };
            return (
              <div key={(r.folder ? 'd:' : 'f:') + r.path} className="wb-row-split">
                <button className="wb-row" onClick={() => choose(link)} {...dragProps(link)}>
                  <Silhouette link={link} />
                  <span>
                    <b>{baseName(r.path)}{r.folder && '/'}</b>
                    <small className={r.path === activePath ? 'is-open' : ''}>{r.path === activePath ? 'Open in the editor' : dirName(r.path) || 'Project root'}</small>
                  </span>
                </button>
                {!r.folder && <button className="wb-icon" onClick={() => openFile(r.path)} title="Choose a function or lines" aria-label={`Choose part of ${baseName(r.path)}`}>ƒ</button>}
              </div>
            );
          })}
          {rows.length === 0 && <p className="wb-note">Nothing matches “{query}”.</p>}
          {rows.length > MAX_ROWS && <p className="wb-note">{rows.length - MAX_ROWS} more. Type to narrow it down.</p>}
          {linking && !query && graphNodes.length > 0 && (
            <>
              <p className="wb-note">From the last run’s graph</p>
              {graphNodes.map((n) => (
                <button key={n.id} className="wb-row" onClick={() => choose({ linkType: 'graphNode', graphNodeId: n.id })}>
                  <span><b>{n.label || n.id}</b><small>Graph node</small></span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
      <footer>{linking ? 'The shape will tell you when this code changes.' : 'Click to add, drag to place, or press ƒ for one function.'}</footer>
    </aside>
  );
};

export default CodePicker;
