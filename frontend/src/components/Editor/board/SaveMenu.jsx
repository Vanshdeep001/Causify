/* SaveMenu.jsx — choosing what to save the drawing as */

import React, { useEffect, useRef, useState } from 'react';
import { FORMATS } from '../../../services/boardExport';

const SaveMenu = ({ canNarrow, onSave, onClose }) => {
  const [narrow, setNarrow] = useState(canNarrow);
  const box = useRef(null);

  useEffect(() => {
    box.current?.querySelector('button')?.focus();
    const outside = (e) => { if (!box.current?.contains(e.target) && !e.target.closest?.('[data-save]')) onClose(); };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [onClose]);

  return (
    <div
      ref={box} className="wb-save" role="dialog" aria-label="Save to this computer"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
    >
      <h2>Save to this computer</h2>
      {Object.entries(FORMATS).map(([format, { name, hint }]) => (
        <button type="button" key={format} onClick={() => onSave(format, canNarrow && narrow)}><b>{name}</b><small>{hint}</small></button>
      ))}
      {canNarrow && (
        <label className="wb-check"><input type="checkbox" checked={narrow} onChange={(e) => setNarrow(e.target.checked)} />Only the selected diagram</label>
      )}
    </div>
  );
};

export default SaveMenu;
