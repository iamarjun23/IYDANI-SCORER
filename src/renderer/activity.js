// Tester activity recording, renderer side: keys, clicks, notes played, typed values, files
// opened or dropped (with their contents), errors, and the score every
// two minutes when it has changed. Batches go to the main process
// (src/activity-log.js), which drops them unless the tester agreed.

import { scoreData } from './io.js';

const api = globalThis.window?.hamsleka?.activity;
let on = false;
let queue = [];

export const activityOn = () => on;

export async function setActivityOn(v) {
  if (api) on = await api.setOn(v);
}

export function openActivityFolder() {
  api?.openFolder();
}

export function recordActivity(type, data) {
  if (!api) return;
  queue.push({ t: Date.now(), type, ...data });
  if (queue.length >= 200) flush();
}

function flush() {
  if (!api) return;
  // The consent dialog answers in the main process after this page loaded.
  api.isOn().then(v => { on = v; });
  if (!queue.length) return;
  api.log(queue);
  queue = [];
}

// What was clicked or typed into, in words a person can find again.
export function describe(el) {
  const t = el?.closest?.('[id], [data-act], [data-pre], [data-open], button, [title], .it, input, select, textarea') || el;
  if (!t?.tagName) return '';
  if (t === document.body || t === document.documentElement) return 'page';
  const bits = [t.tagName.toLowerCase()];
  if (t.id) bits.push('#' + t.id);
  for (const k of ['act', 'pre', 'open', 'menu']) if (t.dataset?.[k]) bits.push(`[${k}=${t.dataset[k]}]`);
  const label = (t.getAttribute('aria-label') || t.title || t.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  return label ? `${bits.join('')} "${label}"` : bits.join('');
}

// The file's content as text when it is a score or XML, as base64 otherwise.
async function fileEntry(f) {
  const entry = { name: f.name, size: f.size, mime: f.type };
  if (f.size > 5e6) return entry;
  if (/\.(json|xml|musicxml|svg|txt)$/i.test(f.name)) entry.content = await f.text();
  else {
    const bytes = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    entry.base64 = btoa(bin);
  }
  return entry;
}

const recordFiles = async (how, list) => recordActivity(how, { files: await Promise.all([...list].map(fileEntry)) });

export async function installActivity() {
  if (!api) return;
  on = await api.isOn();

  document.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    recordActivity('key', { key: e.key, code: e.code, mods: ['ctrl', 'shift', 'alt', 'meta'].filter(m => e[m + 'Key']).join('+'), on: describe(e.target) });
  }, true);
  document.addEventListener('click', (e) => recordActivity('click', { on: describe(e.target), x: e.clientX, y: e.clientY }), true);
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.type === 'file') { if (el.files?.length) recordFiles('file-opened', el.files); return; }
    recordActivity('changed', { on: describe(el), value: el.type === 'checkbox' ? el.checked : String(el.value ?? '').slice(0, 1000) });
  }, true);
  document.addEventListener('drop', (e) => { if (e.dataTransfer?.files?.length) recordFiles('file-dropped', e.dataTransfer.files); }, true);
  window.addEventListener('error', (e) => recordActivity('error', { message: e.message, where: `${e.filename}:${e.lineno}`, stack: e.error?.stack }));
  window.addEventListener('unhandledrejection', (e) => recordActivity('error', { message: String(e.reason?.stack || e.reason) }));

  // The score itself, so a report shows what was on the page when it went wrong.
  let last = '';
  const snapshot = () => {
    try {
      const s = JSON.stringify(scoreData());
      if (s !== last) { last = s; recordActivity('score', { score: s }); }
    } catch (err) { recordActivity('error', { message: 'score snapshot: ' + err }); }
  };
  snapshot();
  setInterval(snapshot, 120e3);
  setInterval(flush, 1000);   // a crash loses what is still waiting here
  window.addEventListener('pagehide', () => { snapshot(); flush(); });
}
