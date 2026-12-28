// Drag-and-drop of notes and rests on the sheet. Two ways in, one drop:
// press a Notes/Rests palette glyph and drag it onto the staff, or press a
// note already on the staff and drag it somewhere else. Height picks the rung
// (snapped to the ladder, with a ghost notehead, its name, and the pitch
// sounded as each rung is crossed); the glyph under the pointer picks WHERE —
// before it in its left half, after it in its right. Dropping inserts and
// pushes the rest of the score along (score.js placeAt()). ⇧ at the drop
// writes the other notehead, as on the keyboard.
//
// Pointer events like repeats.js and breaks.js, for the same reasons. A press
// that never moves stays a click, so selecting a palette symbol, adding a rest
// by click and the inspector's note click all still work.

import { state } from './state.js';
import {
  VW, LPAD, STEP, BOTY, SVARA_RUNG, RUNGS_PER_OCTAVE, TIME_UNITS_PER_BEAT, SOUND, REST_MAP, DNR_GEOM,
  SCRIPTS, TONE_LETTER, NOTE_GEOM, MA_INDEX, semiOf, hasVariant, isFilled, scaleFilled, pitchesOf,
} from './config.js';
import {
  scoreRows, unitAtX, headY, drawNote, isDNR, restMark, ledgerLines, noteLedgers, noteHead, numeralMark, NUMERAL_TOP,
} from './notation.js';
import {
  placeAt, fillAt, toggleChukki, addToChord, removeFromChord, shiftedChord, setNumeral, scoreHint,
} from './score.js';
import { addMarkAt } from './texts.js';
import { setBreakTool } from './breaks.js';
import { rollDrop, selectedNoteIndex } from './section.js';
import { pluck, freqOf } from './audio.js';

const CLICK_SLOP = 4;
const STHAYI = ['Mandra', 'Madhya', 'Taara'];

let drag = null;
let ghost = null;
let swallowClick = false;

// The nearest writable rung to a y in row units — the inverse of noteY().
// The dead rung (3, the magic line and its echoes) goes to whichever
// neighbour is nearer; anything past the three sthayis clamps to their ends.
// In DNR a whole sthayi stands at one height, so height gives only the sthayi
// and the svara is the one already in hand (dropSvara).
export function pitchAtY(y, svi = 0) {
  if (isDNR()) {
    const edge = (a, b) => (DNR_GEOM[a].mid + DNR_GEOM[b].mid) / 2;
    return { svi, oct: y < edge(0, 1) ? 1 : y > edge(0, -1) ? -1 : 0 };
  }
  const half = STEP / 2;
  const raw = (BOTY + half - y) / half;
  let pos = Math.round(raw);
  pos = Math.max(-RUNGS_PER_OCTAVE, Math.min(2 * RUNGS_PER_OCTAVE - 1, pos));
  const oct = Math.floor(pos / RUNGS_PER_OCTAVE);
  let rung = pos - oct * RUNGS_PER_OCTAVE;
  if (rung === 3) rung = raw < pos ? 2 : 4;
  return { svi: SVARA_RUNG.indexOf(rung), oct };
}

// The goli a drop writes, or the other one with ⇧ — keyboard.js's rule. From
// the palette it starts from the scale's goli; a note already on the staff
// keeps its OWN, or moving a hollow Ri would land it filled and sound a
// different note. Sa and Pa have no variant, so they always come out hollow.
export function headFor(svi, shift, src = null) {
  const base = src ? isFilled(src.svaraIndex, src.head) : scaleFilled(svi);
  const filled = shift ? !base : base;
  return filled && hasVariant(svi) ? 'f' : 'o';
}

// The svara a DNR drop writes: the moved note's own, or for a palette symbol the
// last one written (Sa on an empty sheet).
// shortcut: "last written" is the last note of the score; keep the entry order if
// a drop into the middle of a song should follow the svara typed there.
export function dropSvara(d) {
  const n = d.from != null ? state.notes[d.from] : state.notes.findLast(x => x.type === 'note');
  return n ? n.svaraIndex % 7 : 0;
}

// The goli a drop starts from: the moved note's own, or the palette glyph's.
const dragSrc = d => (d.from != null ? state.notes[d.from] : d.head ? { head: d.head } : null);

function rowGeometry() {
  const rows = scoreRows();
  const svgs = document.querySelectorAll('#score .srow svg');
  const placed = [];
  rows.forEach((row, i) => {
    const svg = svgs[i];
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const vb = svg.viewBox.baseVal;
    placed.push({ row, i, rect, k: rect.width / VW, vy: vb.y, ky: vb.height / (rect.height || 1) });
  });
  return { rows, placed };
}

// Where the pointer would drop: a point on the clock, the screen x of that
// boundary, and (for notes) the snapped pitch. `on` is the symbol under it, for what
// goes ON a symbol rather than beside it.
function targetAt(e) {
  const { rows, placed } = drag.geometry;
  if (!placed.length) return null;
  let best = placed[0];
  let bestD = Infinity;
  for (const p of placed) {
    const r = p.rect;
    const d = e.clientY < r.top ? r.top - e.clientY : e.clientY > r.bottom ? e.clientY - r.bottom : 0;
    if (d < bestD) { bestD = d; best = p; }
  }
  const x = Math.max(0, Math.min(best.row.width, (e.clientX - best.rect.left) / best.k - LPAD));
  let unit = null;
  let bx = x;
  let on = null;
  for (const b of best.row.boxes) {
    for (const en of b.entries) {
      if (x >= en.x && x < en.x + en.w) {
        on = { index: en.note.type === 'note' ? en.index : null, unit: en.at, x: best.rect.left + (LPAD + en.x + en.w / 2) * best.k };
        // On a rest the note takes the rest's place: it starts where the rest does.
        const after = en.note.type !== 'rest' && x >= en.x + en.w / 2;
        unit = after ? en.at + en.units : en.at;
        bx = after ? en.x + en.w : en.x;
      }
    }
  }
  if (unit == null) unit = Math.round(unitAtX(rows, best.i, x));
  const y = best.vy + (e.clientY - best.rect.top) * best.ky;
  // A moved note keeps where on it it was grabbed — by the stem, the pitch
  // would otherwise jump to the rung under the pointer.
  const pitch = drag.rest ? null : pitchAtY(y - (drag.grabDy || 0), dropSvara(drag));
  return { unit, best, x: best.rect.left + (LPAD + bx) * best.k, pitch, on };
}

// Where a chord numeral goes: over the symbol under the pointer, or on the beat.
function numeralSpot(t) {
  if (t.on) return { ...t, unit: t.on.unit, x: t.on.x };
  return { ...t, unit: t.unit - (t.unit % TIME_UNITS_PER_BEAT) };
}
// The same for a numeral being dragged (numerals.js).
export function numeralUnitAt(e) {
  drag = { geometry: rowGeometry(), rest: true };
  try { const t = overSheet(e) && targetAt(e); return t ? numeralSpot(t).unit : null; } finally { drag = null; }
}

// Where a palette symbol lands: the open section's roll, or the sheet. A note
// already on the sheet moves on the sheet only.
function targetOf(e) {
  if (drag.chord || drag.num) {
    const t = overSheet(e) ? targetAt(e) : null;
    if (drag.num) return t && numeralSpot(t);
    return t?.on?.index != null ? { ...t, x: t.on.x } : null;
  }
  if (drag.from == null) {
    const { dur } = SOUND[drag.rest ? REST_MAP[drag.rest] : drag.sym] || SOUND.bindu;
    const t = rollDrop(e.clientX, e.clientY, dur * TIME_UNITS_PER_BEAT, drag.geometry.rows);
    if (t) return t.pitch || drag.rest ? t : null;
  }
  return overSheet(e) ? targetAt(e) : null;
}

// The symbol about to be placed, drawn by the staff's own functions at the
// row's scale, so the ghost is exactly what the drop will write.
const GW = 60;   // ghost width, in row units
function glyphSVG(t, e) {
  const ink = 'var(--accent, #1f6feb)';
  if (drag.num) return numeralMark(GW / 2, NUMERAL_TOP, drag.num, ink);
  if (drag.rest) return restMark(GW / 2, drag.rest, ink);
  const { svi, oct } = t.pitch;
  if (drag.chord) {
    const f = headFor(svi, e.shiftKey) === 'f', m2 = f && svi === MA_INDEX;
    return ledgerLines(GW / 2, svi, oct) + noteHead(GW / 2, headY(svi, oct), f && !m2, m2, ink);
  }
  const src = dragSrc(drag);
  const head = headFor(svi, e.shiftKey, src);
  const sym = NOTE_GEOM[src ? src.sym : drag.sym] ? (src ? src.sym : drag.sym) : 'bindu';
  const chord = src?.chord && shiftedChord(src, svi, oct);
  const n = { svaraIndex: svi, oct, head, dot: !!(src && src.dot), ...(chord ? { chord } : {}) };
  return (isDNR() ? '' : noteLedgers(GW / 2, n)) + drawNote(GW / 2, n, sym, ink);
}

function show(e, t) {
  const nm = ghost.querySelector('.nm');
  const art = ghost.querySelector('.art');
  if (!t) {
    // Off the sheet: no target, nothing drawn — letting go here cancels.
    ghost.style.display = 'none';
    return;
  }
  ghost.style.display = 'block';
  if (t.roll) {
    ghost.style.left = `${t.roll.left}px`;
    ghost.style.top = `${t.roll.top}px`;
    art.innerHTML = `<i class="roll-ghost" style="width:${t.roll.width}px;height:${t.roll.height}px"></i>`;
    nm.style.left = '0';
    nm.style.top = '-20px';
  } else {
    const r = t.best.rect;
    const k = t.best.k;
    const vh = r.height * t.best.ky;
    ghost.style.left = `${t.x - (GW / 2) * k}px`;
    ghost.style.top = `${r.top}px`;
    art.innerHTML = `<svg viewBox="0 ${t.best.vy} ${GW} ${vh}" width="${GW * k}" height="${r.height}"`
      + ` overflow="visible">${glyphSVG(t, e)}</svg>`;
    nm.style.left = `${(GW / 2) * k + 10}px`;
    if (t.pitch) nm.style.top = `${(headY(t.pitch.svi, t.pitch.oct) - t.best.vy) / t.best.ky - 22}px`;
  }
  if (drag.rest || drag.num) { nm.textContent = ''; return; }
  const { svi, oct } = t.pitch;
  const head = headFor(svi, e.shiftKey, dragSrc(drag));
  nm.textContent = `${STHAYI[oct + 1]} ${SCRIPTS.en[svi]} (${TONE_LETTER[semiOf(svi, head)]})`;
  const key = `${svi}:${oct}:${head}`;
  if (key !== drag.lastKey) {
    drag.lastKey = key;
    pluck(freqOf(semiOf(svi, head), oct));
  }
}

function begin(spec, e) {
  drag = { ...spec, sx: e.clientX, sy: e.clientY, moved: false };
}

function move(e) {
  if (!drag) return;
  if (!drag.moved) {
    if (Math.abs(e.clientX - drag.sx) < CLICK_SLOP && Math.abs(e.clientY - drag.sy) < CLICK_SLOP) return;
    drag.moved = true;
    drag.geometry = rowGeometry();
    ghost = document.createElement('div');
    ghost.className = 'note-ghost';
    ghost.innerHTML = '<span class="art"></span><span class="nm"></span>';
    document.body.appendChild(ghost);
    document.body.classList.add('note-dragging');
  }
  if (drag.chukki) return showChukki(e);
  drag.target = targetOf(e);
  show(e, drag.target);
}

// The chukki goes onto whatever written note or rest is under the pointer, on the
// sheet or in the section's roll.
const chukkiAt = el => {
  const g = el?.closest('#score .glyph[data-src], .roll [data-src]');
  return g && g.dataset.src !== '' ? g : null;
};
function showChukki(e) {
  document.querySelector('.chukki-to')?.classList.remove('chukki-to');
  const g = chukkiAt(document.elementFromPoint(e.clientX, e.clientY));
  drag.target = g ? Number(g.dataset.src) : null;
  g?.classList.toggle('chukki-to', drag.target != null);
  ghost.style.display = 'block';
  ghost.style.left = `${e.clientX + 8}px`;
  ghost.style.top = `${e.clientY - 18}px`;
  ghost.querySelector('.art').innerHTML = '<svg width="12" height="12"><circle cx="6" cy="6" r="4" fill="var(--accent, #1f6feb)"/></svg>';
  ghost.querySelector('.nm').textContent = drag.target == null ? ''
    : (state.notes[drag.target]?.dot ? 'remove chukki' : 'add chukki');
}

function clear() {
  document.querySelector('.chukki-to')?.classList.remove('chukki-to');
  ghost?.remove();
  ghost = null;
  document.body.classList.remove('note-dragging');
}

function end(e) {
  if (!drag) return;
  const d = drag;
  drag = null;
  clear();
  if (!d.moved) return;
  if (d.from == null) setArmed(null);
  swallowClick = true;
  setTimeout(() => { swallowClick = false; }, 0);
  if (d.chukki) { if (d.target != null) toggleChukki(d.target); return; }
  drop(d, d.target, e);
}

// Write what `d` carries at target `t` — shared by a drag's release and an
// armed palette item's click.
function drop(d, t, e) {
  if (!t) return;
  const place = t.roll ? fillAt : placeAt;
  if (d.rest) {
    const sd = SOUND[REST_MAP[d.rest] || 'bindu'] || SOUND.bindu;
    place({ type: 'rest', sym: d.rest, dur: sd.dur }, t.unit);
    return;
  }
  const { svi, oct } = t.pitch;
  const head = headFor(svi, e.shiftKey, dragSrc(d));
  if (d.from != null) { placeAt({ svaraIndex: svi, oct, head }, t.unit, d.from); return; }
  const sd = SOUND[d.sym] || SOUND.bindu;
  place({
    type: 'note', svaraIndex: svi, oct, head, sym: d.sym, dot: false, dur: sd.dur, deco: sd.deco,
  }, t.unit);
}

function overSheet(e) {
  const sheet = document.querySelector('.sheet') || document.getElementById('score');
  if (!sheet) return true;
  const r = sheet.getBoundingClientRect();
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}

// CLICK TO PLACE: a click on a palette item arms it, and each click on the
// sheet then places one, until a double click (on the item, or on the sheet,
// where its first click still places), Esc, or a drag from the palette. The same
// target and drop as a drag, so the two can never place differently.
let armed = null;   // { spec, el }

function setArmed(spec, el) {
  armed?.el.classList.remove('armed');
  armed = spec ? { spec, el } : null;
  armed?.el.classList.add('armed');
  document.body.classList.toggle('place-mode', !!armed);
  // While the Chord tile is on, a played key joins this note (score.js joinChord).
  state.chordPick = armed?.spec.chord
    ? () => (selectedNoteIndex() >= 0 ? selectedNoteIndex() : state.notes.findLastIndex(n => n.type === 'note')) : null;
  if (!armed) clear();
}

function hover(e) {
  if (!armed || drag || armed.spec.mark || armed.spec.chukki || (armed.spec.chord && isDNR())) return;
  if (!overSheet(e) && !e.target.closest?.('.roll')) { if (ghost) ghost.style.display = 'none'; return; }
  if (!ghost) {
    ghost = document.createElement('div');
    ghost.className = 'note-ghost';
    ghost.innerHTML = '<span class="art"></span><span class="nm"></span>';
    document.body.appendChild(ghost);
  }
  armed.hov = { ...armed.spec, ...armed.hov, geometry: rowGeometry() };
  drag = armed.hov;
  try { show(e, targetOf(e)); } finally { drag = null; }
}

function placeArmed(e) {
  const s = armed.spec;
  if (s.mark) { addMarkAt(e.clientX, e.clientY, s.mark); return; }
  if (s.chukki) {
    const g = chukkiAt(e.target);
    if (g) toggleChukki(Number(g.dataset.src));
    return;
  }
  drag = { ...s, geometry: rowGeometry() };
  let t = null;
  try { t = targetOf(e); } finally { drag = null; }
  if (s.num) { if (t) setNumeral(t.unit, s.num); return; }
  if (s.chord) { if (t) toggleHead(t.on.index, t.pitch, e.shiftKey); return; }
  drop(s, t, e);
}

// The Chord tile on a rung of a note: a head there comes off, an empty rung gets
// one. ⇧ is the other goli, beside the one already there.
function toggleHead(index, { svi, oct }, shift) {
  const all = pitchesOf(state.notes[index]);
  const here = all.filter(p => p.svaraIndex === svi && p.oct === oct);
  if (here.length > (shift && hasVariant(svi) ? 1 : 0)) {
    if (!removeFromChord(index, all.indexOf(here.at(-1)))) scoreHint('Click above or below the note to add another to it.');
    return;
  }
  const head = headFor(svi, shift, here[0]);
  if (addToChord(index, { svaraIndex: svi, oct, head })) pluck(freqOf(semiOf(svi, head), oct));
}

export function installNoteDrag() {
  const idle = () => !state.tool && !state.playing;

  // Taking a symbol puts an armed Layout or Repeat tool away. First, so the
  // press that does it can already be the start of a drag.
  for (const id of ['soundGrid', 'restGrid', 'markGrid', 'numGrid']) {
    document.getElementById(id).addEventListener('pointerdown', e => {
      if (state.tool && e.button === 0 && e.target.closest('.glyph')) setBreakTool(false);
    });
  }

  // Palette clicks arm (a press that moved was a drag and never clicks).
  const armFrom = (grid, specOf) => document.getElementById(grid).addEventListener('click', e => {
    const el = e.target.closest('.glyph');
    const spec = el && specOf(el);
    if (spec && !state.tool) setArmed(e.detail > 1 ? null : spec, el);
  });
  armFrom('numGrid', el => (el.dataset.num ? { num: el.dataset.num } : null));
  armFrom('soundGrid', el => (el.dataset.chukki ? { chukki: true } : el.dataset.chord ? { chord: true }
    : el.dataset.snd ? { sym: el.dataset.snd, head: el.dataset.head } : null));
  armFrom('restGrid', el => (el.dataset.rest ? { rest: el.dataset.rest } : null));
  armFrom('markGrid', el => (el.dataset.mark ? { mark: el.dataset.mark } : null));
  document.querySelector('.sheet').addEventListener('click', e => {
    // In DNR height does not say which svara, so a click picks the note and keys add to it.
    if (armed?.spec.chord && isDNR() && e.detail < 2) return;
    // The second click may land on the mark the first one placed, so it is not let through.
    if (!armed || state.playing || (e.detail < 2 && e.target.closest('.ftext'))) return;
    e.stopPropagation();
    e.preventDefault();
    if (e.detail > 1) setArmed(null); else placeArmed(e);
  }, true);
  // The section's roll takes an armed symbol too. The press is kept from the roll,
  // or it would drag or deselect the block under it. Marks belong to the page.
  const roll = document.getElementById('inspectBody');
  const mine = e => armed && !armed.spec.mark && !armed.spec.chord && !armed.spec.num && !state.playing
    && e.target.closest('.roll-track, .roll-rests');
  roll.addEventListener('pointerdown', e => {
    if (e.button === 0 && mine(e)) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  roll.addEventListener('click', e => {
    if (!mine(e)) return;
    e.stopPropagation();
    if (e.detail > 1) setArmed(null); else placeArmed(e);
  }, true);
  window.addEventListener('pointermove', hover);
  // A sheet tool takes the staff; the armed item lets go.
  document.addEventListener('tool:changed', () => { if (state.tool && armed) setArmed(null); });

  document.getElementById('soundGrid').addEventListener('pointerdown', e => {
    const el = e.target.closest('[data-snd]');
    if (el && idle()) begin({ sym: el.dataset.snd, head: el.dataset.head }, e);
    if (e.target.closest('[data-chukki]') && idle()) begin({ chukki: true }, e);
  });
  document.getElementById('restGrid').addEventListener('pointerdown', e => {
    const el = e.target.closest('[data-rest]');
    if (el && idle()) begin({ rest: el.dataset.rest }, e);
  });
  // No native image drag out of the palette.
  for (const id of ['soundGrid', 'restGrid']) {
    document.getElementById(id).addEventListener('dragstart', e => e.preventDefault());
  }

  document.getElementById('score').addEventListener('pointerdown', e => {
    const g = e.target.closest('.glyph[data-kind="note"]');
    if (!g || g.dataset.src === '' || !idle() || e.button !== 0) return;
    e.preventDefault();
    const n = state.notes[Number(g.dataset.src)];
    const svg = g.ownerSVGElement;
    let grabDy = 0;
    if (n && svg) {
      const r = svg.getBoundingClientRect();
      const vb = svg.viewBox.baseVal;
      grabDy = vb.y + (e.clientY - r.top) * (vb.height / (r.height || 1)) - headY(n.svaraIndex, n.oct);
    }
    begin({ from: Number(g.dataset.src), grabDy }, e);
  });

  // A drag ends with a click on whatever is under the pointer; it must not
  // also select a note or clear the inspector.
  window.addEventListener('click', e => {
    if (swallowClick) { e.stopPropagation(); e.preventDefault(); swallowClick = false; }
  }, true);

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', () => { drag = null; clear(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drag) { drag = null; clear(); }
    else if (e.key === 'Escape' && armed) setArmed(null);
  });
}
