// Score mutations. Every public function here pushes a history snapshot
// first, then mutates state, then re-renders.

import { state, snapshot } from './state.js';
import {
  DOT_MULT, ENTRY_BEAT_MS, HOLD_CAP_BEATS, HOLD_TICK_UNITS, SOUND, REST_MAP,
  beatSeconds,
  PRESETS, PRESET_BPM, TITLES, TIME_UNITS_PER_BEAT, semiOf,
  isFilled, hasVariant, pitchesOf, MAX_CHORD, SVARA_RUNG, QUANTIZE_GRIDS, QUANTIZE_STRENGTHS, QUANTIZE_RANGES, DOTTABLE,
} from './config.js';
import { pushHist, updateUndoButtons } from './history.js';
import { pluck, freqOf } from './audio.js';
import { render, renderSoon, padRests, glyphFor, scoreRows, slurEnd } from './notation.js';
import { newBarId, repeatPairs } from './repeat-model.js';
import { boxUnits } from './timesig.js';

// Metronome entry state. It stays dormant until the first note is entered
// while the standalone metronome is running.
const metroEntry = {
  armed: false,
  // How many keys are down, not WHETHER one is. A chord releases one key at a
  // time, and a boolean here let the first release un-arm the metronome while
  // the other keys were still sounding — so it started writing rests
  // underneath a note that had not stopped. MIDI makes a chord trivial to
  // play; the on-screen piano reaches the same state with two fingers.
  held: 0,
  // Silence accrued but not yet written, in TIMING UNITS, plus the wall clock
  // it was last measured at. Units, not beats, because a note is worth as
  // little as a danta — an eighth of a beat — so silence measured to the beat
  // could not describe the gaps between the notes it sits among. See
  // accrueIdle().
  idleUnits: 0,
  idleAt: null,
};

// True while any key is still down. Derived, so it cannot disagree with the
// count.
const keyIsHeld = () => metroEntry.held > 0;

// Held notes grow on their own clock, ticking one danta (an eighth of a beat)
// at a time. Each entry accumulates how much time it has actually been held,
// in timing units, rather than counting ticks — so setTimeout drift and a BPM
// change part-way through a hold both come out right.
const heldPromotions = new Map();
// The staff reads this to draw a held note as a length bar (see state.holding).
state.holding = heldPromotions;
let holdTimer = null;

// LIVE ENTRY (state.entering). Starts at the first key, stays on while keys
// keep coming, and ends ENTRY_SETTLE_MS after the last key comes up — at which
// point the page reflows once into its normal spacing, the way Logic tidies
// the score when recording stops rather than on every note.
// ponytail: fixed 1.5 s settle, make it a setting if players pause longer mid-phrase.
const ENTRY_SETTLE_MS = 1500;
let settleTimer = null;
function touchEntry(from) {
  if (!state.entering) { state.entering = true; state.entryFrom = from ?? totalUnits(); }
  clearTimeout(settleTimer);
  settleTimer = null;
  if (heldPromotions.size) return;
  settleTimer = setTimeout(() => {
    settleTimer = null;
    if (heldPromotions.size) return;
    state.entering = false;
    renderSoon();
  }, ENTRY_SETTLE_MS);
}
let holdLast = 0;

// THE TAKE'S GRID — where a key lands is decided by WHEN it was pressed against
// the metronome, the way a DAW records against its bar, not by adding up the
// lengths of everything played before it. `units` is the written position at
// wall time `at`, counted at `beat` ms a beat. Chaining durations let every
// note's rounding carry into the next (hold 4.6 dantas, rest 3.4, and the
// staff ran 0.4 of a danta ahead of the clicks per note); measuring each onset
// from one origin cannot drift. Only under metro fill, the one mode that
// writes the silence a placed onset needs. Rebased on every clock tick so a
// tempo change applies from where it happened.
let grid = null;
let lastClickAt = null;
const TAKE_IDLE_BEATS = 8;
const gridPos = t => grid.units + ((t - grid.at) / grid.beat) * TIME_UNITS_PER_BEAT;
const totalUnits = () => state.notes.reduce((u, n) => u + unitsOfNote(n), 0);

// INPUT QUANTIZE, as Logic's quantize does it: only where a note STARTS is
// rounded to the chosen grid. Its length stays as played (to the danta), so
// the end moves with the start — Logic's Q-Length is 0 by default — and a
// stab shorter than the grid stays short. A danta (1) is the finest the notation writes,
// so it is "off"; praya (2), vasu (4) and bindu (8) are the coarser grids. At
// fast tempos half a danta is under 32 ms, tighter than a player's hands, and
// the staff filled with praya·danta splits nobody meant.
// And, as in Logic, it is NON-DESTRUCTIVE: every recorded note keeps its raw
// edges in `note.take` ({id, from, on, off, at, min}, absolute timing units on
// the take's clock), so requantizeTakes() can re-snap a take at any grid —
// including back to off — after it was played. See requantizeTakes().
const quantum = () => (QUANTIZE_GRIDS.includes(state.quantize) ? state.quantize : 1);
// The raw onset of the key closeMetronomeSilence() just placed, waiting for
// startHoldPromotion() to learn which note it became.
let pendingRaw = null;
let takeSeq = 0;
const snap = (u, q = quantum()) => Math.round(u / q) * q;
// Where a played note ENDS on the staff: its key-up, moved by however far
// quantize moved its start, then to the danta. Off, nothing is moved and
// both edges just round to the danta, as before.
const quantizedEnd = (on, off, q = quantum(), s, r) => Math.round(off + qMove(on, q, s, r));
// How far quantize moves a raw onset, as Logic's Q-Range and Q-Strength
// define it: the distance to the nearest grid line; nothing if Range leaves
// the note out (positive: only notes farther than Range move; negative: only
// notes within it); and only Strength % of the way. Off moves nothing.
// `s` and `r` default to the Edit menu's; a box's own (state.boxQ) overrides.
function qMove(on, q = quantum(), s = state.qStrength, r = state.qRange) {
  if (q <= 1) return 0;
  const d = snap(on, q) - on;
  if (!QUANTIZE_RANGES.includes(r)) r = 0;
  if ((r > 0 && Math.abs(d) <= r) || (r < 0 && Math.abs(d) > -r)) return 0;
  if (!QUANTIZE_STRENGTHS.includes(s)) s = 100;
  return (d * s) / 100;
}
// Where a played note STARTS on the staff: moved by quantize, then to the danta.
const qOn = (on, q = quantum(), s, r) => Math.round(on + qMove(on, q, s, r));

// The shortest single glyph the notation has — a danta, one unit. Derived
// rather than written as 1 so that adding a shorter SOUND lowers the floor with
// it instead of leaving a value nothing can play.
const MIN_HOLD_UNITS = Math.max(1, Math.min(
  ...Object.values(SOUND).map(v => Math.round(v.dur * TIME_UNITS_PER_BEAT)),
));

const beatMs = () => beatSeconds(state.bpm) * 1000;

// How long ONE BEAT is for ENTRY — how long a key has to be held to earn a
// bindu, and how long a gap has to be to earn a bindu rest. See ENTRY_BEAT_MS
// for why that is a flat second with no metronome running and the tempo when
// there is one.
export const entryBeatMs = () => (state.metroOn ? beatMs() : ENTRY_BEAT_MS);

const holdTickMs = () => (entryBeatMs() / TIME_UNITS_PER_BEAT) * HOLD_TICK_UNITS;
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function stopHoldClock() {
  if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
}

// ONE UNDO STEP PER PLAYED PHRASE, as Logic undoes a recording pass. While
// live entry is on (state.entering: from the first key until ENTRY_SETTLE_MS
// after the last one comes up) no further snapshot is taken, so Ctrl+Z takes
// back the whole phrase. It used to snapshot every key, and twice for a key
// whose rests went in first: a 60-key take filled the 120-deep stack on its
// own, pushed every earlier edit out of reach, and still could not be undone
// to before it. `snapTaken` marks the one snapshot the FIRST key of a phrase
// takes when closeMetronomeSilence() writes its rests ahead of addNote().
let snapTaken = false;
function entrySnap() {
  if (state.entering || snapTaken) return;
  pushHist();
  snapTaken = true;
}

// `head` and `oct` default to the sidebar/selector state, but the keyboard
// passes both explicitly: the letter row decides the sthayi, and Shift decides
// whether the goli is filled.
export function addNote(svi, {
  playSound = true, sym = state.sym, head = state.head, oct = state.oct, vel = null,
} = {}) {
  // Counting in: the key is heard, nothing is written — recording opens on the
  // downbeat after the count (startTakeAt()), as Logic's count-in does.
  if (state.countingIn) {
    snapTaken = false;
    if (playSound) pluck(freqOf(semiOf(svi, head), oct));
    return null;
  }
  entrySnap();
  snapTaken = false;
  state.preset = null;
  const symKey = SOUND[sym] ? sym : 'bindu';
  const sd = SOUND[symKey];
  const note = {
    type: 'note',
    svaraIndex: svi,
    oct,
    head,
    sym:  symKey,
    dot:  false,
    dur:  sd.dur,
    deco: sd.deco,
  };
  // How hard the key was struck, kept only when a KEYBOARD said so. A note
  // typed or clicked has no dynamic to record, and writing a default onto it
  // would make every score claim a dynamic it never played. Saved files carry
  // the field verbatim, so a recorded take exports with its dynamics intact.
  if (vel != null) note.vel = Math.max(1, Math.min(127, Math.round(vel)));
  state.notes.push(note);
  // semiOf() and nothing else — the notehead a note is DRAWN with is what it
  // sounds, and there is one function that answers that.
  //
  // This used to recompute the rule inline and got `head: 'auto'` wrong: it
  // treated auto as hollow, while notation.js, the inspector and playback all
  // read it as SVARAS[svi].filled. Ri and Da are the only two svaras whose
  // auto notehead IS filled — the base scale is Mayamalavagowla — so this
  // struck exactly R and D and nothing else, sounding R2/D2 on entry for a
  // note drawn as R1/D1 and played back as R1/D1.
  if (playSound) pluck(freqOf(semiOf(svi, head), oct));
  const index = state.notes.length - 1;
  state.hlIndex = index;
  renderSoon();
  // Only un-flash THIS note: in a fast run an earlier note's timer otherwise
  // clears the newest one's flash early and costs an extra render per key.
  setTimeout(() => { if (state.hlIndex === index) { state.hlIndex = null; renderSoon(); } }, 230);
  return index;
}

// ---- chords ----------------------------------------------------------------
//
// A chord is one note with more pitches on it (config.js pitchesOf()).

const semisOf = p => 12 * p.oct + semiOf(p.svaraIndex, p.head);

// Write a note's other pitches: one of each, six in all, no list when none is left.
function setChord(note, list) {
  const seen = new Set([semisOf(note)]);
  const chord = list.filter(p => !seen.has(semisOf(p)) && seen.add(semisOf(p))).slice(0, MAX_CHORD - 1);
  if (chord.length) note.chord = chord; else delete note.chord;
}

// Its other pitches once its own goes to (svaraIndex, oct): each the same number of
// svaras along. Null when that would take one of them off the three sthayis.
export function shiftedChord(note, svaraIndex, oct) {
  const steps = oct * 7 + svaraIndex - stepOf(note);
  const out = (note.chord || []).map(p => {
    const s = stepOf(p) + steps;
    const svi = ((s % 7) + 7) % 7;
    return { ...p, svaraIndex: svi, oct: Math.floor(s / 7), head: hasVariant(svi) ? p.head : 'o' };
  });
  return out.every(p => p.oct >= -1 && p.oct <= 1) ? out : null;
}
const offStaff = () => { scoreHint('That would take a note of the chord off the staff.'); return false; };

export function addToChord(index, { svaraIndex, oct, head, vel = null }) {
  const note = state.notes[index];
  if (note?.type !== 'note') return false;
  const p = { svaraIndex, oct, head, ...(vel == null ? {} : { vel }) };
  if (pitchesOf(note).some(q => semisOf(q) === semisOf(p))) return false;
  if (pitchesOf(note).length >= MAX_CHORD) { scoreHint(`A chord holds ${MAX_CHORD} notes.`); return false; }
  pushHist();
  setChord(note, [...(note.chord || []), p]);
  state.preset = null;
  render();
  return true;
}

// Take pitch `k` (of pitchesOf) out. The last one left is the note itself.
export function removeFromChord(index, k) {
  const note = state.notes[index];
  if (!note?.chord || !pitchesOf(note)[k]) return false;
  pushHist();
  const rest = [...note.chord];
  if (k) rest.splice(k - 1, 1);
  else {
    const { svaraIndex, oct, head, vel } = rest.shift();
    Object.assign(note, { svaraIndex, oct, head }, vel == null ? {} : { vel });
  }
  setChord(note, rest);
  state.preset = null;
  render();
  return true;
}

// A key went down: does it belong to a chord? Asked before closeMetronomeSilence(),
// which would end the note it joins. Null: no, write a note of its own.
//   - keys pressed within CHORD_MS of the first, that one still down, are one chord,
//     and it lasts until the last of them comes up;
//   - with the Chord tile on (state.chordPick) every key joins the picked note, and
//     nothing is written or held (index null).
const CHORD_MS = 50;
let press = null;       // the last note key: { note, index, at, keys, stop }
let pressStamp = null;  // when the key being handled went down
const keyUp = (p, at) => { p.keys -= 1; if (!p.keys) p.stop(at); };
export function joinChord(p, pressedAt) {
  pressStamp = keyAt(pressedAt);
  if (state.chordPick) {
    if (state.chordPick() < 0) scoreHint('Write a note first, then add the rest of its chord.');
    else addToChord(state.chordPick(), p);
    return { index: null, stop: () => {} };
  }
  const first = press;
  if (!first?.keys || state.countingIn || state.notes[first.index] !== first.note
    || pressStamp - first.at > CHORD_MS) return null;
  first.keys += 1;
  setChord(first.note, [...(first.note.chord || []), p]);
  renderSoon();
  return { index: first.index, stop: at => keyUp(first, at) };
}

// A held key's EXACT length, in dantas. The head is the largest glyph that
// fits and `dur` is the whole hold, so 11 dantas is drawn bindu + praya + danta
// (the layout's greedy walk) and plays 11 dantas — nothing is rounded away.
function setHeldUnits(index, units) {
  const note = state.notes[index];
  if (!note || note.type !== 'note') return;
  if (writeUnits(note, units)) renderSoon();
}

function writeUnits(note, units) {
  const dur = units / TIME_UNITS_PER_BEAT;
  if (note.dur === dur) return false;
  const g = glyphFor(units);
  note.sym = g.sym;
  note.dot = g.dot;
  note.deco = SOUND[g.sym].deco;
  note.dur = dur;
  return true;
}

// Edit a note's played length from the inspector. Durations are stored in the
// same eighth-beat units used by notation and playback, so arbitrary values
// still reflow cleanly across boxes and remain undoable.
export function setNoteDuration(index, beats) {
  const note = state.notes[index];
  const n = Math.round(Number(beats) * TIME_UNITS_PER_BEAT) / TIME_UNITS_PER_BEAT;
  if (!note || !Number.isFinite(n) || n <= 0 || n > 64 || note.dur === n) return false;
  return resize(index, { dur: n });
}

// Change a note's length inside its section (see holdAnchor). The SAME object
// is kept: the section panel holds on to it.
function resize(index, patch) {
  const note = state.notes[index];
  const notes = state.notes.slice();
  const anchor = anchorAfter(notes, unitsBefore(index));
  notes[index] = { ...note, ...patch };         // a stand-in while the section is checked
  if (!holdAnchor(notes, anchor, index + 1)) return sectionFull();
  pushHist();                                   // before the note itself changes, or undo keeps the new length
  notes[index] = Object.assign(note, patch);
  state.notes.splice(0, state.notes.length, ...notes);
  state.preset = null;
  render();
  return true;
}

// The palette's Chukki dropped on a note or a written rest: half as long again,
// or back to plain. Danta has nothing half its size, so it takes none.
export function toggleChukki(index) {
  const n = state.notes[index];
  const sound = n && (n.type === 'rest' ? REST_MAP[n.sym] : n.sym);
  if (!sound) return false;
  if (!DOTTABLE.includes(sound)) { scoreHint('Danta takes no chukki.'); return false; }
  const dot = !n.dot;
  return resize(index, { dot, dur: SOUND[sound].dur * (dot ? DOT_MULT : 1) });
}

// ---- a section keeps its length ------------------------------------------
//
// An edit inside one section (division) must not move the sections after it.
// The first note of the NEXT section is the anchor. After an edit, whatever it
// moved is put back with silence inside the edited section: rests are added at
// its end when it got shorter, and when it got longer the rests after the edit
// are taken up — the notes in between slide into that silence and nothing past
// the section moves. No silence left to take: the section is full, refused.
// The last section has no anchor, so writing at the end still just grows.
function anchorAfter(notes, unit) {
  const cap = boxUnits();
  const end = (Math.floor(unit / cap) + 1) * cap;
  let at = 0;
  for (const n of notes) {
    if (at >= end) return { note: n, at };
    at += unitsOfNote(n);
  }
  return null;
}

const startOf = (notes, i) => notes.slice(0, i).reduce((u, n) => u + unitsOfNote(n), 0);

// The silence between index `lo` and the anchor: how far the section can grow.
function slack(notes, anchor, lo) {
  if (!anchor) return Infinity;
  const i = notes.indexOf(anchor.note);
  let pool = 0;
  for (let j = lo; j < i; j++) if (notes[j].type === 'rest') pool += unitsOfNote(notes[j]);
  return pool;
}

function holdAnchor(notes, anchor, lo) {
  const i = anchor ? notes.indexOf(anchor.note) : -1;
  if (i < 0) return true;
  const d = startOf(notes, i) - anchor.at;
  if (d < 0) notes.splice(i, 0, ...padRests(-d, startOf(notes, i) % TIME_UNITS_PER_BEAT));
  if (d <= 0) return true;
  if (slack(notes, anchor, lo) < d) return false;
  // Whole rests, nearest the anchor first; what is taken past d goes back as rests.
  const take = [];
  let pool = 0;
  for (let j = i - 1; j >= lo && pool < d; j--) {
    if (notes[j].type === 'rest') { take.push(j); pool += unitsOfNote(notes[j]); }
  }
  const low = take[take.length - 1];
  for (const j of take) notes.splice(j, 1);
  if (pool > d) notes.splice(low, 0, ...padRests(pool - d, startOf(notes, low) % TIME_UNITS_PER_BEAT));
  return true;
}

// CONNECT arcs belong to two NOTES, but are stored as a count from the first to
// the second (`slur`), so any edit that adds, removes or reorders notes has to
// count them again. Call after pushHist(), with the list as it was and as it is
// going to be; `moved` is [note, its replacement] when a drag swapped the object.
// An arc that lost either end goes.
function keepArcs(old, notes, moved = []) {
  const now = n => notes.indexOf(n === moved[0] ? moved[1] : n);
  const arcs = [];
  old.forEach((n, i) => {
    const end = slurEnd(old, i);
    if (end >= 0) arcs.push([now(n), now(old[end])]);
  });
  old.forEach(n => { delete n.slur; });
  if (moved[1]) delete moved[1].slur;
  for (const [x, y] of arcs) {
    if (x < 0 || y < 0) continue;
    const a = Math.min(x, y), b = Math.max(x, y);   // dragged past each other
    notes[a].slur = notes.slice(a + 1, b + 1).filter(n => n.type === 'note').length;
  }
}

function commit(notes, moved) {
  pushHist();
  keepArcs(state.notes, notes, moved);
  state.notes.splice(0, state.notes.length, ...notes);
  state.preset = null;
  render();
  return true;
}

function sectionFull() {
  scoreHint('This section is full — remove or shorten something in it first.');
  return false;
}

// A short line at the bottom of the window, gone after a few seconds.
let hintTimer = null;
export function scoreHint(text, ok = false) {
  const el = document.getElementById('hint');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('ok', ok);   // red says no; ok is just news
  el.hidden = false;
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { el.hidden = true; }, 3000);
}

// ---- editing a note from the section roll ------------------------------
//
// The roll is a piano roll over a division: a block's height is its pitch, its
// width the length it plays, and its left edge the silence in front of it. So
// three things can be dragged, and all three end here — one place per question,
// the way setNoteDuration() is the one answer to "how long".
//
// The internals below do NOT push history or render. A single drag can change
// pitch and position at once, and two snapshots for one gesture would take two
// undos to put back; the exported wrappers each take one snapshot and the
// combined moveNote() takes exactly one for the pair.

const unitsOfNote = n => Math.round((Number(n.dur) || 0) * TIME_UNITS_PER_BEAT);

const unitsBefore = index => state.notes
  .slice(0, index)
  .reduce((u, n) => u + unitsOfNote(n), 0);

// Whether a pitch is one the staff can write, and one this note is not
// already at. Asked BEFORE any snapshot is taken: pushHist() clears the redo
// stack, so pushing for an edit that turns out to be a no-op throws away a
// perfectly good redo and leaves an undo that undoes nothing.
function pitchChanges(note, svaraIndex, oct) {
  const svi = Number(svaraIndex);
  const o = Number(oct);
  if (!Number.isInteger(svi) || svi < 0 || svi > 6) return false;
  if (!Number.isInteger(o) || o < -1 || o > 1) return false;
  if (!shiftedChord(note, svi, o)) return offStaff();
  return note.svaraIndex !== svi || note.oct !== o;
}

function applyPitch(note, svaraIndex, oct) {
  const svi = Number(svaraIndex);
  const o = Number(oct);
  if (!pitchChanges(note, svi, o)) return false;
  const chord = shiftedChord(note, svi, o);
  note.svaraIndex = svi;
  note.oct = o;
  // A notehead the new svara cannot take is dropped rather than carried: Sa
  // and Pa have no lowered form, so a filled goli dragged onto one would be
  // drawn as a variant and sounded as the natural.
  if (!hasVariant(svi) && note.head === 'f') note.head = 'o';
  setChord(note, chord);
  return true;
}

// Move a note along the clock by editing the SILENCE in front of it.
//
// The score is a sequence — a note has no x of its own, only the durations
// stacked up before it — so there is nothing to write a new position into.
// What there is, is the gap: dragging right inserts rests, dragging left takes
// them back out, and the note travels because the gap changed size. Both
// directions go through padRests(), the same writer the metronome fill uses,
// so silence placed by a drag is beat-aligned exactly like silence played in.
//
// It STOPS at the previous note. There is no silence there to absorb, and
// swallowing a note to make room would delete music to satisfy a drag. The
// applied delta is returned rather than the requested one, so the caller can
// draw the wall instead of pretending the note moved.
//
// Everything after the note shifts with it. That is inherent to a sequence and
// is not hidden: the roll slides the downstream blocks during the drag.
// How far the note could actually go, without moving anything. The drag reads
// this on every pointermove to clamp its own preview, so the block stops
// against the previous note on screen at the same place it would stop in the
// score — a preview that slides past the wall and snaps back on release is
// just a lie told for the length of a gesture.
export function nudgeRoom(index, delta) {
  const notes = state.notes;
  const d = Math.round(Number(delta));
  if (!notes[index] || !Number.isFinite(d) || d === 0) return 0;
  // Right: only as far as the silence after it in its own section.
  if (d > 0) return Math.min(d, slack(notes, anchorAfter(notes, unitsBefore(index)), index + 1));
  let start = index;
  let pool = 0;
  while (start > 0 && notes[start - 1].type === 'rest' && pool < -d) {
    pool += unitsOfNote(notes[start - 1]);
    start -= 1;
  }
  const room = Math.min(-d, pool);
  return room ? -room : 0;          // never -0, which reads back as a move
}

function applyNudge(index, delta) {
  const notes = state.notes;
  const note = notes[index];
  const d = Math.round(Number(delta));
  if (!note || !Number.isFinite(d) || d === 0) return 0;

  if (d > 0) {
    const rests = padRests(d, unitsBefore(index) % TIME_UNITS_PER_BEAT);
    if (!rests.length) return 0;
    notes.splice(index, 0, ...rests);
    return d;
  }

  // Walk back over the silence immediately in front of the note, gathering
  // whole rests until there is enough to cover the drag or a note stops it.
  const want = -d;
  let start = index;
  let pool = 0;
  while (start > 0 && notes[start - 1].type === 'rest' && pool < want) {
    pool += unitsOfNote(notes[start - 1]);
    start -= 1;
  }
  if (pool <= 0) return 0;
  const take = Math.min(want, pool);
  // The rests are re-written rather than trimmed: what stays behind has to be
  // legal silence — real symbols, aligned to where it now begins — and a rest
  // whose dur no longer matches its glyph would draw one value and play another.
  const keep = pool - take;
  const repl = keep ? padRests(keep, unitsBefore(start) % TIME_UNITS_PER_BEAT) : [];
  notes.splice(start, index - start, ...repl);
  return -take;
}

// Drag a block up or down: same note, different rung.
export function setNotePitch(index, svaraIndex, oct) {
  const note = state.notes[index];
  if (!note || note.type !== 'note') return false;
  if (!pitchChanges(note, svaraIndex, oct)) return false;
  pushHist();
  applyPitch(note, svaraIndex, oct);
  state.preset = null;
  render();
  return true;
}

// One rung up (dir 1) or down (-1) on the staff's own ladder, skipping the
// dead rung (the magic line and its octave echoes) the way noteY() does.
// Null at the edge of the three sthayis. Pure; tests/pitch.test.mjs drives it.
export function stepRung(svaraIndex, oct, dir) {
  let pos = oct * 8 + SVARA_RUNG[svaraIndex] + dir;
  if (((pos % 8) + 8) % 8 === 3) pos += dir;
  if (pos < -8 || pos > 15) return null;
  const o = Math.floor(pos / 8);
  return { svaraIndex: SVARA_RUNG.indexOf(pos - o * 8), oct: o };
}

// ---- the whole section at once (arrow keys with no note selected) ----------

// Indices of everything that STARTS in the section (division) holding `at`.
function sectionIndices(at) {
  const cap = boxUnits();
  const from = Math.floor(at / cap) * cap;
  const out = [];
  let u = 0;
  state.notes.forEach((n, i) => { if (u >= from && u < from + cap) out.push(i); u += unitsOfNote(n); });
  return out;
}

// Section copy and paste (Ctrl+C / Ctrl+V with a section open). The copy is a
// WHOLE section — everything that starts in it, padded with rests to its full
// length — and a paste inserts it right after the open section, so the score
// after it moves along by exactly whole sections and no section is cut.
// ponytail: a note tied over the copied section's end is copied whole, so that
// paste runs past one section; trim it if that turns out to matter.
// clip: { kind: 'note', items: [one or several] } or { kind: 'section', items: [...] }.
let clip = null;
const bare = n => { const { take, slur, ...rest } = n; return rest; };  // a take and an arc stay with the original

// Ctrl+C on a note or rest you clicked: that one symbol.
export function copyItem(index) {
  if (!state.notes[index]) return false;
  clip = { kind: 'note', items: [bare(state.notes[index])] };
  scoreHint('Copied — click where it should follow and press Ctrl+V.', true);
  return true;
}

// Ctrl+V. A copied symbol goes right after the note `index` (or, with none
// selected, after the last note of the open section), kept inside its section
// like a drop. A copied section goes in whole after the open one. Returns the
// pasted symbol, so it can become the selection and the next paste follows it.
// Several notes: from the first to the last, with silence where a note that was
// not selected stood, so the rhythm comes along.
export function copyNotes(indexes) {
  const items = [];
  let end = null;
  let at = 0;
  state.notes.forEach((n, i) => {
    if (indexes.includes(i)) {
      if (end != null && at > end) items.push(...padRests(at - end, end % TIME_UNITS_PER_BEAT));
      items.push(bare(n));
      end = at + unitsOfNote(n);
    }
    at += unitsOfNote(n);
  });
  if (!items.length) return false;
  clip = { kind: 'note', items };
  scoreHint(`${indexes.length} notes copied — click where they should follow and press Ctrl+V.`, true);
  return true;
}
// What was pasted, as a list, or false.
export function paste(at, index = -1) {
  if (!clip) return false;
  if (clip.kind === 'section') return pasteSection(at);
  const notes = state.notes;
  let u;
  if (index >= 0) u = unitsBefore(index) + unitsOfNote(notes[index]);
  else {
    const last = sectionIndices(at).reverse().find(i => notes[i].type === 'note');
    u = last != null ? unitsBefore(last) + unitsOfNote(notes[last]) : Math.floor(at / boxUnits()) * boxUnits();
  }
  // It belongs to that section: landing past its end would push the next one.
  const sec = index >= 0 ? unitsBefore(index) : at;
  if (u >= (Math.floor(sec / boxUnits()) + 1) * boxUnits()) return sectionFull();
  const puts = clip.items.map(n => ({ ...n }));
  const putAt = s => puts.reduce((out, put) => {
    const next = out && insertInSection(out, s, put);
    s += unitsOfNote(put);
    return next;
  }, notes);
  const out = putAt(u) ?? putAt(silenceStart(notes, u));
  if (!out) return sectionFull();
  commit(out);
  return puts;
}

export function copySection(at) {
  const items = sectionIndices(at).map(i => bare(state.notes[i]));
  if (!items.length) return false;
  const u = items.reduce((t, n) => t + unitsOfNote(n), 0);
  const cap = boxUnits();
  if (u % cap) items.push(...padRests(cap - (u % cap), u % TIME_UNITS_PER_BEAT));
  clip = { kind: 'section', items };
  scoreHint('Section copied — open another section and press Ctrl+V to paste it after.', true);
  return true;
}

function pasteSection(at) {
  const cap = boxUnits();
  const start = Math.floor(at / cap) * cap;
  const own = sectionIndices(at);
  const ownLen = own.reduce((t, i) => t + unitsOfNote(state.notes[i]), 0);
  if (!own.some(i => state.notes[i].type === 'note') && (!own.length || ownLen === cap)) {
    // An empty section (all rests, or a new row past the music): fill it.
    const notes = state.notes.slice();
    const total = notes.reduce((t, n) => t + unitsOfNote(n), 0);
    if (total < start) notes.push(...padRests(start - total, total % TIME_UNITS_PER_BEAT));
    notes.splice(own.length ? own[0] : notes.length, own.length, ...clip.items.map(n => ({ ...n })));
    return commit(notes);
  }
  const end = (Math.floor(at / cap) + 1) * cap;
  const len = clip.items.reduce((t, n) => t + unitsOfNote(n), 0);
  const notes = state.notes.slice();
  let u = 0;
  let i = 0;
  while (i < notes.length && u < end) u += unitsOfNote(notes[i++]);
  if (u < end) notes.push(...padRests(end - u, u % TIME_UNITS_PER_BEAT));  // after the last section
  notes.splice(u < end ? notes.length : i, 0, ...clip.items.map(n => ({ ...n })));
  // After commit() has taken the undo snapshot, so undo puts them back too.
  commit(notes);
  // Marks and breaks after the paste move with the music.
  const later = b => (b.unit >= end ? { ...b, unit: b.unit + len } : b);
  state.bars = (state.bars || []).map(later);
  state.numerals = (state.numerals || []).map(later);
  state.breaks = (state.breaks || []).map(o => (o >= end / cap ? o + len / cap : o));
  render();
  return true;
}

// Alt+↑/↓: the note at `index` one svara higher or lower, sounded so the move
// is heard. One keypress, one undo.
export function stepNotePitch(index, dir) {
  const note = state.notes[index];
  if (!note || note.type !== 'note') return false;
  const to = stepRung(note.svaraIndex, note.oct, dir);
  if (!to || !setNotePitch(index, to.svaraIndex, to.oct)) return false;
  pitchesOf(note).forEach(p => pluck(freqOf(semiOf(p.svaraIndex, p.head), p.oct)));
  return true;
}

// Flip the notehead — the natural against its chromatic variant. This is what
// a shared rung costs and what pays it back: R1 and R2 sit on the same line of
// the roll because they sit on the same line of the staff, so the panel has to
// offer the distinction the notehead makes.
export function setNoteHead(index, head) {
  const note = state.notes[index];
  const h = head === 'f' ? 'f' : 'o';
  if (!note || note.type !== 'note') return false;
  if (h === 'f' && !hasVariant(note.svaraIndex)) return false;
  if (isFilled(note.svaraIndex, note.head) === (h === 'f')) return false;
  pushHist();
  note.head = h;
  setChord(note, note.chord || []);   // it may now be a pitch the chord already has
  state.preset = null;
  render();
  return true;
}

// Drag a block sideways. Returns the units it actually moved.
export function nudgeNote(index, delta) {
  const note = state.notes[index];
  const room = note ? nudgeRoom(index, delta) : 0;
  if (!room) return 0;
  const anchor = anchorAfter(state.notes, unitsBefore(index));
  pushHist();
  const moved = applyNudge(index, room);
  holdAnchor(state.notes, anchor, state.notes.indexOf(note) + 1);
  state.preset = null;
  render();
  return moved;
}

// One drag, one undo. The pitch is applied first: applyNudge() splices rests in
// front of the note, so doing it the other way round would leave `index`
// pointing at a rest that has just been inserted.
export function moveNote(index, { svaraIndex = null, oct = null, delta = 0 } = {}) {
  const note = state.notes[index];
  if (!note || note.type !== 'note') return false;
  const willPitch = svaraIndex != null
    && pitchChanges(note, svaraIndex, oct == null ? note.oct : oct);
  const willMove = nudgeRoom(index, delta);
  if (!willPitch && !willMove) return false;
  const anchor = anchorAfter(state.notes, unitsBefore(index));
  pushHist();
  if (willPitch) applyPitch(note, svaraIndex, oct == null ? note.oct : oct);
  if (willMove) {
    applyNudge(index, willMove);
    holdAnchor(state.notes, anchor, state.notes.indexOf(note) + 1);
  }
  state.preset = null;
  render();
  return true;
}

// Index a note would be inserted at to start at `unit` on the clock. A point
// inside a note goes to whichever of its edges is nearer.
export function insertIndexAt(notes, unit) {
  let at = 0;
  for (let i = 0; i < notes.length; i++) {
    const len = unitsOfNote(notes[i]);
    if (unit <= at) return i;
    if (unit < at + len) return unit - at < len / 2 ? i : i + 1;
    at += len;
  }
  return notes.length;
}

// Drag-and-drop on the sheet: put `item` at `unit`. The notes after it in the
// same section slide into that section's silence; later sections do not move
// (see holdAnchor), and a full section refuses. With `from`, the note at that
// index is MOVED and given the pitch `item` carries: it leaves silence where it
// was, so its old section keeps its length too. A drop past the written music
// pads the gap with rests, so the note lands where it was dropped. One gesture,
// one undo.
export function placeAt(item, unit, from = null) {
  const notes = state.notes.slice();
  const old = from != null ? notes[from] : null;
  const u = Math.max(0, Math.round(Number(unit) || 0));
  let put = item;
  if (from != null) {
    const moving = notes[from];
    if (!moving || moving.type !== 'note') return false;
    const start = unitsBefore(from);
    const len = unitsOfNote(moving);
    const chord = shiftedChord(moving, item.svaraIndex, item.oct);
    if (!chord) return offStaff();
    put = { ...moving, svaraIndex: item.svaraIndex, oct: item.oct, head: item.head };
    setChord(put, chord);
    // Dropped back on itself: only the pitch can change, nothing moves.
    if (u >= start && u <= start + len) {
      if (put.svaraIndex === moving.svaraIndex && put.oct === moving.oct
        && put.head === moving.head) return false;
      notes[from] = put;
      return commit(notes, [moving, put]);
    }
    notes.splice(from, 1, ...padRests(len, start % TIME_UNITS_PER_BEAT));
  }
  // Where it is dropped; if the section has no room there, as far back into
  // the silence right before it as that silence goes (never past the section's
  // start) — a bindu dropped on a short rest fills the longer rest before it.
  const out = insertInSection(notes, u, put)
    ?? insertInSection(notes, silenceStart(notes, u), put);
  return out ? commit(out, old ? [old, put] : undefined) : sectionFull();
}

// The same drop in the section's roll, where a beat is a PLACE: silence as long as
// `item` is filled where it stands and nothing else moves. With a note in the way
// it is placeAt()'s insert.
export function fillAt(item, unit) {
  const end = unit + unitsOfNote(item);
  const notes = [];
  let at = 0;
  let put = false;
  for (const n of state.notes) {
    const from = at;
    at += unitsOfNote(n);
    const under = at > unit && from < end;
    if (under && n.type !== 'rest') return placeAt(item, unit);
    if (!under) { notes.push(n); continue; }
    if (from < unit) notes.push(...padRests(unit - from, from % TIME_UNITS_PER_BEAT));
    if (!put) notes.push(item);
    put = true;
    if (at > end) notes.push(...padRests(at - end, end % TIME_UNITS_PER_BEAT));
  }
  if (!put) notes.push(...padRests(unit - at, at % TIME_UNITS_PER_BEAT), item);   // past the music
  return commit(notes);
}

// Start of the run of rests that ends at (or runs through) `u`, inside the
// section holding `u`; `u` itself when there is none.
function silenceStart(notes, u) {
  const from = Math.floor(u / boxUnits()) * boxUnits();
  let s = 0;
  let run = null;
  for (const n of notes) {
    if (s >= u) break;
    run = n.type === 'rest' ? (run ?? s) : null;
    s += unitsOfNote(n);
  }
  return run == null ? u : Math.max(run, from);
}

// `put` at unit `u`, kept inside its section (holdAnchor). A copy of
// `notes` with it in, or null when the section has no room.
function insertInSection(base, u, put) {
  const notes = base.slice();
  const anchor = anchorAfter(notes, u);
  // Inside a rest: split it there, so the note starts at u and the silence
  // after it is what holdAnchor takes up.
  {
    let s = 0;
    const r = notes.findIndex(n => { const inside = u > s && u < s + unitsOfNote(n); s += unitsOfNote(n); return inside; });
    if (r >= 0 && notes[r].type === 'rest') {
      const rs = startOf(notes, r);
      notes.splice(r, 1, ...padRests(u - rs, rs % TIME_UNITS_PER_BEAT),
        ...padRests(rs + unitsOfNote(notes[r]) - u, u % TIME_UNITS_PER_BEAT));
    }
  }
  let idx = insertIndexAt(notes, u);
  if (idx === notes.length) {
    const total = notes.reduce((t, n) => t + unitsOfNote(n), 0);
    // Past the music, snap to the symbol's own value (at most a division), so a
    // Maguru dropped on an empty 4/4 staff starts the division instead of
    // being split across its line behind a run of odd rests.
    const grid = Math.max(1, Math.min(boxUnits(), unitsOfNote(put)));
    const at = Math.max(total, Math.floor(u / grid) * grid);
    if (at > total) notes.push(...padRests(at - total, total % TIME_UNITS_PER_BEAT));
    idx = notes.length;
  }
  notes.splice(idx, 0, put);
  return holdAnchor(notes, anchor, idx + 1) ? notes : null;
}

// Delete row i of the sheet (Layout ▸ Delete row): every note and rest that
// STARTS on it goes, and the music after closes up — repeat marks and breaks
// after it move up with it. An empty row left by New row just takes one away.
// ponytail: a note tied over the row's end goes whole, and a repeat pair cut in
// half leaves an inert brace; trim/merge them if that turns out to matter.
export function deleteRow(i) {
  const row = scoreRows()[i];
  if (!row || !row.boxes.length) return false;
  const first = row.boxes[0], last = row.boxes[row.boxes.length - 1];
  const from = first.at, to = last.at + boxUnits();
  let u = 0, removed = 0;
  const keep = [];
  for (const n of state.notes) {
    const len = unitsOfNote(n);
    if (u >= from && u < to) removed += len; else keep.push(n);
    u += len;
  }
  if (!removed) {
    if (!state.extraRows) return false;
    state.extraRows--;
    render();
    return true;
  }
  pushHist();
  keepArcs(state.notes, keep);
  state.notes.splice(0, state.notes.length, ...keep);
  const closeUp = marks => (marks || []).filter(b => b.unit < from || b.unit >= to)
    .map(b => (b.unit >= to ? { ...b, unit: b.unit - removed } : b));
  state.bars = closeUp(state.bars);
  state.numerals = closeUp(state.numerals);
  const gone = last.ord - first.ord + 1;
  state.breaks = (state.breaks || []).filter(o => o < first.ord || o > last.ord)
    .map(o => (o > last.ord ? o - gone : o));
  state.preset = null;
  render();
  return true;
}

// Delete from the roll. A NOTE becomes the silence it was taking up, so nothing
// after it moves; a REST is taken out and the music closes over it — which is
// the only thing deleting silence can mean in a sequence.
// THE SHEET'S RAGA (config.js useRaga). Every note still on 'auto' is written
// out first, so nothing already on the page changes sound. One undo.
export function setRaga(r, tonesOff = null) {
  pushHist();
  for (const n of state.notes) {
    if (n.type !== 'note') continue;
    const fixed = p => (isFilled(p.svaraIndex, p.head) ? 'f' : 'o');
    n.head = fixed(n);
    if (n.chord) n.chord = n.chord.map(p => ({ ...p, head: fixed(p) }));
  }
  state.raga = r;
  state.tonesOff = tonesOff;
  render();
  return true;
}

// CONNECT: an arc from note `a` to note `b` (either order). Connecting the
// same two again takes the arc off. One undo.
export function connectNotes(a, b) {
  if (a > b) [a, b] = [b, a];
  const notes = state.notes;
  if (a === b || notes[a]?.type !== 'note' || notes[b]?.type !== 'note') return false;
  const k = notes.slice(a + 1, b + 1).filter(n => n.type === 'note').length;
  pushHist();
  if (notes[a].slur === k) delete notes[a].slur; else notes[a].slur = k;
  render();
  return true;
}

// Several notes at once (the section's roll): each leaves silence where it stood.
export function removeNotes(indexes) {
  let at = 0;
  return commit(state.notes.flatMap((n, i) => {
    const from = at;
    at += unitsOfNote(n);
    return indexes.includes(i) ? padRests(at - from, from % TIME_UNITS_PER_BEAT) : [n];
  }));
}

// Several notes move as one shape: `delta` dantas along and `steps` svaras up,
// each as far as ALL of them can go. Along, that is up to the next note that is
// not selected, or the section's ends.
const stepOf = n => n.oct * 7 + n.svaraIndex;
export function groupRoom(indexes, delta, steps) {
  const cap = boxUnits();
  const mine = [], others = [];
  let at = 0;
  state.notes.forEach((n, i) => {
    const span = { from: at, to: at += unitsOfNote(n) };
    if (indexes.includes(i)) mine.push(span); else if (n.type === 'note') others.push(span);
  });
  if (!mine.length) return { delta: 0, steps: 0 };
  const first = mine[0].from, last = mine[mine.length - 1].to;
  const lo = Math.floor(first / cap) * cap;
  const hi = Math.max(lo + cap, last);
  const near = others.filter(o => o.to > lo && o.from < hi);
  const free = d => first + d >= lo && last + d <= hi
    && !mine.some(m => near.some(o => m.from + d < o.to && m.to + d > o.from));
  const dir = Math.sign(delta);
  let d = 0;
  while (d !== delta && free(d + dir)) d += dir;
  const pitches = indexes.flatMap(i => pitchesOf(state.notes[i]).map(stepOf));
  return {
    delta: d,
    steps: Math.max(-7 - Math.min(...pitches), Math.min(13 - Math.max(...pitches), steps)),
  };
}
export function moveNotes(indexes, wantDelta, wantSteps) {
  const { delta, steps } = groupRoom(indexes, wantDelta, wantSteps);
  if (!delta && !steps) return false;
  const chosen = indexes.map(i => state.notes[i]);
  let at = 0;
  const spans = state.notes.map(n => ({ n, from: at, to: at += unitsOfNote(n) }));
  // Only the stretch they leave and enter is written again; rests outside it stay.
  let a = Infinity, b = 0;
  for (const s of spans.filter(x => chosen.includes(x.n))) {
    a = Math.min(a, s.from, s.from + delta);
    b = Math.max(b, s.to, s.to + delta);
  }
  const inside = delta ? spans.filter(s => s.from < b && s.to > a) : [];
  const notes = inside.length ? spans.filter(s => s.to <= a).map(s => s.n) : state.notes.slice();
  if (inside.length) {
    let pos = inside[0].from;
    const rest = to => { if (to > pos) notes.push(...padRests(to - pos, pos % TIME_UNITS_PER_BEAT)); pos = Math.max(pos, to); };
    inside.filter(s => s.n.type === 'note')
      .map(s => ({ ...s, from: s.from + (chosen.includes(s.n) ? delta : 0) }))
      .sort((x, y) => x.from - y.from)
      .forEach(s => { rest(s.from); notes.push(s.n); pos += unitsOfNote(s.n); });
    rest(inside[inside.length - 1].to);
    notes.push(...spans.filter(s => s.from >= b).map(s => s.n));
  }
  pushHist();
  keepArcs(state.notes, notes);
  if (steps) chosen.forEach(n => { const p = stepOf(n) + steps; applyPitch(n, ((p % 7) + 7) % 7, Math.floor(p / 7)); });
  state.notes.splice(0, state.notes.length, ...notes);
  state.preset = null;
  render();
  return true;
}

export function removeNote(index) {
  const note = state.notes[index];
  if (!note) return false;
  const anchor = anchorAfter(state.notes, unitsBefore(index));
  pushHist();
  keepArcs(state.notes, state.notes.filter(n => n !== note));
  const rests = note.type === 'rest' ? []
    : padRests(unitsOfNote(note), unitsBefore(index) % TIME_UNITS_PER_BEAT);
  state.notes.splice(index, 1, ...rests);
  holdAnchor(state.notes, anchor, index);
  state.preset = null;
  render();
  return true;
}

// Register a held note for beat-driven growth. A returned cleanup function
// finalizes the note on key release.
//
// WHAT THE FLOOR IS, and why it is a danta by default.
//
// This used to floor every hold at the SELECTED palette symbol, so a hold could
// only ever make a note longer. With the default selection of bindu — one whole
// beat — that put danta, praya, praya•, vasu and vasu• below the floor and made
// them unreachable by playing: `Math.max(floorUnits, …)` in
// advanceHoldPromotions() could never return less than 8 units, so however
// briefly a key was tapped it still wrote a bindu. Every short value in the
// notation was unplayable, which is not a rounding error but a whole half of
// the ladder missing.
//
// So the floor is now ONE DANTA, the shortest glyph there is, and how long the
// key is actually down picks the symbol outright. state.holdWrites === 'palette'
// restores the old rule for anyone who wants to place a long value by tapping
// rather than by holding for it.
//
// THREE MODES, and they differ only in what this function does:
//
//   'time'     the floor is one danta and the hold picks the symbol outright
//   'palette'  the selected symbol is a FLOOR a hold can grow past
//   'fixed'    the selected symbol IS the value; nothing grows at all
//
// 'fixed' is for entering an even run — pick bindu and every key you play
// writes a bindu, whether you stab it or lean on it. That is a different job
// from playing a piece in: there the timing is the music and 'time' is right,
// but when you are typing out a scale the hold length is noise and
// having it change the glyph is the thing getting in the way.
//
// `pressedAt` (and the release handler's `releasedAt`) is the MIDI event's own
// timestamp. The handler that receives a key shares the main thread with
// render(), which costs 13-25 ms on a long score, so reading the clock when the
// handler finally runs measures the frame the key landed in, not the key: at
// 120bpm a danta is 62.5 ms and that lag alone moved holds across a symbol.
// Callers with no timestamp (the on-screen piano, the letter keys) pass
// nothing and are measured at the call, as before.
export function startHoldPromotion(index, initialSym = state.sym, pressedAt) {
  const p = {
    note: state.notes[index], index, keys: 1,
    at: pressStamp ?? keyAt(pressedAt),
    stop: promoteHold(index, initialSym, pressedAt),
  };
  pressStamp = null;
  press = p;
  return at => keyUp(p, at);   // other keys may have joined it: joinChord()
}

function promoteHold(index, initialSym, pressedAt) {
  // Nothing to do in fixed mode. addNote() has ALREADY written the selected
  // symbol, so the note is finished the moment it is entered: no growth
  // record, no clock, and a release handler with nothing to finalize. Note
  // this must not fall through to the code below — that would register the
  // note and let the release handler rewrite it from the wall clock, which is
  // exactly what this mode exists to stop.
  //
  // The metronome's silence clock is untouched by this. It is armed by
  // begin/endMetronomeEntry() and counts keys through metroEntry.held, which
  // has never had anything to do with heldPromotions, and endMetronomeEntry()
  // starts the shared clock itself.
  touchEntry(unitsBefore(index));
  const base = SOUND[initialSym] ? initialSym : 'bindu';
  const floorUnits = state.holdWrites === 'palette'
    ? Math.round(SOUND[base].dur * TIME_UNITS_PER_BEAT)
    : MIN_HOLD_UNITS;
  // Raw timing for re-quantizing later. `at` is where the note actually landed,
  // so a later edit ahead of the take shows up as a shift and is carried along.
  // A fixed-mode note keeps no `off`: its length is the palette's, not played.
  const raw = pendingRaw;
  pendingRaw = null;
  if (raw && state.notes[index]?.type === 'note') {
    state.notes[index].take = {
      ...raw, at: unitsBefore(index),
      ...(state.holdWrites === 'palette' ? { min: floorUnits } : {}),
    };
  }
  if (state.holdWrites === 'fixed') return () => {};
  // `at` is the wall clock this hold was last MEASURED at, exactly as
  // metroEntry.idleAt is for silence. `units` is what has already been counted
  // against it, tempo by tempo; the two together are the whole record, and
  // there is deliberately no "started at" — see the release handler.
  heldPromotions.set(index, { units: 0, floorUnits, at: keyAt(pressedAt) });
  // In time mode the note is written as the palette's symbol by addNote() and
  // only corrected on the first tick, so a bindu would flash on the staff for
  // an eighth of a beat before shrinking. Put it on the floor immediately.
  if (floorUnits < Math.round(SOUND[base].dur * TIME_UNITS_PER_BEAT)) {
    setHeldUnits(index, floorUnits);
  }
  ensureHoldPromotionClock();

  return (releasedAt) => {
    // FINALIZE on release rather than leaving whatever the last tick set. The
    // clock ticks once a danta, so a tap shorter than one tick never reached
    // advanceHoldPromotions() at all and would keep the symbol addNote() wrote.
    //
    // What is finalized is the units ALREADY COUNTED plus the slice since the
    // last tick, each valued at the tempo that was in force across it. This
    // used to re-derive the whole hold from a `startedAt` against beatMs() as
    // read AT RELEASE, which made a tempo change retroactive over the entire
    // note: one beat at 72 followed by two at 144 is three beats played and
    // came out a Maguru, and the same hold slowing down came out a guru. The
    // per-tick accumulation was already right and was being thrown away. It is
    // the same fault accrueIdle() was fixed for on the silence side, so it is
    // now fixed the same way — measure each slice under its own tempo.
    const promotion = heldPromotions.get(index);
    if (promotion) {
      // Never negative: advanceHoldPromotions() is exported and a caller may
      // pump time the wall clock has not actually moved through, which would
      // otherwise subtract from what those ticks legitimately counted.
      // A release TIMESTAMP may legitimately land before the last tick: the
      // tick timer and the queued key-up race through the same busy frame, and
      // when the tick wins it has counted time the key was no longer down for.
      // That is taken back; the floor below still bounds the result.
      const end = keyAt(releasedAt);
      const since = end - promotion.at;
      // The length is as PLAYED, key down to key up on the take's clock, never
      // snapped: quantize moves the start only, as Logic's does.
      const take = state.notes[index]?.take;
      if (grid && take) take.off = gridPos(end);
      const elapsed = grid && take
        ? quantizedEnd(take.on, take.off) - unitsBefore(index)
        : grid
          ? Math.round(gridPos(end)) - unitsBefore(index)
          : Math.round(heldUnits(promotion, since));
      const held = Math.min(
        HOLD_CAP_BEATS * TIME_UNITS_PER_BEAT,
        Math.max(promotion.floorUnits, elapsed),
      );
      setHeldUnits(index, held);
    }
    heldPromotions.delete(index);
    if (!heldPromotions.size && !idleAccruing()) stopHoldClock();
    // The length bar becomes the written symbol now, and the settle starts.
    touchEntry();
    renderSoon();
  };
}

// A MIDI event's timestamp, when it can be believed: a finite reading of the
// same clock as nowMs(), not in the future, and no older than a stalled frame
// explains. Anything else (a device or test stamping 0, a value from another
// clock) is null and the caller falls back to the clock.
const EVENT_STALE_MS = 1000;
function eventTime(at) {
  const now = nowMs();
  return Number.isFinite(at) && at <= now && now - at < EVENT_STALE_MS ? at : null;
}

// When the key ACTUALLY moved: the event's time less the player's input delay
// (state.inputLatency, ms — Logic's Recording Delay). A key reaches the app a
// fixed few ms after it is pressed (USB polling, a Bluetooth link, the
// keyboard's own scan), so every recorded edge landed that much late against
// the click. Both edges of a note move by the same amount, so a length is
// unchanged and only where it sits on the grid is corrected.
// ponytail: one fixed number; a link whose delay varies note to note needs more.
const inputDelay = () => Math.max(0, Math.min(250, Number(state.inputLatency) || 0));
const keyAt = at => (eventTime(at) ?? nowMs()) - inputDelay();

// What a held note is worth RIGHT NOW, in timing units, plus `extraMs` of
// holding the clock has not been asked about yet. Measured in dantas whether
// or not the metronome is on — the metronome only sets how long a danta is.
function heldUnits(promotion, extraMs = 0) {
  return promotion.units + (extraMs / entryBeatMs()) * TIME_UNITS_PER_BEAT;
}

// `dtMs` of holding has elapsed. Each held note is rewritten as the largest
// exact number of dantas it has been down for — see setHeldUnits().
//
// Because the tick is one danta rather than one beat, the short values are
// reachable too: from the danta floor the run is danta, praya, praya•, vasu,
// vasu•, bindu, bindu•, guru, guru•, Maguru. A note never shrinks below its
// floor — see startHoldPromotion() for what that floor is and why.
//
// The release handler finalizes against the wall clock, so this loop only has
// to keep the staff honest WHILE a key is down; it is not the last word.
export function advanceHoldPromotions(dtMs = entryBeatMs()) {
  const capUnits = HOLD_CAP_BEATS * TIME_UNITS_PER_BEAT;
  const grown = (dtMs / entryBeatMs()) * TIME_UNITS_PER_BEAT;

  heldPromotions.forEach((promotion, index) => {
    promotion.units += grown;
    // Advanced by the interval that was just COUNTED, not set to nowMs(): the
    // dt is the caller's measurement, and the release handler adds only what
    // has gone by since. Setting it from the clock would double-count for any
    // caller whose dt is not the wall time it just waited.
    promotion.at += dtMs;
    const held = Math.min(
      capUnits,
      Math.max(promotion.floorUnits, Math.floor(heldUnits(promotion) + 1e-9)),
    );
    setHeldUnits(index, held);
    if (held >= capUnits) { heldPromotions.delete(index); touchEntry(); }
  });

  if (!heldPromotions.size && !idleAccruing()) stopHoldClock();
}

// The growth clock. It runs only while something is held, ticks one danta at a
// time, and re-reads the tempo every tick so changing BPM mid-hold takes effect
// immediately. It is deliberately NOT the metronome: a metronome tick cannot
// subdivide a beat, and holding has to resolve to an eighth of one.
export function ensureHoldPromotionClock() {
  if ((!heldPromotions.size && !idleAccruing()) || holdTimer) return;
  holdLast = nowMs();
  const tick = () => {
    holdTimer = null;
    const t = nowMs();
    const dt = t - holdLast;
    holdLast = t;
    tickScoreClock(dt);
    if (heldPromotions.size || idleAccruing()) holdTimer = setTimeout(tick, holdTickMs());
  };
  holdTimer = setTimeout(tick, holdTickMs());
}

// One tick of the score clock, at danta resolution.
//
// SOUND and SILENCE are measured here together, off one interval and one
// reading of the tempo, which is the whole point: a held note growing and a
// rest running on are the same measurement pointed at different things, and
// splitting them across two clocks is what let the notes be resolved to an
// eighth of a beat while the gaps between them were resolved to a whole one.
//
// Exported so the tests can pump the clock without waiting on a real timer.
export function tickScoreClock(dtMs) {
  if (grid) {
    const now = nowMs();
    grid = { ...grid, at: now, units: gridPos(now), beat: entryBeatMs() };
  }
  advanceHoldPromotions(dtMs);
  // Only MEASURED here, not written: a rest reaches the staff on a metronome
  // beat or in front of the next note, which is where a reader expects to see
  // one appear.
  accrueIdle(dtMs);
}

// Called by piano/keyboard input — these only track whether a key is down.
// The rest value is not captured here: it is read live from the sidebar
// selection on each tick, so changing the selection changes what gets filled.
export function beginMetronomeEntry() {
  if (!state.metroOn) return;
  metroEntry.armed = true;
  metroEntry.held += 1;
  metroEntry.idleAt = null;         // a key is down: nothing is accruing now
}

// Only the LAST key up ends the entry. The floor at zero matters because the
// metronome can be switched on part-way through a hold, in which case the
// begin that would have paired with this end never ran.
export function endMetronomeEntry() {
  if (!metroEntry.armed) return;
  metroEntry.held = Math.max(0, metroEntry.held - 1);
  if (keyIsHeld()) return;
  // The silence starts HERE, at the release, not at the next metronome beat.
  metroEntry.idleAt = nowMs();
  // Silence rides the same clock the held notes do, so it is measured against
  // the tempo in force moment by moment rather than at the flush.
  ensureHoldPromotionClock();
}

// How much silence has gone by since it was last measured, in timing units.
//
// Read off the wall clock against the CURRENT tempo — the same conversion
// startHoldPromotion() uses to decide what a held key is worth — so a note and
// the silence beside it are measured the same way and by the same beat. beatMs()
// is re-read on every call rather than captured, so changing the tempo part-way
// through a rest is accounted for exactly as it is part-way through a hold.
function accrueIdle(dtMs = null) {
  if (!idleAccruing()) return;
  const now = nowMs();
  if (grid) {
    // The silence is simply how far the clock is past the written music.
    metroEntry.idleUnits = Math.max(0, gridPos(now) - totalUnits());
    metroEntry.idleAt = now;
    return;
  }
  // The clock passes the interval it just waited; a flush passes nothing and
  // means "bring this up to now". beatMs() is read HERE either way, so each
  // slice of silence is valued at the tempo that was in force across it.
  const dt = dtMs == null ? now - metroEntry.idleAt : dtMs;
  metroEntry.idleUnits += (dt / entryBeatMs()) * TIME_UNITS_PER_BEAT;
  metroEntry.idleAt = now;
}

// Whether silence is running right now. The danta clock reads this to decide
// whether to keep ticking, so the accrual above is sampled at least once a
// danta and a tempo changed part-way through a rest is applied only to the time
// that actually elapsed under it — exactly as advanceHoldPromotions() treats a
// tempo change part-way through a hold. Sampling only at the flush points made
// the NEW tempo retroactive over the whole gap.
function idleAccruing() {
  return state.fill === 'metro' && state.metroOn
    && metroEntry.armed && !keyIsHeld() && metroEntry.idleAt != null;
}

// Write out whole units of accrued silence, stopping at each beat line so
// padRests() can pick the same beat-aligned values the 'auto' fill derives.
// The fractional remainder is KEPT, so silence written always adds up to the
// time that actually elapsed instead of rounding away a danta at a time.
//
// A click writes only silence that FINISHES a beat of the written music; what
// is left over waits for the next click. Only a note about to be written
// (`all`) takes the part-beat in front of it. A key is released anywhere
// between two clicks, so the written music and the clicks are out of phase by
// that much, and a click that wrote everything it had cut every beat of
// silence in two at the click: release half a beat after one and the staff
// filled with pairs of vasu rests instead of one bindu rest a beat.
function flushIdle(all = false) {
  let wrote = false;
  while (metroEntry.idleUnits + 1e-9 >= 1) {
    const used = usedInBeat();
    const room = TIME_UNITS_PER_BEAT - used;
    const have = Math.floor(metroEntry.idleUnits + 1e-9);
    if (!all && have < room) break;
    const take = Math.min(room, have);
    if (take < 1) break;
    // Rests a click writes inside a phrase belong to that phrase's undo step.
    if (!wrote && !state.entering) pushHist();
    for (const rest of padRests(take, used)) state.notes.push(rest);
    metroEntry.idleUnits -= take;
    wrote = true;
  }
  return wrote;
}

// A key is about to write a note: close out the silence in front of it FIRST,
// so the gap lands between the two notes rather than being swallowed.
//
// Without this, silence was only ever written when a metronome tick fired —
// once a beat — so any gap SHORTER than the distance to the next beat line
// simply vanished and the two notes came out touching. Play two dantas a
// danta-rest apart and the score read as two dantas in a row: the notes were
// measured to an eighth of a beat while the space between them was measured to
// a whole one.
export function closeMetronomeSilence(pressedAt) {
  // Only a metronome with metro fill places notes in TIME. With it off there is
  // no count to measure a pause against, so a pause writes nothing and the next
  // note follows straight on — at the user's word ("it should play next to each
  // other"). An invisible one-beat-a-second ruler wrote every pause as rests.
  pendingRaw = null;
  snapTaken = false;   // a new key: any earlier key's snapshot mark is spent
  if (state.countingIn || !state.metroOn || state.fill !== 'metro') {
    // No take grid here, but the hand-off still holds: a key still down ends
    // where the next one starts. Left growing, it kept lengthening underneath
    // every note written after it and pushed them all along the sheet.
    heldPromotions.forEach((p, i) => {
      setHeldUnits(i, Math.max(p.floorUnits, Math.floor(heldUnits(p, Math.max(0, keyAt(pressedAt) - p.at)) + 1e-9)));
      heldPromotions.delete(i);
    });
    grid = null;
    return;
  }
  const t = keyAt(pressedAt);
  const end = totalUnits();
  // A pause this long is the player stopping, not a rest: start a new take
  // rather than writing a page of silence.
  // ponytail: fixed 8 beats, make it a setting if someone records long rests by hand.
  if (grid && gridPos(t) - end > TAKE_IDLE_BEATS * TIME_UNITS_PER_BEAT) grid = null;
  // The beat changed with no tick to rebase it: the metronome was switched on
  // or off between keys. That is a new take, on the new ruler.
  if (grid && grid.beat !== entryBeatMs()) grid = null;
  if (!grid) {
    // A take starts on the click NEAREST the first key, so a key played a
    // hair before the click is on it rather than a whole beat after the last.
    const beat = entryBeatMs();
    let origin = t;
    // No click heard yet (the metronome has only just been switched on): the
    // key is the best guess, and the first click to arrive corrects it — see
    // onMetronomeTick(). Without that, a key played ahead of that first click
    // timed the whole take from the key and not from the count.
    let free = state.metroOn;
    if (lastClickAt != null && Math.abs(t - lastClickAt) < 2 * beat) {
      origin = lastClickAt + Math.round((t - lastClickAt) / beat) * beat;
      free = false;
    }
    grid = {
      at: origin, units: Math.ceil(end / TIME_UNITS_PER_BEAT) * TIME_UNITS_PER_BEAT, beat, free,
      id: `${Date.now().toString(36)}.${++takeSeq}`, from: end,
    };
    // Never behind the music already written: the take starts after it. By
    // WHOLE dantas, and only when the ROUNDED onset is behind: a first key a
    // hair before the downbeat rounds onto it, and shifting by the raw fraction
    // moved the whole take that much late, so a later key played slightly late
    // tipped into the next danta.
    const lag = end - qOn(gridPos(t));
    if (lag > 0) grid.units += lag;
  }
  const onset = qOn(gridPos(t));
  pendingRaw = { id: grid.id, from: grid.from, on: gridPos(t) };
  // A key still down (legato) ends where this one starts. Floored at a danta,
  // NOT at the quantum: the next key is what ends it, and holding it to a whole
  // quantum pushed every following note later — under a bindu grid a quick run
  // ran beats ahead of the metronome and swallowed the rests between phrases.
  heldPromotions.forEach((p, i) => {
    if (state.notes[i]?.take) state.notes[i].take.off = pendingRaw.on;
    setHeldUnits(i, Math.max(MIN_HOLD_UNITS, onset - unitsBefore(i)));
    heldPromotions.delete(i);
  });
  metroEntry.idleUnits = 0;
  metroEntry.idleAt = null;
  const now = totalUnits();
  const last = state.notes[state.notes.length - 1];
  if (onset > now) {
    entrySnap();
    for (const rest of padRests(onset - now, now % TIME_UNITS_PER_BEAT)) state.notes.push(rest);
  } else if (onset < now && last?.type === 'note') {
    // The last note's release rounded past this onset: it ends here.
    setHeldUnits(state.notes.length - 1,
      Math.max(MIN_HOLD_UNITS, onset - unitsBefore(state.notes.length - 1)));
  } else return;
  state.preset = null;
  // Soon, not now: this runs on the key path, and addNote() right after it
  // renders again — a fast run paid for two full renders per key.
  renderSoon();
}

// How far into the current beat the written music ends, in timing units.
function usedInBeat() {
  const units = state.notes.reduce(
    (u, n) => u + Math.round((Number(n.dur) || 0) * TIME_UNITS_PER_BEAT), 0);
  return ((units % TIME_UNITS_PER_BEAT) + TIME_UNITS_PER_BEAT) % TIME_UNITS_PER_BEAT;
}

// Called once per metronome beat. It fills only the time after a released
// note, writing the same beat-aligned silence padRests() derives in 'auto':
// finish the beat the note stopped inside, then one bindu rest per beat.
export function onMetronomeTick(heardAt) {
  lastClickAt = Number.isFinite(heardAt) ? heardAt : nowMs();
  if (boxTake && !state.countingIn) boxTake.beats++;   // the count-in's clicks are not the take's
  // The first click of a take that started before any click was heard: move
  // the take's ruler (not the music already written) so this click is on a
  // beat line — but only by under a quarter beat. That is a player coming in a
  // little ahead of the count; a key and a click further apart than that are
  // not one beat played early, and the key's own timing stands.
  if (grid?.free) {
    const p = gridPos(lastClickAt);
    const shift = Math.round(p / TIME_UNITS_PER_BEAT) * TIME_UNITS_PER_BEAT - p;
    if (Math.abs(shift) < TIME_UNITS_PER_BEAT / 4) {
      grid.units += shift;
      // Raw edges already taken on the old ruler move with it.
      for (const n of state.notes) {
        if (n.take?.id !== grid.id) continue;
        n.take.on += shift;
        if (n.take.off != null) n.take.off += shift;
      }
    }
    grid.free = false;
  }
  if (state.fill !== 'metro') return;
  if (!state.metroOn || !metroEntry.armed || keyIsHeld()) return;
  // The tick no longer COUNTS the silence — it only asks the clock how much has
  // gone by, the same question closeMetronomeSilence() asks. Counting ticks made
  // the beat the smallest measurable rest and tied the answer to a click that
  // fires on its own schedule; reading the clock makes a tick just one of two
  // moments the same measurement gets flushed.
  accrueIdle();
  if (flushIdle()) {
    // Rests the metronome writes between phrases keep a live take live.
    if (state.entering) touchEntry();
    state.preset = null;
    renderSoon();
  }
}

// REGION QUANTIZE, Logic's non-destructive kind: re-snap every recorded take
// from the raw edges its notes kept, at the current state.quantize. Picking
// "off" puts a take back at danta resolution, so nothing is ever lost to a
// coarse grid. One undo for the lot; false when nothing moved.
export function requantizeTakes() {
  const before = JSON.stringify(state.notes);
  const ids = new Set(state.notes.filter(n => n.take && n.take.id !== TYPED).map(n => n.take.id));
  ids.forEach(id => requantizeTake(id));
  const after = state.notes;
  if (JSON.stringify(after) === before) return false;
  state.notes = JSON.parse(before);
  pushHist();
  state.notes = after;
  state.preset = null;
  render();
  return true;
}

// The take id of a typed note quantized in its box. Record quantize (the Edit
// menu) re-snaps recordings only, so it leaves these alone.
const TYPED = 'typed';

// HUMAN TIMING: where the player MEANT each note of a take, from its raw onsets.
// Nobody lands exactly on the grid, so the take as a whole says which grid it is
// on — the coarsest of bindu, vasu and praya that three quarters of its notes
// sit close to — and a note too far from that one takes the next finer grid, so
// one off-beat note stays off the beat. Two keys about a danta apart are a run
// of dantas and keep their own places. Null-safe: a take always gets an answer.
export function humanOnsets(ons, danta = entryBeatMs() / TIME_UNITS_PER_BEAT) {
  // How far off a line still counts as on it: 120 ms, at least a danta, and
  // never more than a quarter of the grid.
  const near = (on, q) => Math.abs(snap(on, q) - on) <= Math.min(q / 4, Math.max(1, 120 / danta));
  const top = [8, 4, 2].find(q => ons.filter(on => near(on, q)).length >= ons.length * 0.75) ?? 2;
  let prev = -Infinity;
  return ons.map((on, k) => {
    let q = top;
    while (q > 2 && !near(on, q)) q /= 2;
    if (on - (ons[k - 1] ?? -Infinity) < 1.5 || (ons[k + 1] ?? Infinity) - on < 1.5) q = 1;
    prev = Math.max(prev + MIN_HOLD_UNITS, snap(on, q));
    return prev;
  });
}
// A gap this short before the next note is the finger lifting, not a rest.
const LIFT_UNITS = 2;

// With `human`, the take is lined up by humanOnsets() instead of the grid.
function requantizeTake(id, human = false) {
  const notes = state.notes;
  const first = notes.findIndex(n => n.take?.id === id);
  let last = notes.length - 1;
  while (notes[last].take?.id !== id) last--;
  // A note written some other way sits inside the take: the take is no longer
  // the player's alone, so it is left as it stands.
  for (let i = first; i <= last; i++) {
    if (notes[i].type === 'note' && notes[i].take?.id !== id) return;
  }
  // An edit ahead of the take moved it; the raw edges move with it.
  const shift = unitsBefore(first) - notes[first].take.at;
  // The silence the take opened with is the take's too.
  let start = first;
  const from = notes[first].take.from + shift;
  while (start > 0 && notes[start - 1].type === 'rest' && unitsBefore(start - 1) >= from) start--;

  const played = notes.slice(first, last + 1).filter(n => n.type === 'note');
  // Bake the shift into the raw edges, so the next requantize starts from here.
  for (const n of played) {
    n.take.on += shift;
    n.take.from += shift;
    if (n.take.off != null) n.take.off += shift;
  }
  const ons = human ? humanOnsets(played.map(n => n.take.on)) : played.map(n => qOn(n.take.on));
  let cursor = unitsBefore(start);
  const out = [];
  played.forEach((n, k) => {
    const on = Math.max(cursor, ons[k]);
    if (on > cursor) out.push(...padRests(on - cursor, cursor % TIME_UNITS_PER_BEAT));
    let len = n.take.off == null ? unitsOfNote(n)
      : human ? Math.round(n.take.off - n.take.on) : quantizedEnd(n.take.on, n.take.off) - on;
    if (human && k + 1 < played.length && ons[k + 1] - on - len <= LIFT_UNITS) len = ons[k + 1] - on;
    // Legato: still held when the next key went down, so it ends where that
    // note now starts, wherever quantize put the two.
    if (k + 1 < played.length && n.take.off >= played[k + 1].take.on) len = ons[k + 1] - on;
    len = Math.max(n.take.min ?? 0, MIN_HOLD_UNITS, len);
    // The next note's onset ends it, as it does live — see closeMetronomeSilence().
    if (k + 1 < played.length) len = Math.max(MIN_HOLD_UNITS, Math.min(len, ons[k + 1] - on));
    len = Math.min(HOLD_CAP_BEATS * TIME_UNITS_PER_BEAT, len);
    writeUnits(n, len);
    n.take.at = on;
    out.push(n);
    cursor = on + len;
  });
  notes.splice(start, last - start + 1, ...out);
}

// QUANTIZE ONE DIVISION, once, at grid `q` — Logic's quantize on a selected
// region. Only the played notes that START in [from, to) move, from the raw
// edges they kept; everything before and after stays exactly where it is, so
// a division quantized at bindu keeps that while its neighbour is at vasu.
// The division's own span is fixed: it is exactly as long afterwards, and the
// grid is counted from its start, so a 5-beat box has its lines where it begins.
// A note typed rather than played gets raw edges the first time — where it stands
// now — so it moves like the rest and "off" puts it back. The later half of a
// split note (`tie`) sits still. One undo; false when nothing moved.
//
// `s` and `r` are the box's Strength and Range. The three are kept in
// state.boxQ[from], so the box shows them and can be re-quantized from the raw
// takes later, as Logic's region keeps its Q settings.
// shortcut: keyed by the box's start unit, like boxTakes — an edit that shifts
// whole boxes leaves the settings on the old position.
export function quantizeRange(from, to, q, s = state.qStrength, r = state.qRange) {
  const moved = quantizeNotes(from, to, q, s, r);
  if (!moved) (state.boxQ ||= {})[from] = { q, s, r };
  return moved;
}

// Where each note of a division starts, for raw onsets `ons` counted from the
// division's start. The staff holds one note at a time, so two notes cannot share
// a grid line: the nearer one gets it and the other takes the next finer grid, as
// does a note whose line is outside [lo, hi). Always in order, a danta apart, with
// room before `end`. Returns [start, grid] per note; `fixed` ones do not move.
function boxOnsets(ons, fixed, q, s, r, lo, hi, end) {
  const g = ons.map((_, k) => (fixed[k] ? 1 : q));
  const off = k => Math.abs(qMove(ons[k], g[k], s, r));
  let pos;
  for (let again = true; again;) {
    again = false;
    pos = ons.map((on, k) => qOn(on, g[k], s, r));
    for (let k = 0; k < pos.length && !again; k++) {
      let a = -1;
      if (pos[k] < lo || pos[k] >= hi) a = k;
      if (g[a] > 1) { g[a] /= 2; again = true; break; }
      if (!(pos[k] >= pos[k + 1])) continue;
      a = g[k + 1] <= 1 || (g[k] > 1 && off(k) > off(k + 1)) ? k : k + 1;
      if (g[a] > 1) { g[a] /= 2; again = true; }
    }
  }
  for (let k = 0; k < pos.length; k++) pos[k] = Math.max(pos[k], k ? pos[k - 1] + MIN_HOLD_UNITS : lo);
  for (let k = pos.length - 1; k >= 0; k--) pos[k] = Math.min(pos[k], (pos[k + 1] ?? end) - MIN_HOLD_UNITS);
  return pos.map((p, k) => [p, g[k]]);
}

function quantizeNotes(from, to, q, s, r) {
  const notes = state.notes;
  const starts = [];
  for (let i = 0, u = 0; i < notes.length; i++) { starts.push(u); u += unitsOfNote(notes[i]); }
  // The span: every item starting in the division, plus a rest running into
  // it from before (its silence is the room a note can move back into).
  let first = starts.findIndex((u, i) => u + unitsOfNote(notes[i]) > from);
  if (first < 0) return false;
  if (notes[first].type === 'note' && starts[first] < from) first++;
  let last = first - 1;
  while (last + 1 < notes.length && starts[last + 1] < to) last++;
  if (last < first || !notes.slice(first, last + 1).some(n => n.type === 'note')) return false;
  const end = starts[last] + unitsOfNote(notes[last]);
  const before = JSON.stringify(notes);
  const page = ns => JSON.stringify(ns.map(({ take, ...n }) => n));   // what is drawn and played
  const was = page(notes);

  // Raw edges, moved along with any edit ahead of the note since it was played.
  const items = notes.slice(first, last + 1).map((n, k) => {
    if (n.type !== 'note') return null;
    const at = starts[first + k];
    if (n.tie) return { n, on: at, fixed: true };
    const units = unitsOfNote(n);
    n.take ||= { id: TYPED, from: at, on: at, off: at + units, at, len: units };
    // Its length was edited since: that is the length now.
    if (n.take.len != null && n.take.len !== units) n.take.off = n.take.on + units;
    const shift = at - n.take.at;
    n.take.on += shift; n.take.from += shift;
    if (n.take.off != null) n.take.off += shift;
    return { n, on: n.take.on };
  }).filter(Boolean);
  boxOnsets(items.map(it => it.on - from), items.map(it => it.fixed), q, s, r,
    Math.max(0, starts[first] - from), to - from, end - from)
    .forEach(([on, g], k) => { items[k].on = on + from; items[k].g = g; });
  let cursor = starts[first];
  const out = [];
  items.forEach((it, k) => {
    const next = items[k + 1];
    const limit = next ? next.on : end;
    const on = it.on;
    if (on > cursor) out.push(...padRests(on - cursor, cursor % TIME_UNITS_PER_BEAT));
    const t = it.n.take;
    let len = it.fixed || t.off == null ? unitsOfNote(it.n) : quantizedEnd(t.on - from, t.off - from, it.g, s, r) + from - on;
    if (!it.fixed && next && t.off >= (next.n.take?.on ?? Infinity)) len = next.on - on;
    len = Math.min(limit - on, Math.max(it.fixed ? 0 : t.min ?? 0, MIN_HOLD_UNITS, len));   // the box never grows
    writeUnits(it.n, len);
    if (t && !it.fixed) { t.at = on; t.len = len; }
    out.push(it.n);
    cursor = on + len;
  });
  if (end > cursor) out.push(...padRests(end - cursor, cursor % TIME_UNITS_PER_BEAT));
  notes.splice(first, last - first + 1, ...out);
  if (page(notes) === was) return false;
  const after = state.notes;
  state.notes = JSON.parse(before);
  pushHist();
  state.notes = after;
  // After the undo snapshot (it keeps the old settings), before the redraw
  // (the box panel shows the new ones).
  (state.boxQ ||= {})[from] = { q, s, r };
  state.preset = null;
  render();
  return true;
}

// COUNT-IN's end: the metronome calls this at the moment the downbeat after
// the count is HEARD (performance clock). The take's ruler is laid down right
// there, starting at the next division of the score, so a first key played on
// beat 2 is written a beat into the division, after a rest — the silence in
// front of the first note is part of the take, which is what makes the count
// mean something. Without a count the take starts at the first key instead.
export function startTakeAt(t) {
  state.countingIn = false;
  if (!state.metroOn || state.fill !== 'metro' || !Number.isFinite(t)) return;
  const end = totalUnits();
  const box = boxUnits();
  grid = {
    at: t, units: Math.ceil(end / box) * box, beat: entryBeatMs(), free: false,
    id: `${Date.now().toString(36)}.${++takeSeq}`, from: end,
  };
}

export function stopMetronomeEntry() {
  if (boxTake) finishBoxTake();
  state.countingIn = false;
  metroEntry.armed = false;
  metroEntry.held = 0;
  metroEntry.idleUnits = 0;
  metroEntry.idleAt = null;
  grid = null;
  lastClickAt = null;
  ensureHoldPromotionClock();
}

// ---- chord numerals: { unit, deg }, one to a place on the clock ----

// Write `deg` at `unit`; the same one again takes it off, and so does null.
export function setNumeral(unit, deg) {
  const at = Math.max(0, Math.round(Number(unit) || 0));
  const old = (state.numerals || []).find(v => v.unit === at);
  const put = deg && old?.deg !== deg;
  if (!old && !put) return false;
  pushHist();
  state.numerals = [...(state.numerals || []).filter(v => v !== old), ...(put ? [{ unit: at, deg }] : [])];
  render();
  return true;
}

// Dropped on another one, it takes that one's place.
export function moveNumeral(from, to) {
  const v = (state.numerals || []).find(x => x.unit === from);
  if (!v || from === to) return false;
  pushHist();
  state.numerals = [...state.numerals.filter(x => x.unit !== from && x.unit !== to), { ...v, unit: to }];
  render();
  return true;
}

// A repeat is placed as a PAIR, by two clicks of the armed tool or by one
// drag. An open never arrives alone: an unmatched brace draws perfectly and
// plays nothing, so the close comes with it, and either end can be dragged
// afterwards.
export function addRepeatPair(openUnit, closeUnit, count = 2) {
  pushHist();
  const a = Math.max(0, Number(openUnit) || 0);
  const b = Math.max(a, Number(closeUnit) || 0);
  state.bars.push({ id: newBarId(), unit: a, kind: 'open', count });
  state.bars.push({ id: newBarId(), unit: b, kind: 'close', count });
  render();
}

// Marks are placed freely, so a move is just a new position on the clock —
// nothing is snapped to a division and nothing is clamped to the written
// music. Rounded to the danta, the smallest thing the notation counts.
export function moveBar(id, unit) {
  const bar = state.bars.find(b => b.id === id);
  if (!bar) return false;
  const to = Math.max(0, Math.round(Number(unit) || 0));
  if (bar.unit === to) return false;
  pushHist();
  bar.unit = to;
  render();
  return true;
}

export function removeBar(id) {
  const i = state.bars.findIndex(b => b.id === id);
  if (i < 0) return false;
  pushHist();
  state.bars.splice(i, 1);
  if (state.selBar === id) state.selBar = null;
  render();
  return true;
}

// A repeat's count is edited in place rather than by deleting and re-dragging.
// Both ends of a pair carry it, so they are set together — a brace that says
// x2 closing a repeat that says x3 is not a thing the sheet can mean.
export function setBarCount(id, count) {
  const bar = state.bars.find(b => b.id === id);
  if (!bar) return false;
  const c = Math.max(2, Math.min(4, Number(count) || 2));
  if (bar.count === c) return false;
  pushHist();
  const pair = repeatPairs(state.bars).find(p => p.openId === id || p.closeId === id);
  bar.count = c;
  if (pair) {
    for (const b of state.bars) {
      if (b.id === pair.openId || b.id === pair.closeId) b.count = c;
    }
  }
  render();
  return true;
}

export function clearBars() {
  pushHist();
  state.bars = [];
  state.selBar = null;
  render();
}

export function clearAll() {
  pushHist();
  state.notes  = [];
  state.bars   = [];
  state.numerals = [];
  state.breaks = [];
  state.selBar = null;
  state.preset = null;
  render();
}

export function deleteLast() {
  pushHist();
  keepArcs(state.notes, state.notes.slice(0, -1));
  state.notes.pop();
  render();
}

// A built-in varase as a document for openDoc() (tabs.js).
export function presetDoc(name) {
  const sthayi = name === 'mandra' ? -1 : name === 'tara' ? 1 : 0;
  const notes = PRESETS[name].map(entry => {
    // Bare index = the varase form: this preset's sthayi, one bindu, and the
    // notehead the scale says. The array form carries its own.
    if (!Array.isArray(entry)) {
      return {
        type: 'note', svaraIndex: entry, oct: sthayi, head: 'auto',
        sym: 'bindu', dot: false, dur: 1, deco: 'none',
      };
    }
    const [svi, oct = 0, sym = 'bindu', dot = false, head = 'o'] = entry;
    const sd = SOUND[sym] || SOUND.bindu;
    return {
      type: 'note', svaraIndex: svi, oct, head,
      sym, dot: !!dot, dur: sd.dur * (dot ? DOT_MULT : 1), deco: sd.deco,
    };
  });
  return { notes, title: TITLES[name], preset: name, bpm: PRESET_BPM[name] || state.bpm };
}

// ---------- TAKES, AS LOGIC RECORDS THEM ----------
//
// Rec starts at a box (the one open in the section panel, or the first empty
// one after the music) and runs until Stop, across as many boxes as you play
// into. As in Logic's recording, nothing is drawn while you play — only the
// playhead moves and the clicks are counted (boxTake.beats) — and on Stop the
// pass appears, replacing those boxes — Logic's Replace — the rest of the score
// untouched. Every pass is kept in state.boxTakes[startUnit] =
// { takes: [notes…], pick, span, orig }: all takes of one start cover the same
// `span` boxes, and picking one swaps it onto the sheet. What those boxes held
// before the first pass is kept as take 0 ("Before").
// ponytail: takes are keyed by the start box's unit, so an edit that shifts
// whole sections (a pasted section, a deleted row) leaves them on the old
// unit; key them by a box id if that ever matters.
let boxTake = null;

export function beginBoxTake(at) {
  const cap = boxUnits();
  boxTake = {
    at: Math.floor(at / cap) * cap,
    len: state.notes.length,
    from: Math.ceil(totalUnits() / cap) * cap,
    before: snapshot(),
    top: state.hist[state.hist.length - 1],   // by value: the history is capped and shifts
    beats: 0,                                  // metronome clicks heard since recording opened
  };
  state.recView = recordingView;
  state.recFrom = boxTake.at;   // no rests drawn from here on while it runs (rowSVG)
}
export const boxTakeOn = () => !!boxTake;
export const recordedBeats = () => boxTake?.beats ?? 0;

// Where the recording is NOW, on the sheet's clock: the take's own ruler
// (gridPos) moved to where its pass is drawn. Before the ruler exists — the
// count-in, or no count and no key yet — it waits at the start box.
export function recordingAt() {
  if (!boxTake) return null;
  if (!grid) return boxTake.at;
  return Math.max(boxTake.at, boxTake.at + gridPos(nowMs()) - boxTake.from);
}

// `units` of `notes` from unit `from`: cut at the end, rests to fill it.
function slice(notes, from, units) {
  const out = [];
  let u = 0, used = 0;
  for (const n of notes) {
    const len = unitsOfNote(n);
    if (u >= from && used < units) {
      const fit = Math.min(len, units - used);
      const m = { ...n };
      if (fit < len) {
        if (m.type === 'rest') { out.push(...padRests(fit, used % TIME_UNITS_PER_BEAT)); used += fit; u += len; continue; }
        writeUnits(m, fit);
      }
      out.push(m);
      used += fit;
    }
    u += len;
  }
  if (used < units) out.push(...padRests(units - used, used % TIME_UNITS_PER_BEAT));
  return out;
}

// What the pass played so far, as whole boxes: { items, span }. As Logic ends
// a region at the bar line after Stop, it runs to the end of the box holding
// `stop` (units from the start box) — or of the last note's box, if later.
function passOf(t, stop = 0) {
  const cap = boxUnits();
  const rec = state.notes.slice(t.len);
  let base = 0;
  for (let i = 0; i < t.len; i++) base += unitsOfNote(state.notes[i]);
  const off = t.from - base;
  let u = 0, end = 0;
  for (const n of rec) { u += unitsOfNote(n); if (n.type === 'note') end = u - off; }
  const span = Math.max(1, Math.ceil(Math.max(end, stop) / cap));
  return { items: slice(rec, off, span * cap), span, played: end > 0 };
}

// The notes of boxes [at, at + span) — rests where the score has none yet.
function region(at, span, notes = state.notes) {
  return slice(notes, at, span * boxUnits());
}

// Put `items` in place of the `span` boxes from `at`; false when a note runs
// into or out of them, so they cannot be lifted out whole. Past the end of the
// score is fine: it is padded to the start and simply grows.
function swapBoxes(at, span, items, notes = state.notes) {
  const cap = boxUnits();
  const start = Math.floor(at / cap) * cap, stop = start + span * cap;
  const own = [];
  let u = 0, first = 0, last = 0;
  notes.forEach((n, i) => {
    if (u >= start && u < stop) { if (!own.length) first = u; own.push(i); last = u + unitsOfNote(n); }
    u += unitsOfNote(n);
  });
  if (own.length && (first !== start || last > stop || (last < stop && own[own.length - 1] !== notes.length - 1))) return false;
  if (!own.length && u < start) notes.push(...padRests(start - u, u % TIME_UNITS_PER_BEAT));
  const old = notes.slice();
  // Copies, raw edges included: quantizing what is on the sheet must not
  // rewrite the take it came from.
  notes.splice(own.length ? own[0] : notes.length, own.length,
    ...items.map(n => (n.take ? { ...n, take: { ...n.take } } : { ...n })));
  keepArcs(old, notes);
  return true;
}

// WHILE RECORDING: the sheet as it was before Rec, with empty boxes out to the
// playhead so it has somewhere to be drawn. The pass itself is not shown until
// Stop — state.notes still gets it appended as the metronome entry writes it.
export function recordingView() {
  const t = boxTake;
  if (!t) return null;
  const view = state.notes.slice(0, t.len);
  const cap = boxUnits();
  const want = t.at + (Math.floor((recordingAt() - t.at) / cap) + 1) * cap;
  const have = view.reduce((u, n) => u + unitsOfNote(n), 0);
  if (have < want) view.push(...padRests(want - have, have % TIME_UNITS_PER_BEAT));
  return view;
}

// Stop: file the pass as a take of its start box. One undo for it all.
export function finishBoxTake() {
  const t = boxTake;
  const stop = t ? recordingAt() - t.at : 0;   // where Stop was pressed, before the take is put away
  boxTake = null;
  state.recView = null;
  if (!t) return false;
  const cap = boxUnits();
  // Quantize off: work out the timing from the playing. A grid the user picked
  // has already placed the notes.
  if (quantum() <= 1) {
    new Set(state.notes.slice(t.len).filter(n => n.take).map(n => n.take.id))
      .forEach(id => requantizeTake(id, true));
  }
  const pass = passOf(t, stop);
  state.notes.splice(t.len);
  state.hist.length = state.hist.lastIndexOf(t.top) + 1;   // the pass's own steps go
  scoreHint(`Recorded ${t.beats} metronome beat${t.beats === 1 ? '' : 's'}.`, true);
  if (!pass.played) { render(); return false; }            // nothing played
  const takes = (state.boxTakes ||= {});
  const entry = takes[t.at] || { takes: [], pick: 0, span: 0 };
  const span = Math.max(entry.span, pass.span);
  const now = region(t.at, span);
  if (!takes[t.at]) {
    entry.orig = now.some(n => n.type === 'note');
    if (entry.orig) entry.takes.push(now);
  } else if (span > entry.span) {
    // A longer pass: every take so far goes on with what the extra boxes held.
    const more = slice(now, entry.span * cap, (span - entry.span) * cap);
    entry.takes = entry.takes.map(k => k.concat(more.map(n => ({ ...n }))));
  }
  const items = slice(pass.items, 0, span * cap);
  if (!swapBoxes(t.at, span, items)) {
    render();
    scoreHint('A note runs over the edge of the recorded boxes — the take was not put in.');
    return false;
  }
  state.hist.push(t.before);
  entry.span = span;
  entry.takes.push(items);
  entry.pick = entry.takes.length - 1;
  takes[t.at] = entry;
  state.preset = null;
  render();
  updateUndoButtons();
  return true;
}

// Take `i` of the takes starting at `at` onto the sheet.
export function pickTake(at, i) {
  const entry = state.boxTakes?.[at];
  if (!entry?.takes[i] || entry.pick === i) return false;
  pushHist();
  if (!swapBoxes(at, entry.span || 1, entry.takes[i])) { state.hist.pop(); return sectionFull(); }
  entry.pick = i;
  render();
  return true;
}

// Take `i` out of the list. The one on the sheet stays on the sheet; with
// `keepOnly`, every take but `i` goes.
export function dropTake(at, i, keepOnly = false) {
  const entry = state.boxTakes?.[at];
  if (!entry?.takes[i]) return false;
  pushHist();
  if (keepOnly) {
    if (entry.pick !== i) swapBoxes(at, entry.span || 1, entry.takes[i]);
    delete state.boxTakes[at];
  } else {
    entry.takes.splice(i, 1);
    if (entry.pick > i) entry.pick--;
    else if (entry.pick === i) entry.pick = -1;   // the sheet keeps it, no longer listed
    if (!entry.takes.length) delete state.boxTakes[at];
  }
  render();
  return true;
}
