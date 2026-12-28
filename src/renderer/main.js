// Entry point. Pulls the modules together, builds the UI, wires every
// listener that doesn't belong to a specific module, and seeds the first
// open document.

import { state, scoreOf } from './state.js';
import { render, updateSheetMeta, KEY_NAMES } from './notation.js';
import { show, hide, pop } from './popover.js';
import { openTimeSigPicker } from './timesig-ui.js';
import { updateUndoButtons } from './history.js';
import { clearBars, presetDoc } from './score.js';
import { initTones, buildPalettes } from './palettes.js';
import { buildPiano, buildSpanPicker, buildMidiKeyPicker } from './piano.js';
import { buildKeyMap, installKeymapUI } from './keymap.js';
import { loadBinds, applyBinds } from './keybinds.js';
import { buildTabs, saveDoc, openDoc, restoreDocs, initAutosave, onFileSaved } from './tabs.js';
import { applyTheme, toggleTheme } from './theme.js';
import { wireMenus, updateTalaLine, fitPage } from './menus.js';
import { wireToolbar, setBpm } from './toolbar.js';
import { openLanguagePicker, refreshLanguage } from './language.js';
import { installKeyboard } from './keyboard.js';
import { installDismiss } from './popover.js';
import { initUpdater } from './updater-ui.js';
import { installInspector } from './inspector.js';
import { installTexts } from './texts.js';
import { wireLegend } from './legend.js';
import { wireAbout } from './about.js';
import { installBreakTool } from './breaks.js';
import { installRepeatTool } from './repeats.js';
import { installNoteDrag } from './note-drag.js';
import { installNumerals } from './numerals.js';
import { loadTalas, registerTala, allTalas } from './timesig.js';
import { loadSettings } from './settings.js';
import { loadSamples } from './audio.js';
import { wireTimeSigDialog } from './timesig-ui.js';
import { shortcutLabel } from './platform.js';
import { installMidiUI } from './midi-input.js';
import { installActivity } from './activity.js';


// Toolbar tooltips are typed once in index.html as "New (Ctrl+N)" and read
// wrong on a Mac even though the key itself already works there — every
// modifier check in the app is ctrlKey||metaKey. Rewritten once at startup
// rather than duplicated per-platform in the markup.
function relabelShortcuts() {
  document.querySelectorAll('[title*="Ctrl+"], [title*="Alt+"]').forEach(el => {
    el.title = shortcutLabel(el.title);
  });
}

function wireDock() {
  document.getElementById('clearBars').addEventListener('click', clearBars);
}

function wireHeaderButtons() {
  document.getElementById('themeBtn').addEventListener('click', toggleTheme);
  document.getElementById('langBtn').addEventListener('click', openLanguagePicker);
}

function seedFirstDoc() {
  // The last session, if there is one — see the autosave note in tabs.js.
  if (restoreDocs()) return;
  openDoc(presetDoc('twinkle'));
}

function initFileLoader() {
  const input = document.getElementById('fileInput');
  if (!input) return;

  input.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const name = file.name.toLowerCase();

    try {
      if (name.endsWith('.mid') || name.endsWith('.midi')) {
        const { importMidi } = await import('./import.js');
        const buf = await file.arrayBuffer();
        importMidi(buf, file.name);
      } else if (name.endsWith('.xml') || name.endsWith('.musicxml')) {
        const { importMusicXml } = await import('./import.js');
        const text = await file.text();
        importMusicXml(text, file.name);
      } else {
        // .dng.json / .json — native format
        const text = await file.text();
        const data = JSON.parse(text);
        if (!data || typeof data !== 'object' || !Array.isArray(data.notes)) throw new Error('it is not an IYDANI score');
        const name = file.name.replace(/\.(dng\.)?json$/i, '');
        // The metre travels with the file. Register the definition before
        // naming it, or a custom time signature opens as the fallback and the
        // score is silently re-barred.
        if (data.timeSig) registerTala(data.timeSig);
        // The key layout travels too, for this session only: it is never saved
        // over the user's own, which is back at the next launch.
        if (data.keyBinds) { applyBinds(data.keyBinds); buildKeyMap(); }
        openDoc({
          ...scoreOf(data),
          title: String(data.title || name),
          file: name,
          tala: data.tala && allTalas()[data.tala] ? data.tala : 'chatusra',
          bpm: data.bpm,
          // The tonic travels with the score: without it every file opened at
          // Sa = C whatever key it was written in. Where somebody was editing
          // (lastBreak) does not.
          saMidi: Number(data.saMidi) || 60,
          lastBreak: null,
        });
      }
    } catch (err) {
      alert('Could not open file: ' + err.message);
    }
    input.value = '';
  });
}

function initTitleEditor() {
  const el = document.getElementById('titleVal');
  if (!el) return;

  el.addEventListener('blur', () => {
    const val = el.textContent.trim() || 'Untitled';
    state.title = val;
    el.textContent = val;
    saveDoc();
    buildTabs();
  });

  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.blur();
    }
  });
}

// Tempo, K.S. and T.S. on the sheet are controls: each one sets the same state
// its toolbar control does, so the printed header still cannot disagree with it.
function initSheetMeta() {
  const tempo = document.getElementById('tempoVal');
  tempo.contentEditable = 'true';
  tempo.title = 'Tempo — click and type, Enter to set';
  tempo.addEventListener('keydown', e => {
    e.stopPropagation();   // typing digits here must not write notes
    if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); tempo.blur(); }
  });
  tempo.addEventListener('blur', () => setBpm(Number(tempo.textContent.trim())));

  const ks = document.getElementById('ksVal');
  ks.title = 'Key — the note Sa sounds on. Click to change.';
  ks.addEventListener('click', () => {
    const cur = (((state.saMidi ?? 60) % 12) + 12) % 12;
    show('<div class="ttl">K.S. — Sa is</div>' + KEY_NAMES.map((k, i) =>
      `<div class="it${i === cur ? ' sel' : ''}" data-k="${i}">${k}</div>`).join(''), ks, 'right');
    pop().querySelectorAll('[data-k]').forEach(it => it.addEventListener('click', () => {
      state.saMidi = 60 + Number(it.dataset.k);
      hide();
      buildPiano();
      updateSheetMeta();
      saveDoc();
    }));
  });

  const ts = document.getElementById('tsVal');
  ts.title = 'Time signature — click to change';
  ts.addEventListener('click', () => openTimeSigPicker(ts));
}

function init() {
  // Bindings first: the key map and the keyboard handler both read them, and
  // a saved layout has to be in place before either one is built.
  loadBinds();
  // Custom time signatures, for the same reason: the metre decides how big a
  // division is, so it has to be registered before anything lays out a row.
  loadTalas();
  // Preferences, before anything can read one. holdWrites decides what a held
  // key writes, so it has to be in place before the first note can be played.
  loadSettings();
  // The saved instrument starts loading now, so its notes are decoded by the
  // time the first key is pressed.
  loadSamples();

  // Every tab carries its own Sa (tabs.js), and the piano is labelled from it.
  document.addEventListener('sa:changed', buildPiano);

  // build static UI
  initTones();
  buildPalettes();
  buildSpanPicker();
  buildMidiKeyPicker();
  buildPiano();
  buildKeyMap();

  // visual setup
  applyTheme();
  // The saved language, before the first frame: this also rebuilds the piano
  // and key map in its script.
  refreshLanguage();
  updateTalaLine();
  fitPage();

  relabelShortcuts();

  // wire listeners
  wireMenus();
  wireToolbar();
  wireDock();
  wireHeaderButtons();
  installKeyboard();
  installInspector();
  installTexts();
  installBreakTool();
  installRepeatTool();
  installNoteDrag();
  installNumerals();
  wireTimeSigDialog();
  installKeymapUI();
  installMidiUI();
  wireLegend();
  wireAbout();
  installDismiss('[data-menu],#zoomBtn,#timeSigBtn,#langBtn');

  // seed first document and paint the empty staff
  seedFirstDoc();
  render();
  buildTabs();
  updateUndoButtons();
  // After the restore above, so the first write cannot be of a blank session
  // over the one about to be put back.
  initAutosave();
  window.hamsleka?.onFileSaved?.(onFileSaved);
  initUpdater();
  initFileLoader();
  installActivity();
  initTitleEditor();
  initSheetMeta();
}

init();
