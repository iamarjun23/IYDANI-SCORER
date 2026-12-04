// Recording and metronome lag, measured in a running app and compared with a
// saved baseline so a change that makes it worse shows up as a number.
//
//   npx electron . --remote-debugging-port=9335 --user-data-dir=<tmp>
//   node tests/latency.smoke.mjs 9335          compare with latency-baseline.json
//   node tests/latency.smoke.mjs 9335 --save   write the current numbers as the baseline
//
// KEYS: fast runs through the real noteOn/noteOff over a 400-note score —
// how late each key handler ran (= how late its sound starts), redraws per
// key, and whether every key was written.
// METRONOME: every click's start() is recorded off the audio graph — how far
// ahead of the audio clock it was scheduled (lead; at or under 0 it is LATE),
// how far each interval is from one beat, under no load, under a busy page,
// and with keys being played. ALIGN plays keys exactly when the clicks are
// heard and reads back how far from the beat the take wrote them.
//
// Timing on a desktop is noisy: a metric is flagged only when it is worse than
// the baseline by more than max(3 ms, 50%) — max(15 ms, 100%) for key lag — or
// a count (late clicks, missed keys) goes up at all.
//
// Launch the app with Chromium's throttling off, or a window that is covered
// by another one gets ~4 frames a second and the numbers measure that:
//   npx electron . --remote-debugging-port=9335 --user-data-dir=<tmp>
//     --disable-backgrounding-occluded-windows --disable-renderer-backgrounding
//     --disable-background-timer-throttling

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const port = process.argv[2] || '9335';
const save = process.argv.includes('--save');
const BASELINE = new URL('./latency-baseline.json', import.meta.url);

const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
const target = targets.find(t => t.type === 'page' && t.url.includes('/src/renderer/index.html'));
if (!target) throw new Error('No Electron renderer target found — is the app running?');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
// A page that reloads or crashes mid-scenario closes the socket with no reply;
// without this the script just stops with an unsettled await.
let dropped = null;
ws.addEventListener('close', () => { if (dropped) dropped(new Error('the page went away (reloaded or crashed)')); });
let id = 0;
const run = expression => new Promise((res, rej) => {
  dropped = rej;
  const my = ++id;
  const on = e => {
    const r = JSON.parse(e.data);
    if (r.id !== my) return;
    ws.removeEventListener('message', on);
    if (r.error) rej(new Error(r.error.message));
    else if (r.result.exceptionDetails) rej(new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
    else res(r.result.result.value);
  };
  ws.addEventListener('message', on);
  ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
});

// Shared page-side helpers, prepended to every scenario.
const PRELUDE = `
  const { state } = await import('./state.js');
  const { render } = await import('./notation.js');
  const mi = await import('./midi-input.js');
  const A = await import('./audio.js');
  const M = await import('./metronome.js');
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) : 0; };
  const reset = (metro) => {
    if (state.metroOn) M.stopMetronome();
    state.notes = Array.from({ length: 400 }, (_, i) => ({ type: 'note', svaraIndex: i % 7, oct: 0, head: 'auto', sym: 'vasu', dot: false, dur: 0.5, deco: null }));
    state.bars = []; state.breaks = []; state.lastBreak = null;
    state.midiSink = 'device';          // keys silent: measuring the page, not the speakers
    state.bpm = 120; state.quantize = 1; state.countIn = false;
    state.fill = metro ? 'metro' : 'auto';
    render();
  };
  const ctx = A.audioCtx();
  if (ctx.state !== 'running') await ctx.resume();
  // Every source start on the live context: the click voices all go through it.
  const proto = AudioScheduledSourceNode.prototype;
  const origStart = proto.__origStart || proto.start;
  proto.__origStart = origStart;
  let starts = null;
  proto.start = function (when = 0, ...rest) {
    if (starts && this.context === ctx) starts.push({ when, at: ctx.currentTime });
    return origStart.call(this, when, ...rest);
  };
  // One click is several voices (a bell's partials) at one time.
  const clicks = () => {
    const out = [];
    for (const s of [...starts].sort((a, b) => a.when - b.when)) {
      if (!out.length || s.when - out.at(-1).when > 1e-4) out.push({ ...s });
      else out.at(-1).at = Math.max(out.at(-1).at, s.at);
    }
    return out;
  };
  const busy = ms => { const end = performance.now() + ms; while (performance.now() < end); };
  const playKeys = (n, ioi, gate, t0) => {
    const keys = [60, 62, 64, 65, 67, 69, 71, 72];
    const late = [];
    return new Promise(done => {
      for (let k = 0; k < n; k++) {
        const m = keys[k % keys.length];
        const on = t0 + k * ioi, off = on + ioi * gate;
        setTimeout(() => { late.push(performance.now() - on); mi.noteOn(m, 90, on); }, on - performance.now());
        setTimeout(() => { mi.noteOff(m, off); if (k === n - 1) setTimeout(() => done(late), 300); }, off - performance.now());
      }
    });
  };
`;

const keyScenario = (S) => `(async () => { ${PRELUDE}
  reset(${S.metro});
  if (${S.metro}) M.startMetronome();
  await wait(400);
  const score = document.getElementById('score');
  let redraws = 0;
  const mo = new MutationObserver(() => { redraws++; });
  mo.observe(score, { childList: true });
  const late = await playKeys(${S.n}, ${S.ioi}, ${S.gate}, performance.now() + 50);
  mo.disconnect();
  if (state.metroOn) M.stopMetronome();
  const written = state.notes.slice(400).filter(n => n.type === 'note').length;
  return { keysMissed: ${S.n} - written, redrawsPerKey: +(redraws / ${S.n}).toFixed(2),
    keyLateP50: q(late, 0.5), keyLateP95: q(late, 0.95), keyLateMax: q(late, 1) };
})()`;

const metroScenario = (S) => `(async () => { ${PRELUDE}
  reset(true);
  starts = [];
  M.startMetronome();
  const t0 = performance.now();
  let loadTimer = null;
  if (${S.busyMs}) loadTimer = setInterval(() => busy(${S.busyMs}), ${S.busyEvery});
  let late = [];
  if (${S.keys}) late = await playKeys(48, 94, 1.2, t0 + 300);
  await wait(Math.max(0, ${S.seconds} * 1000 - (performance.now() - t0)));
  clearInterval(loadTimer);
  M.stopMetronome();
  const c = clicks().filter(x => x.when <= ctx.currentTime);
  starts = null;
  const beat = 60 / state.bpm;
  // From the second click: the first is placed LEAD_IN (80 ms) out by design,
  // and would otherwise be the minimum every time.
  const lead = c.slice(1).map(x => (x.when - x.at) * 1000);
  const err = c.slice(1).map((x, i) => Math.abs(x.when - c[i].when - beat) * 1000);
  return { clicks: c.length, clicksLate: lead.filter(l => l <= 0).length,
    leadMinMs: q(lead, 0), intervalErrMaxMs: +Math.max(0, ...err).toFixed(3),
    ...(${S.keys} ? { keyLateP95: q(late, 0.95), keyLateMax: q(late, 1) } : {}) };
})()`;

// Keys played exactly when each click is HEARD (the performance-clock time of
// its output), as a perfect player would. The take must write them on beats.
const alignScenario = () => `(async () => { ${PRELUDE}
  reset(true);
  starts = [];
  M.startMetronome();
  await wait(1200);                           // a few clicks in: the take has a click to line up with
  const beat = 60 / state.bpm;
  const first = clicks().at(-1).when + 2 * beat;
  const before = state.notes.length;
  const keys = [60, 62, 64, 65, 67, 69, 71, 72];
  for (let k = 0; k < 8; k++) {
    const heard = A.perfTimeForAudio(first + k * beat);
    const m = keys[k];
    setTimeout(() => mi.noteOn(m, 90, heard), heard - performance.now() + 2);
    setTimeout(() => mi.noteOff(m, heard + beat * 500), heard + beat * 500 - performance.now() + 2);
  }
  await wait((first - ctx.currentTime + 8 * beat) * 1000 + 600);
  M.stopMetronome();
  starts = null;
  const taken = state.notes.slice(before).filter(n => n.type === 'note' && n.take);
  const U = 8, beatMs = beat * 1000;
  const off = taken.map(n => { const f = n.take.on - Math.round(n.take.on / U) * U; return Math.abs(f) / U * beatMs; });
  return { alignKeys: taken.length, alignErrMaxMs: +Math.max(0, ...off).toFixed(2),
    outputLatencyMs: +(A.outputLatency() * 1000).toFixed(1), baseLatencyMs: +((ctx.baseLatency || 0) * 1000).toFixed(1) };
})()`;

const scenarios = {
  'keys 16ths@160 metro off':    keyScenario({ n: 48, ioi: 94, gate: 1.2, metro: false }),
  'keys 16ths@160 metro fill':   keyScenario({ n: 48, ioi: 94, gate: 1.2, metro: true }),
  'keys trill 50ms metro fill':  keyScenario({ n: 48, ioi: 50, gate: 0.6, metro: true }),
  'metro alone':                 metroScenario({ seconds: 6, busyMs: 0, busyEvery: 0, keys: false }),
  'metro, 40ms jank every 100':  metroScenario({ seconds: 6, busyMs: 40, busyEvery: 100, keys: false }),
  'metro, 120ms jank every 500': metroScenario({ seconds: 6, busyMs: 120, busyEvery: 500, keys: false }),
  'metro, 200ms jank every 1s':  metroScenario({ seconds: 6, busyMs: 200, busyEvery: 1000, keys: false }),
  'metro + fast keys':           metroScenario({ seconds: 6, busyMs: 0, busyEvery: 0, keys: true }),
  'metro: keys on the click':    alignScenario(),
};

// A window behind others gets no animation frames and slowed timers, which
// halves the redraws and doubles the key lag — measuring that is measuring
// the window manager. Bring it forward and refuse to measure a hidden page.
await new Promise((res, rej) => {
  const my = ++id;
  const on = e => { if (JSON.parse(e.data).id === my) { ws.removeEventListener('message', on); res(); } };
  ws.addEventListener('message', on);
  ws.send(JSON.stringify({ id: my, method: 'Page.bringToFront', params: {} }));
});
await new Promise(r => { setTimeout(r, 500); });
const vis = await run(`(async () => {
  const frames = await new Promise(r => { let n = 0; const t0 = performance.now();
    const f = () => { n++; if (performance.now() - t0 < 500) requestAnimationFrame(f); else r(n); }; requestAnimationFrame(f); });
  return { visibility: document.visibilityState, framesIn500ms: frames };
})()`);
console.log(`  page: ${vis.visibility}, ${vis.framesIn500ms} frames in 500 ms`);
if (vis.visibility !== 'visible' || vis.framesIn500ms < 20) {
  throw new Error('the app window is hidden or not painting — bring it on screen and run again');
}

// Key lag depends on whether a key lands during a redraw (13-25 ms on this
// score), so one run of a key scenario swings 2 ms -> 18 ms with no change in
// the code. Each key scenario is run REPEATS times and every metric is the
// median of those runs. The metronome numbers do not swing and run once.
const REPEATS = 3;
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const now = {};
for (const [name, expr] of Object.entries(scenarios)) {
  process.stdout.write(`  ${name} … `);
  const n = name.startsWith('keys') ? REPEATS : 1;
  const runs = [];
  for (let i = 0; i < n; i++) runs.push(await run(expr));
  now[name] = Object.fromEntries(Object.keys(runs[0]).map(k => [k, median(runs.map(r => r[k]))]));
  console.log('done');
}
dropped = null;
ws.close();

if (save || !existsSync(BASELINE)) {
  // A baseline that caught a stall would make every later run look better
  // than "normal" and hide the next real one.
  const stalled = Object.entries(now).filter(([, m]) => m.clicksLate > 0 || m.keysMissed > 0);
  if (stalled.length) {
    console.table(now);
    console.log(`latency: NOT saved — a stall hit ${stalled.map(([n]) => n).join(', ')}; run again`);
    process.exit(1);
  }
  writeFileSync(BASELINE, JSON.stringify({ taken: new Date().toISOString(), results: now }, null, 2) + '\n');
  console.table(now);
  console.log(`latency: baseline written to tests/latency-baseline.json`);
  process.exit(0);
}

const base = JSON.parse(readFileSync(BASELINE, 'utf8'));
const COUNTS = new Set(['keysMissed', 'clicksLate', 'alignKeys', 'clicks']);
const HIGHER_IS_BETTER = new Set(['leadMinMs', 'alignKeys', 'clicks']);
// The device, not the app — and keyLateMax, because about one run in seven a
// key's timer fires ~700 ms late with the page IDLE (CPU profile: no long
// task, no app code running). That is the test's setTimeout, which a real MIDI
// event does not go through, so it is reported and never failed on.
// keyLateP95 too: the trill's swings 12 -> 27 ms between identical runs, so
// only the median (keyLateP50) is held to the baseline.
const INFO = new Set(['outputLatencyMs', 'baseLatencyMs', 'keyLateMax', 'keyLateP95']);
// Key lag is BIMODAL between identical runs, even as a median of three: the
// 50 ms trill reads ~3 ms or ~13 ms depending on whether its keys line up with
// the ~13 ms redraws, and which one a run gets is luck. 15 ms clears that and
// still catches a real regression (another full redraw per key, or a stall).
const slack = k => (k.startsWith('keyLate') ? { abs: 15, rel: 1 } : { abs: 3, rel: 0.5 });
const rows = [];
let worse = 0;
for (const [name, m] of Object.entries(now)) {
  for (const [k, v] of Object.entries(m)) {
    const b = base.results[name]?.[k];
    let flag = '';
    if (b != null && !INFO.has(k)) {
      const d = HIGHER_IS_BETTER.has(k) ? b - v : v - b;
      const s = slack(k);
      const bad = COUNTS.has(k) ? (k === 'clicks' ? d > 1 : d > 0) : d > Math.max(s.abs, Math.abs(b) * s.rel);
      if (bad) { flag = 'WORSE'; worse++; }
    }
    rows.push({ scenario: name, metric: k, baseline: b ?? '-', now: v, flag });
  }
}
console.table(rows);
console.log(`latency: compared with the baseline of ${base.taken} — ${worse ? `${worse} metric(s) WORSE` : 'nothing worse'}`);
process.exit(worse ? 1 : 0);
