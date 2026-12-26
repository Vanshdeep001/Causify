/* -------------------------------------------------------
 * MarioWorld.jsx — the level Mario's chat takes place in
 *
 * The first screen is a level map: each thing he can do is a block to bump.
 * Below it, and below a short chat, is the ground. The scenery only takes room
 * nothing else needs, so it sinks out of sight as the conversation grows.
 *
 * Greys only, like the rest of him. Styles are in mario.css under "The world".
 * ------------------------------------------------------- */

import React, { useState } from 'react';
import useEditorStore from '../../store/useEditorStore';
import useMarioStore from '../../store/useMarioStore';
import { COIN_ROWS, PixelSprite } from '../common/pixelArt';
import { GOOMBA } from '../Output/MarioSprites';

const COIN = { G: '#D6D6D6', H: '#FFFFFF', N: '#5A5A5A' };
const FOE = { H: '#8C8C8C', W: '#FFFFFF', K: '#0A0A0A', F: '#D6D6D6' };
const INK = { X: '#1A1A1A' };

/* What is stamped on each block, 10×10. */
const MARKS = {
  castle: ['X.XX..XX.X', 'XXXX..XXXX', '.XXXXXXXX.', '.XX.XX.XX.', '.XXXXXXXX.', '.XXXXXXXX.', '.XXX..XXX.', '.XX....XX.', '.XX....XX.', 'XXX....XXX'],
  ask: ['..XXXXXX..', '.XXXXXXXX.', '.XX....XX.', '.......XX.', '.....XXX..', '....XXX...', '....XX....', '..........', '....XX....', '....XX....'],
  lens: ['..XXXX....', '.XX..XX...', 'XX....XX..', 'XX....XX..', 'XX....XX..', '.XX..XX...', '..XXXXXX..', '......XXX.', '.......XXX', '........XX'],
  map: ['XXXX......', 'X..X......', 'X..XXXXX..', 'XXXX...X..', '.......X..', '.....XXXXX', '......XXX.', '.......X..', '....XXXXXX', '....XXXXXX'],
};

export const Spinner = () => (
  <span className="mw-coins" aria-hidden="true">
    {[0, 1, 2].map((i) => <PixelSprite key={i} rows={COIN_ROWS} palette={COIN} px={1.5} />)}
  </span>
);

export const StepCoin = () => <PixelSprite rows={COIN_ROWS} palette={COIN} px={1} />;

export const Foe = () => <PixelSprite rows={GOOMBA} palette={FOE} px={2} />;

/** The part of an error worth reading: compilers put a long path in front of it. */
export const plainError = (message) => {
  const text = String(message || '').trim();
  return text.replace(/^(?:\S*[\\/]\S*:\s+)+/, '') || text;
};

const Level = ({ mark, name, about, onClick, foe }) => (
  <button type="button" className={`mw-level ${foe ? 'is-foe' : ''}`} onClick={onClick}>
    <span className="mw-spot">
      <span className="mw-coin"><PixelSprite rows={COIN_ROWS} palette={COIN} px={1.5} /></span>
      <span className="mw-block">
        {foe ? <PixelSprite rows={GOOMBA} palette={FOE} px={2.5} /> : <PixelSprite rows={MARKS[mark]} palette={INK} px={2} />}
      </span>
    </span>
    <span className="mw-sign"><b>{name}</b><span title={about}>{about}</span></span>
  </button>
);

const TITLE = ['Pick a', 'level'];

export const LevelMap = ({ commands }) => {
  const ask = useMarioStore((s) => s.ask);
  const activePath = useEditorStore((s) => s.activePath);
  const hasFiles = useEditorStore((s) => Object.keys(s.files || {}).length > 0);
  const rootCause = useEditorStore((s) => s.rootCause);
  const requestAutoFix = useEditorStore((s) => s.requestAutoFix);
  if (!hasFiles) {
    return (
      <div className="mw-map">
        <h3 className="mw-title" aria-label="Press start"><span>Press</span><span>start</span></h3>
        <p className="mw-tip">Open a folder and I can read it, explain it and suggest changes.</p>
      </div>
    );
  }
  return (
    <div className="mw-map">
      <h3 className="mw-title" aria-label={TITLE.join(' ')}>{TITLE.map((line) => <span key={line}>{line}</span>)}</h3>
      <div className="mw-path">
        {rootCause && <Level foe name="Defeat the error" about={plainError(rootCause.errorMessage)} onClick={() => requestAutoFix()} />}
        {commands.filter((c) => c.text && (!c.needsFile || activePath)).map((c) => (
          <Level key={c.name} mark={c.mark} name={c.title} onClick={() => ask(c.text)}
            about={c.needsFile ? `${c.about} ${activePath.split('/').pop()}` : c.about} />
        ))}
      </div>
    </div>
  );
};

const BRICKS = Array.from({ length: 24 }, (_, i) => `M${i * 24 + 12} 118V134M${i * 24} 134V150`).join('');

/** Hills, clouds and a wandering goomba. Click him; he minds. */
export const Scenery = () => {
  const [flat, setFlat] = useState(false);
  const squash = () => { setFlat(true); setTimeout(() => setFlat(false), 1600); };
  return (
    <div className="mw-scenery" aria-hidden="true">
      <svg viewBox="0 0 520 150" preserveAspectRatio="xMidYMax slice" shapeRendering="crispEdges">
        <g className="cloud"><path transform="translate(60 14)" d="M16 0H40V8H56V16H72V32H0V16H16Z" /></g>
        <g className="cloud is-far"><path transform="translate(330 34)" d="M12 0H30V6H42V12H54V24H0V12H12Z" /></g>
        <path className="hill" d="M20 118V102H36V86H52V70H68V58H108V70H124V86H140V102H156V118Z" />
        <path className="hill is-near" d="M330 118V106H346V94H362V82H402V94H418V106H434V118Z" />
        <path className="eyes" d="M80 74H85V86H80ZM92 74H97V86H92ZM374 92H378V102H374ZM386 92H390V102H386Z" />
        <rect className="ground" y="118" width="576" height="32" />
        <path className="mortar" d={`M0 119.5H576M0 134H576${BRICKS}`} />
      </svg>
      <span className={`mw-foe ${flat ? 'is-flat' : ''}`} onClick={squash}><PixelSprite rows={GOOMBA} palette={FOE} px={1.5} /></span>
    </div>
  );
};
