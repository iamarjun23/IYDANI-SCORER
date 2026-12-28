// FREE TEXT anywhere on the page, English or Kannada (or any script the fonts
// carry — the browser picks the font per character from the stack below, so
// mixed text needs nothing from us). Each box is { x, y, text, size }, x/y in
// CSS px from the sheet's top-left corner at 100% zoom, so it stays where it was
// put however the notes reflow. Lives in state.texts: saved, undone, printed.
//
//   Text tool (Layout palette)  click the sheet → a new box, cursor in it
//   drag a box                  move it
//   double-click                edit it
//   right-click                 next size (small → medium → large)
//   Del with one selected       remove it; a box left empty removes itself

import { state } from './state.js';
import { FONTS, MARKS, markSVG } from './config.js';
import { pushHist } from './history.js';

const SIZES = [12, 16, 22];
const MARK_SIZES = [16, 24, 34];
const layer = () => {
  const sheet = document.querySelector('.sheet');
  let l = [...sheet.children].find(c => c.matches('.text-layer'));
  if (!l) {
    l = document.createElement('div');
    l.className = 'text-layer';
    sheet.appendChild(l);
  }
  return l;
};
// Client px → sheet px: the sheet is drawn scaled by the zoom.
const toSheet = (cx, cy) => {
  const sheet = document.querySelector('.sheet');
  const r = sheet.getBoundingClientRect();
  const k = r.width / sheet.offsetWidth || 1;
  return { x: (cx - r.left) / k, y: (cy - r.top) / k, k };
};

let selected = null;   // the text object, kept by identity like the notes

export function renderTexts() {
  const l = layer();
  if (l.contains(document.activeElement)) return;   // never under the cursor
  if (!l.firstChild && !state.texts?.length) return;
  l.innerHTML = '';
  (state.texts || []).forEach(t => {
    const d = document.createElement('div');
    d.className = 'ftext' + (t === selected ? ' sel' : '');
    d.style.left = t.x + 'px';
    d.style.top = t.y + 'px';
    d.style.fontSize = SIZES[t.size || 0] + 'px';
    d.style.fontFamily = FONTS.en + ',' + FONTS.kn + ',sans-serif';
    if (t.mark) {
      // A mark is a drawing, not text: no editing, and size picks its height.
      d.classList.add('fmark');
      d.title = MARKS[t.mark].en + ' (' + MARKS[t.mark].kn + ') — drag to move · right-click for size · Del removes';
      d.innerHTML = markSVG(t.mark, MARK_SIZES[t.size || 0]);
    } else {
      d.title = 'Drag to move · double-click to edit · right-click for size · Del removes';
      d.textContent = t.text;
    }
    wire(d, t);
    l.appendChild(d);
  });
}

function edit(d, t, hist = true) {
  if (hist) pushHist();
  d.contentEditable = 'true';
  d.focus();
  document.getSelection().selectAllChildren(d);
  d.addEventListener('input', () => { t.text = d.textContent.slice(0, 500); });
  // Typing here is text, not notes: keep the keys from the score's shortcuts.
  d.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') d.blur(); });
  d.addEventListener('blur', () => {
    d.contentEditable = 'false';
    if (!t.text.trim()) state.texts.splice(state.texts.indexOf(t), 1);
    renderTexts();
  }, { once: true });
}

function wire(d, t) {
  d.addEventListener('pointerdown', e => {
    if (d.isContentEditable || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    selected = t;
    const start = toSheet(e.clientX, e.clientY);
    const x0 = t.x, y0 = t.y;
    let moved = false;
    const move = e2 => {
      const p = toSheet(e2.clientX, e2.clientY);
      if (!moved && Math.hypot(p.x - start.x, p.y - start.y) < 3) return;
      if (!moved) { moved = true; pushHist(); }
      t.x = Math.round(x0 + p.x - start.x);
      t.y = Math.round(y0 + p.y - start.y);
      d.style.left = t.x + 'px';
      d.style.top = t.y + 'px';
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (moved) return renderTexts();
      // A plain click keeps this element: rebuilding it here would split a
      // double-click across two elements and it would never fire.
      d.parentNode?.querySelectorAll('.ftext.sel').forEach(o => o.classList.remove('sel'));
      d.classList.add('sel');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  d.addEventListener('click', e => e.stopPropagation());
  d.addEventListener('dblclick', e => { e.stopPropagation(); if (!t.mark) edit(d, t); });
  d.addEventListener('contextmenu', e => {
    e.preventDefault();
    pushHist();
    t.size = ((t.size || 0) + 1) % SIZES.length;
    selected = t;
    renderTexts();
  });
}

// The Text tool's click: a new box there, being typed into.
export function addTextAt(cx, cy) {
  const { x, y } = toSheet(cx, cy);
  pushHist();
  const t = { x: Math.round(x), y: Math.round(y - 10), text: '', size: 1 };
  state.texts = state.texts || [];
  if (state.texts.length >= 200) return;
  state.texts.push(t);
  selected = t;
  renderTexts();
  edit([...layer().children].pop(), t, false);
}

// An expression mark (config.js MARKS), centred on the click.
export function addMarkAt(cx, cy, mark) {
  if (!MARKS[mark] || (state.texts || []).length >= 200) return;
  const { x, y } = toSheet(cx, cy);
  pushHist();
  const half = MARK_SIZES[1] / 2;
  state.texts = state.texts || [];
  state.texts.push({ x: Math.round(x - half), y: Math.round(y - half), mark, size: 1 });
  renderTexts();
}

export function installTexts() {
  document.addEventListener('score:rendered', renderTexts);
  // Clicking anywhere else lets go of the selection.
  document.addEventListener('pointerdown', e => {
    if (selected && !e.target.closest('.ftext')) { selected = null; renderTexts(); }
  });
  document.addEventListener('keydown', e => {
    if (!selected || e.key !== 'Delete' || document.activeElement?.isContentEditable) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    pushHist();
    state.texts.splice(state.texts.indexOf(selected), 1);
    selected = null;
    renderTexts();
  }, true);
  renderTexts();
}
