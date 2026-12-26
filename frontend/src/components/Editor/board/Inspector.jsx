/* -------------------------------------------------------
 * Inspector.jsx — what the selected element is, and whether it is still right
 * ------------------------------------------------------- */

import React from 'react';
import useEditorStore from '../../../store/useEditorStore';
import useBoardHealth from '../../../store/useBoardHealth';
import { baseName, describeLink, lineDiff } from '../../../utils/board/links';
import { INKS, STICKIES } from './palette';
import Silhouette, { tintOf } from './Silhouette';

const ago = (at) => {
  const m = Math.round((Date.now() - at) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return new Date(at).toLocaleDateString();
};

/* The name in a baseline is whoever was signed in, or "You" outside a session. */
const byWhom = (name) => {
  const me = useEditorStore.getState().currentUser?.username;
  return !name || name === 'You' || name === me ? 'you' : name;
};

const Stamp = ({ tone, title, children }) => (
  <div className={`wb-stamp is-${tone}`}>
    <strong>{title}</strong>
    <span>{children}</span>
  </div>
);

const VERB = { added: 'Added', edited: 'Edited', removed: 'Removed' };

/* Who touched the file since it was last checked. Only what this client has
 * seen: attribution is recorded live and is not a full history. */
const lastEditor = (path, since) => {
  const lines = Object.values(useEditorStore.getState().remoteLineChanges?.[path] || {});
  const latest = lines.filter((l) => l.username && l.timestamp > since).sort((a, b) => b.timestamp - a.timestamp)[0];
  return latest?.username;
};

const LinkStatus = ({ el, result, canEdit, onOpen, onSignOff, onLink, onUnlink, onFollow }) => {
  const link = el.codeLink;
  const { baseline } = link;
  const diff = result?.before !== undefined && result?.after !== undefined ? lineDiff(result.before, result.after) : null;
  const editor = result?.state === 'changed' && link.linkType !== 'folder' ? lastEditor(result.path, baseline.at) : null;
  const state = result?.state;
  const path = result?.path || link.filePath || '';
  const where = link.linkType === 'symbol' || link.linkType === 'fileRange' ? baseName(path) : path.split('/').slice(0, -1).join('/');

  return (
    <section>
      <button className="wb-linkname" onClick={() => onOpen(el)} title="Open in the editor">
        {link.linkType !== 'graphNode' && <Silhouette link={link} result={result} width={58} height={72} />}
        <span>
          <code>{describeLink(link)}</code>
          <small>{KIND[link.linkType]}{where && ` in ${where}`}</small>
        </span>
      </button>

      {state === 'ok' && <Stamp tone="ok" title="Matches the code">Checked by {byWhom(baseline.by)}, {ago(baseline.at)}</Stamp>}
      {state === 'unknown' && <p className="wb-state">This file isn’t loaded, so it can’t be compared yet.</p>}
      {state === 'untracked' && link.linkType !== 'graphNode' && (
        <p className="wb-state">Linked, but not tracked. Start tracking to be told when this code changes.</p>
      )}
      {state === 'missing' && (
        <Stamp tone="broken" title="Can’t find this code">
          {result.path ? `${describeLink(link)} is no longer in ${baseName(result.path)}.` : `${link.filePath} is gone.`}
          {result.moved && ` It may now be ${result.moved.path}.`}
        </Stamp>
      )}
      {state === 'changed' && (
        <>
          <Stamp tone="changed" title="The code has changed">
            Last checked by {byWhom(baseline.by)}, {ago(baseline.at)}{editor && `. Edited by ${editor}`}
          </Stamp>
          {result.changes.length > 0 && (
            <ul className="wb-changes">
              {result.changes.slice(0, 8).map((c) => (
                <li key={c.kind + c.name}>
                  <button disabled={c.kind === 'removed'} onClick={() => onOpen(el, c.path || result.path, c.line)}>
                    <span className={`k-${c.kind}`}>{VERB[c.kind]}</span> <code>{c.name}</code>
                  </button>
                </li>
              ))}
              {result.changes.length > 8 && <li className="wb-note">and {result.changes.length - 8} more</li>}
            </ul>
          )}
          {diff && diff.rows.length > 0 && (
            <pre className="wb-diff">
              {diff.rows.map((r, i) => <span key={i} className={r.kind}>{r.kind === 'add' ? '+ ' : '- '}{r.text}{'\n'}</span>)}
              {diff.hidden > 0 && <span>{`${diff.hidden} more lines`}</span>}
            </pre>
          )}
        </>
      )}

      <div className="wb-actions">
        {canEdit && state === 'changed' && <button className="wb-btn is-main" onClick={() => onSignOff(el)}>Still correct</button>}
        {canEdit && state === 'untracked' && link.linkType !== 'graphNode' && <button className="wb-btn is-main" onClick={() => onSignOff(el)}>Start tracking</button>}
        {canEdit && state === 'missing' && result.moved && <button className="wb-btn is-main" onClick={() => onFollow(el, result.moved.path)}>Use {baseName(result.moved.path)}</button>}
        {state !== 'missing' && <button className="wb-btn" onClick={() => onOpen(el)}>Open code</button>}
        {canEdit && <button className="wb-btn" onClick={() => onLink(el.id)}>Change link</button>}
        {canEdit && el.type !== 'code' && <button className="wb-btn" onClick={() => onUnlink(el)}>Unlink</button>}
      </div>
    </section>
  );
};

const RuleStatus = ({ result, onOpen, el }) => (
  <section>
    {!result || result.state === 'unknown' ? <p className="wb-state">Reading the files…</p> : null}
    {result?.state === 'ok' && <Stamp tone="ok" title="Rule holding">Nothing on the first side imports the second</Stamp>}
    {result?.state === 'unbound' && <p className="wb-state">Not checked yet. Both ends need to be on shapes that are linked to files or folders.</p>}
    {result?.state === 'unsupported' && <p className="wb-state">Not checked. Imports can be read in JavaScript, TypeScript, CSS, HTML, Python and Java.</p>}
    {result?.state === 'broken' && (
      <>
        <Stamp tone="broken" title="Rule broken">By {result.violations.length} import{result.violations.length > 1 ? 's' : ''}</Stamp>
        <ul className="wb-changes">
          {result.violations.slice(0, 8).map((v) => (
            <li key={v.source + v.target}>
              <button onClick={() => onOpen(el, v.source, v.line)} title={`${v.source} imports ${v.target}`}>
                <code>{baseName(v.source)}:{v.line}</code> imports <code>{baseName(v.target)}</code>
              </button>
            </li>
          ))}
          {result.violations.length > 8 && <li className="wb-note">and {result.violations.length - 8} more</li>}
        </ul>
      </>
    )}
  </section>
);

const KIND = { file: 'File', folder: 'Folder', symbol: 'Function', fileRange: 'Lines', graphNode: 'Graph node' };
const NAMES = { rect: 'Box', ellipse: 'Ellipse', pen: 'Sketch', text: 'Text', sticky: 'Sticky note', arrow: 'Arrow', code: 'Linked code' };

const Inspector = ({ el, canEdit, onChange, onDelete, onDuplicate, onClose, ...link }) => {
  const result = useBoardHealth((s) => s.links[el.id]);
  const rule = useBoardHealth((s) => s.rules[el.id]);
  const isRule = el.type === 'arrow' && el.rule === 'forbid';
  const inkable = ['rect', 'ellipse', 'pen', 'text', 'arrow'].includes(el.type) && !isRule;

  return (
    <aside className="wb-panel wb-inspector" aria-label="Selected element" style={{ '--t': el.codeLink ? tintOf(el.codeLink.filePath) : undefined }}>
      <header>
        <h2>{isRule ? 'Must not import' : NAMES[el.type]}</h2>
        <button className="wb-icon" onClick={onClose} aria-label="Close">×</button>
      </header>

      {el.codeLink && <LinkStatus el={el} result={result} canEdit={canEdit} {...link} />}
      {isRule && <RuleStatus el={el} result={rule} onOpen={link.onOpen} />}
      {canEdit && !el.codeLink && el.type !== 'arrow' && (
        <section>
          <button className="wb-btn is-main" onClick={() => link.onLink(el.id)}>Link to code</button>
          <p className="wb-note">Linked shapes tell you when the code behind them changes.</p>
        </section>
      )}

      {canEdit && (
        <section className="wb-style">
          {inkable && (
            <div className="wb-swatches" role="group" aria-label="Colour">
              {INKS.map((c) => (
                <button key={c.value} title={c.label} aria-label={c.label} aria-pressed={el.color === c.value}
                  style={{ '--c': c.paint }} onClick={() => onChange(el, { color: c.value })} />
              ))}
            </div>
          )}
          {el.type === 'sticky' && (
            <div className="wb-swatches" role="group" aria-label="Note colour">
              {STICKIES.map((c) => (
                <button key={c.id} title={c.label} aria-label={c.label} aria-pressed={el.bgColor === c.bg}
                  style={{ '--c': c.bg }} onClick={() => onChange(el, { bgColor: c.bg, textColor: c.text })} />
              ))}
            </div>
          )}
          {(el.type === 'rect' || el.type === 'ellipse') && (
            <label className="wb-check"><input type="checkbox" checked={Boolean(el.fill)} onChange={(e) => onChange(el, { fill: e.target.checked })} /> Tint the inside</label>
          )}
          {el.type === 'arrow' && (
            <label className="wb-check"><input type="checkbox" checked={isRule} onChange={(e) => onChange(el, { rule: e.target.checked ? 'forbid' : null })} /> Must not import</label>
          )}
        </section>
      )}
      <footer>
        <span>{el.updatedBy ? `Edited by ${byWhom(el.updatedBy)}` : `Added by ${byWhom(el.createdBy)}`}</span>
        {canEdit && el.type !== 'arrow' && <button className="wb-text" onClick={() => onDuplicate(el)}>Duplicate</button>}
        {canEdit && <button className="wb-text is-danger" onClick={() => onDelete(el.id)}>Delete</button>}
      </footer>
    </aside>
  );
};

export default Inspector;
