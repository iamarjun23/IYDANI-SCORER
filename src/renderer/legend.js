// "What is what" — the notation legend.
//
// Every glyph in here is drawn by the SAME code that draws the staff:
// noteGlyph() for the sound symbols and noteheads, restMark() for the rests,
// ledgerLines()/noteY() for the sthayi diagram, and repeatGlyphSVG() for the
// braces. Nothing is re-drawn by hand, so the legend cannot end up
// explaining a symbol the editor no longer writes.
//
// The tiles have a white ground because the notation ink is near-black and the
// panel is not: the legend shows the marks as they land on paper.

import {
  SOUND, REST_MAP, DOT_MULT,
  GOLI_R, NOTE_SCALE, STEM_LEN, STEP, TOPY, GTOP, MAGY, BOTY, STAFF,
  TONE_LETTER, semiOf, REST_MID, REST_SPIKE_H,
} from './config.js';
import { state } from './state.js';
import {
  noteGlyph, noteY, ledgerLines, stemTip, stemPointsDown, restMark,
  repeatGlyphSVG, render,
} from './notation.js';

// REST_MAP is rest-key -> sound-name; the legend walks the sounds, so invert it.
const REST_KEY = Object.fromEntries(
  Object.entries(REST_MAP).map(([key, sound]) => [sound, key]),
);

// Beats, written the way a musician says them rather than as decimals.
const BEATS = {
  4: '4 beats', 2: '2 beats', 1: '1 beat',
  0.5: '½ beat', 0.25: '¼ beat', 0.125: '⅛ beat',
  6: '6 beats', 3: '3 beats', 1.5: '1½ beats',
};
const beats = d => BEATS[d] || `${d} beats`;

// The six sound symbols, longest first — the order they are learnt in.
const SOUNDS = [
  ['Maguru', 'Maguru', 'A ring capping the stem.'],
  ['guru', 'Guru', 'A curl capping the stem, bulging right.'],
  ['bindu', 'Bindu', 'The plain note — stem, no ornament.'],
  ['vasu', 'Vasu', 'One bar across the stem.'],
  ['praya', 'Praya', 'Two bars.'],
  ['danta', 'Danta', 'Three bars.'],
];

// One glyph on its own tile. The stem runs UP from the goli, the madhya way, so
// every symbol is shown at the same size and the ornaments line up down the
// column. The box is measured off the glyph's real reach rather than guessed:
// the tip is STEM_LEN past the goli's edge, and the widest ornament is a bar.
const GOLI = GOLI_R * NOTE_SCALE;
const G_TOP = GOLI + STEM_LEN + 6;
const G_BOT = GOLI + 6;
const G_HALF = 15;

export function glyphTile(sound, opts = {}) {
  const { filled = false, dot = false, triangle = false } = opts;
  const w = G_HALF * 2 + (dot ? 10 : 0);
  const body = noteGlyph(0, 0, sound, filled, 1, dot, null, triangle);
  return `<svg class="lgd-glyph" viewBox="${-G_HALF} ${-G_TOP} ${w} ${G_TOP + G_BOT}"`
    + ` width="${w * 1.15}" height="${(G_TOP + G_BOT) * 1.15}">${body}</svg>`;
}

// The rests, drawn by the staff's own restMark(). R_HALF clears the widest of
// them — Maguru's ring — and the box is the wedge's own height with a little
// air, so all six tiles line up on REST_MID the way they do on the staff.
const R_HALF = 13;
const R_PAD = 4;

function restTile(sound) {
  const key = REST_KEY[sound];
  if (!key) return '';
  const top = REST_MID - REST_SPIKE_H / 2 - R_PAD;
  const h = REST_SPIKE_H + R_PAD * 2;
  return `<svg class="lgd-glyph" viewBox="${-R_HALF} ${top} ${R_HALF * 2} ${h}"`
    + ` width="${R_HALF * 2 * 1.15}" height="${h * 1.15}">${restMark(0, key)}</svg>`;
}

function row(art, name, note) {
  return `<div class="lgd-row"><div class="lgd-art">${art}</div>`
    + `<div><b>${name}</b><span>${note}</span></div></div>`;
}

// The pitch chart: all three sthayis written out across one staff, every goli
// named. This is the figure from Files/OCTAVES NOTES PLACMENT.svg, drawn by the
// editor's own functions — noteY places the golis, ledgerLines draws the
// ledgers, stemPointsDown/stemTip aim the stems — so it is a picture of what
// this build actually writes, not an illustration of what it ought to.
// The seven naturals, named the way the Legend toggle names them on the staff —
// the piano key's letter, TONE_LETTER through semiOf() — so the chart and the
// sheet cannot letter the same goli differently. See svaraName() in notation.js.
const nameOf = svi => TONE_LETTER[semiOf(svi, 'o') % 12];

// One entry per goli: mandra S..N, madhya S..N, taara S..N, then the Sá that
// closes the top octave — 22 in all, the same run the drawing shows.
const CHART = [
  ...[-1, 0, 1].flatMap(oct => [0, 1, 2, 3, 4, 5, 6].map(svi => ({ svi, oct, name: nameOf(svi) }))),
  { svi: 7, oct: 1, name: nameOf(0) },
];

const CH_LEAD = 74;      // clef and opening barline
const CH_STEP = 32;      // horizontal room per goli
const CH_GAP = 10;       // extra breath at a sthayi boundary
const CH_PAD = 22;       // staff carried on past the last note

function staffFigure() {
  // The empty rungs of the outer octaves — the magic line's counterparts, which
  // the drawing marks with a long dotted rule. They are DERIVED from the ladder
  // (the rung Ga steps over) rather than typed in, so they cannot fall out of
  // step with it.
  const voids = [-1, 1].map(oct => noteY(3, oct) + STEP / 2);

  const xs = [];
  let x = CH_LEAD;
  CHART.forEach((n, i) => {
    if (i && n.oct !== CHART[i - 1].oct) x += CH_GAP;
    xs.push(x);
    x += CH_STEP;
  });
  const W = x + CH_PAD;

  const top = noteY(7, 1) - 26;
  const bot = noteY(0, -1) + 28;

  let s = `<svg class="lgd-staff" viewBox="0 ${top} ${W} ${bot - top}"`
        + ` width="${W}" height="${bot - top}" preserveAspectRatio="xMidYMid meet">`;
  s += `<rect x="0" y="${GTOP}" width="${W}" height="${BOTY - GTOP}" fill="${STAFF.greenFill}"/>`;
  for (const y of [TOPY, GTOP, MAGY, BOTY]) {
    s += `<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="${STAFF.stroke}" stroke-width="${STAFF.strokeW}"/>`;
  }
  for (const y of voids) {
    s += `<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="#8d867c" stroke-width="0.7" stroke-dasharray="1.4 5"/>`;
  }
  // Clef and opening barline, as every printed row carries them.
  s += `<circle cx="26" cy="${MAGY}" r="5" fill="#fff" stroke="${STAFF.stroke}" stroke-width="${STAFF.strokeW}"/>`;
  s += `<line x1="20" y1="${MAGY}" x2="32" y2="${MAGY}" stroke="${STAFF.stroke}" stroke-width="${STAFF.strokeW}"/>`;
  s += `<line x1="52" y1="${TOPY}" x2="52" y2="${BOTY}" stroke="${STAFF.stroke}" stroke-width="1.4"/>`;

  CHART.forEach((n, i) => {
    const gx = xs[i];
    const y = noteY(n.svi, n.oct);
    const down = stemPointsDown(n.svi, n.oct);
    s += ledgerLines(gx, n.svi, n.oct);
    s += noteGlyph(gx, y, 'bindu', false, down ? -1 : 1, false, stemTip(n.svi, n.oct));
    // The name goes on the side of the goli the stem does NOT leave from, so it
    // never collides with the stem or the ornament riding its tip.
    const ly = down ? y - 9 : y + 15;
    s += `<text x="${gx}" y="${ly}" class="lgd-name">${n.name}</text>`;
  });
  return s + '</svg>';
}

function bodyHtml() {
  const sounds = SOUNDS
    .map(([sym, name, note]) => row(glyphTile(sym), `${name} — ${beats(SOUND[sym].dur)}`, note))
    .join('');

  const heads = [
    row(glyphTile('bindu'), 'Hollow goli — natural', 'The seven svaras of the scale: S R G m P D N.'),
    row(glyphTile('bindu', { filled: true }), 'Filled goli — lowered', 'The four flat variants: r g d n.'),
    row(glyphTile('bindu', { triangle: true }), 'Triangle — M', 'Prati madhyama, the one variant that is RAISED. A filled goli would read as lowered, so it takes its own head.'),
  ].join('');

  const chukki = row(
    glyphTile('bindu', { dot: true }),
    `Chukki — ${beats(SOUND.bindu.dur * DOT_MULT)}`,
    'A dot beside the goli adds half again — which is exactly the next symbol down, so a dotted guru reads as "guru and bindu".',
  );

  const rests = SOUNDS
    .filter(([sym]) => REST_KEY[sym])
    .map(([sym, name]) => row(
      restTile(sym),
      `${name} rest — ${beats(SOUND[sym].dur)}`,
      'Silence of the same weight as the sound symbol.',
    )).join('');

  // Both braces of the pair, drawn by the staff's own repeatMark() — so the
  // guide shows the mark this build writes rather than a picture of one.
  const repeats = [2, 3, 4].map(count => row(
    repeatGlyphSVG('pair', count, 44, 38, 'lgd-rep', STAFF.noteInk),
    `Repeat ×${count}`,
    'Everything between the opening and closing mark is played this many times'
    + ` — the dots say how many: ${count}.`,
  )).join('');

  const sthayi = [
    row('<i class="lgd-sth up"></i>', 'Taara — above the staff', 'The upper sthayi. Stems hang down toward the staff.'),
    row('<i class="lgd-sth mid"></i>', 'Madhya — on the staff', 'The middle sthayi, between the top and bottom lines.'),
    row('<i class="lgd-sth dn"></i>', 'Mandra — below the staff', 'The lower sthayi. Stems rise toward the staff.'),
  ].join('');

  return `
    <section><h4>Sound symbols — how long the note lasts</h4>${sounds}</section>
    <section><h4>The chukki</h4>${chukki}</section>
    <section><h4>The notehead — which of the twelve tones</h4>${heads}</section>
    <section><h4>Rests — the same weights, in silence</h4>${rests}</section>
    <section><h4>Repeat marks</h4>${repeats}</section>
    <section class="wide">
      <h4>The staff and the three sthayis</h4>
      <div class="lgd-fig">${staffFigure()}</div>
      <p>Every svara sits half a line-space above the one below it, and the ladder
         simply carries on past the staff on ledger lines — so how far out you are
         is read off the LEDGER COUNT. One rung per octave carries no notation:
         the magic line inside the staff, and the two dotted rules outside it. Ga
         steps over that rung to reach Ma, which is why an octave is four whole
         line-spaces — one staff height — in all three sthayis.</p>
      ${sthayi}
      <p>The ▲ ■ ▼ beside each row's number is that same key, printed on the sheet.</p>
    </section>`;
}

// "How to use" — every way to write and edit, in the order a new player meets
// them. Words only: the symbols themselves are the Notation Guide's job. Keep
// it to what the editor does TODAY; a step that is not true is worse than none.
const K = k => '<kbd>' + k + '</kbd>';
function howtoHtml() {
  const sec = (title, items, wide = false) => '<section' + (wide ? ' class="wide"' : '') + '><h4>' + title + '</h4><ul>'
    + items.map(i => '<li>' + i + '</li>').join('') + '</ul></section>';
  return [
    sec('1 · Type notes on the keyboard', [
      'Three letter rows, one per sthayi: ' + K('Q') + '–' + K('U') + ' taara, ' + K('A') + '–' + K('J') + ' madhya, ' + K('Z') + '–' + K('M') + ' mandra. Across a row: S R G M P D N.',
      'A plain key writes the svara the scale has. ' + K('⇧') + ' + key writes the other form (the other goli). Sa and Pa have only one.',
      'Pick the symbol first in Notes on the left (Bindu, Vasu…). How a held key is valued is set in Edit ▸ Value from….',
      K('Backspace') + ' deletes the last symbol; ' + K('Del') + ' deletes the note or rest you clicked. ' + K('Ctrl') + '+' + K('Z') + ' / ' + K('Ctrl') + '+' + K('Y') + ' undo / redo — a phrase played in one go is one undo.',
      K(',') + ' / ' + K('.') + ' change the octave shown on the piano. Help ▸ the key lines list the whole map.',
    ]),
    sec('2 · Drag and drop notes', [
      'Press a symbol in Notes and drag it onto the staff. Each symbol is there twice: hollow goli on the left, filled on the right — drag the one you want. The HEIGHT picks the svara: a ghost note shows its name and you hear each svara as you pass it.',
      'Where you let go picks the place: on the left half of a note it goes before it, on the right half after it; on a rest it takes the rest\'s place. The notes after it in that section slide into its silence; the other sections never move. If it does not fit there, it fills the silence just before; a section with no silence left says it is full.',
      'Hold ' + K('⇧') + ' as you let go to write the other goli. Sa and Pa have only one.',
      'Chukki (end of Notes): drag it onto a note or a rest to make it half as long again; drag it onto it again to take it off. Danta takes none, and a full section has no room for it.',
      'Drag a note already on the staff to move it — sideways to a new place, up or down to a new svara. It leaves a rest where it was, and keeps its own goli (hollow stays hollow, filled stays filled); hold ⇧ to flip it.',
      'The Section panel takes them too: drag a note, rest or chukki into its roll. The lane is the svara, and it starts where the ghost bar shows.',
      'Or click a symbol to select it, then click the sheet (or the roll) once for each one you want. Double-click, on the symbol or on the sheet, to unselect it (' + K('Esc') + ' too).',
      'Let go off the sheet, or press ' + K('Esc') + ', to cancel.',
      'When the music fills the last row, an empty row opens below it, ready for the next note. That empty row is not printed. For an empty row sooner, press New row in Layout.',
    ]),
    sec('3 · Rests', [
      'Click a rest in Rests to add it at the end, or drag it onto the staff to put it anywhere.',
      'A division that is not full is filled with rests for you.',
    ]),
    sec('4 · Change one note — the Section panel', [
      'Click a note: the panel on the right shows its division as a piano roll.',
      'Drag a block\'s right edge to change how long it plays. Drag the block sideways to change the silence before it, up or down to change the svara.',
      'Several notes at once: hold the RIGHT mouse button on the roll and drag a box round them. Then drag any one of them, or use the arrows, to move them all; ' + K('Ctrl') + '+' + K('C') + ' / ' + K('Ctrl') + '+' + K('V') + ' copies and pastes them; ' + K('Del') + ' deletes them. Click an empty place to let go.',
      'Under the roll: the symbol, the chukki (• — half as long again), the notehead, and delete.',
      'With a section open and no note selected (click the section, or empty space in the roll), the arrows go to another box: ' + K('←') + ' ' + K('→') + ' the previous / next, ' + K('↑') + ' ' + K('↓') + ' the one above / below. Nothing in the score changes.',
      K('Ctrl') + '+' + K('C') + ' copies the note or rest you clicked; click another note and ' + K('Ctrl') + '+' + K('V') + ' pastes it right after (again and again, in order). With no note selected, ' + K('Ctrl') + '+' + K('C') + ' copies the whole section, and ' + K('Ctrl') + '+' + K('V') + ' in another section pastes it after that one. Click an EMPTY section (a new row, say) and ' + K('Ctrl') + '+' + K('V') + ' pastes the note or section INTO it. The same works inside the section editor: click a block, then Ctrl+C / Ctrl+V or its Copy / Paste buttons.',
      'With a note selected and the roll focused: ' + K('←') + ' ' + K('→') + ' a danta earlier/later, ' + K('↑') + ' ' + K('↓') + ' one svara, ' + K('⇧') + '+' + K('↑') + '/' + K('↓') + ' one sthayi, ' + K('Del') + ' delete.',
      'On the sheet, ' + K('Alt') + '+' + K('↑') + '/' + K('↓') + ' moves the selected note one svara.',
    ]),
    sec('5 · Repeats', [
      'Click ×2, ×3 or ×4 in Repeats, then click the note the loop starts on and the note it ends on. It stays on for the next pair; double-click it (or press ' + K('Esc') + ') to turn it off.',
      'Drag a repeat mark to move it; drag it off the sheet to remove it. Click it and press ' + K('Del') + ' to delete it.',
    ]),
    sec('6 · Line breaks', [
      'Every tool in Layout and Repeats: one click turns it on; a double click, on its button or on the sheet, turns it off (' + K('Esc') + ' too). Picking a note, rest or mark also turns it off.',
      'Click Break in Layout, then click a division: it and everything after it start a new row.',
      'New row in Layout: click it to turn it on. Then a left-click on the sheet adds an empty row of staff below the music and a right-click removes one; your rows are not changed.',
      'Delete row in Layout: click it, then click a row on the sheet — the row and its notes go, and the music after moves up. It stays on for the next row. ' + K('Ctrl') + '+' + K('Z') + ' brings a row back.',
      'The break you worked on last shows a ↵ badge: ' + K('←') + '/' + K('→') + ' nudge it, drag the badge to move it, click the badge to remove it.',
      'Connect in Layout: click it, then drag from one note to another, or click one and then the other (on the next row too). The same note twice is a TIE — it plays as one held note, through any rest between them; two different notes get a SLUR, drawn only. Drag between the same two again to take the arc off; deleting either note removes it too. ' + K('Esc') + ' turns it off.',
      'Text in Layout: click it, then click anywhere on the page and type — English, Kannada, or both. Drag a text to move it, double-click to edit, right-click for the next size, select it and press ' + K('Del') + ' to remove it.',
      'The tone table at the top right: click a tone to switch it off — its letter stays, the notehead box under it empties — and click again to switch it back on. Only the tone you click changes. Where only one of r/R, g/G, m/M, d/D, n/N is on, a plain key or a plain drop writes that one (' + K('⇧') + ' still writes the other). Notes already written keep their sound.',
    ]),
    sec('7 · Play and record', [
      K('Space') + ' plays or stops. Click a division, ' + K('⇧') + '+click another, then ' + K('⇧') + '+' + K('Space') + ' plays only that part.',
      'The metronome button counts the tala. With it on, what you play is timed against its clicks and the rests are written for you.',
      'Edit ▸ Quantize snaps what you play to a grid (praya, vasu, bindu, guru or Maguru) — change it afterwards and the take is re-snapped.',
      'One box only: open it in the section panel and pick from its Quantize… menu. It lines up recorded and typed notes alike; "off" puts that box back as it was played or typed. Q beside it does it again after you add or move notes. Where two notes want the same line, the nearer one gets it and the other goes to the next finer line.',
      '● Rec with Quantize off: on Stop the app works out the beat you meant, lines the notes up and closes the tiny gaps where your finger lifted. "off" in the box\'s Quantize menu shows it exactly as played.',
      'Record as in Logic: press the red ● in the transport bar (between Stop and the metronome). It records from the box open in the section panel — or, with none open, from after the music — for as long as you play, across as many boxes as it takes. While you play, a red line shows where the recording is now (the sheet scrolls along with it) and a red counter beside ● counts the metronome beats recorded; the notes appear where they were recorded when you stop. Press ● again, or ■ Stop, to finish. As a Logic region ends at the bar line, the take runs to the end of the box you stopped in: the silence after your last note becomes rests out to that box line.',
      'Every recording is kept as a take of the box it started in; the section panel’s Takes row lists them (Before is what those boxes held). Click one to put it on the sheet, × deletes one, Keep only this forgets the rest. The section panel has its own ● Rec too.',
      'Edit ▸ Count-in gives one cycle of clicks before recording; Edit ▸ Input delay corrects a slow (e.g. Bluetooth) keyboard.',
      'A MIDI keyboard plugged in by USB is found by itself — see the MIDI button at the bottom.',
    ], true),
    sec('8 · Files', [
      K('Ctrl') + '+' + K('N') + ' new, ' + K('Ctrl') + '+' + K('O') + ' open a varase, ' + K('Ctrl') + '+' + K('S') + ' save (.json).',
      'File ▸ Export PDF, SVG, MP3 or MIDI, or Print.',
      K('Ctrl') + '+' + K('+') + ' / ' + K('Ctrl') + '+' + K('−') + ' zoom, ' + K('Ctrl') + '+' + K('0') + ' back to 100%.',
    ]),
    sec('9 · Learn the symbols', [
      'Help ▸ Notation Guide shows every symbol, rest, notehead and repeat mark and what it is worth.',
      'Svara names on the toolbar writes each note\'s name on the sheet.',
    ]),
  ].join('');
}

let builtKind = null;
const TITLES_OF = { legend: 'Notation Legend', howto: 'How to use' };

export function openLegend(kind = 'legend') {
  const overlay = document.getElementById('legendOverlay');
  if (!overlay) return;
  const body = document.getElementById('legendBody');
  if (builtKind !== kind) {
    body.innerHTML = kind === 'howto' ? howtoHtml() : bodyHtml();
    body.scrollTop = 0;
    builtKind = kind;
  }
  const head = overlay.querySelector('.lgd-head b');
  if (head) head.textContent = TITLES_OF[kind];
  overlay.querySelector('.lgd')?.setAttribute('aria-label', TITLES_OF[kind]);
  overlay.hidden = false;
}


export function closeLegend() {
  const overlay = document.getElementById('legendOverlay');
  if (overlay) overlay.hidden = true;
}

// The toolbar's Legend button writes the svara names onto the sheet — the
// notation, named in place. Rendering reads state.showNames (see svaraName in
// notation.js), so the names follow the score into print, SVG and PDF.
export function toggleNames() {
  state.showNames = !state.showNames;
  const btn = document.getElementById('legendBtn');
  if (btn) btn.classList.toggle('on', state.showNames);
  render();
}

export function wireLegend() {
  const btn = document.getElementById('legendBtn');
  const overlay = document.getElementById('legendOverlay');
  if (btn) btn.addEventListener('click', toggleNames);
  if (!overlay) return;
  document.getElementById('legendClose').addEventListener('click', closeLegend);
  // Clicking the scrim closes; clicking the card itself does not.
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) closeLegend(); });
  // The legend is modal, so it swallows the keyboard while it is up — otherwise
  // typing over it would go on writing notes onto the staff behind. Captured on
  // the way DOWN so it lands before the note-entry listener.
  document.addEventListener('keydown', e => {
    if (overlay.hidden) return;
    if (e.key === 'Escape') closeLegend();
    e.stopPropagation();
  }, true);
}
