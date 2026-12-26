/* -------------------------------------------------------
 * EmptyBoard.jsx — the first thing on a blank sheet
 *
 * One line saying what the board is for, and three ways to start. The heading's
 * letters land one after another, then a small hop runs along them now and
 * then. The motion is in board.css; each letter only carries its place in line.
 * ------------------------------------------------------- */

import React from 'react';

const HEADING = 'Drawings that notice when the code moves on';

/* Letters are grouped by word so a line can only break between words. */
let place = 0;
const WORDS = HEADING.split(' ').map((word) => [...word].map((letter) => ({ letter, i: place++ })));

const EmptyBoard = ({ canEdit, onCode, onBox, onNote }) => (
  <div className="wb-empty">
    <h2 aria-label={HEADING}>
      {WORDS.map((word, w) => (
        <React.Fragment key={w}>
          <span className="word" aria-hidden="true">
            {word.map(({ letter, i }) => <span key={i} className="letter" style={{ '--i': i }}>{letter}</span>)}
          </span>{' '}
        </React.Fragment>
      ))}
    </h2>
    <p>Link a shape to your code. When the code changes, the shape tells you.</p>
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
