// The section panel — one DIVISION of the score, drawn as a piano roll.
//
// WHY A ROLL AND NOT A STRIP. What this replaced measured time and nothing
// else: every note sat in the same lane at the same height, so the panel could
// not tell Ga from Pa without being read word by word. A division is a shape —
// a phrase rises or falls — and a strip cannot draw a shape. The roll adds the
// axis the staff already has.
//
// LANES ARE RUNGS, NOT SEMITONES. A lane is a position on the staff's own
// ladder (`oct * 8 + SVARA_RUNG[svi]`), running -8 at mandra Sa to 15 at taara
// Ni: 24 lanes, of which 21 are writable and THREE ARE DEAD. The dead ones are
// the magic line and its two octave echoes — the rungs the notation carries no
// note on — and drawing them is what keeps an octave 8 lanes tall here exactly
// as it is 8 rungs tall on the sheet. Take them out and the panel would draw
// two notes an octave apart at 7 lanes' distance in one place and 8 in another.
//
// What that costs is that R1 and R2 SHARE A LANE, because they share a rung on
// the staff — the notehead is what separates them, not the height. A chromatic
// 36-lane roll would split them and would then be drawing a pitch relationship
// the sheet contradicts, which is the one thing a second view of the same score
// must never do. The editor's Notehead buttons are what pay the cost back: they
// flip the notehead in place, the same distinction the ⇧ key makes when typing
// (and shift-click on a block is still the shortcut for it).
//
// WHAT A DRAG MEANS. Three things move, and each ends in score.js:
//
//   right edge      how long the note PLAYS          setNoteDuration()
//   body, sideways  the SILENCE in front of it       moveNote()
//   body, up/down   which RUNG it sits on            moveNote()
//
// The sideways one is the one with a story. A score is a SEQUENCE — a note has
// no x of its own, only the durations stacked up before it — so there is no
// position to write and a DAW-style free move is not expressible. What IS
// expressible is the gap, so that is what the gesture edits, and it stops dead
// at the previous note because there is no silence there to take. nudgeRoom()
// is asked on every pointermove so the block stops on screen exactly where it
// would stop in the score, rather than sliding past a wall and snapping back.
//
// A division's entries are NOT one per note. A note longer than the room left
// is cut at the box line, and a long value is written as several glyphs
// (splitGlyphs), so one source note can arrive here as two or three entries in
// a row. They are merged back into ONE block, because the length being reported
// is the length the note was PLAYED — not the length of the piece of it that
// happens to be drawn in this division. The same fact is what makes `before`
// necessary: a block whose note started in the division above is only its tail,
// and a drag on it sets the note's WHOLE length, so what is off to the left has
// to be added back or every tied note would be truncated by the act of looking
// at it.
//
// THE ROLL IS THE PANEL. Laid out the way a DAW's piano roll is: one line of
// readout, the roll, one row of controls. The editor that sat above the roll
// was a button for every edit — svara, octave, move, six lengths, a typed
// field — plus a list repeating the roll in words, and it was judged too much.
// What is left under the roll is only what a drag cannot say: the length as a
// SYMBOL, the chukki, the notehead, and delete. Pitch and position are the
// drags, or the arrow keys once the roll has the focus (↑↓ svara, ⇧↑↓ sthayi,
// ←→ a danta earlier or later, Del). They all end in the same score.js
// functions, so a key and a drag cannot land by different rules. The roll is
// first and the header is one unwrapping line, so selecting a note never moves
// the roll out from under the pointer.

import { scrollBehavior } from './platform.js';
import { state } from './state.js';
import {
  SCRIPTS, SVARA_LETTER, SVARA_RUNG, TIME_UNITS_PER_BEAT,
  MA_INDEX, SOUND, DOT_MULT, DOTTABLE, SVARA_TONES, TONE_LETTER,
  isFilled, hasVariant, pitchesOf, semiOf, QUANTIZE_STRENGTHS, QUANTIZE_RANGES,
} from './config.js';
import { isGroupStart, boxUnits, countUnits } from './timesig.js';
import {
  setNoteDuration, setNoteHead, setNotePitch, moveNote, nudgeNote, nudgeRoom,
  copyItem, copyNotes, copySection, paste,
  removeNote, removeNotes, removeFromChord, moveNotes, groupRoom, quantizeRange, scoreHint,
  beginBoxTake, boxTakeOn, pickTake, dropTake, recordingAt, recordedBeats,
} from './score.js';
import { startMetronome, stopMetronome } from './metronome.js';
import { scoreRows, render, unitPos } from './notation.js';
import { VW, LPAD } from './config.js';

// Every length is a whole number of dantas, so it is spelled as a fraction
// rather than printed as 0.375.
const EIGHTHS = ['', '⅛', '¼', '⅜', '½', '⅝', '¾', '⅞'];
export function beatsLabel(d) {
  const u = Number(d) * TIME_UNITS_PER_BEAT;
  if (!(u > 0) || !Number.isInteger(u)) return String(d);
  return `${Math.floor(u / 8) || ''}${EIGHTHS[u % 8]}`;
}
const beatsText = b => `${beatsLabel(b)} beat${b > 1 ? 's' : ''}`;

export const SYM_LABEL = {
  Maguru: 'Maguru', guru: 'Guru', bindu: 'Bindu',
  vasu: 'Vasu', praya: 'Praya', danta: 'Danta',
};

export const STHAYI = { '-1': 'mandra', 0: 'madhya', 1: 'taara' };

const OCT_MARK = { '-1': '▼', 0: '■', 1: '▲' };

const unitsToBeats = u => u / TIME_UNITS_PER_BEAT;

const svaraName = n => (SCRIPTS[state.lang] || SCRIPTS.en)[n.svaraIndex] || '?';

// A chord by all of its notes: Sa+Ga.
const chordName = n => pitchesOf(n).map(svaraName).join('+');

// A note is named WITH its sthayi wherever it is named in words. On the roll
// itself the band it sits in already says it, so a block carries the svara only.
const partName = n => (n.type === 'rest'
  ? 'Rest'
  : `${chordName(n)} · ${STHAYI[n.oct] || ''}`);

// The sheet's own three noteheads, so a block is read the way its glyph is:
// hollow natural, filled lowered, triangle M2.
const headMark = p => (p.m2 ? '△' : p.filled ? '●' : '○');

// Shortest to longest, the way a length control reads.
const LENGTHS = ['danta', 'praya', 'vasu', 'bindu', 'guru', 'Maguru'];

// Which symbol a length IS, chukki included — or null when it takes more than
// one glyph to write (1⅛ beats), and no button should claim to be it.
function symbolOf(units) {
  for (const sym of LENGTHS) {
    const u = SOUND[sym].dur * TIME_UNITS_PER_BEAT;
    if (units === u) return { sym, dot: false };
    if (DOTTABLE.includes(sym) && units === u * DOT_MULT) return { sym, dot: true };
  }
  return null;
}

// ---- which note is being worked on ----------------------------------------
//
// Held as the note OBJECT, not its index: a sideways move splices rests in
// front of the note, so its index changes under the very edit that should keep
// it selected. An undo replaces state.notes wholesale and so drops the
// selection, which is the honest answer — that note is gone.
let selNote = null;
// Two or more, caught with the right button: then selNote is null.
let selMany = [];
export function selectNote(index) { selNote = state.notes[index] || null; selMany = []; }
export const selectedNoteIndex = () => (selNote ? state.notes.indexOf(selNote) : -1);
function selectNotes(indexes) {
  selectNote(indexes.length === 1 ? indexes[0] : null);
  if (indexes.length > 1) selMany = indexes.map(i => state.notes[i]);
}
export function selectedIndexes() {
  const many = selMany.map(n => state.notes.indexOf(n)).filter(i => i >= 0).sort((a, b) => a - b);
  return many.length ? many : [selectedNoteIndex()].filter(i => i >= 0);
}
const inGroup = p => editable(p) && selMany.includes(state.notes[p.index]);

// ---- the ladder, as lanes -------------------------------------------------

export const LANE_TOP = 15;                          // taara Ni
export const LANE_BOT = -8;                          // mandra Sa
export const LANE_COUNT = LANE_TOP - LANE_BOT + 1;   // 24
// Tall enough for a block to carry a name that can be read and a body that can
// be grabbed: at 10px both were 7.5px type on an 8px target.
const LANE_H = 13;                                   // px

// The staff's own placement rule, with nothing added: one rung per lane, the
// Ga-Ma gap included, so this and noteY() cannot disagree about what an octave
// is worth.
export function laneOf(svaraIndex, oct) {
  return oct * 8 + SVARA_RUNG[svaraIndex];
}

export const rowOfLane = pos => LANE_TOP - pos;

// Top-down, highest pitch first — the order they are drawn in.
export function laneList() {
  const out = [];
  for (let pos = LANE_TOP; pos >= LANE_BOT; pos -= 1) {
    const oct = Math.floor(pos / 8);
    const rung = pos - oct * 8;
    const svi = SVARA_RUNG.slice(0, 7).indexOf(rung);
    out.push({
      pos,
      oct,
      svi: svi < 0 ? null : svi,
      dead: svi < 0,
      letter: svi < 0 ? '' : SVARA_LETTER[svi],
    });
  }
  return out;
}

// A part is editable when it is a written note or rest with ONE source index.
// The collapsed whole-division rest (`covers`) is not: it stands for several
// source notes at once, so there is no single length a drag on it could set.
const editable = p => p.index != null && !p.merged && p.total != null;

// What the panel REPORTS a part as lasting: the source note's whole played
// length where there is one, and the room it takes in this division otherwise.
const partBeats = p => unitsToBeats(editable(p) ? p.total : p.units);

const selectedPart = parts => parts.find(p => editable(p)
  && state.notes[p.index] === selNote) || null;

export function partsOf(box, rows) {
  const startOf = new Map();
  rows.forEach(r => r.boxes.forEach(b => b.entries.forEach(e => {
    if (e.index == null) return;
    const at = startOf.get(e.index);
    if (at == null || e.at < at) startOf.set(e.index, e.at);
  })));

  const parts = [];
  box.entries.forEach(e => {
    const last = parts[parts.length - 1];
    if (last && e.index != null && last.index === e.index) {
      last.units += e.units;
      return;
    }
    const src = e.index == null ? null : state.notes[e.index];
    parts.push({
      index: e.index,
      note: e.note,
      merged: !!(e.covers && e.covers.length > 1),
      total: src ? Math.round(src.dur * TIME_UNITS_PER_BEAT) : null,
      at: e.at,
      units: e.units,
      before: e.index == null ? 0 : e.at - (startOf.get(e.index) ?? e.at),
    });
  });
  // How much of the note is still to come after this division. It can only be
  // worked out once the run has finished merging, since `units` grows as the
  // pieces are folded in.
  parts.forEach(p => { p.tail = editable(p) ? p.total - p.before - p.units : 0; });
  return parts;
}

// Everything the roll needs to draw itself, and nothing that needs a document.
//
// A note whose sthayi is off the ladder — only reachable from a hand-edited
// file — is pinned to the edge lane and MARKED rather than dropped: silently
// not drawing a note that the staff does draw is the worse failure.
export function rollModel(box, rows, cap) {
  const lanes = laneList();
  const parts = partsOf(box, rows);
  parts.forEach((p, i) => {
    p.i = i;
    const n = p.note;
    if (n.type === 'rest') { p.lane = null; p.row = null; return; }
    const pos = laneOf(n.svaraIndex, n.oct);
    const clamped = Math.max(LANE_BOT, Math.min(LANE_TOP, pos));
    p.lane = clamped;
    p.row = rowOfLane(clamped);
    p.offLadder = clamped !== pos;
    p.filled = isFilled(n.svaraIndex, n.head);
    p.m2 = p.filled && n.svaraIndex === MA_INDEX;
  });
  return {
    cap,
    lanes,
    parts,
    notes: parts.filter(p => p.note.type !== 'rest'),
    rests: parts.filter(p => p.note.type === 'rest'),
  };
}

// ---- drawing --------------------------------------------------------------

const pctOf = (u, cap) => (u / cap) * 100;

function rulerHTML(cap) {
  const cu = countUnits();
  let out = '';
  for (let b = 0; b < cap / cu; b += 1) {
    out += `<span class="roll-tick${isGroupStart(b) ? ' grp' : ''}"`
      + ` style="left:${pctOf(b * cu, cap)}%">${b + 1}</span>`;
  }
  return out;
}

// The sthayi is NAMED down the side, once per band. It used to be one ▲■▼ on
// the Sa of each band, 7px tall, and the gutter then read as the same seven
// letters three times over with nothing saying which seven.
function bandsHTML() {
  return [1, 0, -1].map(oct => `<span class="roll-band" data-oct="${oct}">`
    + `<i>${OCT_MARK[oct]}</i><b>${STHAYI[oct]}</b></span>`).join('');
}

// Only the lanes that hold a note in this division are lettered at full
// strength. 21 equally loud letters is a texture; the three or four in use are
// what the eye is looking for when it reads across from a block.
function keysHTML(lanes, used, selRow) {
  return lanes.map((l, i) => `<span class="roll-key${l.dead ? ' dead' : ''}`
    + `${l.svi === 6 ? ' top' : ''}${used.has(i) ? ' on' : ''}`
    + `${i === selRow ? ' sel' : ''}" data-oct="${l.oct}">`
    + `${l.letter}</span>`).join('');
}

// The grid behind the notes: the lanes themselves, then the metre ruled across
// them. Sub-beat lines are drawn only while they would still read as lines — an
// eight-beat division is 64 dantas wide, and one line per danta in this rail is
// a grey wash, not a grid.
function gridHTML(lanes, cap) {
  let out = lanes.map((l, i) => `<i class="roll-lane${l.dead ? ' dead' : ''}`
    + `${l.svi === 6 ? ' top' : ''}" data-oct="${l.oct}" style="top:${i * LANE_H}px"></i>`).join('');
  const sub = cap <= 4 * TIME_UNITS_PER_BEAT;
  const cu = countUnits();
  for (let u = 1; u < cap; u += 1) {
    const onBeat = u % cu === 0;
    if (!onBeat && !sub) continue;
    const cls = onBeat
      ? (isGroupStart(u / cu) ? 'roll-beat grp' : 'roll-beat')
      : 'roll-sub';
    out += `<i class="${cls}" style="left:${pctOf(u, cap)}%"></i>`;
  }
  return out;
}

// A note that starts or ends outside this division, said in words. It was two
// arrows (↤ ↦) beside a symbol name, which read as a Vasu that plays for a beat.
const carryText = p => [
  p.before ? 'continues from the box before' : '',
  p.tail > 0 ? 'runs on into the next box' : '',
].filter(Boolean).join(' · ');

function titleOf(p) {
  if (p.index == null) return 'Empty — nothing is written here';
  return [partName(p.note), beatsText(partBeats(p)), carryText(p)].filter(Boolean).join(' · ');
}

// Which note a chukki dropped on it goes to (note-drag.js).
const srcAttr = p => (editable(p) ? ` data-src="${p.index}"` : '');

function blockHTML(p, boxAt, cap, sel) {
  const rel = p.at - boxAt;
  const w = Math.min(p.units, cap - rel);
  const cls = ['roll-blk',
    p.index == null ? 'derived' : '',
    editable(p) ? 'edit' : '',
    p === sel || inGroup(p) ? 'sel' : '',
    p.filled ? 'var' : '',
    p.m2 ? 'm2' : '',
    p.offLadder ? 'off' : '',
    p.before ? 'in' : '',
    p.tail > 0 ? 'out' : ''].filter(Boolean).join(' ');
  // A name needs room to be a name. Under a tenth of the division the block is
  // too narrow for one and a clipped letter reads as dirt, so the tooltip and
  // the list below carry it instead.
  const label = w / cap >= 0.1 ? `${headMark(p)} ${svaraName(p.note)}` : '';
  return `<div class="${cls}" data-part="${p.i}"${srcAttr(p)} data-left="${pctOf(rel, cap)}"`
    + ` title="${titleOf(p)}"`
    + ` style="left:${pctOf(rel, cap)}%;width:${pctOf(w, cap)}%;top:${p.row * LANE_H}px">`
    + `<span class="roll-nm">${label}</span>`
    + (editable(p) ? '<span class="roll-grip"></span>' : '')
    + '</div>';
}

// The other notes of a chord: blocks of the same length on their own lanes. They
// follow the note they belong to; a press on one selects it.
function chordHTML(p, boxAt, cap, sel) {
  const rel = p.at - boxAt;
  return (p.note.chord || []).map(q => {
    const filled = isFilled(q.svaraIndex, q.head);
    const m2 = filled && q.svaraIndex === MA_INDEX;
    return '<div class="roll-blk chord' + (p === sel || inGroup(p) ? ' sel' : '') + (filled ? ' var' : '') + (m2 ? ' m2' : '')
      + '" data-part="' + p.i + '" data-left="' + pctOf(rel, cap) + '" title="' + titleOf(p) + '" style="left:' + pctOf(rel, cap)
      + '%;width:' + pctOf(Math.min(p.units, cap - rel), cap) + '%;top:' + rowOfLane(laneOf(q.svaraIndex, q.oct)) * LANE_H + 'px">'
      + '<span class="roll-nm">' + headMark({ filled, m2 }) + ' ' + svaraName(q) + '</span></div>';
  }).join('');
}

// Silence gets a lane of its own under the roll rather than being drawn as
// empty space. A true piano roll would show nothing there — but a written
// Maguru rest IS score, and one that cannot be seen or reached from this panel
// is one nobody can edit; a half-empty division would also look exactly like a
// full one. Room nobody has written in is drawn too, but faint and unlabelled:
// it is not a rest, it is where the next note goes.
function restsHTML(rests, boxAt, cap, sel) {
  return rests.map(p => {
    const rel = p.at - boxAt;
    const w = Math.min(p.units, cap - rel);
    const cls = ['roll-rest', p.index == null ? 'derived' : '',
      editable(p) ? 'edit' : '', p === sel ? 'sel' : ''].filter(Boolean).join(' ');
    return `<div class="${cls}" data-part="${p.i}"${srcAttr(p)} data-left="${pctOf(rel, cap)}"`
      + ` title="${titleOf(p)}"`
      + ` style="left:${pctOf(rel, cap)}%;width:${pctOf(w, cap)}%">`
      + `<span class="roll-len">${p.index == null ? '' : beatsLabel(partBeats(p))}</span>`
      + (editable(p) ? '<span class="roll-grip"></span>' : '')
      + '</div>';
  }).join('');
}

function rollHTML(model, boxAt, sel) {
  const { lanes, notes, rests, cap } = model;
  const used = new Set(notes.flatMap(p => [p.row, ...(p.note.chord || []).map(q => rowOfLane(laneOf(q.svaraIndex, q.oct)))]));
  // Where the score is sounding, if it is sounding in THIS division. It rides
  // on the same state the staff's own highlight reads, so the line and the
  // recoloured glyph cannot point at different notes.
  const head = state.playing && state.hlAt != null
    && state.hlAt >= boxAt && state.hlAt < boxAt + cap
    ? `<i class="roll-head" style="left:${pctOf(state.hlAt - boxAt, cap)}%"></i>` : '';
  // Focusable, because the arrow keys edit the selected note only while the
  // roll has the focus — everywhere else they belong to the break tool. The
  // data-act is what lets inspector.js put the focus back after a rebuild.
  return `<div class="roll" tabindex="0" data-act="roll" style="--lane-h:${LANE_H}px;--lanes:${lanes.length}">`
    + '<div class="roll-gut">beat</div>'
    + `<div class="roll-ruler">${rulerHTML(cap)}</div>`
    + `<div class="roll-bands">${bandsHTML()}</div>`
    + `<div class="roll-keys">${keysHTML(lanes, used, sel ? sel.row : null)}</div>`
    + `<div class="roll-track">${gridHTML(lanes, cap)}`
    + notes.map(p => blockHTML(p, boxAt, cap, sel)).join('')
    + notes.map(p => chordHTML(p, boxAt, cap, sel)).join('') + head + '</div>'
    + '<div class="roll-gut">rest</div>'
    + `<div class="roll-rests">${restsHTML(rests, boxAt, cap, sel)}</div>`
    + '</div>';
}

// ---- the readout and the control row ---------------------------------------

const btn = (act, label, title, { on = false, off = false, beats = null } = {}) =>
  `<button type="button" class="sed-b${on ? ' on' : ''}" data-act="${act}" title="${title}"`
  + (beats == null ? '' : ` data-beats="${beats}"`)
  + `${off ? ' disabled' : ''}>${label}</button>`;

// What is selected, on one line: which note, where it starts, how long it
// plays. With nothing selected the same line says what the division holds.
function lcdText(p, boxAt) {
  const n = p.note;
  const isNote = n.type !== 'rest';
  return [isNote ? STHAYI[n.oct] || '' : '',
    p.before ? '' : 'beat ' + beatsLabel(unitsToBeats(p.at - boxAt) + 1),
    '<span class="sec-len">' + beatsText(partBeats(p)) + '</span>',
    carryText(p)].filter(Boolean).join(' · ');
}

// Only what a drag cannot say. A control that would do nothing is disabled
// rather than left to be pressed and ignored — a svara with no second form, a
// length the chukki cannot be put on.
function barHTML(p, empty) {
  const many = selMany.length ? selectedIndexes().length : 0;
  if (!p && many) {
    return '<div class="sed"><span>' + many + ' notes selected</span>'
      + btn('del', 'Delete', 'Delete them all — silence stays in their place') + '</div>';
  }
  if (!p) return '<div class="sed empty">' + (empty
    ? 'Empty section. Drag a symbol here, press Ctrl+V to paste a copied note or section, or record into it.'
    : 'Click a note to edit it.') + '</div>';
  const n = p.note;
  const is = symbolOf(p.total);
  // A length that takes more than one glyph to write is no symbol's, so it is
  // listed as itself rather than a symbol being shown that it is not.
  const length = '<select class="sed-len" data-act="len" aria-label="Length">'
    + (is ? '' : `<option selected disabled>${beatsText(unitsToBeats(p.total))}</option>`)
    + LENGTHS.map(sym => `<option value="${SOUND[sym].dur}"${is?.sym === sym ? ' selected' : ''}>`
      + `${SYM_LABEL[sym]} · ${beatsLabel(SOUND[sym].dur)}</option>`).join('')
    + '</select>';
  const dottable = !!is && DOTTABLE.includes(is.sym);
  const dot = btn('dot', '•', 'Chukki — half as long again', {
    on: !!is?.dot,
    off: !dottable,
    beats: dottable ? SOUND[is.sym].dur * (is.dot ? 1 : DOT_MULT) : null,
  });

  let head = '';
  if (n.chord) {
    head = '<span class="sed-pair">' + pitchesOf(n).map((q, k) => btn('out' + k,
      TONE_LETTER[semiOf(q.svaraIndex, q.head) % 12] + OCT_MARK[q.oct] + ' ×', 'Take this note out of the chord')).join('') + '</span>';
  } else if (n.type !== 'rest') {
    const tone = SVARA_TONES[n.svaraIndex];
    const two = hasVariant(n.svaraIndex);
    const varMark = n.svaraIndex === MA_INDEX ? '△' : '●';
    head = '<span class="sed-pair">'
      + btn('nat', `○ ${TONE_LETTER[tone.natural]}`, 'Hollow — the natural',
        { on: !p.filled, off: !two })
      + (two ? btn('var', `${varMark} ${TONE_LETTER[tone.variant]}`,
        n.svaraIndex === MA_INDEX ? 'Triangle — the raised Ma' : 'Filled — the lowered one',
        { on: p.filled }) : '')
      + '</span>';
  }
  return `<div class="sed">${length}${dot}${head}`
    + '<button type="button" class="sed-b sed-del" data-act="del"'
    + ` title="${n.type === 'rest' ? 'Delete this rest' : 'Delete — leaves silence in its place'}">Delete</button>`
    + '</div>';
}

// THIS BOX'S QUANTIZE, as Logic's region Q settings: grid, Strength and
// Range, kept per box in state.boxQ (score.js quantizeRange()) and applied to
// the notes played into it from their raw edges, so any of the three can be
// changed again later — "off" puts the box back as played. A box never set
// shows the Edit menu's Strength and Range as its starting values.
const QUANT_PICKS = [[1, 'off'], [2, 'praya ¼'], [4, 'vasu ½'], [8, 'bindu 1'], [16, 'guru 2'], [32, 'Maguru 4']];
const STRENGTH_PICKS = QUANTIZE_STRENGTHS.map(s => [s, s + '%']);
const RANGE_PICKS = QUANTIZE_RANGES.map(r => [r, !r ? 'all notes' : (r > 0 ? '> ' : '≤ ') + Math.abs(r) + ' danta']);
const opts = (picks, cur) => picks.map(([v, l]) =>
  '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + l + '</option>').join('');
const quantHTML = (any, at) => {
  const cur = state.boxQ?.[at];
  const off = any ? '' : ' disabled';
  return '<span class="sec-q" title="'
    + (any ? 'Quantize this box: grid, Strength, Range. Moves where its notes start; kept with the box.'
      : 'No notes in this box to quantize') + '">'
    + '<select class="sec-quant" data-q="q"' + off + '>'
    + (cur ? '' : '<option value="" selected>Quantize…</option>') + opts(QUANT_PICKS, cur?.q) + '</select>'
    + '<select class="sec-quant" data-q="s"' + off + '>' + opts(STRENGTH_PICKS, cur?.s ?? state.qStrength) + '</select>'
    + '<select class="sec-quant" data-q="r"' + off + '>' + opts(RANGE_PICKS, cur?.r ?? state.qRange) + '</select>'
    + '<button type="button" class="sec-step sec-qgo" title="Quantize again — for notes added or moved since"'
    + (any && cur ? '' : ' disabled') + '>Q</button>'
    + '</span>';
};

const stepHTML = (act, at, label, title) =>
  `<button type="button" class="sec-step" data-act="${act}" title="${title}"`
  + (at == null ? ' disabled' : ` data-at="${at}"`) + `>${label}</button>`;

// RECORD FROM THIS BOX (score.js beginBoxTake): the metronome counts in, the
// beats are counted while you play, and on Stop what you played appears in
// place across as many boxes as it takes.
// Every pass is kept; the list under the header picks which one is on the sheet.
const recHTML = () => '<button type="button" class="sec-step sec-rec' + (boxTakeOn() ? ' on' : '')
  + '" data-act="rec" title="Record from this box, as long as you play: the beats are counted while you play and the notes appear here when you stop. Press again (or Stop) to finish.">'
  + (boxTakeOn() ? '■ Stop' : '● Rec') + '</button>';
function takesHTML(at) {
  const tk = state.boxTakes?.[at];
  if (!tk) return '<div class="sec-takes">' + recHTML() + '</div>';
  const name = i => (tk.orig ? (i ? 'Take ' + i : 'Before') : 'Take ' + (i + 1));
  return '<div class="sec-takes">' + recHTML() + '<span>Takes</span>'
    + tk.takes.map((_, i) => '<span class="sec-tk"><button type="button" data-take="' + i + '"'
      + (i === tk.pick ? ' class="on"' : '') + ' title="Put this take on the sheet">' + name(i) + '</button>'
      + '<button type="button" data-drop="' + i + '" title="Delete this take">×</button></span>').join('')
    + (tk.pick >= 0 ? '<button type="button" data-keep="' + tk.pick + '" title="Keep the take on the sheet and forget the others">Keep only this</button>' : '')
    + '</div>';
}
let recFill = null;
export function recordBox(at) {
  if (boxTakeOn()) { stopMetronome(); return; }
  if (state.metroOn) stopMetronome();
  beginBoxTake(at);   // first: the fill switch below renders, and must see a take
  recFill = state.fill;
  if (state.fill !== 'metro') document.querySelector('#fillModes [data-fill="metro"]')?.click();
  startMetronome();
  render();           // the button now says Stop
  requestAnimationFrame(drawRecLine);
}

// THE PLAYHEAD while recording, as Logic draws it: a red line on the staff at
// recordingAt(), moved every frame, the sheet scrolled along to keep it in
// view. Display only, and gone the moment the take stops. Beside ● the count
// of metronome beats recorded so far.
let recLine = null, recRows = null, recRow = -1, recGrow = null;
function drawRecLine() {
  const count = document.getElementById('recCount');
  if (!boxTakeOn()) { recLine?.remove(); recLine = null; recRow = -1; recGrow = null; if (count) count.hidden = true; return; }
  requestAnimationFrame(drawRecLine);
  if (count) { count.hidden = false; count.textContent = recordedBeats(); }
  recRows ||= scoreRows(state.recView?.() || state.notes);
  const at = recordingAt();
  const p = unitPos(recRows, at);
  const svg = p && document.querySelector('#score .srow[data-row="' + p.row + '"] svg');
  if (!svg) {
    // The playhead ran past the drawn sheet: draw once more, which adds its box.
    const box = Math.floor(at / boxUnits());
    if (recGrow !== box) { recGrow = box; render(); }
    return;
  }
  const r = svg.getBoundingClientRect();
  if (!recLine) {
    recLine = document.createElement('div');
    recLine.className = 'rec-line';
    document.body.appendChild(recLine);
  }
  recLine.style.left = (r.left + ((LPAD + p.x) / VW) * r.width).toFixed(1) + 'px';   // unitPos x is from LPAD
  recLine.style.top = r.top + 'px';
  recLine.style.height = r.height + 'px';
  if (p.row !== recRow) { recRow = p.row; svg.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() }); }
}
// The transport's ● Rec: the box open in the section panel, else the first
// empty box after the music. Again: stop.
export function recordHere() {
  if (boxTakeOn()) { stopMetronome(); return; }
  if (document.querySelector('#inspectBody .roll') && openSection != null) {
    recordBox(openSection);
    return;
  }
  const boxes = scoreRows().flatMap(r => r.boxes);
  const k = boxes.findLastIndex(b => b.entries.some(e => e.index != null));
  const next = boxes[k + 1];
  recordBox(next ? Number(next.at) : k < 0 ? 0 : Number(boxes[k].at) + boxUnits());
}
document.getElementById('recBtn')?.addEventListener('click', recordHere);
// ■ Stop ends a recording too, as it does in Logic.
document.getElementById('bStop')?.addEventListener('click', () => { if (boxTakeOn()) stopMetronome(); });

// After Stop (which files the take), the fill mode the user had comes back.
document.addEventListener('score:rendered', () => {
  document.getElementById('recBtn')?.classList.toggle('on', boxTakeOn());
  recRows = null;   // the pass grew: the playhead measures the new layout
  if (!boxTakeOn() && recFill) {
    const f = recFill;
    recFill = null;
    if (f !== state.fill) document.querySelector('#fillModes [data-fill="' + f + '"]')?.click();
  }
});

// `nav` is the division on either side, as clock positions, or null at an end.
export function sectionHTML(box, model, cap, nav = {}) {
  const beatsN = cap / TIME_UNITS_PER_BEAT;
  const written = model.parts.filter(p => p.index != null);
  const freeU = cap - written.reduce((u, p) => u + p.units, 0);
  const notes = model.notes.length;
  const sel = selectedPart(model.parts);
  const room = freeU > 0 ? beatsText(unitsToBeats(freeU)) + ' free' : 'full';
  const name = sel && (sel.note.type === 'rest' ? 'Rest' : headMark(sel) + ' ' + chordName(sel.note));
  const lcd = sel
    ? `<b>${name}</b>${lcdText(sel, Number(box.at))}`
    : `${beatsN} beats · ${notes} note${notes === 1 ? '' : 's'} · ${room}`;
  return '<div class="ihead sec">'
    + stepHTML('prev', nav.prev, '‹', 'Previous box')
    + `<span class="big">Box ${Math.floor(box.at / cap) + 1}</span>`
    + stepHTML('next', nav.next, '›', 'Next box')
    + `<span class="sec-lcd">${lcd}</span>`
    + `<button type="button" class="sec-step" data-act="copy" title="${selectedIndexes().length > 1 ? 'Copy these notes (Ctrl+C)' : sel ? 'Copy this note (Ctrl+C)' : 'Copy the whole box (Ctrl+C)'}">Copy</button>`
    + '<button type="button" class="sec-step" data-act="paste" title="Paste after the selected note, or into this box (Ctrl+V)">Paste</button>'
    + quantHTML(written.some(p => state.notes[p.index]?.type === 'note'), Number(box.at)) + '</div>'
    + takesHTML(Number(box.at))
    + '<div class="iedit"><div class="stime-wrap">'
    + rollHTML(model, Number(box.at), sel)
    + barHTML(sel, !model.parts.length)
    + '<div class="sed-hint">Drag a symbol in from the left · drag to move · drag the right edge to resize · right-drag to select several · '
    + '↑↓ svara · Shift ↑↓ sthayi · ←→ nudge · Del · Ctrl+C / Ctrl+V copy, paste</div>'
    + '</div></div>';
}

// ---- dragging -------------------------------------------------------------

// A drag survives a re-render only because nothing commits until the pointer is
// released — but playback re-renders on every beat, and replacing the markup
// under a moving finger would drop the gesture on the floor. The panel asks
// this before putting itself back, exactly as it already asks whether a field
// has the focus.
let dragging = false;
export const sectionBusy = () => dragging;

const LANES = laneList();

// Where a vertical drag lands. Dead lanes cannot be written on, so one is
// stepped OVER in the direction of travel rather than snapped back from —
// refusing the drop would make the empty rung feel like a wall two lanes thick,
// when what it actually is on the staff is a line you pass through.
export function landingRow(row, dir) {
  const r = Math.max(0, Math.min(LANES.length - 1, row));
  if (!LANES[r].dead) return r;
  const step = r + (dir >= 0 ? 1 : -1);
  return step < 0 || step >= LANES.length ? r - (dir >= 0 ? 1 : -1) : step;
}

// Where a palette symbol `units` long would land with the pointer at (x, y):
// null off the roll. The lane is the svara (none over the rest lane). Over a note
// it goes before or after it, as on the sheet, but never into the next section;
// over silence it starts on its own grid (a bindu on a beat, a vasu on a half).
export function rollDrop(x, y, units, rows) {
  const over = document.elementFromPoint(x, y)?.closest('.roll-track, .roll-rests');
  const box = over && rows.flatMap(r => r.boxes).find(b => Number(b.at) === openSection);
  if (!box) return null;
  const cap = boxUnits();
  const r = over.parentElement.querySelector('.roll-track').getBoundingClientRect();
  const u = Math.max(0, Math.min(cap - 1, Math.floor(((x - r.left) / r.width) * cap)));
  const notes = partsOf(box, rows).filter(p => p.note.type !== 'rest')
    .map(p => ({ from: p.at - openSection, to: p.at - openSection + p.units }));
  const on = notes.find(p => u >= p.from && u < p.to);
  const rel = on
    ? (u < (on.from + on.to) / 2 || on.to >= cap ? on.from : on.to)
    : Math.max(u - (u % Math.min(units, TIME_UNITS_PER_BEAT)), ...notes.filter(p => p.to <= u).map(p => p.to));
  const at = (y - r.top) / LANE_H;
  const row = landingRow(Math.floor(at), at % 1 < 0.5 ? -1 : 1);
  return {
    unit: openSection + rel,
    pitch: over.matches('.roll-track') ? { svi: LANES[row].svi, oct: LANES[row].oct } : null,
    roll: {
      left: r.left + (rel / cap) * r.width, top: r.top + row * LANE_H,
      width: (Math.min(units, cap - rel) / cap) * r.width, height: LANE_H,
    },
  };
}

// Both ways of changing a length end in setNoteDuration(), and both axes of a
// move end in moveNote(), so a dragged note and a typed one cannot land by
// different rules — and one gesture is one undo.
//
// A drag listens on the WINDOW, the way breaks.js and repeats.js do, rather
// than on the block or through setPointerCapture. A block is a lane tall and
// the pointer leaves it within one lane of vertical travel, so element-bound
// listeners hear the press and then nothing — the note would follow the pointer
// only while the pointer stayed on top of it, which for an upward drag is never.
// The window also survives the element: render() rebuilds the panel, and a
// listener on markup that has just been replaced is a gesture dropped halfway.
//
// `redraw` puts the panel back WITHOUT a score render — a selection changes
// what the editor shows and nothing on the staff. Every edit that turns out to
// be a no-op calls it too, which is what puts a dragged block back where it
// was: an edit that lands re-renders the score, and that rebuilds the panel.
export function wireSection(panel, model, boxAt, cap, redraw, go) {
  const track = panel.querySelector('.roll-track');
  if (!track) return;
  const roll = panel.querySelector('.roll');
  const parts = model.parts;
  const sel = selectedPart(parts);
  const MAX_UNITS = 64 * TIME_UNITS_PER_BEAT;
  const all = [...panel.querySelectorAll('.roll-blk, .roll-rest')];
  const pick = p => selectNote(p.index);
  const group = selMany.length ? selectedIndexes() : [];

  // Any press on the roll gives it the focus, which is what sends the arrow
  // keys here. In the CAPTURE phase, because the drags below preventDefault()
  // their pointerdown (so the browser would not focus anything) and the grip
  // stops it propagating. It also takes the focus OFF the length menu, which
  // inspector.js will not rebuild the panel under.
  roll.addEventListener('pointerdown', ev => {
    roll.focus({ preventScroll: true });
    if (ev.button === 0) return;
    ev.stopPropagation();   // only the left button moves and resizes
    if (ev.button === 2) lasso(ev);
  }, true);
  roll.addEventListener('contextmenu', ev => ev.preventDefault());

  // ---- the right button: a box round the notes to work on together ----
  function lasso(ev) {
    ev.preventDefault();
    dragging = true;
    const box = document.createElement('i');
    box.className = 'roll-lasso';
    track.append(box);
    const blocks = [...track.querySelectorAll('.roll-blk.edit')];
    let caught = [];
    const move = e2 => {
      const r = track.getBoundingClientRect();
      const [x0, x1] = [ev.clientX, e2.clientX].sort((a, b) => a - b);
      const [y0, y1] = [ev.clientY, e2.clientY].sort((a, b) => a - b);
      box.style.cssText = `left:${x0 - r.left}px;top:${y0 - r.top}px;width:${x1 - x0}px;height:${y1 - y0}px`;
      caught = blocks.filter(el => {
        const b = el.getBoundingClientRect();
        const hit = b.left <= x1 && b.right >= x0 && b.top <= y1 && b.bottom >= y0;
        el.classList.toggle('sel', hit);
        return hit;
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      // Let go over the page, the right button must not also act there.
      const quiet = e2 => { e2.preventDefault(); e2.stopPropagation(); };
      window.addEventListener('contextmenu', quiet, true);
      setTimeout(() => window.removeEventListener('contextmenu', quiet, true), 100);
      dragging = false;
      selectNotes(caught.map(el => Number(el.dataset.src)));
      redraw();
    };
    move(ev);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  panel.querySelectorAll('.sec-step[data-at]').forEach(b =>
    b.addEventListener('click', () => go(Number(b.dataset.at))));
  panel.querySelectorAll('.sec-step[data-act="copy"], .sec-step[data-act="paste"]').forEach(b =>
    b.addEventListener('click', () => clipboard(b.dataset.act === 'copy' ? 'c' : 'v')));
  panel.querySelector('.sec-rec')?.addEventListener('click', () => recordBox(boxAt));
  panel.querySelectorAll('.sec-takes [data-take]').forEach(b =>
    b.addEventListener('click', () => pickTake(boxAt, Number(b.dataset.take))));
  panel.querySelectorAll('.sec-takes [data-drop]').forEach(b =>
    b.addEventListener('click', () => dropTake(boxAt, Number(b.dataset.drop))));
  panel.querySelector('.sec-takes [data-keep]')?.addEventListener('click', e =>
    dropTake(boxAt, Number(e.target.dataset.keep), true));
  // Any of the three re-quantizes the box with all three; no grid yet, no move.
  // Q does it again: picking the same grid twice is no change to a menu.
  const requant = () => {
    const v = k => panel.querySelector('.sec-quant[data-q="' + k + '"]').value;
    if (v('q') === '') return;
    if (!quantizeRange(boxAt, boxAt + cap, Number(v('q')), Number(v('s')), Number(v('r')))) {
      scoreHint('Nothing to move — the notes in this box are already in place for that setting.', true);
    }
    // The menu still has the focus, so the panel did not rebuild itself.
    redraw();
  };
  panel.querySelectorAll('.sec-quant').forEach(m => m.addEventListener('change', requant));
  panel.querySelector('.sec-qgo')?.addEventListener('click', requant);

  // Everything downstream of a moved note moves with it. A sequence has no room
  // to slide one note through, so this is not decoration — it is what the edit
  // does, shown while it can still be reconsidered.
  const ripple = (from, dUnits) => all.forEach(el => {
    const p = parts[Number(el.dataset.part)];
    if (!p || p.at <= from) return;
    el.style.left = `${Number(el.dataset.left) + pctOf(dUnits, cap)}%`;
  });

  // ---- right edge: how long it plays ----
  all.filter(el => el.classList.contains('edit')).forEach(el => {
    const i = Number(el.dataset.part);
    const p = parts[i];
    const grip = el.querySelector('.roll-grip');
    const lane = el.closest('.roll-track, .roll-rests');
    if (!grip || !lane) return;

    grip.addEventListener('pointerdown', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      dragging = true;
      const r = lane.getBoundingClientRect();
      const rel = p.at - boxAt;
      const left = r.left + (rel / cap) * r.width;
      let total = p.total;

      const move = e2 => {
        // Where the pointer is, read as a position on the division's clock —
        // the roll measures the metre, so a boundary means the beat it is over.
        // Dragging past the right edge is a real answer (the note runs on into
        // the next division), so only the DRAWING is clamped.
        const inBox = Math.round(((e2.clientX - left) / r.width) * cap);
        total = Math.max(1, Math.min(MAX_UNITS, p.before + inBox));
        const shown = Math.max(1, Math.min(total - p.before, cap - rel));
        el.style.width = `${pctOf(shown, cap)}%`;
        el.classList.toggle('out', total - p.before > cap - rel);
        const b = unitsToBeats(total);
        const len = el.querySelector('.roll-len');
        if (len) len.textContent = beatsLabel(b);
        const lcd = p === sel && panel.querySelector('.sec-len');
        if (lcd) lcd.textContent = beatsText(b);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        dragging = false;
        pick(p);
        if (!setNoteDuration(p.index, unitsToBeats(total))) redraw();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  });

  track.querySelectorAll('.roll-blk.chord').forEach(el =>
    el.addEventListener('pointerdown', () => { pick(parts[Number(el.dataset.part)]); redraw(); }));

  // ---- the body: pitch and position, in one gesture ----
  panel.querySelectorAll('.roll-blk.edit').forEach(el => {
    const p = parts[Number(el.dataset.part)];

    el.addEventListener('pointerdown', ev => {
      if (ev.target.closest('.roll-grip')) return;
      ev.preventDefault();
      dragging = true;
      const r = track.getBoundingClientRect();
      const x0 = ev.clientX;
      const y0 = ev.clientY;
      const row0 = p.row;
      let dUnits = 0;
      let row = row0;
      let moved = false;
      // One of several selected: they all move, by the same time and svaras.
      const many = inGroup(p) ? parts.filter(inGroup) : null;
      let steps = 0;

      const move = e2 => {
        const dx = e2.clientX - x0;
        const dy = e2.clientY - y0;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
        if (many) {
          row = landingRow(row0 + Math.round(dy / LANE_H), dy);
          const want = (LANES[row].oct * 7 + LANES[row].svi) - (LANES[row0].oct * 7 + LANES[row0].svi);
          ({ delta: dUnits, steps } = groupRoom(group, Math.round((dx / r.width) * cap), want));
          for (const q of many) {
            const s = LANES[q.row].oct * 7 + LANES[q.row].svi + steps;
            const b = all.find(x => Number(x.dataset.part) === q.i);
            b.style.left = `${Number(b.dataset.left) + pctOf(dUnits, cap)}%`;
            b.style.top = `${rowOfLane(laneOf(((s % 7) + 7) % 7, Math.floor(s / 7))) * LANE_H}px`;
          }
          return;
        }
        // The wall is asked about, not assumed: nudgeRoom() answers with the
        // units actually available, so the block stops in front of the previous
        // note here exactly as it would in the score.
        dUnits = nudgeRoom(p.index, Math.round((dx / r.width) * cap));
        row = landingRow(row0 + Math.round(dy / LANE_H), dy);
        el.classList.toggle('walled', dx < -6 && dUnits === 0);
        el.style.left = `${Number(el.dataset.left) + pctOf(dUnits, cap)}%`;
        el.style.top = `${row * LANE_H}px`;
        ripple(p.at, dUnits);
      };
      const up = e2 => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        dragging = false;
        if (many && moved) { if (!moveNotes(group, dUnits, steps)) redraw(); return; }
        // Whatever was just touched is the note being worked on.
        pick(p);
        // A click that went nowhere is not a move: it selects. With shift it
        // also flips the notehead — the shortcut for the editor's own button,
        // and a no-op on Sa and Pa, which have no second form to flip to.
        const done = moved
          ? moveNote(p.index, { svaraIndex: LANES[row].svi, oct: LANES[row].oct, delta: dUnits })
          : e2.shiftKey
            && setNoteHead(p.index, isFilled(p.note.svaraIndex, p.note.head) ? 'o' : 'f');
        if (!done) redraw();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  });

  // Empty roll puts the selection down, which is what brings the how-to back.
  track.addEventListener('pointerdown', ev => {
    if (ev.target.closest('.roll-blk') || !selectedIndexes().length) return;
    selectNote(null);
    redraw();
  });

  // ---- the rest lane: click to select ----
  parts.filter(p => editable(p) && p.note.type === 'rest').forEach(p => {
    all.find(el => Number(el.dataset.part) === p.i)
      ?.addEventListener('click', () => { pick(p); redraw(); });
  });

  // ---- no note selected: the arrows move the whole section ----
  sectionAt = sel || group.length ? null : boxAt;
  openSection = boxAt;
  goSection = go;
  if (!sectionKeys) { sectionKeys = true; document.addEventListener('keydown', onSectionKey); }
  if (!sel && !group.length) return;

  // ---- the selected note or notes: the control row and the keys ----
  const i = sel?.index;
  const src = state.notes[i];
  const isNote = !sel || src.type === 'note';
  const pitchTo = row => setNotePitch(i, LANES[row].svi, LANES[row].oct);
  const run = !sel ? {
    up: () => moveNotes(group, 0, 1),
    down: () => moveNotes(group, 0, -1),
    octup: () => moveNotes(group, 0, 7),
    octdown: () => moveNotes(group, 0, -7),
    earlier: () => moveNotes(group, -1, 0),
    later: () => moveNotes(group, 1, 0),
    del: () => removeNotes(group),
  } : {
    up: () => pitchTo(landingRow(sel.row - 1, -1)),
    down: () => pitchTo(landingRow(sel.row + 1, 1)),
    octup: () => setNotePitch(i, src.svaraIndex, src.oct + 1),
    octdown: () => setNotePitch(i, src.svaraIndex, src.oct - 1),
    nat: () => setNoteHead(i, 'o'),
    var: () => setNoteHead(i, 'f'),
    earlier: () => nudgeNote(i, -1),
    later: () => nudgeNote(i, 1),
    del: () => removeNote(i),
  };
  panel.querySelectorAll('.sed button[data-act]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.beats) setNoteDuration(i, b.dataset.beats);
    else if (b.dataset.act.startsWith('out')) removeFromChord(i, Number(b.dataset.act.slice(3)));
    else run[b.dataset.act]?.();
  }));
  // The length menu. The panel does not rebuild itself under a focused field
  // (playback would close the menu while it is being read), so it is asked to
  // here.
  const len = panel.querySelector('.sed-len');
  len?.addEventListener('change', () => { setNoteDuration(i, len.value); redraw(); });

  // Only with the focus on the roll, and stopped there: on the document the
  // arrows nudge the current break and Backspace deletes the LAST note.
  roll.addEventListener('keydown', e => {
    if (e.target !== roll || e.ctrlKey || e.metaKey || e.altKey) return;
    const act = (e.shiftKey && SHIFT_KEYS[e.key]) || KEYS[e.key];
    if (!act || (act !== 'del' && !isNote)) return;
    e.preventDefault();
    e.stopPropagation();
    run[act]();
  });
}

// With a section open and no note in it selected, the arrow keys go to another
// box: ←→ the previous / next one, ↑↓ the one above / below in the next row.
// Nothing in the score changes. One listener for the document, reading the
// section last wired — not while typing in a field, not while a tool (Break's
// ←→) owns the keys.
// Ctrl+C copies the note or rest you clicked — or, with none, the whole open
// section; Ctrl+V pastes after the selected note (or the open section).
let sectionAt = null;
let openSection = null;
let goSection = null;
let sectionKeys = false;
// Copy ('c') the selected note, or the open box with none; paste ('v') after it.
function clipboard(k) {
  const on = selectedIndexes();
  if (k === 'c') { if (on.length > 1) copyNotes(on); else if (on.length) copyItem(on[0]); else copySection(openSection); return; }
  const put = paste(openSection, on.at(-1));
  if (!Array.isArray(put)) return;
  selectNotes(put.filter(n => put.length === 1 || n.type === 'note').map(n => state.notes.indexOf(n)));
  render();   // the panel was drawn by the paste, before they were selected
}
function onSectionKey(e) {
  if (state.tool || !document.querySelector('#inspectBody .roll')) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && openSection != null && (k === 'c' || k === 'v')) {
    e.preventDefault();
    clipboard(k);
    return;
  }
  if (sectionAt == null || e.ctrlKey || e.metaKey || e.altKey) return;
  const v = { ArrowUp: 1, ArrowDown: -1 }[e.key];
  const h = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!v && !h) return;
  const to = boxBeside(sectionAt, h || 0, -v || 0);
  e.preventDefault();
  if (to != null) goSection?.(to);
}

// The box `dx` along the flow, or `dy` rows down in the same column (the
// nearest one a short row has). Only boxes with something in them open.
function boxBeside(at, dx, dy) {
  const rows = scoreRows();
  const r = rows.findIndex(row => row.boxes.some(b => Number(b.at) === at));
  if (r < 0) return null;
  const c = rows[r].boxes.findIndex(b => Number(b.at) === at);
  let box;
  if (dx) {
    const flat = rows.flatMap(row => row.boxes);
    box = flat[flat.indexOf(rows[r].boxes[c]) + dx];
  } else {
    const row = rows[r + dy];
    box = row && row.boxes[Math.min(c, row.boxes.length - 1)];
  }
  return box && box.entries.length ? Number(box.at) : null;
}

const KEYS = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'earlier', ArrowRight: 'later',
  Delete: 'del', Backspace: 'del',
};
const SHIFT_KEYS = { ArrowUp: 'octup', ArrowDown: 'octdown' };
