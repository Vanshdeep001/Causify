/* -------------------------------------------------------
 * ShapeView.jsx — draws one whiteboard element
 * ------------------------------------------------------- */

import React from 'react';
import useBoardHealth from '../../../store/useBoardHealth';
import { arrowEnds, getBounds } from '../../../utils/board/geometry';
import { baseName, describeLink, dirName } from '../../../utils/board/links';
import { initials } from '../../../utils/initials';
import BlockFrame from './BlockFrame';
import { paintOf } from './palette';
import Silhouette, { tintOf } from './Silhouette';

const STATE_TEXT = {
  ok: 'Matches the code',
  changed: 'Changed',
  missing: 'Not found',
  untracked: 'Not tracked yet',
  unknown: 'Not loaded',
};

const Arrow = ({ el, byId, draft }) => {
  const rule = useBoardHealth((s) => s.rules[el.id]);
  const { x1, y1, x2, y2 } = arrowEnds(el, byId);
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 4) return null;
  const forbid = el.rule === 'forbid';
  const angle = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const ux = (x2 - x1) / len;
  const uy = (y2 - y1) / len;
  const state = rule?.state;
  const color = forbid ? undefined : paintOf(el.color);
  const first = rule?.violations?.[0];

  return (
    <g className={`wb-arrow ${forbid ? `is-rule is-${state || 'unknown'}` : ''} ${draft ? 'is-draft' : ''}`} style={{ '--c': color }}>
      <line x1={x1} y1={y1} x2={x2} y2={y2} className="hit" />
      <line x1={x1} y1={y1} x2={x2 - ux * 9} y2={y2 - uy * 9} className="shaft" />
      <path d="M 0 0 L -12 -5.5 L -9.5 0 L -12 5.5 Z" transform={`translate(${x2} ${y2}) rotate(${angle})`} className="head" />
      {el.label && !forbid && (
        // Always on the arrow's left, so labels of a pair going both ways stay apart.
        <text
          className="wb-arrow-label" x={mx + uy * 9} y={my - ux * 9}
          textAnchor={uy > 0.4 ? 'start' : uy < -0.4 ? 'end' : 'middle'}
          dominantBaseline={Math.abs(uy) > 0.9 ? 'central' : ux > 0 ? 'auto' : 'hanging'}
        >
          {el.label}
        </text>
      )}
      {forbid && (
        <g transform={`translate(${mx} ${my})`} className="sign">
          <circle r="11" />
          <line x1="-5.5" x2="5.5" />
        </g>
      )}
      {first && (
        <foreignObject x={mx - 130} y={my + 16} width="260" height="26" style={{ pointerEvents: 'none', overflow: 'visible' }}>
          <div className="wb-violation">
            <span>{baseName(first.source)} imports {baseName(first.target)}{rule.violations.length > 1 && ` +${rule.violations.length - 1}`}</span>
          </div>
        </foreignObject>
      )}
    </g>
  );
};

const CodeCard = ({ el, b, result, people }) => {
  const link = el.codeLink || {};
  const state = result?.state;
  const n = result?.changes?.length;
  const status = state === 'changed' && n ? `${n} change${n > 1 ? 's' : ''} to check` : STATE_TEXT[state] || 'Checking…';
  const path = result?.path || link.filePath;
  const where = link.linkType === 'symbol' || link.linkType === 'fileRange' ? path : dirName(path) || 'Project root';
  const lines = link.linkType === 'fileRange' && result?.start ? { ...link, startLine: result.start, endLine: result.end } : link;
  return (
    <foreignObject x={b.x} y={b.y - 10} width={b.w} height={b.h + 10}>
      <div className={`wb-card is-${link.linkType} s-${state || 'unknown'}`} style={{ '--t': tintOf(path) }}>
        <div className="body">
          <Silhouette link={link} result={result} width={46} height={Math.max(44, Math.min(64, b.h - 24))} />
          <div className="words">
          <strong>{describeLink(lines)}</strong>
          <small title={path}>{where}</small>
          <span className="status">{status}</span>
          </div>
          {people.length > 0 && (
            <span className="people">
              {people.slice(0, 3).map((p) => <i key={p.id} style={{ background: p.color }} title={`${p.username} has this open`}>{initials(p.username)}</i>)}
            </span>
          )}
        </div>
      </div>
    </foreignObject>
  );
};

const Editor = ({ value, className, style, onDraft, onDone }) => (
  <textarea
    className={`wb-edit ${className || ''}`} style={style} defaultValue={value} autoFocus
    onFocus={(e) => { onDraft(e.target.value); e.target.select(); }}
    onChange={(e) => onDraft(e.target.value)}
    onPointerDown={(e) => e.stopPropagation()}
    onDoubleClick={(e) => e.stopPropagation()}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onDone(); }}
    onBlur={onDone}
  />
);

const ShapeView = ({ el, byId, editing, draft, labelOnTop, people = [], onDraft, onDone, onOpen }) => {
  const result = useBoardHealth((s) => s.links[el.id]);
  if (el.type === 'arrow') return <Arrow el={el} byId={byId} draft={draft} />;
  const b = getBounds(el);
  if (!b) return null;
  const paint = paintOf(el.color);
  const flagged = result?.state === 'changed' || result?.state === 'missing';

  return (
    <g className="wb-shape" style={{ '--c': paint }}>
      {el.type === 'pen' && (
        <>
          <polyline className="hit" points={el.points.map((p) => `${p.x},${p.y}`).join(' ')} />
          <polyline className="ink" points={el.points.map((p) => `${p.x},${p.y}`).join(' ')} style={{ strokeWidth: el.thickness || 3 }} />
        </>
      )}
      {el.type === 'rect' && <rect className={`outline ${el.fill ? 'is-filled' : ''}`} x={b.x} y={b.y} width={b.w} height={b.h} rx="6" />}
      {el.type === 'ellipse' && <ellipse className={`outline ${el.fill ? 'is-filled' : ''}`} cx={el.cx} cy={el.cy} rx={el.rx} ry={el.ry} />}
      {(el.type === 'rect' || el.type === 'ellipse') && (editing || el.label) && (
        <foreignObject x={b.x} y={b.y} width={b.w} height={b.h} style={editing ? undefined : { pointerEvents: 'none' }}>
          <div className={`wb-label ${labelOnTop ? 'is-top' : ''}`}>
            {editing ? <Editor value={el.label || ''} onDraft={onDraft} onDone={onDone} /> : <span>{el.label}</span>}
          </div>
        </foreignObject>
      )}
      {el.type === 'text' && (
        <foreignObject x={b.x} y={b.y} width={editing ? Math.max(b.w, 240) : b.w} height={editing ? Math.max(b.h, 64) : b.h}>
          {editing
            ? <Editor className="is-text" value={el.text || ''} onDraft={onDraft} onDone={onDone} />
            : <div className={`wb-textbox ${el.text ? '' : 'is-empty'}`}>{el.text || 'Double click to edit'}</div>}
        </foreignObject>
      )}
      {el.type === 'sticky' && (
        <foreignObject x={b.x} y={b.y} width={b.w} height={b.h}>
          <div className="wb-sticky" style={{ '--bg': el.bgColor || '#fef08a', '--fg': el.textColor || '#1e293b' }}>
            {editing
              ? <Editor value={el.text || ''} onDraft={onDraft} onDone={onDone} />
              : <div className={el.text ? '' : 'is-empty'}>{el.text || 'Double click to write'}</div>}
          </div>
        </foreignObject>
      )}
      {el.type === 'code' && <CodeCard el={el} b={b} result={result} people={people} />}

      {el.codeLink && el.type !== 'code' && (
        <foreignObject x={b.x} y={b.y + b.h + (flagged ? 29 : 6)} width={Math.max(b.w, 200)} height="24" style={{ pointerEvents: 'none' }}>
          <button
            className={`wb-tag s-${result?.state || 'unknown'}`}
            title={`${STATE_TEXT[result?.state] || ''} Click to open.`.trim()}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={() => onOpen(el)}
          >
            {describeLink(el.codeLink)}
          </button>
        </foreignObject>
      )}
      {flagged && <BlockFrame bounds={b} state={result.state} />}
    </g>
  );
};

export default ShapeView;
