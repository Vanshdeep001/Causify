/* -------------------------------------------------------
 * MarioChanges.jsx — the files Mario wants to change, for review
 *
 * Every file is listed, and opens to show exactly what is different. One button
 * applies all of it; one button takes all of it back.
 * ------------------------------------------------------- */

import React, { useMemo, useState } from 'react';
import useEditorStore from '../../store/useEditorStore';
import useMarioStore from '../../store/useMarioStore';
import { lineDiff } from '../../utils/board/links';

const MAX_ROWS = 300;
const KIND = {
  new: { mark: '+', label: 'New file' },
  edit: { mark: '~', label: 'Changed' },
  move: { mark: '→', label: 'Moved' },
  delete: { mark: '×', label: 'Deleted' },
};
const kindOf = (c) => (c.op === 'write' ? (c.before === null ? 'new' : 'edit') : c.op === 'folder' ? 'new' : c.op);

const Row = ({ change }) => {
  const [open, setOpen] = useState(false);
  const kind = kindOf(change);
  const diff = useMemo(() => (change.op === 'write' ? lineDiff(change.before ?? '', change.after, MAX_ROWS) : null), [change]);
  const added = diff?.rows.filter((r) => r.kind === 'add').length;
  const removed = diff?.rows.filter((r) => r.kind === 'del').length;
  const files = change.op === 'delete' ? Object.keys(change.files) : [];
  const folder = change.folder || change.op === 'folder';
  const path = (change.to || change.path) + (folder ? '/' : '');
  const at = path.replace(/\/$/, '').lastIndexOf('/') + 1;
  const canOpen = Boolean(diff) || (folder && files.length > 0);

  return (
    <li className={`mc-row is-${kind}`}>
      <button type="button" onClick={() => setOpen(!open)} disabled={!canOpen} aria-expanded={canOpen ? open : undefined} title={change.to ? `${change.path} → ${change.to}` : path}>
        <i role="img" aria-label={folder && kind === 'new' ? 'New folder' : KIND[kind].label}>{KIND[kind].mark}</i>
        <span className="mc-name"><b>{path.slice(at)}</b><small>{change.to ? `was ${change.path}` : path.slice(0, at)}</small></span>
        <span className="mc-count">
          {diff && added > 0 && <span>+{added}{diff.hidden ? '…' : ''}</span>}
          {diff && removed > 0 && <span className="is-less">−{removed}</span>}
          {folder && files.length > 0 && <span>{files.length} {files.length === 1 ? 'file' : 'files'}</span>}
        </span>
      </button>
      {open && diff && (
        <pre className="mc-diff">
          {diff.rows.map((r, i) => <span key={i} className={r.kind === 'add' ? 'is-add' : 'is-del'}>{r.text || ' '}</span>)}
          {diff.hidden > 0 && <em>{diff.hidden} more lines</em>}
        </pre>
      )}
      {open && !diff && <ul className="mc-inside">{files.map((f) => <li key={f}>{f}</li>)}</ul>}
    </li>
  );
};

const HEAD = {
  ready: (n) => `Ready to apply: ${n}`,
  busy: () => 'Applying',
  applied: (n) => `Applied: ${n}`,
  undone: () => 'Undone',
  discarded: () => 'Discarded',
};

const MarioChanges = ({ id, review, working }) => {
  const act = useMarioStore((s) => s.review);
  const inFolder = useEditorStore((s) => Boolean(s.workspaceRoot));
  const shared = useEditorStore((s) => Boolean(s.sessionId));
  const { changes, state, error, note } = review;
  const count = `${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`;
  return (
    <section className={`mc is-${state}`} aria-label="File changes">
      <h4>{working ? `Preparing: ${count}` : HEAD[state](count)}</h4>
      <ul>{changes.map((c, i) => <Row key={`${i}-${c.path}`} change={c} />)}</ul>
      {error && <p className="mc-error" role="alert">{error}</p>}
      {note && <p className="mc-where">{note}</p>}
      {!working && state === 'ready' && !inFolder && !shared && (
        <p className="mc-where">No folder is open, so these files stay inside Causify until you save them.</p>
      )}
      {!working && state === 'ready' && (
        <div className="mc-do">
          <button type="button" className="mc-apply" onClick={() => act(id, 'apply')}>Apply</button>
          <button type="button" onClick={() => act(id, 'discard')}>Discard</button>
        </div>
      )}
      {state === 'applied' && <div className="mc-do"><button type="button" onClick={() => act(id, 'undo')}>Undo</button></div>}
    </section>
  );
};

export default MarioChanges;
