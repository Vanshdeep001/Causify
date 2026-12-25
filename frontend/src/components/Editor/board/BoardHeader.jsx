/* -------------------------------------------------------
 * BoardHeader.jsx — the board's presence in the editor's header
 *
 *   BoardAlert    count on the WHITEBOARD tab when something needs a look
 *   BoardFileChip takes you to the open file on the board, if it is there
 * ------------------------------------------------------- */

import React from 'react';
import useEditorStore from '../../../store/useEditorStore';
import useBoardHealth, { isLinkFlagged } from '../../../store/useBoardHealth';
import './board.css';

export const BoardAlert = () => {
  const links = useBoardHealth((s) => s.links);
  const rules = useBoardHealth((s) => s.rules);
  const broken = Object.values(rules).filter((r) => r.state === 'broken').length;
  const stale = Object.values(links).filter(isLinkFlagged).length;
  if (broken + stale === 0) return null;
  const title = [stale && `${stale} linked to code that changed`, broken && `${broken} import rule broken`].filter(Boolean).join(', ');
  return <span className={`wb-alert ${broken ? 'is-broken' : ''}`} title={title}>{broken + stale}</span>;
};

export const BoardFileChip = () => {
  const activePath = useEditorStore((s) => s.activePath);
  const elements = useEditorStore((s) => s.whiteboardElements);
  const links = useBoardHealth((s) => s.links);
  if (!activePath) return null;

  const linked = (Array.isArray(elements) ? elements : []).filter((el) =>
    el.codeLink && el.codeLink.linkType !== 'folder' && (links[el.id]?.path ?? el.codeLink.filePath) === activePath);

  if (!linked.length) return null;

  const flagged = linked.find((el) => isLinkFlagged(links[el.id]));
  return (
    <button
      className={`wb-chip ${flagged ? 'is-changed' : ''}`}
      title={flagged ? 'The drawing linked to this file may be out of date' : 'Show this file on the whiteboard'}
      onClick={() => {
        useBoardHealth.setState({ focusId: (flagged || linked[0]).id });
        useEditorStore.getState().setActiveView('whiteboard');
      }}
    >
      {flagged ? 'Drawing out of date' : 'On whiteboard'}
    </button>
  );
};
