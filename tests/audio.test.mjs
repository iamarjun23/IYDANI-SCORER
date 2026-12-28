// npm run test:audio
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  onsetOffset, shapeNote, ringLength, damp, beforeSilence,
} from '../src/renderer/audio.js';
import { INSTRUMENT, HELD_FADE_T, REST_RELEASE_SECONDS } from '../src/renderer/config.js';

const HELD_FADE_AT = INSTRUMENT.fadeAt;

// ---------- onset detection ----------

const RATE = 48000;
const tone = (leadSeconds, seconds = 1) => {
  const data = new Float32Array(Math.round(RATE * (leadSeconds + seconds)));
  const lead = Math.round(RATE * leadSeconds);
  for (let i = lead; i < data.length; i++) data[i] = Math.sin(i / 20) * 0.7;
  return data;
};

// The guard keeps a couple of milliseconds in front of the attack.
assert.ok(Math.abs(onsetOffset(tone(0.031), RATE) - 0.029) < 0.001);
assert.equal(onsetOffset(new Float32Array(1000), RATE), 0, 'silence has no onset to find');
assert.equal(onsetOffset(Float32Array.from({ length: 1000 }, () => 0.5), RATE), 0,
  'a sample that starts on the attack is not trimmed');

// The floor is relative to the sample's own peak, so a quiet recording is
// trimmed the same as a loud one.
const quiet = tone(0.031);
for (let i = 0; i < quiet.length; i++) quiet[i] *= 0.05;
assert.ok(Math.abs(onsetOffset(quiet, RATE) - onsetOffset(tone(0.031), RATE)) < 0.001);

// ---------- the shipped recordings ----------

// The recordings, as `<dir>/n<midi>.wav`. Every note the `cents` table names
// must be on disk — the table is also the note list.
const dir = path.join(import.meta.dirname, '..', 'src', 'renderer', 'samples');
const wavs = [];
for (const midi of Object.keys(INSTRUMENT.cents)) {
  const file = `${INSTRUMENT.dir}/n${midi}.wav`;
  assert.ok(fs.existsSync(path.join(dir, file)), `${file} is present`);
  wavs.push(file);
}

const pcm = (file) => {
  const b = fs.readFileSync(path.join(dir, file));
  let pos = 12, rate = 0, dataAt = 0, dataLen = 0;
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4);
    const len = b.readUInt32LE(pos + 4);
    if (id === 'fmt ') rate = b.readUInt32LE(pos + 12);
    if (id === 'data') { dataAt = pos + 8; dataLen = len; }
    pos += 8 + len + (len % 2);
  }
  const n = Math.floor(dataLen / 2);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = b.readInt16LE(dataAt + i * 2) / 32768;
  return { x, rate };
};

for (const file of wavs) {
  const { x, rate } = pcm(file);
  let peak = 0;
  for (const v of x) if (Math.abs(v) > peak) peak = Math.abs(v);
  assert.ok(peak <= 1, `${file} is not clipped`);
  const offset = onsetOffset(x, rate);
  assert.ok(offset >= 0 && offset < 0.25, `${file} onset ${offset.toFixed(3)}s is plausible`);
}

// ---------- concert pitch ----------
//
// Every set is a few cents SHARP of A=440, in tune with itself and audible
// only against a real keyboard. Each instrument's `cents` table corrects it
// per recording on playbackRate. This measures the shipped files and checks
// the correction lands every one of them on concert pitch, so a replaced
// recording fails HERE — as "its row is now wrong" — instead of quietly
// playing off pitch.

// Fundamental by normalised autocorrelation, over a window past the attack.
// `expected` bounds the lag search (see below) but sets nothing inside it.
const fundamental = (x, rate, expected) => {
  let peak = 0;
  for (const v of x) if (Math.abs(v) > peak) peak = Math.abs(v);
  let i = 0;
  while (i < x.length && Math.abs(x[i]) < peak * 0.02) i++;
  const from = Math.min(i + Math.round(rate * 0.08), x.length - 1);
  const w = x.subarray(from, from + Math.min(Math.round(rate * 0.3), x.length - from));
  const corr = (lag) => {
    let num = 0, a = 0, b = 0;
    for (let k = 0; k + lag < w.length; k++) { num += w[k] * w[k + lag]; a += w[k] * w[k]; b += w[k + lag] * w[k + lag]; }
    return num / Math.sqrt(a * b || 1);
  };
  // Half an octave either side. Autocorrelation latches onto twice the true
  // period as readily as the period itself — a wider search reported n74 a
  // clean octave flat — and the sub-octave lags cannot be told apart by
  // correlation strength alone (preferring the shortest lag above a threshold
  // just made the whole set read 10-80 cents flat instead). Bounding the
  // search at half an octave puts them out of reach. It does mean this cannot
  // catch a file that is genuinely the wrong note; it is a tuning check.
  const lo = Math.floor(rate / (expected * 1.5));
  const hi = Math.ceil(rate / (expected / 1.5));
  let best = lo, bestV = -Infinity;
  for (let lag = lo; lag <= hi; lag++) {
    const v = corr(lag);
    if (v > bestV) { bestV = v; best = lag; }
  }
  // Parabolic refinement — a whole-sample lag is only ~4 cents accurate up at
  // B5, which is the same size as the error being measured.
  const a = corr(best - 1), c = corr(best + 1);
  const denom = a - 2 * bestV + c;
  return rate / (best + (denom ? (a - c) / (2 * denom) : 0));
};

const cents = [];
for (const [midi, row] of Object.entries(INSTRUMENT.cents)) {
  const file = `${INSTRUMENT.dir}/n${midi}.wav`;
  const { x, rate } = pcm(file);
  const target = 440 * Math.pow(2, (midi - 69) / 12);
  const heard = fundamental(x, rate, target) * Math.pow(2, -row / 1200);
  const off = 1200 * Math.log2(heard / target);
  assert.ok(Math.abs(off) < 1.5,
    `${file} plays ${off.toFixed(1)} cents off concert pitch`
    + ` — the recording changed and its cents entry (${row}) no longer describes it`);
  cents.push(off);
}

// A played note takes a held key's fade, and its release starts from
// the level that fade has reached. Pinning the struck level there steps the
// note back up to full as it is let go — a bump on the end of every long note.
{
  const record = () => {
    const calls = [];
    const log = name => (...args) => calls.push([name, ...args]);
    return {
      calls,
      setValueAtTime: log('set'), linearRampToValueAtTime: log('lin'),
      setTargetAtTime: log('target'), exponentialRampToValueAtTime: log('exp'),
    };
  };
  const long = record();
  const LONG = HELD_FADE_AT + 2;
  const done = shapeNote(long, 1, 10, LONG);
  const fade = long.calls.find(c => c[0] === 'target');
  assert.deepEqual(fade.slice(1), [0, 10 + HELD_FADE_AT, HELD_FADE_T], 'a long note fades like a held key');
  const relAt = 10 + LONG;
  const pin = long.calls.find(c => c[0] === 'set' && c[2] === relAt);
  assert.ok(Math.abs(pin[1] - Math.exp(-(relAt - 10 - HELD_FADE_AT) / HELD_FADE_T)) < 1e-9,
    'the release starts at the written end, from the level the fade reached');
  assert.equal(done, relAt + ringLength(LONG), 'and rings out over the short tail after it');
  const short = record();
  shapeNote(short, 1, 10, HELD_FADE_AT / 2);
  assert.ok(!short.calls.some(c => c[0] === 'target'), 'a short note is released before any fade is booked');
  assert.equal(short.calls.find(c => c[0] === 'set' && c[2] > 10)[1], 1, 'and from the level it was struck at');
  // Legato: a note is held at level right up to its written end — no gap of
  // silence before the next onset, which played a melody as "thap thap" — and
  // its tail into the next note is short, so a run does not blur.
  for (const d of [0.104, 0.208, 0.023, 4]) {
    const r = record();
    shapeNote(r, 1, 10, d);
    const pinAt = r.calls.filter(c => c[0] === 'set').at(-1)[2];
    assert.ok(Math.abs(pinAt - (10 + d)) < 1e-9, `a ${d}s note holds its whole written value`);
    assert.ok(ringLength(d) <= 0.4 && ringLength(d) <= d + 1e-9, `and its ${d}s tail stays short`);
  }
  assert.ok(ringLength(0.104) > 0.02, 'a danta still fades rather than clicks');
  // Before a rest there is nothing to crossfade into: the tail is a damper,
  // not the 0.4 s legato ring that sounded on into the silence.
  const dry = record();
  assert.equal(shapeNote(dry, 1, 10, 1, true), 11 + REST_RELEASE_SECONDS, 'a note before a rest is damped');
  const note = (tie = false) => ({ n: { type: 'note', tie } }), rest = { n: { type: 'rest' } };
  assert.equal(beforeSilence([note(), note()], 0), false, 'note then note keeps the legato tail');
  assert.equal(beforeSilence([note(), rest], 0), true, 'note then rest is damped');
  assert.equal(beforeSilence([note()], 0), true, 'the last note is damped');
  assert.equal(beforeSilence([note(), note(true), rest], 0), true, 'a tied note is judged after its tie');
  assert.equal(beforeSilence([note(), rest, note(true), note()], 0), false, 'held through a rest: judged after its tie');
  assert.equal(beforeSilence([note(), note(true), note()], 0), false, 'and keeps legato into a following note');
}

// A repeated pitch crossfades out of its previous ring over the new note's
// fade-in — not cut to silence, which was heard as a "tan" on every repeat.
// Other pitches and finished voices are left alone.
{
  const voice = (at, end) => {
    const calls = [];
    return { at, end, calls, node: { stop: t => calls.push(['stop', t]) },
      g: { gain: { cancelAndHoldAtTime: t => calls.push(['hold', t]), linearRampToValueAtTime: (v, t) => calls.push(['lin', v, t]) } } };
  };
  const last = new Map();
  const a = voice(0, 0.7), b = voice(0.1, 0.8), c = voice(0.2, 0.9), d = voice(5, 5.6);
  damp(last, 60, a); damp(last, 60, b); damp(last, 62, c); damp(last, 60, d);
  assert.deepEqual(a.calls[0], ['hold', 0.1], 'same pitch: the earlier voice is held at the new onset');
  assert.ok(a.calls[1][0] === 'lin' && a.calls[1][1] === 0 && a.calls[1][2] > 0.1 + 0.02,
    'and fades out over the new note fade-in, not cut');
  assert.ok(a.calls[2][0] === 'stop' && a.calls[2][1] > 0.1 && a.calls[2][1] < 0.7, 'and stopped soon after it, before its own end');
  assert.equal(c.calls.length, 0, 'a different pitch is not touched');
  assert.equal(b.calls.length, 0, 'a voice that has already rung out is not touched');
}

console.log(`audio tests passed — ${wavs.length} samples within`
  + ` ${Math.max(...cents.map(Math.abs)).toFixed(1)} cents of concert pitch`);
