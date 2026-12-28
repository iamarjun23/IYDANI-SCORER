// Web Audio engine. The ONLY sound source is the recorded piano in
// renderer/samples/ — there is no synthesised fallback. A note asked for before
// the samples have finished decoding is held and played the moment they are
// ready, so the very first key press of a session sounds like every one after
// it. Any pitch is played by taking the NEAREST recording and shifting it with
// playbackRate (never more than a semitone).

import { state } from './state.js';
import {
  INSTRUMENT, sampleUrl, SAMPLE_GAIN, RELEASE_SHARE, RELEASE_MAX_SECONDS, REST_RELEASE_SECONDS, RING_MIN_SECONDS,
  AUDIO_LATENCY_HINT, AUDIO_LATENCY_HINT_OTHER, semiOf, pitchesOf, SAMPLE_SUSTAIN_MAX, HELD_FADE_T,
} from './config.js';

let ctx = null;

function audio() {
  if (!ctx) {
    // One or two cores cannot keep the smallest buffer filled while the page
    // draws, and that is heard as crackling: they get the ordinary one.
    const win = window.hamsleka?.platform === 'win32' && !(navigator.hardwareConcurrency <= 2);
    ctx = new (window.AudioContext || window.webkitAudioContext)({
      latencyHint: win ? AUDIO_LATENCY_HINT : AUDIO_LATENCY_HINT_OTHER,
    });
  }
  // Autoplay policy parks a context created before any gesture; every entry
  // point runs through here so the first real note wakes it.
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// ---------- sample library ----------

const buffers = new Map();      // MIDI note -> AudioBuffer
const onsets = new Map();       // MIDI note -> seconds of silence to skip
let ready = null;                // resolves once the samples have been fetched and decoded

// Start loading the recordings (once). Called at start-up so the notes are
// decoded by the time anyone plays one.
export function loadSamples() {
  return ready || (ready = loadInstrument());
}

async function loadInstrument() {
  // The `dng:` scheme only exists inside the app. Under a node test this module
  // is imported for its pure helpers, so don't fill the log with failures.
  if (typeof window === 'undefined') return;
  const notes = Object.keys(INSTRUMENT.cents).map(Number);
  const decoded = await Promise.all(notes.map(async midi => {
    try {
      const res = await fetch(sampleUrl(INSTRUMENT, midi));
      if (!res.ok) throw new Error(`${res.status}`);
      return [midi, await audio().decodeAudioData(await res.arrayBuffer())];
    } catch (err) {
      console.error(`[audio] ${INSTRUMENT.dir}/n${midi} failed to load:`, err.message);
      return null;
    }
  }));
  for (const entry of decoded) {
    // One sample per task, so a big set never freezes the window as it opens.
    await nextTask();
    if (!entry) continue;
    const [midi, buf] = entry;
    buffers.set(midi, buf);
    onsets.set(midi, onsetOffset(buf.getChannelData(0), buf.sampleRate));
  }
  const lead = [...onsets.values()];
  const meanLead = lead.length ? lead.reduce((a, b) => a + b, 0) / lead.length : 0;
  console.info(`[audio] ${INSTRUMENT.name}: ${buffers.size}/${notes.length} note samples decoded`
    + ` — skipping ${(meanLead * 1000).toFixed(0)}ms of lead-in silence`);
}

// Let the window draw and take input, then carry on. NOT setTimeout: Chromium
// throttles timers in a hidden or covered window to one a second, which made
// the sample load take 22 s for anyone who switched away while the app opened.
// A posted message is not throttled. The port is closed after its one message,
// or an open port keeps a Node test process alive forever.
export function nextTask() {
  return new Promise(r => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => { ch.port1.close(); r(); };
    ch.port2.postMessage(0);
  });
}

// The rate factor that puts recording `src` on A=440 — see `cents` in config.js.
function tuning(src) {
  return Math.pow(2, -(INSTRUMENT.cents[src] || 0) / 1200);
}


// Where the note actually starts, in seconds. The threshold is relative to the
// buffer's own peak so it survives a quieter replacement sample, and the result
// backs off by GUARD so a voice starts on near-silence rather than part-way up
// the attack, which would click.
const ONSET_FLOOR = 0.005;      // -46dB of the sample's own peak
const ONSET_GUARD = 0.002;      // seconds kept in front of the attack

export function onsetOffset(data, sampleRate) {
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const v = Math.abs(data[i]);
    if (v > peak) peak = v;
  }
  if (!peak) return 0;
  const floor = peak * ONSET_FLOOR;
  let i = 0;
  while (i < data.length && Math.abs(data[i]) < floor) i++;
  return Math.max(0, i / sampleRate - ONSET_GUARD);
}

// Decoding needs a context, so make one up front instead of waiting for the
// first note — that wait is exactly what used to leave the first note sampleless.
try { audio(); } catch (err) {
  console.error('[audio] could not create AudioContext:', err.message);
}

// Trim + limiter, in that order, between every voice and the output. It is a
// safety net, not an effect: the trim gives the sum of several ringing tails
// somewhere to go, and the limiter only acts on what still peaks over. Live
// playback and the MP3 render build the SAME bus, so the file cannot sound
// different from the editor.
// The bus's lowpass: the instrument's toneHz, or wide open at 0.
function toneFor(instrument, context) {
  return instrument.toneHz > 0 ? instrument.toneHz : context.sampleRate / 2;
}

export function createMasterBus(context, instrument = INSTRUMENT) {
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -4;
  limiter.knee.value = 12;
  limiter.ratio.value = 4;
  limiter.attack.value = 0.008;
  // A release long enough to span the gap between onsets never recovers, and
  // the whole render breathes; this one rides peaks without pumping.
  limiter.release.value = 0.08;
  const trim = context.createGain();
  trim.gain.value = 0.7;
  // See `toneHz` in config.js.
  const tone = context.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = toneFor(instrument, context);
  trim.connect(tone).connect(limiter).connect(context.destination);
  trim.tone = tone;
  return trim;
}

let bus = null;
function masterBus(context) {
  if (!bus) bus = createMasterBus(context);
  return bus;
}

// A voice fades in over this long. The onset trim starts playback just before
// the attack, which is near-silence but not silence — without a ramp that step
// is a click on every single note. An instrument's `attack` says how much
// longer than that; CLICK_ATTACK is the shortest fade that does not click.
const CLICK_ATTACK = 0.003;
const attackLen = () => Math.max(CLICK_ATTACK, INSTRUMENT.attack);

// What a release ramps down to. Exponential ramps cannot reach zero, so this is
// the conventional near-silence they aim at.
const RELEASE_FLOOR = 0.0001;

// The whole envelope of one played note of written length `d`: attack, the
// recording's own decay (a fade from the instrument's `fadeAt` once it stops
// falling by itself), the release. Returns when it has rung out. ONE function
// for the Play button and the MP3 render, so a note cannot age differently in
// the file. `dry`: silence follows, so there is nothing to crossfade into.
export function shapeNote(param, level, t, d, dry = false) {
  // Never more than half the note, or a short note is still fading in when it
  // ends. Never under CLICK_ATTACK either.
  const atk = Math.max(CLICK_ATTACK, Math.min(attackLen(), d / 2));
  attackOnly(param, level, t, atk);
  // Held for the whole written value, released AFTER it over a short tail that
  // crossfades into the next note's attack — see RELEASE_SHARE.
  const ring = Math.max(dry ? REST_RELEASE_SECONDS : ringLength(d), CLICK_ATTACK);
  const hold = t + Math.max(d, atk);
  const from = t + Math.max(INSTRUMENT.fadeAt, atk);
  let end = level;
  // Only if the note lasts that long: a decay booked past `hold` would land in
  // the middle of the release ramp.
  if (from < hold) {
    param.setTargetAtTime(0, from, HELD_FADE_T);
    // Never below the value the release ramps TO: an exponential ramp whose
    // start is below its target ramps UPWARDS and would swell the note.
    end = Math.max(level * Math.exp(-(hold - from) / HELD_FADE_T), RELEASE_FLOOR);
  }
  // Pin the level the decay has ACTUALLY reached, never the struck level —
  // that would step the note back up to full at the moment it is let go.
  param.setValueAtTime(end, hold);
  const done = hold + ring;
  // LINEAR, not exponential: an exponential release is steepest at its start,
  // so the old note had dropped ~9 dB before the next one had faded in, and
  // every note change dipped. A straight line stays near full while the next
  // note rises, and the two crossfade at a steady level.
  param.linearRampToValueAtTime(0, done);
  return done;
}

// Attack and nothing else, for a voice whose recording supplies its own decay.
export function attackOnly(param, level, t, atk = attackLen()) {
  param.setValueAtTime(0, t);
  param.linearRampToValueAtTime(level, t + atk);
}

// Which recording to play for a wanted pitch: the nearest one. On a tie prefer
// the HIGHER sample, because shifting a sample down sounds better than
// stretching one up.
function nearestSample(midi) {
  let best = null, bestDist = Infinity;
  for (const m of buffers.keys()) {
    const d = Math.abs(m - midi);
    if (d < bestDist || (d === bestDist && m > best)) { bestDist = d; best = m; }
  }
  return best;
}

// Frequency -> (fractional) MIDI note, for picking the nearest sample. NOT the
// same question as midiNoteOf(), which maps a WRITTEN note to a MIDI number.
const midiFromFreq = f => 69 + 12 * Math.log2(f / 440);

// Start one sampled voice at frequency `f`. Returns null only while the samples
// are still decoding (or if every one of them failed) — the caller then waits
// for `whenReady()` instead of substituting another sound.
// `when` is an AudioContext time. Playback schedules notes AHEAD on that clock
// rather than starting them the moment a timer fires: the timer shares a thread
// with the score redraw, and a note started from it lands 7-15ms late depending
// on how busy the frame was. Ahead-scheduled, the onset is sample-accurate no
// matter what the main thread is doing.
// `sustain` true is a played note, whose envelope strike() writes once it knows
// the note's length. A HELD KEY says false: what it wants is the fade the
// instrument itself has, and that is the recording, played once.
function sampleVoice(f, when = null, level = SAMPLE_GAIN, sustain = true) {
  const a = audio();
  if (!buffers.size) return null;
  const midi = midiFromFreq(f);
  const src = nearestSample(midi);
  if (src == null) return null;

  const node = a.createBufferSource();
  node.buffer = buffers.get(src);
  // tuning() pulls the recording onto concert pitch — the set is a few cents
  // sharp of A=440, which beats against a live instrument. It is a factor on
  // the rate, so it never changes WHICH sample is chosen.
  node.playbackRate.value = Math.pow(2, (midi - src) / 12) * tuning(src);
  if (!sampleVoice.logged) {
    sampleVoice.logged = true;
    console.info(`[audio] sampled playback active — first note MIDI ${midi.toFixed(1)}`
      + ` from n${src} at rate ${node.playbackRate.value.toFixed(3)}`);
  }

  const g = a.createGain();
  const t = Math.max(when == null ? a.currentTime : when, a.currentTime);
  // A sustained voice gets its whole envelope from strike(), which knows how
  // long the note is. A held key's recording dies on its own, then stops
  // falling and sits on a residue — see `fadeAt` in config.js.
  if (!sustain) {
    attackOnly(g.gain, level, t);
    g.gain.setTargetAtTime(0, t + INSTRUMENT.fadeAt, HELD_FADE_T);
  }
  node.connect(g).connect(masterBus(a));
  // Start AT the attack, not at sample zero — see the note at the top.
  const onset = onsets.get(src) || 0;
  node.start(t, onset);
  // `level` rides on the voice so strike() holds it at the level it was
  // actually started at, rather than snapping every voice back to SAMPLE_GAIN.
  return { node, g, at: t, level, sampled: true, stopped: false };
}

function whenReady() {
  audio();
  return loadSamples();
}

// Pitch is intervallic from state.saMidi (the tonic key set by the Sa picker).
// A svara with semi=0, oct=0 plays at exactly the Sa key's pitch.
// The audio clock. Playback schedules against this rather than performance.now()
// — it is the only clock the sound actually obeys.
export function audioNow() {
  return audio().currentTime;
}

// ---------- the clock you HEAR ----------
//
// currentTime is where the graph is being RENDERED. It runs AHEAD of the
// speaker by the device's output latency — 10 ms on a good WASAPI path, 40 ms
// and more on Bluetooth or a shared-mode driver — so a sound scheduled at
// currentTime + d is not heard d from now, it is heard d + latency from now.
//
// Everything inside the app can ignore that, because every voice is late by
// the same amount and a click and a note scheduled together still land
// together. It stops being ignorable the moment a SECOND instrument is in the
// room: the keyboard's own metronome comes out of its own speaker with none of
// our latency on it, so an app click scheduled by currentTime arrives audibly
// behind it. That is a flam, and no amount of correct clock arithmetic
// upstream removes it.
//
// getOutputTimestamp() is the one API that answers the right question. It
// pairs the audio-clock position being HEARD RIGHT NOW with the performance
// clock, so the conversion below carries the latency instead of ignoring it.

// How far currentTime runs ahead of the speaker, in seconds.
export function outputLatency() {
  const a = audio();
  const ts = a.getOutputTimestamp?.();
  if (ts && ts.contextTime > 0) return Math.max(0, a.currentTime - ts.contextTime);
  // Not every build reports a timestamp. base + output is the same quantity
  // assembled from its two declared parts.
  return (a.baseLatency || 0) + (a.outputLatency || 0);
}

// A performance.now() moment -> the AudioContext time to SCHEDULE at so the
// sound is HEARD at that moment. The answer is normally BEHIND audioNow(),
// which is not a bug: it is the caller being told that a sound wanted this
// soon has already missed its slot, and that anything meant to land with an
// external instrument has to be scheduled at least outputLatency() ahead.
export function audioTimeForPerf(ms) {
  const a = audio();
  const ts = a.getOutputTimestamp?.();
  if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
    return ts.contextTime + (ms - ts.performanceTime) / 1000;
  }
  return a.currentTime - outputLatency() + (ms - performance.now()) / 1000;
}

// The same correlation read the other way: the performance.now() moment at
// which a sound scheduled at AudioContext time `at` is actually HEARD.
//
// This is what anything sent OUT to the instrument must be stamped by. A note
// or a clock pulse handed to the device plays essentially the moment it
// arrives, with none of our output latency on it, so a message stamped from
// currentTime lands EARLY against the app's own sound by exactly the amount a
// followed click lands late. Same latency, opposite sign, same flam.
export function perfTimeForAudio(at) {
  const a = audio();
  const ts = a.getOutputTimestamp?.();
  if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
    return ts.performanceTime + (at - ts.contextTime) * 1000;
  }
  return performance.now() + (at - a.currentTime + outputLatency()) * 1000;
}

// THE context — there is exactly one, and everything that makes a sound has to
// be built on it. Two AudioContexts have unrelated `currentTime` origins and
// independently drifting sample clocks, so a click scheduled on a second one
// can never be made to land with a note scheduled on the first, however
// carefully either is timed. The metronome had its own and that is precisely
// why it would not play with the music.
//
// It also carries the autoplay unpark: a context built before any gesture is
// created suspended, and a caller that does not come through here gets a
// silent context that never resumes.
export function audioCtx() {
  return audio();
}

// A MIDI note number straight to a frequency, for a key the staff cannot
// write: it is still heard, so it still needs a pitch, and it has no (semi,
// oct) on the ladder to ask freqOf() for.
export function freqOfMidi(midi) {
  return 440 * Math.pow(2, (Number(midi) - 69) / 12);
}

// The MIDI note a written note IS. Split out of freqOf() because the score can
// now be sounded on the connected instrument as well as on the samples, and
// both have to agree about which note that is — sending the device a pitch
// derived a second way is how the staff and the keyboard end up a semitone
// apart.
export function midiNoteOf(semi, oct) {
  return (state.saMidi ?? 60) + semi + 12 * oct;
}

export function freqOf(semi, oct) {
  return freqOfMidi(midiNoteOf(semi, oct));
}

// The note's WRITTEN value in seconds — how long it is held at level before
// anything is released. ONE rule for the Play button and for MP3 export.
export function heldLength(beats, bpm) {
  return Math.max(0, Number(beats) || 0) * (60 / (Number(bpm) || 120));
}

// How long a note of written length `held` takes to fade AFTER its written
// end — the crossfade into the next note. See RELEASE_SHARE in config.js.
export function ringLength(held) {
  return Math.min(RELEASE_MAX_SECONDS, (Number(held) || 0) * RELEASE_SHARE);
}

// One struck note, held `d` seconds and then released over ringLength(d).
export function pluck(f, d = 0.33) {
  return pluckAt(f, d, null);
}

// The same strike, at a chosen point on the audio clock. `when` in the past is
// clamped to now, so a scheduler that falls behind still sounds the note.
export function pluckAt(f, d, when = null, dry = false) {
  const v = sampleVoice(f, when);
  if (v) { strike(v, d, dry); damp(lastStrike, Math.round(midiFromFreq(f)), v); return v; }
  // Samples still decoding: play this note as soon as they land — but never
  // long after its moment has gone, or a stale note fires over a later one.
  whenReady().then(() => {
    if (when != null && audioNow() > when + 0.25) return;
    const late = sampleVoice(f, when);
    if (late) strike(late, d, dry);
  });
  return null;
}

// A string struck again stops ringing from the last time. Without this the
// ring every short note now gets (RING_MIN_SECONDS) piles up under a run: at
// danta speed five strikes of one pitch ring at once and a repeated S S S
// reads as one held S — the run loses its articulation and a danta passage
// sounds no faster than a praya one. So the previous voice on the SAME pitch
// is damped at the new one's onset; other pitches ring on underneath, which
// is the legato the ring exists for. `last` maps pitch -> {g, node}, one map
// per context, and the onsets must arrive in time order (playback's and the
// MP3 render's both do).
//
// The old voice fades out in a straight line over DAMP_T, under the new strike,
// the way a piano string re-struck is still sounding when the hammer lands. It
// was cut in 12 ms, which dropped the pitch to nothing as the new note began.
// Each repeat then started again from silence, and S S S was reported from the
// field as a "tan" on every repeat.
const DAMP_T = 0.08;
const lastStrike = new Map();
export function damp(last, key, v) {
  const prev = last.get(key);
  last.set(key, v);
  // Nothing to damp if it has already rung out, or would start after this one.
  if (!prev || prev.at >= v.at || prev.end <= v.at) return;
  const p = prev.g.gain;
  if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(v.at); else p.cancelScheduledValues(v.at);
  p.linearRampToValueAtTime(0, v.at + DAMP_T);
  prev.node.stop(v.at + DAMP_T + 0.01);
}

// Measured from the voice's OWN start, which for a scheduled note is in the
// future.
function strike(v, d, dry = false) {
  v.end = shapeNote(v.g.gain, v.level ?? SAMPLE_GAIN, v.at, d, dry);
  v.node.stop(v.end);
}

// A held piano key uses a sustained voice rather than repeatedly inserting
// notes. The returned handle is intentionally opaque; pass it to stopSustain
// when the pointer or physical key is released. If the samples are not decoded
// yet the handle comes back empty and fills itself in when they are — unless
// the key was already let go by then.
//
// `gain` is how hard the key was struck, 1 being a normal strike. A MIDI
// keyboard's velocity arrives here; the on-screen piano and the letter keys
// have no such thing to report and leave it at 1, which is the level every
// voice played at before velocity was read at all.
export function startSustain(f, gain = 1) {
  const level = SAMPLE_GAIN * Math.max(0, Number(gain) || 0);
  // NOT sustained: a held key plays the recording once and lets it die, which
  // is what the instrument does under a finger that stays down.
  const v = sampleVoice(f, null, level, false);
  // The recording runs out on its own, so a key whose release never arrives —
  // a missed MIDI note-off — can no longer drone. The cap is kept anyway: it
  // costs nothing and it is the one guard that does not depend on the buffer's
  // length. Any real release calls stopSustain() long before it.
  if (v) { capSustain(v); return v; }

  const handle = { node: null, g: null, level, sampled: true, stopped: false };
  whenReady().then(() => {
    if (handle.stopped) return;
    const late = sampleVoice(f, null, level, false);
    if (!late) return;
    handle.node = late.node;
    handle.g = late.g;
    handle.at = late.at;
    capSustain(handle);
  });
  return handle;
}

function capSustain(v) {
  if (v && v.node) v.node.stop((v.at ?? audioNow()) + SAMPLE_SUSTAIN_MAX);
}

// Releases a sampled voice. A voice whose sample had not arrived yet has
// nothing to stop — marking it stopped is enough, the pending start sees the
// flag and never sounds.
export function stopSustain(voice) {
  if (!voice || voice.stopped) return;
  voice.stopped = true;
  if (!voice.node) return;

  const t = audio().currentTime;
  const g = voice.g;
  g.gain.cancelScheduledValues(t);
  g.gain.setValueAtTime(Math.max(g.gain.value, RELEASE_FLOOR), t);
  g.gain.exponentialRampToValueAtTime(RELEASE_FLOOR, t + RING_MIN_SECONDS);
  voice.node.stop(t + RING_MIN_SECONDS + 0.02);
}

// True when the note at sequence index `k` is followed by silence — a rest or
// the end — once its own tied continuations, and the rests a tie is held through,
// are skipped. See REST_RELEASE_SECONDS.
export function beforeSilence(seq, k) {
  let j = k + 1;
  for (let i = j; seq[i] && (seq[i].n.type === 'rest' || seq[i].n.tie); i++) if (seq[i].n.tie) j = i + 1;
  return !seq[j] || seq[j].n.type === 'rest';
}

// Render playback without using the speakers. MP3 export calls this with the
// same expanded sequence used by the Play button, so repeats, rests, ties,
// tempo and tonic all match what the user hears in the editor.
// `clicks(context, beatSeconds, musicSeconds)` lays the metronome into the same
// render — handed in rather than imported, because metronome.js imports this
// module.
export async function renderSequenceOffline(sequence, bpm, clicks = null) {
  await whenReady();
  if (!buffers.size) throw new Error('The note samples could not be loaded.');

  const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineContext) throw new Error('Offline audio rendering is not supported.');

  const tempo = Math.max(20, Math.min(320, Number(bpm) || 120));
  // One written beat is one tempo beat, exactly as playback.js and the
  // metronome count it, so the exported audio matches what the editor plays.
  const stepSeconds = 60 / tempo;
  const events = [];
  let cursor = 0;

  for (const [k, item] of sequence.entries()) {
    const n = item.n;
    const dur = Number(n.dur) || 1;
    for (const p of n.type === 'note' && !n.tie ? pitchesOf(n) : []) {
      const wantedMidi = (state.saMidi ?? 60) + semiOf(p.svaraIndex, p.head) + 12 * p.oct;
      const sourceMidi = nearestSample(wantedMidi);
      const rate = Math.pow(2, (wantedMidi - sourceMidi) / 12) * tuning(sourceMidi);
      const offset = onsets.get(sourceMidi) || 0;
      // A release cannot be scheduled past material that does not exist.
      const natural = (buffers.get(sourceMidi).duration - offset) / rate;
      const soundSeconds = Math.min(heldLength(Number(n.full) || dur, tempo), natural);
      events.push({ wantedMidi, sourceMidi, rate, offset, start: cursor, soundSeconds,
        dry: beforeSilence(sequence, k) });
    }
    cursor += dur * stepSeconds;
  }

  if (!events.length) throw new Error('Add at least one note before exporting MP3.');
  const tail = 0.3;
  const duration = Math.max(cursor,
    ...events.map(e => e.start + e.soundSeconds)) + tail;
  if (duration > 600) throw new Error('MP3 export is limited to 10 minutes.');

  const sampleRate = 44100;
  // ONE channel: every voice and click is mono and nothing is panned, so a
  // stereo render was the same signal stored twice — 212 MB for a ten-minute
  // export, and twice the encoding work, on the UI thread, for no difference
  // anyone can hear.
  const offline = new OfflineContext(1, Math.ceil(duration * sampleRate), sampleRate);
  const trim = createMasterBus(offline);
  const struck = new Map();

  for (const event of events) {
    const source = offline.createBufferSource();
    source.buffer = buffers.get(event.sourceMidi);
    source.playbackRate.value = event.rate;

    const gain = offline.createGain();
    // The same envelope the live voice takes: the export is the performance.
    const done = shapeNote(gain.gain, SAMPLE_GAIN, event.start, event.soundSeconds, event.dry);
    source.connect(gain).connect(trim);
    source.start(event.start, event.offset);
    source.stop(Math.min(duration, done));
    damp(struck, event.wantedMidi, { g: gain, node: source, at: event.start, end: done });
  }

  if (clicks) clicks(offline, stepSeconds, cursor);
  return offline.startRendering();
}
