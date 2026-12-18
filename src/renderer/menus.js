// Menubar (File / Edit / View / Help) plus the Zoom and Tala
// pickers that anchor to the toolbar. All of these share one popover.

import { state } from './state.js';
import { MENUS, TITLES, INPUT_DELAYS, QUANTIZE_GRIDS, QUANTIZE_STRENGTHS, QUANTIZE_RANGES } from './config.js';
import { shortcutLabel } from './platform.js';
import { show, hide, pop } from './popover.js';
import { undo, redo } from './history.js';
import { clearAll, clearBars, loadPreset, requantizeTakes } from './score.js';
import { downloadJSON, exportSVG } from './io.js';
import { newDoc, saveDoc, buildTabs } from './tabs.js';
import { toggleTheme } from './theme.js';
import { openLegend } from './legend.js';
import { openAbout } from './about.js';
import { checkForUpdates } from './updater-ui.js';
import { exportMP3 } from './mp3.js';
import { exportMIDI } from './midi-export.js';
import { exportPDF } from './pdf.js';
import { stopPlay } from './playback.js';
import { l10n } from './i18n.js';
// The metre picker lives with the metre. It reports a change by the same
// 'tala:changed' event this module already listens for, so neither imports
// the other.
import { openTimeSigPicker } from './timesig-ui.js';
import { currentTala, tsText } from './timesig.js';
import { setSetting } from './settings.js';
import { activityOn, setActivityOn, openActivityFolder } from './activity.js';

function updateZoomContainerSize() {
  const sheetwrap = document.getElementById('sheetwrap');
  const container = document.getElementById('zoomContainer');
  if (!sheetwrap || !container) return;

  // The page's own layout width. This read 1000, which is wider than the 21cm
  // page: the stage then scrolled sideways over nothing in any window under
  // ~1500px, and the page sat left of centre in a wide one.
  container.style.width = `${sheetwrap.offsetWidth * state.zoom}px`;
  container.style.height = `${sheetwrap.offsetHeight * state.zoom}px`;
}

// Whether the zoom is following the window. True from launch until a zoom is
// chosen by hand, and again after "Fit width" is.
let fitting = true;

// The page as large as the stage can show it whole, and never above true size:
// on a window with room this is exactly 100%, so nothing changes there.
function fitPage() {
  const stage = document.querySelector('.stage');
  const sheetwrap = document.getElementById('sheetwrap');
  if (!stage || !sheetwrap || !sheetwrap.offsetWidth) return;
  const cs = getComputedStyle(stage);
  const room = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  setZoom(Math.min(1, room / sheetwrap.offsetWidth), true);
}

function setZoom(z, fit = false) {
  fitting = fit;
  state.zoom = Math.max(0.5, Math.min(2, z));
  const sheetwrap = document.getElementById('sheetwrap');
  if (sheetwrap) {
    sheetwrap.style.transform = `scale(${state.zoom})`;
  }
  updateZoomContainerSize();
  document.getElementById('zoomVal').textContent = Math.round(state.zoom * 100) + '%';
}

// The printed sheet carries no tala caption — the reference header is emblem,
// rule and tone legend, and metre is stated by T.S. The tala still drives
// layout, so this stays as the one place a caption would be written if the
// sheet ever wants one back, and updates the element only if it is there.
function updateTalaLine() {
  const tala = currentTala();
  // The T.S. button says which metre is selected — the sheet prints only the
  // number, so the NAME has to be readable somewhere.
  // It also carries the name on its face now, which is what lets it sit in
  // the transport group in place of a "Time Signatures" caption.
  const btn = document.getElementById('timeSigBtn');
  if (btn) btn.title = `Time signature — ${tala.label} (${tala.formula} = ${tsText(tala)})`;
  const lbl = document.getElementById('timeSigLabel');
  if (lbl) lbl.textContent = tala.label === tsText(tala) ? tala.label : `${tsText(tala)} · ${tala.label}`;
  const el = document.getElementById('talaLine');
  if (!el) return;
  el.innerHTML = `${tala.label} &nbsp;=&nbsp; (${tala.formula})`;
}

// Items that show a state rather than just firing. menuHtml() is rebuilt every
// time a menu opens, so the tick is always current without anything having to
// remember to refresh it.
const CHECKED = {
  // A radio group: exactly one of these is ticked, so the menu shows which of
  // the three rules is in force rather than making you infer it from a single
  // toggle that could only ever describe two of them.
  holdTime:    () => state.holdWrites === 'time',
  holdFixed:   () => state.holdWrites === 'fixed',
  holdPalette: () => state.holdWrites === 'palette',
  ...Object.fromEntries(QUANTIZE_GRIDS.map(q => [`q:${q}`, () => state.quantize === q])),
  ...Object.fromEntries(QUANTIZE_STRENGTHS.map(v => [`qs:${v}`, () => state.qStrength === v])),
  ...Object.fromEntries(QUANTIZE_RANGES.map(v => [`qr:${v}`, () => state.qRange === v])),
  ...Object.fromEntries(INPUT_DELAYS.map(ms => [`lat:${ms}`, () => state.inputLatency === ms])),
  countIn: () => state.countIn,
  activityToggle: activityOn,
};

function menuHtml(name) {
  return MENUS[name].map(it =>
    it[0] === '—'
      ? '<div class="hr"></div>'
      // it[0] gets the same treatment as it[2] — the Help menu spells its
      // shortcut inline ("Ctrl+Z / Y  →  undo / redo") rather than in the
      // trailing column, and shortcutLabel() is a no-op everywhere it does
      // not match, so running it over both is safe.
      : `<div class="it" data-act="${it[1]}">${CHECKED[it[1]] ? (CHECKED[it[1]]() ? '✓ ' : '   ') : ''}${shortcutLabel(l10n(it[0]))}${it[2] ? `<span class="sc">${shortcutLabel(it[2])}</span>` : ''}</div>`
  ).join('');
}

function doAct(a) {
  switch (a) {
    case 'newDoc':     newDoc(); break;
    case 'openVarase': openVarasePop(); return;
    case 'save':       downloadJSON(); break;
    case 'reload':     stopPlay(); if (state.preset) loadPreset(state.preset); break;
    case 'exportPdf':  exportPDF(); break;
    case 'exportSvg':  exportSVG(); break;
    case 'exportMp3':  exportMP3(); break;
    case 'exportMidi': exportMIDI(); break;
    case 'print':      window.print(); break;
    case 'legend':     openLegend(); break;
    case 'howto':      openLegend('howto'); break;
    case 'about':      openAbout(); break;
    case 'checkUpdates': checkForUpdates(); break;
    case 'activityToggle': setActivityOn(!activityOn()); break;
    case 'activityFolder': openActivityFolder(); break;
    case 'undo':       undo(); break;
    case 'redo':       redo(); break;
    case 'clearAll':   clearAll(); break;
    case 'clearBars':  clearBars(); break;
    case 'zin':        setZoom(state.zoom + 0.1); break;
    case 'zout':       setZoom(state.zoom - 0.1); break;
    case 'zreset':     setZoom(1); break;
    case 'theme':      toggleTheme(); break;
    case 'page':       document.getElementById('pageViewBtn').click(); break;
    case 'gutter':     document.getElementById('gutterBtn').click(); break;
    // What a played note is worth. Set outright rather than cycled: with three
    // rules a toggle would have to be pressed twice to reach one of them, and
    // which two it sat between would depend on where you started.
    case 'holdTime':    setSetting('holdWrites', 'time'); break;
    // The selected symbol IS the value — pick bindu and every key writes a
    // bindu, however long it is held.
    case 'holdFixed':   setSetting('holdWrites', 'fixed'); break;
    case 'holdPalette': setSetting('holdWrites', 'palette'); break;
    default:
      // The grid is both record quantize and, as Logic's region Quantize, a
      // re-snap of every take already recorded (one undo; raw timing is kept).
      if (a.startsWith('q:')) { setSetting('quantize', Number(a.slice(2))); requantizeTakes(); }
      // Strength and Range re-snap the takes too, as Logic's region parameters do.
      else if (a.startsWith('qs:')) { setSetting('qStrength', Number(a.slice(3))); requantizeTakes(); }
      else if (a.startsWith('qr:')) { setSetting('qRange', Number(a.slice(3))); requantizeTakes(); }
      // Not retroactive: the delay applies to keys from now on.
      else if (a.startsWith('lat:')) setSetting('inputLatency', Number(a.slice(4)));
      else if (a === 'countIn') setSetting('countIn', !state.countIn);
  }
}

export function openVarasePop() {
  const anchor = document.getElementById('bOpen');
  const html = `<div class="ttl">${l10n('Open Varase')}</div>` +
    Object.keys(TITLES).map(k => `<div class="it" data-pre="${k}">${TITLES[k]}</div>`).join('') +
    '<div class="hr"></div>' +
    '<div class="it" data-open="dng">Open .dng.json…</div>' +
    '<div class="it" data-open="midi">Import MIDI (.mid)…</div>' +
    '<div class="it" data-open="xml">Import MusicXML (.xml/.musicxml)…</div>';
  show(html, anchor, 'left');

  pop().querySelectorAll('[data-pre]').forEach(el =>
    el.addEventListener('click', () => {
      loadPreset(el.dataset.pre);
      saveDoc();
      buildTabs();
      hide();
    }),
  );

  const input = document.getElementById('fileInput');
  pop().querySelectorAll('[data-open]').forEach(el =>
    el.addEventListener('click', () => {
      const kind = el.dataset.open;
      input.accept = kind === 'midi' ? '.mid,.midi'
        : kind === 'xml' ? '.xml,.musicxml'
        : '.json,.dng.json';
      input.click();
      hide();
    }),
  );
}

function openZoomPicker() {
  const anchor = document.getElementById('zoomBtn');
  const opts = [50, 75, 100, 125, 150, 200];
  show(`<div class="it ${fitting ? 'sel' : ''}" data-fit>${l10n('Fit width')}</div><div class="hr"></div>`
    + opts.map(z =>
      `<div class="it ${!fitting && Math.round(state.zoom * 100) === z ? 'sel' : ''}" data-z="${z}">${z}%</div>`
    ).join(''), anchor, 'left');
  pop().querySelector('[data-fit]').addEventListener('click', () => { fitPage(); hide(); });
  pop().querySelectorAll('[data-z]').forEach(el =>
    el.addEventListener('click', () => { setZoom(+el.dataset.z / 100); hide(); }),
  );
}

export function wireMenus() {
  // menubar
  document.getElementById('menubar').addEventListener('click', e => {
    const m = e.target.closest('.m');
    if (!m) return;
    const open = m.classList.contains('open');
    hide();
    if (open) return;
    m.classList.add('open');
    show(menuHtml(m.dataset.menu), m, 'left');
  });

  // popover item activation
  pop().addEventListener('click', e => {
    const it = e.target.closest('.it');
    if (!it || !it.dataset.act) return;
    const a = it.dataset.act;
    if (a !== 'noop') {
      doAct(a);
      hide();
    }
  });

  // zoom + tala buttons in the toolbar
  document.getElementById('zoomBtn').addEventListener('click', openZoomPicker);
  window.addEventListener('resize', () => { if (fitting) fitPage(); });
  document.getElementById('timeSigBtn').addEventListener('click', () => openTimeSigPicker());

  // doc tab change updates the tala line
  document.addEventListener('tala:changed', updateTalaLine);
  // Resize the zoom container when the page's size actually changes. This was a
  // 'score:rendered' listener, which read offsetWidth/offsetHeight straight after
  // every render — a forced synchronous layout on every beat of playback, the
  // single largest JS cost there. The observer runs after layout the browser was
  // doing anyway, and only when the size changed.
  const wrap = document.getElementById('sheetwrap');
  if (wrap && typeof ResizeObserver === 'function') {
    new ResizeObserver(() => updateZoomContainerSize()).observe(wrap);
  }
}

export { updateTalaLine, setZoom, fitPage };
