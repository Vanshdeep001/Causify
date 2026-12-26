/* -------------------------------------------------------
 * EmptyBoard.jsx — the first thing on a blank sheet
 *
 * A short level that acts out the feature. A line inside getTotal() changes, a
 * frame of blocks closes around the card, and Mario runs over and bumps the ?
 * block to check it.
 *
 * Black and white like the welcome screen, with the companion's own monochrome
 * sprites. The one colour is the amber of the change itself, so the thing being
 * explained is the thing that stands out.
 *
 * All timing lives in board.css on one 8s clock: the wb-lvl-* keyframes have to
 * agree on when the block is hit (44%).
 * ------------------------------------------------------- */

import React from 'react';
import { AGENT_IDLE, AGENT_JUMP, AGENT_PAL, AGENT_WALK } from '../../Mario/sprites';
import { QuestionBlock } from '../../Output/MarioSprites';
import { COIN_ROWS, PixelSprite } from '../../common/pixelArt';
import BlockFrame from './BlockFrame';

const COIN = { G: '#D6D6D6', H: '#FFFFFF', N: '#3A3A3A' };
const GROUND = 244;
const BRICK = 24;
const CODE = [[0, 104], [14, 122], [14, 84, true], [0, 26]];

const Cloud = ({ x, y }) => (
  <path className="puff" transform={`translate(${x} ${y})`} d="M12 0H30V6H42V12H54V24H0V12H12Z" />
);

const EmptyBoard = ({ canEdit, onCode, onBox, onNote }) => (
  <div className="wb-empty">
    <svg className="level" viewBox="0 0 520 280" shapeRendering="crispEdges" role="img" aria-label="Code inside a linked card changes, and Mario bumps a question block to mark the drawing as checked">
      <Cloud x={196} y={14} />
      <Cloud x={462} y={64} />

      <g className="card">
        <rect x="34" y="50" width="122" height="54" />
        <text x="48" y="73">Cart page</text>
        <path d="M48 84H126V89H48Z" className="faint" />
      </g>
      {[174, 200, 226].map((x) => <g key={x} transform={`translate(${x} 68)`}><PixelSprite rows={COIN_ROWS} palette={COIN} px={2} /></g>)}

      <g className="card">
        <rect x="262" y="12" width="178" height="96" />
        <text x="278" y="36">getTotal()</text>
        {CODE.map(([x, w, edit], i) => <rect key={i} x={278 + x} y={48 + i * 13} width={w} height="6" className={edit ? 'code edit' : 'code'} />)}
      </g>
      <g className="marker"><BlockFrame bounds={{ x: 262, y: 12, w: 178, h: 96 }} pad={3} size={8} /></g>

      <g transform="translate(335 128)"><g className="prize-block"><QuestionBlock px={2} /></g></g>
      <g transform="translate(343 110)"><g className="prize"><PixelSprite rows={COIN_ROWS} palette={COIN} px={2} /></g></g>

      <g className="runner">
        <g className="hop">
          <g transform={`translate(0 ${GROUND - 60})`}>
            <g className="pose stand"><PixelSprite rows={AGENT_IDLE} palette={AGENT_PAL} px={3} /></g>
            <g className="pose run"><g className="step-a"><PixelSprite rows={AGENT_WALK} palette={AGENT_PAL} px={3} /></g><g className="step-b"><PixelSprite rows={AGENT_IDLE} palette={AGENT_PAL} px={3} /></g></g>
            <g className="pose jump"><PixelSprite rows={AGENT_JUMP} palette={AGENT_PAL} px={3} /></g>
          </g>
        </g>
      </g>

      <g className="pipe">
        <path d={`M30 ${GROUND - 40}H78V${GROUND}H30Z`} /><path d={`M24 ${GROUND - 54}H84V${GROUND - 38}H24Z`} />
        <path d={`M36 ${GROUND - 38}H42V${GROUND}H36ZM30 ${GROUND - 49}H36V${GROUND - 43}H30Z`} className="shine" />
      </g>

      <g className="ground">
        <rect x="0" y={GROUND} width="520" height="36" />
        <path d={`M0 ${GROUND + 1.5}H520M0 ${GROUND + 18}H520${Array.from({ length: 22 }, (_, i) => `M${i * BRICK + 12} ${GROUND}V${GROUND + 18}M${i * BRICK} ${GROUND + 18}V${GROUND + 36}`).join('')}`} />
      </g>

      <g transform="translate(400 96)"><g className="verdict">
        <rect x="-4" y="-4" width="98" height="32" className="rim" /><rect width="90" height="24" />
        <text x="45" y="17" textAnchor="middle">Checked!</text>
      </g></g>
    </svg>
    <h2>Drawings that notice when the code moves on</h2>
    <p>Link a shape to a file, folder or function. If that code changes, blocks close in around the shape until someone checks it.</p>
    {canEdit && (
      <div className="starts">
        <button className="is-main" onClick={onCode}>Add code <kbd>K</kbd></button>
        <button onClick={onBox}>Draw a box <kbd>R</kbd></button>
        <button onClick={onNote}>Write a note <kbd>N</kbd></button>
      </div>
    )}
  </div>
);

export default EmptyBoard;
