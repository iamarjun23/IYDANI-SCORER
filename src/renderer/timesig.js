// The metre. One place answers "how big is a division", and everything that
// used to read the BOX_CAPACITY constant now reads it here: box packing, the
// metronome accent, the note inspector's box-fill line, and the T.S. printed
// on the sheet and in the PDF.
//
// A time signature is a NAME plus an additive formula — `3+2+2` is seven
// beats grouped three-two-two. The sum is the division's capacity; the
// interior group edges are the lighter dividers inside it and the beats the
// metronome accents, so `4+2` is six clicks with the loud one on 1 and 5.
// The groups count the BOTTOM number's note (`denom`, see TS_DENOMS), as in
// Logic: 7/8 is seven eighth-note clicks in a box 3.5 bindus long.
//
// The four Carnatic talas plus CHATUSRA are builtins and cannot be edited or
// deleted — saved documents name them by key, so removing one would break
// files already written. Custom entries are stored twice on purpose: in
// localStorage so they survive a relaunch, and inside the saved .json so a
// score carries its own metre to a machine that has never seen it.
//
// Pure apart from the two storage calls, which are guarded the same way
// keybinds.js guards its own — the Node tests import this module and have no
// localStorage at all.

import { state } from './state.js';
import {
  TALAS, BOX_CAPACITY, TIME_UNITS_PER_BEAT, MAX_TS_BEATS, MAX_TS_GROUPS,
  BOXES_PER_ROW, USABLE_W, MIN_BEAT_W,
} from './config.js';

const STORE_KEY = 'dng.timesig.v1';

// key -> definition, for user-made metres only. Builtins are never in here.
let customs = {};

// ---- parsing -------------------------------------------------------------

// THE BOTTOM NUMBER, as in Logic: 2, 4, 8, 16 or 32. Groups are COUNTS of
// that note — 7/8 is seven eighths, 3+2+2/8 three-two-two of them — and the
// metronome clicks once a count. Tempo stays in quarter notes (a bindu), so a
// count is 4/denom bindus: an eighth is a vasu, a 16th a praya, a 32nd a
// danta (one timing unit, the finest the staff has), a half a guru.
export const TS_DENOMS = [2, 4, 8, 16, 32];
// The top number a time signature may be given, Logic's 1..32. A file or saved
// metre from before this rule (up to MAX_TS_BEATS) still loads.
export const MAX_TS_TOP = 32;

// '3+2+2/8' -> { groups: [3,2,2], denom: 8 }. Spaces, commas and hyphens
// separate groups; a trailing /d names the bottom number and wins over
// `denom` (the dialog's picker). Anything else, a zero, a fraction, a bottom
// number not in TS_DENOMS or a top past `max` gives null — the dialog says why
// with formulaError() rather than writing a metre nobody asked for.
export function parseMetre(text, denom = 4, max = MAX_TS_TOP) {
  let raw = String(text == null ? '' : text).trim();
  if (!raw) return null;
  let d = Number(denom);
  const over = raw.match(/\/\s*(\d+)\s*$/);
  if (over) {
    d = Number(over[1]);
    raw = raw.slice(0, over.index).trim();
  }
  if (!TS_DENOMS.includes(d) || !raw) return null;
  const parts = raw.split(/[+,\-\s]+/).filter(Boolean);
  if (!parts.length || parts.length > MAX_TS_GROUPS) return null;
  if (!parts.every(p => /^\d+$/.test(p) && Number(p) >= 1)) return null;
  const groups = parts.map(Number);
  const top = beatsOf(groups);
  return top >= 1 && top <= max ? { groups, denom: d } : null;
}

// Just the groups, for callers that only need the counts.
export function parseFormula(text, denom = 4, max = MAX_TS_TOP) {
  return parseMetre(text, denom, max)?.groups ?? null;
}

export function formulaOf(groups) {
  return (groups || []).join('+');
}

// The top number: how many counts a division holds.
export function beatsOf(groups) {
  return (groups || []).reduce((a, b) => a + b, 0);
}

// Why a formula did not parse, as a sentence for the dialog, or null when it
// did. Lives beside the parser so the two cannot disagree.
export function formulaError(text, denom = 4) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return 'Write the division as counts joined by + (3+2+2), or as a time signature (7/8).';
  const over = raw.match(/\/\s*(\d+)\s*$/);
  if (over && !TS_DENOMS.includes(Number(over[1]))) {
    return `The bottom number must be ${TS_DENOMS.join(', ')} — /${over[1]} is not a note value.`;
  }
  if (parseMetre(raw, denom)) return null;
  return 'Write whole numbers joined by + (3+2+2), or a time signature (7/8).'
    + ` The top number is 1 to ${MAX_TS_TOP}.`;
}

// Accept a definition from anywhere — the registry, localStorage, a loaded
// document — and give back a complete one, or null if it cannot be trusted.
// The formula is the source of truth: `beats` is always recomputed from it, so
// a hand-edited file cannot claim a length its own groups do not add up to.
// No `denom` (every file from before the bottom number existed) means /4.
export function normaliseTala(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const m = parseMetre(Array.isArray(raw.groups) && raw.groups.length ? formulaOf(raw.groups) : raw.formula,
    raw.denom ?? 4, MAX_TS_BEATS);
  if (!m) return null;
  // Both can come from somebody else's file and are written into markup.
  const clean = v => String(v || '').replace(/[<>"]/g, '').trim();
  const key = clean(raw.key);
  const label = clean(raw.label) || formulaOf(m.groups);
  return {
    key: key || null,
    label,
    formula: formulaOf(m.groups),
    denom: m.denom,
    beats: beatsOf(m.groups),
    groups: m.groups,
    custom: true,
  };
}

// ---- the registry --------------------------------------------------------

export function isBuiltin(key) {
  return Object.prototype.hasOwnProperty.call(TALAS, key);
}

export function isCustom(key) {
  return Object.prototype.hasOwnProperty.call(customs, key);
}

// Builtins first, in their declared order, then customs in creation order.
export function allTalas() {
  const out = {};
  for (const k of Object.keys(TALAS)) out[k] = { denom: 4, ...TALAS[k], key: k, custom: false };
  for (const k of Object.keys(customs)) out[k] = { denom: 4, ...customs[k], key: k, custom: true };
  return out;
}

// Looked up on its own, not through allTalas(): the drawing code asks for the
// metre many times per row, and building every tala each time was the largest
// single script cost of a keystroke on a long score.
export function talaDef(key) {
  if (isCustom(key)) return { denom: 4, ...customs[key], key, custom: true };
  const k = isBuiltin(key) ? key : 'chatusra';
  if (isBuiltin(k)) return { denom: 4, ...TALAS[k], key: k, custom: false };
  return {
    key: 'chatusra', label: 'CHATUSRA', formula: String(BOX_CAPACITY), denom: 4,
    beats: BOX_CAPACITY, groups: [BOX_CAPACITY], custom: false,
  };
}

export function currentTala() {
  return talaDef(state.tala);
}

// The bottom number, and one count of it in timing units (32nd = 1, quarter = 8).
export function tsDenom() {
  return currentTala().denom || 4;
}
export function countUnits() {
  return (TIME_UNITS_PER_BEAT * 4) / tsDenom();
}

// The top number: counts (metronome clicks) in a division.
export function countsPerBox() {
  return currentTala().beats;
}

// A division in quarter-note beats — fractional for 7/8 (3.5).
export function beatsPerBox() {
  return (countsPerBox() * 4) / tsDenom();
}

export function boxUnits() {
  return countsPerBox() * countUnits();
}

// How the sheet and the toolbar print the metre.
export function tsText(def = currentTala()) {
  return `${def.beats}/${def.denom || 4}`;
}

// How many divisions a row of the staff holds under this metre.
//
// It used to be four, always. That reads as an equal grid and is one under
// CHATUSRA, but a division holds one CYCLE, so four of them is four cycles:
// sixteen beats under CHATUSRA and thirty-two under ADI, both drawn in the
// same 18 cm. The metre never changed how much staff the music got — only how
// much music was asked to fit in it — so choosing a longer tala silently
// halved every glyph on the page.
//
// So a row is measured in BEATS instead of in divisions: a beat is never given
// less than MIN_BEAT_W of staff, and a row takes as many whole cycles as that
// allows, up to BOXES_PER_ROW. Four beats to a division still fits four
// divisions, which is why nothing about an ordinary sheet moves; KHANDA (5)
// and RUPAKA (6) take three, MISRA (7) and ADI (8) two.
//
// FLOORED, never rounded up: a row left short of the staff edge is stretched
// back out to it by the justifier in scoreRows(), so the cost of taking one
// division too few is spacing, while the cost of taking one too many is the
// crowding this exists to stop. A cycle too long to fit even once still gets
// its row — one division, which then takes the room its symbols ask for.
export function boxesPerRow(beats = beatsPerBox()) {
  const b = Number(beats);
  if (!Number.isFinite(b) || b <= 0) return BOXES_PER_ROW;
  return Math.max(1, Math.min(BOXES_PER_ROW,
    Math.floor(USABLE_W / (b * MIN_BEAT_W))));
}

export function groupsOf() {
  return currentTala().groups;
}

// Beat offsets of the INTERIOR group edges — the first beat of every group
// after the first. `[4,4]` gives `[4]`, `[3,2,2]` gives `[3,5]`. The division
// edge itself is never in here: it is already drawn as a division line, and
// the metronome's downbeat accent already lands on it.
export function groupEdges(groups = groupsOf()) {
  const out = [];
  let at = 0;
  for (let i = 0; i < groups.length - 1; i += 1) {
    at += groups[i];
    out.push(at);
  }
  return out;
}

// Does this beat of the cycle start a group? Beat 0 (the division line) does,
// which is what keeps the metronome's loud tick on the box line.
export function isGroupStart(beatInBox, groups = groupsOf()) {
  if (beatInBox === 0) return true;
  return groupEdges(groups).includes(beatInBox);
}

// ---- mutation ------------------------------------------------------------

// Keys are derived from the label so a saved file reads plainly, prefixed so a
// custom metre can never collide with — or shadow — a builtin key.
function keyFor(label) {
  const slug = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'metre';
  let key = `u-${slug}`;
  let n = 2;
  while (isBuiltin(key) || isCustom(key)) key = `u-${slug}-${n++}`;
  return key;
}

export function addTala({ label, formula, denom }) {
  const def = normaliseTala({ label, formula, denom });
  if (!def) return null;
  const key = keyFor(def.label);
  customs[key] = { ...def, key };
  saveTalas();
  return key;
}

// Editing a metre in use re-renders the score under it, which the caller does;
// nothing here touches state beyond the registry.
export function updateTala(key, { label, formula, denom }) {
  if (!isCustom(key)) return null;
  const def = normaliseTala({ label, formula, denom, key });
  if (!def) return null;
  customs[key] = { ...def, key };
  saveTalas();
  return key;
}

// A document already using this metre keeps working: its own copy travels in
// the .json, and re-opening it registers the definition again.
export function removeTala(key) {
  if (!isCustom(key)) return false;
  delete customs[key];
  saveTalas();
  if (state.tala === key) state.tala = 'chatusra';
  return true;
}

// Adopt a definition that arrived with a document. A key that already exists
// is left alone — the file must not silently rewrite a metre the user has
// been editing — and a builtin key is never overwritten.
export function registerTala(raw) {
  const def = normaliseTala(raw);
  if (!def) return null;
  const key = def.key;
  if (!key || isBuiltin(key)) return key || null;
  if (!isCustom(key)) {
    customs[key] = { ...def, key };
    saveTalas();
  }
  return key;
}

// What a save writes beside `tala`, so the file is self-contained.
export function talaForSave(key = state.tala) {
  const def = talaDef(key);
  return {
    key: def.key || key,
    label: def.label,
    formula: def.formula,
    denom: def.denom || 4,
    groups: def.groups.slice(),
  };
}

// ---- persistence ---------------------------------------------------------
// Same shape as keybinds.js: localStorage is the only store the renderer has,
// and it is reached through `window` so the Node tests never touch it.

function store() {
  try { return globalThis.window?.localStorage || null; } catch { return null; }
}

export function saveTalas() {
  const s = store();
  if (!s) return;
  try { s.setItem(STORE_KEY, JSON.stringify(Object.values(customs))); } catch { /* quota */ }
}

export function loadTalas() {
  const s = store();
  if (!s) return customs;
  try {
    const raw = s.getItem(STORE_KEY);
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        customs = {};
        for (const item of list) {
          const def = normaliseTala(item);
          if (def && def.key && !isBuiltin(def.key)) customs[def.key] = { ...def, key: def.key };
        }
      }
    }
  } catch { /* corrupt entry — start with none rather than throwing at boot */ }
  return customs;
}

// Test seam: drop everything the registry holds.
export function resetTalas() {
  customs = {};
}
