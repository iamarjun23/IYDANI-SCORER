// Document tabs across the top of the editor. Each tab holds a snapshot
// of (notes, bars, title, preset, tala) and is swapped in/out of `state`.

import { BPM, safeScore } from './config.js';
import { state, docs, getActiveDoc, setActiveDoc, blankScore, scoreOf, setScore } from './state.js';
import { updateUndoButtons } from './history.js';
import { render } from './notation.js';

export function saveDoc() {
  docs[getActiveDoc()] = {
    ...scoreOf(),
    title: state.title,
    file: state.file,
    preset: state.preset,
    tala: state.tala,
    bpm: state.bpm,
    saMidi: state.saMidi,
  };
}

// What a tab is called: the file it was saved or opened as, else its title.
export function tabLabel(d) {
  return d.file || d.title || 'Untitled';
}

// The Save dialog's answer, reported back by the main process. Exports come
// through the same channel and are not the document, so only a .json counts.
export function onFileSaved(name) {
  if (!/\.json$/i.test(name)) return;
  state.file = name.replace(/\.(dng\.)?json$/i, '');
  saveDoc();
  buildTabs();
}

export function loadDoc(i) {
  setActiveDoc(i);
  // Every tab passes here — the autosave on launch and an opened file among
  // them — so this is where outside data is checked. See safeScore().
  const d = safeScore(docs[i]);
  setScore(d);
  state.title = d.title;
  state.file = d.file || '';
  state.preset = d.preset;
  state.tala = d.tala;
  state.bpm = d.bpm || BPM;
  // Sa belongs to the score: another tab's key must not change with this one's.
  // An autosave from before it was kept per tab has one for all of them.
  state.saMidi = Number(d.saMidi) || state.saMidi;
  state.hist = [];
  state.future = [];
  updateUndoButtons();
  document.getElementById('titleVal').textContent = state.title;
  document.getElementById('bpmVal').value = state.bpm;
  // tala line is refreshed via the same render path
  const ev = new Event('tala:changed');
  document.dispatchEvent(ev);
  document.dispatchEvent(new Event('sa:changed'));
  render();
  buildTabs();
}

const blankDoc = () => ({
  ...blankScore(), title: 'Untitled', file: '', preset: null, tala: state.tala, bpm: BPM, saMidi: state.saMidi,
});

export function newDoc() {
  saveDoc();
  docs.push(blankDoc());
  loadDoc(docs.length - 1);
}

// A score from a file, an import or a preset opens in a tab of its own, so it
// can never replace work in the tab you are on. Only an untouched tab is reused.
export function openDoc(d) {
  saveDoc();
  const cur = docs[getActiveDoc()];
  const untouched = !cur.file && cur.title === 'Untitled'
    && JSON.stringify(scoreOf(cur)) === JSON.stringify(blankScore());
  const i = untouched ? getActiveDoc() : docs.length;
  docs[i] = { ...blankDoc(), ...d };
  loadDoc(i);
}

export function closeDoc(i) {
  saveDoc();
  const d = docs[i];
  // The autosave forgets a closed tab too, so this is the last chance to keep it.
  if ((d.notes.length || d.texts?.length || d.numerals?.length)
    && !confirm(`Close "${tabLabel(d)}"? Anything not saved to a file is lost.`)) return;
  docs.splice(i, 1);
  const a = getActiveDoc();
  loadDoc(Math.min(i < a ? a - 1 : a, docs.length - 1));
}

export function buildTabs() {
  const t = document.getElementById('tabs');
  const a = getActiveDoc();
  t.innerHTML = docs.map((d, i) =>
    `<div class="tab ${i === a ? 'active' : ''}" data-i="${i}">
      <span></span>
      ${docs.length > 1 ? `<span class="x" data-close="${i}">×</span>` : ''}
    </div>`).join('') + `<div class="tab add" id="addTab">+ New</div>`;

  t.querySelectorAll('.tab[data-i]').forEach(el => {
    // A file name and a title are somebody else's text: set, never interpolated.
    el.firstElementChild.textContent = tabLabel(docs[+el.dataset.i]);
    el.addEventListener('click', e => {
      if (e.target.dataset.close != null) {
        e.stopPropagation();
        closeDoc(+e.target.dataset.close);
        return;
      }
      saveDoc();
      loadDoc(+el.dataset.i);
    });
  });

  document.getElementById('addTab').addEventListener('click', newDoc);
}

// ---------- autosave ----------
//
// Every open tab, written to localStorage a moment after the score last
// changed and again as the window closes, and put back at the next launch.
// There was no recovery at all before this: a crash, or a window closed by
// habit, took everything not yet saved to a file. It is a safety net and not
// the save format — the .dng.json is still what a score is kept and shared as.
const AUTOSAVE_KEY = 'dng.autosave.v1';

export function autosaveNow() {
  saveDoc();
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({
      docs, active: getActiveDoc(), saMidi: state.saMidi,
    }));
  } catch {
    // Storage full or blocked. The session is simply not recoverable; failing
    // the edit that triggered this would be worse.
  }
}

// Put the last session back. False — and nothing touched — when there is none
// or it does not have the shape of one, so the caller seeds a blank document.
export function restoreDocs() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(AUTOSAVE_KEY)); } catch { return false; }
  const ok = saved && Array.isArray(saved.docs) && saved.docs.length
    && saved.docs.every(d => d && Array.isArray(d.notes) && Array.isArray(d.bars));
  if (!ok) return false;
  docs.length = 0;
  docs.push(...saved.docs);
  state.saMidi = Number(saved.saMidi) || 60;
  loadDoc(Math.max(0, Math.min(docs.length - 1, Number(saved.active) || 0)));
  return true;
}

export function initAutosave() {
  let timer = null;
  // render() also runs on every beat of playback, so this is debounced: nothing
  // is written until the score has been still for a moment.
  document.addEventListener('score:rendered', () => {
    clearTimeout(timer);
    timer = setTimeout(autosaveNow, 800);
  });
  window.addEventListener('beforeunload', autosaveNow);
}
