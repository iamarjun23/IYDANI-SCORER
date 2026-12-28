// A composer playing a take against the metronome: held keys of ONE beat and
// of TWO AND A HALF beats, with the silences between them, at several tempos
// and with a human's timing (early/late presses, short/long releases).
//
// Unlike hold-value / onset-grid, this runs the whole loop the app runs: the
// metronome's click (onMetronomeTick), the danta clock (tickScoreClock) and
// the key path exactly as piano.js calls it — closeMetronomeSilence, addNote,
// beginMetronomeEntry, startHoldPromotion ... release, endMetronomeEntry.
// What must come out: every note on the beat it was played on, worth what it
// was held, rests filling the gaps, and the score never ahead of or behind
// the clicks.

const el = new Proxy(function () {}, {
  get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el),
  set: () => true,
  apply: () => el,
});
globalThis.document = new Proxy({}, { get: () => el, set: () => true });
let clock = 0;
globalThis.performance = { now: () => clock };
// Every timer is driven by hand below; a real one would see dt = 0 forever.
globalThis.setTimeout = () => 0;
globalThis.clearTimeout = () => {};

const assert = (await import('node:assert/strict')).default;
const { state } = await import('../src/renderer/state.js');
const { TIME_UNITS_PER_BEAT: U } = await import('../src/renderer/config.js');
const {
  addNote, startHoldPromotion, beginMetronomeEntry, endMetronomeEntry,
  closeMetronomeSilence, onMetronomeTick, stopMetronomeEntry, tickScoreClock,
} = await import('../src/renderer/score.js');
const { scoreRows, rowSVG } = await import('../src/renderer/notation.js');
const { buildPlaySeq } = await import('../src/renderer/playback.js');

let checks = 0;
const is = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };

const unitsOf = n => Math.round(n.dur * U);
const total = () => state.notes.reduce((u, n) => u + unitsOf(n), 0);
const notes = () => {
  const out = []; let u = 0;
  for (const n of state.notes) {
    if (n.type === 'note') out.push({ at: u, units: unitsOf(n), sym: n.sym, dot: !!n.dot });
    u += unitsOf(n);
  }
  return out;
};
const restsOk = () => state.notes.every(n => n.type !== 'rest' || unitsOf(n) >= 1);

// A simulated session. Events are run in time order: clicks every beat, the
// danta clock every danta, and the player's presses/releases wherever they
// fall. `phrase` is [[startBeat, holdBeats], ...] in beats from the take's
// first click; `jitter(k)` gives ms of human error for event k.
let quantize = 1;
function take(bpm, phrase, jitter = () => 0, svi = 0, countIn = 4) {
  stopMetronomeEntry();
  state.metroOn = true;
  state.fill = 'metro';
  state.holdWrites = 'time';
  state.sym = 'bindu';
  state.quantize = quantize;
  state.bpm = bpm;
  state.notes = [];
  state.hist = [];
  const beat = 60000 / bpm;
  const t0 = 10000;
  const ev = [];
  const lastBeat = Math.ceil(Math.max(...phrase.map(([s, h]) => s + h))) + 2;
  // The metronome is already counting when the player comes in.
  for (let b = -countIn; b <= lastBeat; b++) ev.push({ t: t0 + b * beat, kind: 'click', o: 0 });
  for (let d = 1; d <= lastBeat * U; d++) ev.push({ t: t0 + d * beat / U, kind: 'tick', o: 1 });
  phrase.forEach(([s, h], k) => {
    const on = t0 + s * beat + jitter(2 * k);
    const off = t0 + (s + h) * beat + jitter(2 * k + 1);
    ev.push({ t: on, kind: 'down', k, o: 2 }, { t: off, kind: 'up', k, o: 3 });
  });
  ev.sort((a, b) => a.t - b.t || a.o - b.o);
  const release = {};
  let lastT = t0;
  for (const e of ev) {
    clock = e.t;
    if (e.kind === 'click') onMetronomeTick(e.t);
    else if (e.kind === 'tick') { tickScoreClock(e.t - lastT); lastT = e.t; }
    else if (e.kind === 'down') {
      closeMetronomeSilence();
      const i = addNote(svi, { playSound: false });
      beginMetronomeEntry();
      release[e.k] = startHoldPromotion(i, state.sym);
    } else {
      release[e.k]();
      endMetronomeEntry();
    }
  }
  return { beat, endUnits: lastBeat * U };
}

const want = phrase => phrase.map(([s, h]) => ({ at: Math.round(s * U), units: Math.round(h * U) }));
const strip = ns => ns.map(({ at, units }) => ({ at, units }));

// ---------- the two holds asked about, alone ----------

for (const bpm of [60, 72, 90, 120, 160]) {
  take(bpm, [[0, 1]]);
  const [n] = notes();
  is([n.sym, n.dot, n.units], ['bindu', false, 8], `${bpm}bpm: one beat held is one bindu`);

  take(bpm, [[0, 2.5]]);
  const [m] = notes();
  is(m.units, 20, `${bpm}bpm: 2.5 beats held is 20 dantas`);
  is(m.sym, 'guru', `${bpm}bpm: 2.5 beats is headed by a guru (guru + vasu)`);
  is(m.dot, false, `${bpm}bpm: 2.5 beats is not a guru chukki (that is 3)`);
}

// ---------- a phrase: 1, rest, 2.5, rest, 1, 2.5 back to back ----------
//
// beats: |1  |r  |2.5        |r½|1  |2.5       |
const PHRASE = [[0, 1], [2, 2.5], [5, 1], [6, 2.5]];

for (const bpm of [60, 72, 90, 120, 160]) {
  const { endUnits } = take(bpm, PHRASE);
  is(strip(notes()), want(PHRASE), `${bpm}bpm: exact phrase lands on its beats`);
  assert.ok(restsOk(), 'no zero-length rest'); checks++;
  // The trailing silence is written on the clicks after the last key up.
  assert.ok(total() <= endUnits && total() >= endUnits - U,
    `${bpm}bpm: score ends within a beat of the clock (${total()} vs ${endUnits})`); checks++;
}

// ---------- the same phrase played by a human ----------
//
// Presses up to ±30 ms off the click, releases up to ±30 ms. At 120bpm a danta
// is 62.5 ms, so ±30 ms must round to the intended danta every time.
const rnd = (seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647)(42);
for (const bpm of [60, 72, 90, 120]) {
  for (let trial = 0; trial < 25; trial++) {
    const j = Array.from({ length: PHRASE.length * 2 }, () => (rnd() * 2 - 1) * 30);
    take(bpm, PHRASE, k => j[k]);
    is(strip(notes()), want(PHRASE),
      `${bpm}bpm trial ${trial}: ±30ms human timing still writes the phrase (jitter ${j.map(Math.round)})`);
  }
}

// ---------- a lazy release: let go just before the next click ----------
// A player holding "one beat" commonly lifts a little early. 1/3 of a danta
// early must still be the full beat; half a danta early is a judgement call
// (rounds), so only the clear case is pinned.
for (const bpm of [72, 120]) {
  const danta = 60000 / bpm / U;
  take(bpm, [[0, 1], [2, 2.5]], k => (k % 2 ? -danta / 3 : 0));
  is(strip(notes()), want([[0, 1], [2, 2.5]]), `${bpm}bpm: early release by a third of a danta`);
}

// ---------- legato: 2.5 then the next key before the first is up ----------
{
  take(90, [[0, 2.5], [2.5, 1]], k => (k === 1 ? 80 : 0)); // first key lifted 80ms late
  is(strip(notes()), want([[0, 2.5], [2.5, 1]]), 'legato overlap: held note ends at the next onset');
}

// ---------- starting off the beat: the 2.5 starts on the half beat ----------
{
  take(72, [[0, 1], [1.5, 2.5]]);
  is(strip(notes()), want([[0, 1], [1.5, 2.5]]), 'a 2.5 started on the "and" keeps its place');
  const restUnits = state.notes.filter(n => n.type === 'rest').slice(0, 1).map(unitsOf);
  is(restUnits, [4], 'the half-beat gap before it is one vasu rest');
}

// ---------- what the 2.5 LOOKS like and SOUNDS like ----------
//
// In the phrase, each 2½ starts on beat 3 of a four-beat division and runs over
// the division line, so each is drawn as two glyphs with a join, and plays as
// ONE note of exactly 20 dantas from where it was played.
{
  take(72, PHRASE);
  const rows = scoreRows(state.notes, state.bars);
  const arcs = rows.reduce((n, r) => n + rowSVG(r, null, null, true).split(' Q ').length - 1, 0);
  is(arcs, 2, 'each 2.5 carried over a division line draws one join (two in the phrase)');

  const seq = buildPlaySeq();
  const longs = state.notes.map((n, i) => [n, i]).filter(([n]) => n.type === 'note' && unitsOf(n) === 20);
  is(longs.length, 2, 'the phrase has two 2.5-beat notes');
  for (const [, i] of longs) {
    const parts = seq.filter(it => it.i === i);
    const sounded = parts.reduce((u, it) => u + unitsOf(it.n), 0);
    is(sounded, 20, `note ${i} sounds for 20 dantas in playback`);
    is(parts[0].at, notes().find(n => n.units === 20 && n.at === parts[0].at)?.at,
      `note ${i} sounds from where it was written`);
    for (let k = 1; k < parts.length; k++) {
      is(parts[k].at, parts[k - 1].at + unitsOf(parts[k - 1].n), `note ${i}'s parts are contiguous`);
    }
  }
}

// ---------- no count-in: the first key comes before ANY click ----------
//
// The metronome has just been switched on and the player comes in ahead of
// its first click. The take is timed from the key until that click arrives,
// then lined up with it, so a later note played a little late still lands on
// its beat.
for (const early of [5, 20, 40, 80, 150]) {
  take(72, PHRASE, k => (k === 0 ? -early : k === 6 ? 28 : 0), 0, 0);
  is(strip(notes()).slice(1), want(PHRASE).slice(1),
    `no count-in, first key ${early}ms early: the rest of the take is on the clicks`);
  is(notes()[0].at, 0, `no count-in, first key ${early}ms early: the first note is on the downbeat`);
}

// ---------- record quantize (Logic's input quantize) ----------
//
// Off (a danta), a fast player loses notes to rounding: past half a danta of
// error the note moves. A coarser grid takes that error away, as long as the
// music is on that grid. As in Logic it moves the START only: the note keeps
// the length it was held, so each note here is played early or late as a
// whole (press and release off by the same ms).
{
  const r = (seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647)(7);
  const trials = (bpm, ms, phrase) => {
    let bad = 0;
    for (let i = 0; i < 60; i++) {
      const j = Array.from({ length: phrase.length }, () => (r() * 2 - 1) * ms);
      take(bpm, phrase, k => j[k >> 1]);
      if (JSON.stringify(strip(notes())) !== JSON.stringify(want(phrase))) bad++;
    }
    return bad;
  };

  quantize = 1;
  assert.ok(trials(120, 45, PHRASE) > 20, 'off: ±45ms at 120bpm does mangle the phrase'); checks++;
  quantize = 4;   // vasu: the phrase is all on half beats
  is(trials(120, 45, PHRASE), 0, 'vasu quantize: ±45ms at 120bpm writes the phrase exactly');
  is(trials(160, 80, PHRASE), 0, 'vasu quantize: ±80ms at 160bpm writes the phrase exactly');
  quantize = 2;   // praya
  is(trials(160, 40, PHRASE), 0, 'praya quantize: ±40ms at 160bpm writes the phrase exactly');
  quantize = 8;   // bindu: whole beats only
  const BEATS = [[0, 1], [2, 2], [5, 1], [6, 3]];
  is(trials(160, 150, BEATS), 0, 'bindu quantize: ±150ms at 160bpm writes whole beats exactly');
  // Lengths are not quantized: a 2.5 held late stays 2.5, only its start moves.
  take(72, [[0, 1], [2, 2.5]], k => (k >> 1) * 120);
  is(strip(notes()), want([[0, 1], [2, 2.5]]), 'bindu quantize: a late 2.5 starts on the beat and stays 2.5');
  // A stab shorter than the grid stays a stab (Logic's Q-Length is 0).
  take(120, [[0, 0.05]]);
  is(notes()[0].units, 1, 'bindu quantize: a stab stays a danta');
  // A note held a little short keeps its length; the next one is still on the beat.
  take(120, [[0, 0.75], [1, 1]], k => (k >> 1) * 40);
  is(strip(notes()), want([[0, 0.75], [1, 1]]), 'bindu quantize: a short note keeps its length');
  quantize = 16;  // guru: two-beat grid
  is(trials(120, 200, [[0, 2], [2, 2], [4, 4]]), 0, 'guru quantize: ±200ms at 120bpm writes two-beat notes exactly');

  quantize = 32;  // Maguru: four-beat grid
  is(trials(100, 250, [[0, 4], [4, 4]]), 0, 'Maguru quantize: ±250ms at 100bpm writes four-beat notes exactly');

  // A run faster than the grid, overlapping keys: the next key ends a note, so
  // the score must not run ahead of the clock. Each note used to be held to a
  // whole quantum, and a quick run wrote beats past where the player was.
  quantize = 8;
  const RUN = Array.from({ length: 12 }, (_, k) => [k * 0.4, 0.6]);
  take(96, RUN);
  const last = notes().at(-1);
  is(last.at <= Math.round(11 * 0.4 * U) + 8, true, 'bindu quantize: a fast run stays with the clock');
  quantize = 1;
}

// ---------- region quantize: re-snap a take afterwards, and undo it ----------
//
// Played off at danta resolution with ±45 ms at 120 bpm the phrase comes out
// mangled; picking vasu AFTERWARDS must write it exactly (the same answer as
// recording at vasu), and picking off again must give back the take as played.
{
  const { requantizeTakes } = await import('../src/renderer/score.js');
  const r = (seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647)(7);
  let fixedOne = 0;
  for (let i = 0; i < 40; i++) {
    const j = Array.from({ length: PHRASE.length }, () => (r() * 2 - 1) * 45);
    quantize = 1;
    take(120, PHRASE, k => j[k >> 1]);
    const played = JSON.stringify(state.notes.map(({ take: _t, ...n }) => n));
    if (JSON.stringify(strip(notes())) !== JSON.stringify(want(PHRASE))) fixedOne++;
    state.quantize = 4;
    requantizeTakes();
    is(strip(notes()), want(PHRASE), `requantize to vasu, trial ${i}: phrase exact`);
    assert.ok(restsOk(), 'no zero-length rest after requantize'); checks++;
    state.quantize = 1;
    requantizeTakes();
    is(JSON.stringify(state.notes.map(({ take: _t, ...n }) => n)), played,
      `requantize back to off, trial ${i}: the take as played`);
  }
  assert.ok(fixedOne > 10, 'the raw takes really were off the grid'); checks++;

  // An edit AHEAD of the take shifts it; requantizing carries the shift along.
  quantize = 1;
  take(120, PHRASE, k => ((k >> 1) % 2 ? 20 : -20));
  state.notes.unshift({ type: 'rest', sym: 'rest_symbol_1', dur: 1 });
  state.quantize = 4;
  requantizeTakes();
  is(strip(notes()), want(PHRASE).map(n => ({ ...n, at: n.at + U })), 'requantize after an edit ahead of the take');
  is(requantizeTakes(), false, 'requantizing at the same grid changes nothing');
  quantize = 1;
}

// ---------- Q-Strength and Q-Range, as Logic defines them ----------
//
// Logic: Strength is "how far a note is shifted toward the nearest grid
// position" (100% full, 0% none). Range 0 quantizes every note; positive only
// notes farther than Range from the grid; negative only notes within it.
// Played at 60 bpm (a danta is 125 ms) with quantize off, then re-snapped at
// guru (every note here is on a two-beat line). Lengths stay as played.
{
  const { requantizeTakes } = await import('../src/renderer/score.js');
  const D = 125;  // ms per danta at 60 bpm
  // Note 1 on time (a take lines up with its first key), note 2 is 4 dantas
  // late, note 3 is ¼ danta late: one sloppy, one tight.
  const P = [[0, 1], [2, 1], [4, 1]];
  const off = [0, 4 * D, D / 4];
  const run = (strength, range) => {
    quantize = 1;
    take(60, P, k => off[k >> 1]);
    state.qStrength = strength; state.qRange = range; state.quantize = 16;
    requantizeTakes();
    const r = strip(notes());
    state.qStrength = 100; state.qRange = 0;
    return r;
  };
  is(run(100, 0), [{ at: 0, units: 8 }, { at: 16, units: 8 }, { at: 32, units: 8 }], 'strength 100%: both onto the beat');
  is(run(50, 0), [{ at: 0, units: 8 }, { at: 18, units: 8 }, { at: 32, units: 8 }], 'strength 50%: 4 dantas late becomes 2');
  is(run(25, 0), [{ at: 0, units: 8 }, { at: 19, units: 8 }, { at: 32, units: 8 }], 'strength 25%: 4 dantas late becomes 3');
  // Range +1: only notes more than a danta off move — the tight one keeps its feel
  // (it rounds to the beat anyway at danta resolution; the sloppy one moves).
  is(run(100, 1), [{ at: 0, units: 8 }, { at: 16, units: 8 }, { at: 32, units: 8 }], 'range >1 danta: the sloppy note moves');
  // Range -1: only notes within a danta move — the sloppy one is left alone.
  is(run(100, -1), [{ at: 0, units: 8 }, { at: 20, units: 8 }, { at: 32, units: 8 }], 'range ≤1 danta: the sloppy note stays');
  // Apple's example: Range 20 ticks + Strength 50% — only the far-off notes,
  // and only half-way. Here: range >1 danta, strength 50%.
  is(run(50, 1), [{ at: 0, units: 8 }, { at: 18, units: 8 }, { at: 32, units: 8 }], 'range >1 + strength 50%: the sloppy note halfway');
  // Off: Strength and Range change nothing.
  quantize = 1;
  take(60, P, k => off[k >> 1]);
  const raw = strip(notes());
  state.qStrength = 50; state.qRange = 1; state.quantize = 1;
  requantizeTakes();
  is(strip(notes()), raw, 'quantize off: strength and range move nothing');
  state.qStrength = 100; state.qRange = 0;
}

// ---------- quantize ONE division, once, at its own grid ----------
//
// Two divisions played 70 ms late at 120 bpm with quantize off. Snapping the
// first at bindu must put its notes on the beat with their played lengths and
// leave the second exactly as it was; the second then snapped at vasu keeps
// the first as the bindu pass left it. One undo each.
{
  const { quantizeRange } = await import('../src/renderer/score.js');
  const { boxUnits } = await import('../src/renderer/timesig.js');
  const { undo } = await import('../src/renderer/history.js');
  const B = boxUnits() / U;   // beats in a division
  quantize = 1;
  const P = [[0, 1], [2, 1], [B, 0.5], [B + 1.5, 1]];
  const late = () => 70;  // whole note late: press and release alike
  take(120, P, late);
  const played = strip(notes());
  assert.ok(played.every((n, k) => n.at !== Math.round(P[k][0] * U)), 'the raw take really is late'); checks++;
  const box = boxUnits();
  is(quantizeRange(0, box, 8), true, 'quantizing division 1 changes it');
  const one = strip(notes());
  is(one.slice(0, 2), want(P).slice(0, 2), 'division 1 at bindu: on the beat, lengths as played');
  is(one.slice(2), played.slice(2), 'division 2 untouched by quantizing division 1');
  assert.ok(restsOk(), 'no zero-length rest after a division quantize'); checks++;
  is(quantizeRange(box, 2 * box, 4), true, 'quantizing division 2 changes it');
  is(strip(notes()), want(P), 'division 2 at vasu: on its half beats');
  is(strip(notes()).slice(0, 2), one.slice(0, 2), 'division 1 keeps its bindu pass');
  is(quantizeRange(box, 2 * box, 4), false, 'the same grid again changes nothing');
  undo();
  is(strip(notes()), one, 'one undo takes back division 2 only');
  is(quantizeRange(0, box, 1), true, 'division 1 back to off');
  is(strip(notes()).slice(0, 2), played.slice(0, 2), 'off puts division 1 back as played');
  quantize = 1;
}

// ---------- input delay: every key 40 ms late, taken back off ----------
{
  quantize = 1;
  take(120, PHRASE, () => 40);
  assert.notDeepEqual(strip(notes()), want(PHRASE), 'without the delay set, 40 ms late is a danta late'); checks++;
  state.inputLatency = 40;
  take(120, PHRASE, () => 40);
  is(strip(notes()), want(PHRASE), 'input delay 40 ms: the phrase lands exactly on the clicks');
  state.inputLatency = 0;
}

// ---------- count-in: nothing written during the count, the take opens on the downbeat ----------
{
  const { startTakeAt } = await import('../src/renderer/score.js');
  const { boxUnits } = await import('../src/renderer/timesig.js');
  const play = (at, beats) => {
    clock = at;
    closeMetronomeSilence();
    const i = addNote(0, { playSound: false });
    if (i == null) return null;
    beginMetronomeEntry();
    const up = startHoldPromotion(i, state.sym);
    clock = at + beats * 500;
    up();
    endMetronomeEntry();
    return i;
  };
  const begin = written => {
    stopMetronomeEntry();
    Object.assign(state, { metroOn: true, fill: 'metro', holdWrites: 'time', sym: 'bindu', quantize: 1, bpm: 120 });
    state.notes = written; state.hist = [];
    state.countingIn = true;
  };

  begin([]);
  is(play(1000, 0.5), null, 'a key during the count is heard, not written');
  is(state.notes.length, 0, 'the count writes nothing');
  startTakeAt(3000);
  is(state.countingIn, false, 'the downbeat after the count opens recording');
  play(3500, 1);                       // played on beat 2 of the take
  is(strip(notes()), [{ at: 8, units: 8 }], 'a first key on beat 2 is written after a one-beat rest');

  // Music already written: the take starts on the NEXT division, not mid-way.
  begin([{ type: 'rest', sym: 'rest_symbol_1', dur: 3 }]);
  startTakeAt(3000);
  play(3000, 1);
  is(strip(notes()), [{ at: boxUnits(), units: 8 }], 'the take opens at the next division of the score');
}

// ---------- a repeated pitch re-pressed before its note-off ----------
//
// A DAW or a MIDI file driving the app overlaps repeated notes: on, on, off,
// off. The first off belongs to the FIRST note; ending the second note on it
// wrote a danta and a rest where two full notes were played.
{
  const { noteOn, noteOff } = await import('../src/renderer/midi-input.js');
  // The keyboard is the instrument, so no sample voice (and no AudioContext).
  globalThis.WebMidi = { enabled: true, outputs: [{ id: 'piano', name: 'Piano' }] };
  globalThis.requestAnimationFrame = () => 0;
  state.midiSink = 'device';
  stopMetronomeEntry();
  Object.assign(state, { metroOn: true, fill: 'metro', holdWrites: 'time', sym: 'bindu', quantize: 1, bpm: 120 });
  state.notes = []; state.hist = [];
  const beat = 500;
  const at = t => { clock = t; return t; };
  onMetronomeTick(at(10000));
  noteOn(64, 90, at(10000));
  tickScoreClock(beat);
  noteOn(64, 90, at(10000 + beat));         // re-press, first key never let go
  noteOff(64, at(10000 + beat + 40));       // the FIRST note's off, late
  tickScoreClock(beat);
  noteOff(64, at(10000 + 2 * beat));        // the second note's own off
  is(strip(notes()), [{ at: 0, units: 8 }, { at: 8, units: 8 }],
    'two overlapped repeats are two bindus, not a bindu and a danta');
  stopMetronomeEntry();
}

// ---------- one undo step per played phrase ----------
//
// A phrase played live is ONE undo, as Logic undoes a recording pass — rests
// the metronome wrote inside it included. It used to snapshot every key (and
// twice when rests went in first), so a 60-key take filled the 120-deep stack
// by itself and could not be undone to before it. The settle timer is a no-op
// here, so state.entering is set by hand where the real one would clear it.
{
  const { undo } = await import('../src/renderer/history.js');
  const PH = [[0, 1], [2, 2.5], [5, 0.5], [6, 1]];   // rests between, so the first-key snapshot path runs
  state.entering = false;
  take(96, PH);
  is(state.hist.length, 1, 'a whole phrase with rests in it is ONE snapshot');
  undo();
  is(state.notes, [], 'one undo takes the whole phrase back');

  // A pause long enough for live entry to settle starts a new step: two
  // phrases are two undos, and the first one survives undoing the second.
  state.entering = false;
  take(96, PH);
  const first = JSON.stringify(state.notes);
  state.entering = false;                            // the settle after phrase one
  closeMetronomeSilence();
  const i = addNote(0, { playSound: false });
  startHoldPromotion(i, state.sym)();
  is(state.hist.length, 2, 'a phrase after the settle is its own snapshot');
  undo();
  is(JSON.stringify(state.notes), first, 'undoing phrase two leaves phrase one');

  // Not live: an edit made with no entry session still snapshots every time.
  state.entering = false;
  state.metroOn = false;
  state.notes = []; state.hist = [];
  addNote(0, { playSound: false });
  addNote(1, { playSound: false });
  is(state.hist.length, 2, 'notes added outside live entry are one undo each');
  stopMetronomeEntry();
}

stopMetronomeEntry();
console.log(`composer-take: ${checks} checks passed`);
