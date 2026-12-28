// Left-hand sidebar palettes (notes, rests, repeat braces, octaves, layout),
// plus the tones table. Glyph names carry data-i18n; i18n.js translates them.

import { state } from './state.js';
import {
  SOUND, TONE_LETTER, TONE_MARK, SYM_FILE, REST_MAP, SVARA_TONES, SVARAS, MARKS, markSVG, NUMERALS,
} from './config.js';
import { repeatGlyphSVG, render, isDNR, dnrLetter, drawNote, numeralSVG } from './notation.js';
import { glyphTile } from './legend.js';
import { dropSvara } from './note-drag.js';
import { deleteRow, connectNotes, setRaga } from './score.js';
import { setBreakTool, isBreakTool } from './breaks.js';
import { setRepeatTool, repeatToolState } from './repeats.js';
import { addTextAt } from './texts.js';

// Icon dimensions in each palette grid. Centralised so it's one edit when
// the tool sidebar needs resizing.
const SIZE = {
  rest: { w: 18, h: 24 },
  repeat: { w: 26, h: 34 },     // sidebar palette icons — bigger
};

function img(src, w, h) {
  return `<img src="${src}" width="${w}" height="${h}" style="object-fit:contain;display:block" alt=""/>`;
}

function weightLabel(dur) {
  return ({ 4: '4', 2: '2', 1: '1', 0.5: '1/2', 0.25: '1/4', 0.125: '1/8' })[dur] || String(dur);
}

// One half of a repeat brace, drawn by the staff's own repeatMark() rather
// than fetched from symbols/ — so the palette advertises the exact mark the
// sheet writes, at any size, and inherits the sidebar's ink through
// currentColor instead of needing the dark theme's invert filter.
function halfImg(kind, count, w, h) {
  return repeatGlyphSVG(kind, count, w, h, 'rep-half');
}

function octGlyph(t) {
  const C = 'currentColor';
  let g = '<svg width="22" height="22" viewBox="0 0 22 22">';
  if (t === 'dn') g += `<path d="M5 8h12l-6 8z" fill="${C}"/>`;
  if (t === 'mid') g += `<rect x="7" y="8" width="8" height="7" fill="${C}"/>`;
  if (t === 'up') g += `<path d="M5 14h12l-6-8z" fill="${C}"/>`;
  return g + '</svg>';
}

// The Break tool's icon: the return arrow, the same mark the sheet writes at
// the end of a broken row. Drawn rather than imported because it is a UI tool,
// not one of the notation symbols in symbols/.
function breakGlyph() {
  const C = 'currentColor';
  return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${C}"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M20 5v6a3 3 0 0 1-3 3H5"/><path d="M9 10l-4 4 4 4"/></svg>`;
}

// New row: a staff line with a plus under it.
function newRowGlyph() {
  return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round"><path d="M3 6h18"/><path d="M12 11v10M7 16h10"/></svg>`;
}

// Delete row: a staff line struck through.
function delRowGlyph() {
  return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round"><path d="M3 12h18"/><path d="M8 7l8 10M16 7l-8 10"/></svg>`;
}

// Text: a capital T.
function textGlyph() {
  return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round"><path d="M5 5h14M12 5v15M9 20h6"/></svg>`;
}

// Connect: two noteheads under an arc.
function connectGlyph() {
  return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round"><path d="M5 12q7 -9 14 0"/><circle cx="5" cy="17" r="2.5"/><circle cx="19" cy="17" r="2.5"/></svg>`;
}

// The tone legend printed at the top right of the sheet: the twelve tones in
// semitone order with the notehead each one is written with underneath. Both
// rows come straight from config — TONE_LETTER and TONE_MARK — so the key
// cannot say one thing while the staff draws another.
//
// M2's triangle is drawn rather than styled: a hollow triangle is not something
// a border trick renders honestly, and this way it matches the notehead on the
// staff — point up, hollow, thin ink.
const TRI_MARK = '<svg class="mk-t" viewBox="0 0 12 11" aria-hidden="true">'
  + '<polygon points="6,1.2 11,9.8 1,9.8" fill="none" stroke="#111" stroke-width="1.5"'
  + ' stroke-linejoin="round"/></svg>';

// The table is edited in place, one tone at a time: click a tone — its letter
// or its notehead, the column is one target — to switch it off (its notehead
// box empties, the letter stays) or back on. Ctrl+Z undoes a stray click. The
// raga follows: where only ONE form of R G M D N is on, a plain key writes that
// form; with both or neither on it writes the usual one. An older file with
// only a raga shows the form it does not use as off.
const SVI_OF = {};
SVARA_TONES.forEach((t, i) => { SVI_OF[t.natural] = i; if (t.variant != null) SVI_OF[t.variant] = i; });
const inUse = s => {
  if (state.tonesOff) return !state.tonesOff[s];
  const t = SVARA_TONES[SVI_OF[s]];
  return !state.raga || (state.raga[SVI_OF[s]] ? t.variant : t.natural) === s;
};
let tonesShown = '';
export function buildTones() {
  const cell = (s, inner, mk = '') => '<td data-s="' + s + '" class="' + mk + (inUse(s) ? '' : ' off') + '">' + (mk && !inUse(s) ? '' : inner) + '</td>';
  const semis = TONE_LETTER.map((_, s) => s);
  const t = document.getElementById('tonesTable');
  // The same key in DNG and DNR; only DNR's letters follow the language, as its
  // sheet does.
  const letter = s => {
    if (!isDNR()) return TONE_LETTER[s];
    const { text, sub } = dnrLetter(SVI_OF[s], SVARA_TONES[SVI_OF[s]].variant === s ? 'f' : 'o');
    return text + (sub && '<sub>' + sub + '</sub>');
  };
  t.classList.toggle('dnr', isDNR());
  const html = '<tr>' + semis.map(s => cell(s, letter(s))).join('') + '</tr><tr>'
    + semis.map(s => cell(s, TONE_MARK[s] === 't' ? TRI_MARK : '<span class="mk-' + TONE_MARK[s] + '"></span>', 'mk')).join('') + '</tr>';
  // Runs on every render; the same table again would only force a layout.
  if (html === tonesShown) return;
  tonesShown = html;
  t.innerHTML = html;
  t.title = 'Click a tone to switch it on or off. Notes already written keep their sound.';
  hoverTone(t.dataset.hover);   // the rebuild after a click must not drop the highlight
}

function hoverTone(s) {
  const t = document.getElementById('tonesTable');
  if (s == null) delete t.dataset.hover; else t.dataset.hover = s;
  t.querySelectorAll('td[data-s]').forEach(td => td.classList.toggle('hov', td.dataset.s === s));
}

function pickTone(e) {
  const td = e.target.closest('td[data-s]');
  if (!td) return;
  const off = TONE_LETTER.map((_, s) => !inUse(s));
  off[Number(td.dataset.s)] = !off[Number(td.dataset.s)];
  if (!off.some(Boolean)) { setRaga(null); return; }
  setRaga(SVARA_TONES.map((t, i) => (t.variant == null || off[t.natural] === off[t.variant]
    ? !!SVARAS[i].filled : !off[t.variant])), off);
}

export function initTones() {
  buildTones();
  document.addEventListener('score:rendered', buildTones);
  const t = document.getElementById('tonesTable');
  t.addEventListener('click', pickTone);
  t.addEventListener('mouseover', e => hoverTone(e.target.closest('td[data-s]')?.dataset.s));
  t.addEventListener('mouseleave', () => hoverTone(null));
}

// A repeat glyph ARMS the tool rather than inserting anything: the pair is
// then placed on the sheet by two clicks, the way the Break tool is armed and
// then aimed. A double click puts the tool away, and clicking a different count
// re-arms at that count.
//
// The button is the tool's own display. It shows the LEFT half of the brace
// while the tool is waiting for the loop's start and the RIGHT half once that
// has been picked, so the glyph under the pointer is the end being placed.
function armRepeat(count, on) {
  const st = repeatToolState();
  if (on && st.on && st.count === count) return;   // keeps a start already picked
  setRepeatTool(on, count);
}

function syncRepeat(el, count) {
  const st = repeatToolState();
  const armed = st.on && st.count === count;
  const kind = armed ? st.kind : 'open';
  const was = el.dataset.rkind;
  el.classList.toggle('sel', armed);
  el.dataset.rkind = kind;
  el.title = armed
    ? (kind === 'open'
      ? `Repeat ×${count} — click the note the loop starts on`
      : `Repeat ×${count} — now click the note it ends on (double-click or Esc to cancel)`)
    : `Repeat ×${count} — click here, then click the sheet where the loop`
      + ' starts and where it ends';
  // Redrawn when the tool moves from the loop's start to its end, not
  // re-cropped: the two halves are two drawings now, not two windows onto one
  // image. Its own box is the size to redraw at, so the swap cannot resize it.
  const svg = el.querySelector('svg.rep-half');
  if (svg && was !== kind) {
    svg.outerHTML = repeatGlyphSVG(kind, count,
      svg.getAttribute('width'), svg.getAttribute('height'), 'rep-half');
  }
}

function syncRepeatUI() {
  document.querySelectorAll('#repeatGrid .glyph.rep').forEach(
    el => syncRepeat(el, +el.dataset.rcount));
}

function setSelected(gridSelector, predicate) {
  document.querySelectorAll(`${gridSelector} .glyph`).forEach(g => {
    g.classList.toggle('sel', predicate(g));
  });
}

// A sound symbol's tile, as the sheet would write it: a goli in DNG, in DNR the
// letter a drop would write (dropSvara). The box is a madhya letter's, tip to foot.
export function soundArt(sym, head) {
  if (!isDNR()) return glyphTile(sym, { filled: head === 'f' });
  return '<svg class="lgd-glyph" viewBox="-15 38 30 56">'
    + drawNote(0, { svaraIndex: dropSvara({}), oct: 0, head }, sym) + '</svg>';
}

// Only the art and the tooltip, so a selected or armed tile stays so.
const soundShown = new WeakMap();   // tile -> what it was last painted with
function paintSounds() {
  document.querySelectorAll('#soundGrid .glyph[data-snd]').forEach(el => {
    const { snd, head } = el.dataset;
    const { text, sub } = dnrLetter(dropSvara({}), head);
    const art = soundArt(snd, head);
    const title = `${el.dataset.name} — ${isDNR() ? text + sub : `${head === 'f' ? 'filled' : 'hollow'} goli`}, weight ${weightLabel(SOUND[snd].dur)}`;
    if (soundShown.get(el) === art + title) return;
    soundShown.set(el, art + title);
    el.querySelector('.art').innerHTML = art;
    el.title = title;
  });
}

export function buildPalettes() {
  const sounds = [
    ['bindu', 'Bindu'], ['vasu', 'Vasu'], ['praya', 'Praya'],
    ['danta', 'Danta'], ['guru', 'Guru'], ['Maguru', 'Maguru'],
  ];
  // Each symbol twice, hollow goli then filled (DNR: the svara's two tones) —
  // drag the one you want onto the staff. paintSounds() draws them.
  document.getElementById('soundGrid').innerHTML = sounds.flatMap((s, i) => ['o', 'f'].map(h =>
    `<div class="glyph ${i === 0 && h === 'o' ? 'sel' : ''}" data-snd="${s[0]}" data-head="${h}" data-name="${s[1]}">
      <span class="art"></span>
      <span class="nm" data-i18n="${s[1]}">${s[1]}</span>
    </div>`)).join('')
    + `<div class="glyph" data-chukki="1" title="Chukki — drag onto a note or rest: half as long again (drag again to take it off). Danta takes none.">
      <span class="art"><svg width="20" height="34" viewBox="0 0 20 34"><circle cx="10" cy="17" r="4" fill="currentColor"/></svg></span>
      <span class="nm" data-i18n="Chukki">Chukki</span>
    </div>
    <div class="glyph" data-chord="1" title="Chord — click, then click above or below a note on the sheet to add a note to it; click a goli to take it off (⇧ for the other goli). While this is on, keys you play join the selected note. Double-click to stop. Keys pressed together make a chord without it.">
      <span class="art"><svg width="20" height="34" viewBox="0 0 20 34" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M10 2v13M10 22v2"/><circle cx="10" cy="18.5" r="3.5"/><circle cx="10" cy="27.5" r="3.5"/></svg></span>
      <span class="nm" data-i18n="Chord">Chord</span>
    </div>`;
  paintSounds();
  document.addEventListener('score:rendered', paintSounds);   // DNG/DNR, language, last svara

  const rests = [
    ['rest_symbol_1', 'Bindu Rest'], ['rest_2', 'Vasu Rest'],
    ['rest_3', 'Praya Rest'], ['rest4', 'Danta Rest'],
    ['rest_5', 'Guru Rest'], ['rest_6', 'Maguru Rest'],
  ];
  document.getElementById('restGrid').innerHTML = rests.map(s =>
    `<div class="glyph" data-rest="${s[0]}" title="Insert ${s[1]}">
      <span class="art">${img(SYM_FILE[REST_MAP[s[0]]].rest, SIZE.rest.w, SIZE.rest.h)}</span>
      <span class="nm" data-i18n="${s[1]}">${s[1]}</span>
    </div>`).join('');

  // Chord numerals: shown only, no sound. Click one, then over a note.
  document.getElementById('numGrid').innerHTML = NUMERALS.map(d =>
    `<div class="glyph" data-num="${d}" title="${d} — click, then click over a note to write it above the staff. The same again takes it off. Double-click to stop.">
      <span class="art">${numeralSVG(d)}</span>
    </div>`).join('');

  // The expression marks: shown only, no sound. Click one, then the page.
  document.getElementById('markGrid').innerHTML = Object.entries(MARKS).map(([k, m]) =>
    `<div class="glyph" data-mark="${k}" title="${m.en} (${m.kn}) — click, then click the page to place it. Double-click to stop.">
      <span class="art">${markSVG(k, 24)}</span>
      <span class="nm">${m.en}</span>
    </div>`).join('');

  // Three repeat types. The glyph shows the LEFT half of the SVG while the
  // tool is waiting for the loop's start and the RIGHT half once it has one;
  // both ends are placed by clicking the sheet, so nothing is written until
  // the pair is complete.
  const reps = [
    ['repeat', 2, '×2'],
    ['repeat_3', 3, '×3'],
    ['repeat_4', 4, '×4'],
  ];
  document.getElementById('repeatGrid').innerHTML = reps.map(r =>
    `<div class="glyph rep" data-rkey="${r[0]}" data-rcount="${r[1]}" data-rkind="open" data-rw="${SIZE.repeat.w}" title="Open repeat ×${r[1]}">
      <span class="art">${halfImg('open', r[1], SIZE.repeat.w, SIZE.repeat.h)}</span>
      <span class="nm">${r[2]}</span>
    </div>`).join('');

  const octs = [['dn', -1, 'Mandra'], ['mid', 0, 'Madhya'], ['up', 1, 'Taara']];
  document.getElementById('octGrid').innerHTML = octs.map(o =>
    `<div class="glyph ${o[1] === 0 ? 'sel' : ''}" data-oct="${o[1]}">
      <span class="art">${octGlyph(o[0])}</span>
      <span class="nm" data-i18n="${o[2]}">${o[2]}</span>
    </div>`).join('');

  // Layout tools act on the SHEET rather than on the score: arming Break and
  // clicking a division moves it, and everything after it, onto a new row.
  document.getElementById('layoutGrid').innerHTML =
    `<div class="glyph" data-tool="break" title="Break — click a division on the sheet to move it, and everything after it, down to a new row. The break you worked on last is marked on the staff: nudge it with ←/→, drag its ↵ badge to move it, click that badge to remove it. Double-click to turn it off.">
      <span class="art">${breakGlyph()}</span>
      <span class="nm" data-i18n="Break">Break</span>
    </div>
    <div class="glyph" data-tool="newrow" title="New row — click to turn on, then left-click the sheet to add an empty row, right-click the sheet to remove one. Double-click (or Esc) to turn it off.">
      <span class="art">${newRowGlyph()}</span>
      <span class="nm" data-i18n="New row">New row</span>
    </div>
    <div class="glyph" data-tool="delrow" title="Delete row — click this, then click a row on the sheet to delete it and its notes; the music after moves up. Double-click (or Esc) to turn it off.">
      <span class="art">${delRowGlyph()}</span>
      <span class="nm" data-i18n="Delete row">Delete row</span>
    </div>
    <div class="glyph" data-tool="connect" title="Connect — click this, then drag from one note to another (or click one, then the other) to join them with an arc. Near a note is close enough. Same note = a tie (plays as one held note); different notes = a slur. Do it again on the same two to take the arc off. Double-click (or Esc) to turn it off.">
      <span class="art">${connectGlyph()}</span>
      <span class="nm" data-i18n="Connect">Connect</span>
    </div>
    <div class="glyph" data-tool="text" title="Text — click this, then click anywhere on the page and type (English or Kannada). Drag a text to move it, double-click to edit, right-click for size, Del removes it.">
      <span class="art">${textGlyph()}</span>
      <span class="nm" data-i18n="Text">Text</span>
    </div>`;

  // -------- listeners --------

  document.getElementById('layoutGrid').addEventListener('click', e => {
    const el = e.target.closest('.glyph');
    if (!el) return;
    // One click arms, a double click puts away: the rule for every palette tile.
    const t = el.dataset.tool, on = e.detail < 2;
    if (t !== 'break') return setSheetTool(t, on);
    setBreakTool(on);
    syncLayout();
  });
  // The second click of a double on the sheet puts the armed tool away instead of
  // using it again: with Delete row on it took the row that had just moved up.
  document.querySelector('.sheet').addEventListener('click', e => {
    if (e.detail < 2 || !state.tool) return;
    e.stopImmediatePropagation();
    setBreakTool(false);   // clears whichever tool is armed
  }, true);
  // Right-click on New row puts it away too.
  document.getElementById('layoutGrid').addEventListener('contextmenu', e => {
    if (!e.target.closest('.glyph[data-tool="newrow"]')) return;
    e.preventDefault();
    setSheetTool('newrow', false);
  });

  // New row and Delete row are sheet tools, armed until put away (Esc too):
  //   New row     left-click the sheet adds an empty row, right-click removes one
  //   Delete row  a click on a row deletes it (score.js deleteRow)
  // Capture phase, so the click is the tool's and the note inspector keeps out.
  const setSheetTool = (name, on) => {
    const was = state.tool;
    if (on) setBreakTool(false);   // one tool owns the staff at a time
    state.tool = on ? name : (was === name ? null : was);
    document.dispatchEvent(new CustomEvent('tool:changed', { detail: state.tool }));
  };
  const addRows = d => {
    state.extraRows = Math.max(0, (state.extraRows || 0) + d);
    render();
  };
  const score = document.getElementById('score');
  score.addEventListener('click', e => {
    if (state.tool === 'newrow') { e.stopPropagation(); addRows(1); return; }
    if (state.tool !== 'delrow') return;
    const row = e.target.closest('.srow[data-row]');
    if (!row) return;
    e.stopPropagation();
    deleteRow(Number(row.dataset.row));
  }, true);
  // Connect: drag from one note to another, or click one and then the other
  // (the next row, or a page further down). The NEAREST note counts, not only a
  // press on the small goli itself, and a line shows what will be joined.
  const JOIN_REACH = 30;   // px
  const headOf = g => {
    const r = (g.querySelector('circle, polygon') || g).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const noteNear = e => {
    let best = null, near = JOIN_REACH;
    for (const g of score.querySelectorAll('.glyph[data-kind="note"]:not([data-src=""])')) {
      const r = g.getBoundingClientRect();
      const d = Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right),
        Math.max(r.top - e.clientY, 0, e.clientY - r.bottom));
      if (d < near) { near = d; best = g; }
    }
    return best;
  };
  const srcOf = g => (g ? Number(g.dataset.src) : null);
  let joinFrom = null, picked = false, joinLine = null;
  const endJoin = () => { joinFrom = null; picked = false; joinLine?.remove(); joinLine = null; };
  const drawJoin = e => {
    const g = score.querySelector('.glyph[data-kind="note"][data-src="' + joinFrom + '"]');
    if (!g) return endJoin();
    const a = headOf(g), to = noteNear(e);
    const b = to && to !== g ? headOf(to) : { x: e.clientX, y: e.clientY };
    if (!joinLine) {
      joinLine = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      joinLine.setAttribute('class', 'join-line');
      document.body.appendChild(joinLine);
    }
    const ring = p => '<circle cx="' + p.x + '" cy="' + p.y + '" r="10"/>';
    joinLine.innerHTML = ring(a) + (to && to !== g ? ring(b) : '')
      + '<line x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '"/>';
  };
  score.addEventListener('pointerdown', e => {
    if (state.tool !== 'connect' || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const at = srcOf(noteNear(e));
    if (at == null) return endJoin();
    if (joinFrom == null) joinFrom = at; else picked = true;
    drawJoin(e);
  }, true);
  window.addEventListener('pointermove', e => { if (joinFrom != null) drawJoin(e); });
  window.addEventListener('pointerup', e => {
    if (joinFrom == null || e.button !== 0) return;
    const to = srcOf(noteNear(e));
    if (to === joinFrom && !picked) return;   // a click: it waits for the second note
    if (to != null && to !== joinFrom) connectNotes(joinFrom, to);
    endJoin();
  });
  window.addEventListener('pointercancel', endJoin);
  document.addEventListener('tool:changed', endJoin);
  score.addEventListener('click', e => { if (state.tool === 'connect') e.stopPropagation(); }, true);
  // Text: one click, one box, then the tool puts itself away so typing starts.
  document.querySelector('.sheet').addEventListener('click', e => {
    if (state.tool !== 'text' || e.target.closest('.ftext')) return;
    e.stopPropagation();
    setSheetTool('text', false);
    addTextAt(e.clientX, e.clientY);
  }, true);
  score.addEventListener('contextmenu', e => {
    if (state.tool !== 'newrow') return;
    e.preventDefault();
    addRows(-1);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && /^(newrow|delrow|connect|text)$/.test(state.tool)) setSheetTool(state.tool, false);
  });

  // Each Layout button lights while its tool is armed; the body class gives the
  // sheet its cursor. Escape disarms Break elsewhere, so this re-syncs on it.
  const syncLayout = () => {
    setSelected('#layoutGrid', g => (g.dataset.tool === 'break' ? isBreakTool() : state.tool === g.dataset.tool));
    document.body.classList.toggle('delrow-mode', state.tool === 'delrow');
    document.body.classList.toggle('newrow-mode', state.tool === 'newrow');
    document.body.classList.toggle('connect-mode', state.tool === 'connect');
    document.body.classList.toggle('text-mode', state.tool === 'text');
  };
  document.addEventListener('tool:changed', syncLayout);

  document.getElementById('soundGrid').addEventListener('click', e => {
    const el = e.target.closest('.glyph[data-snd]');
    if (!el) return;
    setSelected('#soundGrid', g => g === el);
    state.sym = el.dataset.snd;
  });

  // Rest and expression-mark clicks arm click-to-place: note-drag.js.

  document.getElementById('repeatGrid').addEventListener('click', e => {
    const el = e.target.closest('.glyph');
    if (!el) return;
    armRepeat(+el.dataset.rcount, e.detail < 2);
  });

  // The tool reports itself - armed, disarmed, and which end it is waiting
  // for - and both palettes redraw from that. Nothing here tracks the mode on
  // its own, so a tool put away by Escape or by arming Break cannot leave a
  // glyph lit that is no longer listening.
  document.addEventListener('repeat:armed', syncRepeatUI);
  document.addEventListener('tool:changed', syncRepeatUI);
  syncRepeatUI();

  document.getElementById('octGrid').addEventListener('click', e => {
    const el = e.target.closest('.glyph');
    if (!el) return;
    // delegate to setOct in piano.js via a custom event so this module
    // doesn't take a hard dependency on piano.js
    document.dispatchEvent(new CustomEvent('oct:set', { detail: +el.dataset.oct }));
  });

  // collapsible sections
  document.querySelectorAll('.tsec .head').forEach(h =>
    h.addEventListener('click', () => {
      const g = h.nextElementSibling;
      g.style.display = g.style.display === 'none' ? '' : 'none';
    }),
  );
}
