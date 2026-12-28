// The chord numerals on the sheet, once written: click one to select it (Del takes it
// off), drag it to another note. Writing one is the palette's (note-drag.js); the
// drawing is notation.js numeralMark().

import { state } from './state.js';
import { moveNumeral, setNumeral } from './score.js';
import { numeralUnitAt } from './note-drag.js';

let sel = null;   // the selected one's place on the clock

const paint = () => document.querySelectorAll('#score .numeral')
  .forEach(g => g.classList.toggle('sel', Number(g.dataset.unit) === sel));

export function installNumerals() {
  const score = document.getElementById('score');
  document.addEventListener('score:rendered', paint);

  document.addEventListener('pointerdown', e => {
    const g = e.target.closest?.('#score .numeral');
    const mine = g && e.button === 0 && !state.tool && !state.playing
      && !document.body.classList.contains('place-mode');
    if (!mine) { if (sel != null) { sel = null; paint(); } return; }
    e.preventDefault();
    e.stopPropagation();
    const from = sel = Number(g.dataset.unit);
    paint();
    let moved = false;
    // Moved by hand, not by a render: the rows stay as they are until it is dropped.
    const k = g.ownerSVGElement.viewBox.baseVal.width / g.ownerSVGElement.getBoundingClientRect().width;
    const move = e2 => {
      const dx = e2.clientX - e.clientX, dy = e2.clientY - e.clientY;
      moved ||= Math.hypot(dx, dy) > 4;
      if (moved) g.setAttribute('transform', `translate(${dx * k} ${dy * k})`);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', stop);
      g.removeAttribute('transform');
    };
    const up = e2 => {
      stop();
      const to = moved ? numeralUnitAt(e2) : null;
      if (to == null) return;
      sel = to;
      if (!moveNumeral(from, to)) paint();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop);
  }, true);

  // The click after it is not one on the section underneath.
  score.addEventListener('click', e => {
    if (e.target.closest('.numeral') && !state.tool) e.stopPropagation();
  }, true);

  document.addEventListener('keydown', e => {
    if (sel == null || !['Delete', 'Backspace'].includes(e.key)
      || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const at = sel;
    sel = null;
    setNumeral(at, null);
  }, true);
}
