// Chords (one note, several pitches) and the chord numerals above the staff. The
// look is the author's keyboard BOOK 02; see
// docs/superpowers/specs/2026-12-29-chords-design.md.

const el = new Proxy(function () {}, {
  get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el),
  set: () => true,
  apply: () => el,
});
globalThis.document = new Proxy({}, { get: () => el, set: () => true });
let clock = 0;
globalThis.performance = { now: () => clock };
globalThis.setTimeout = () => 0;
globalThis.clearTimeout = () => {};

const assert = (await import('node:assert/strict')).default;
const { state, scoreOf, setScore } = await import('../src/renderer/state.js');
const { safeScore, pitchesOf, NUMERALS, GTOP, TOPY } = await import('../src/renderer/config.js');
const { rowSVG, scoreRows, rowExtent, noteY, isTie } = await import('../src/renderer/notation.js');
const S = await import('../src/renderer/score.js');
const { buildMidiFile } = await import('../src/renderer/midi-file.js');
const { scoreData } = await import('../src/renderer/io.js');
const { undo } = await import('../src/renderer/history.js');

const P = (svaraIndex, oct = 0, head = 'o') => ({ svaraIndex, oct, head });
const N = (p, ...chord) => ({ type: 'note', ...p, sym: 'bindu', dot: false, dur: 1, ...(chord.length ? { chord } : {}) });
const put = (...notes) => { setScore({ notes }); state.hist = []; state.future = []; };
const row = () => rowSVG(scoreRows()[0], null, null, false);
const names = i => pitchesOf(state.notes[i]).map(p => `${p.svaraIndex}${p.head}${p.oct}`).join(' ');
const [SA, RI, GA, MA, PA, DA, NI] = [0, 1, 2, 3, 4, 5, 6];

// ---- playing: pressed together is a chord, pressed apart is not ----
state.metroOn = false; state.holdWrites = 'time'; state.fill = 'auto';
const down = p => {
  const c = S.joinChord(p);
  if (c) return c.stop;
  S.closeMetronomeSilence();
  return S.startHoldPromotion(S.addNote(p.svaraIndex, { playSound: false, ...p }), 'bindu');
};
put();
let a = down(P(SA)); clock += 20; let b = down(P(GA)); clock += 20; let c = down(P(PA));
assert.equal(state.notes.length, 1, 'three keys together are one note');
assert.equal(names(0), '0o0 2o0 4o0');
clock += 960; a(); clock += 1000; b(); const short = state.notes[0].dur; clock += 1000; c();
assert.ok(state.notes[0].dur > short, 'it lasts until the LAST key comes up');
clock += 500;
a = down(P(SA)); clock += 80; b = down(P(GA)); a(); b();
assert.equal(state.notes.length, 3, 'a slower overlap stays two notes');
put();
a = down(P(SA)); clock += 10; a(); clock += 10; b = down(P(GA)); b();
assert.equal(state.notes.length, 2, 'the first key already up: two notes');
put();
[0, 1, 2, 3, 4, 5, 6].forEach(s => down(P(s)));
assert.equal(pitchesOf(state.notes[0]).length, 6, 'six notes at most');
put(N(P(SA)));
state.chordPick = () => 0;
assert.equal(S.joinChord(P(PA)).index, null, 'the Chord tile: nothing of its own is written');
assert.equal(names(0), '0o0 4o0');
state.chordPick = null;

// ---- editing: the whole chord, and one undo ----
put(N(P(GA), P(PA)));
assert.ok(S.setNotePitch(0, MA, 0));
assert.equal(names(0), '3o0 5o0', 'both go one svara up');
undo();
assert.equal(names(0), '2o0 4o0');
put(N(P(SA), P(NI, 1)));
assert.equal(S.setNotePitch(0, RI, 0), false, 'refused: Ni taara has nowhere to go');
assert.equal(state.hist.length, 0);
assert.equal(S.placeAt(P(RI), 0, 0), false);
put(N(P(GA, 0, 'f'), P(NI, 0, 'f')));
S.setNotePitch(0, DA, 0);
assert.equal(names(0), '5f0 2f1', 'over the octave');
put(N(P(SA), P(GA), P(PA)));
assert.equal(S.addToChord(0, P(GA)), false, 'already in it');
assert.ok(S.removeFromChord(0, 0));
assert.equal(names(0), '2o0 4o0', 'taking the first out leaves the others');
assert.ok(S.removeFromChord(0, 1));
assert.equal(state.notes[0].chord, undefined, 'one left is a plain note');
assert.equal(S.removeFromChord(0, 0), false);
const shared = N(P(SA), P(GA));
put(shared, { ...shared });
S.addToChord(0, P(PA));
assert.equal(names(1), '0o0 2o0', 'a copy does not change with it');
put({ ...N(P(SA), P(GA)), slur: 1 }, N(P(SA), P(GA)));
assert.ok(isTie(state.notes, 0));
put({ ...N(P(SA), P(GA)), slur: 1 }, N(P(SA), P(PA)));
assert.ok(!isTie(state.notes, 0), 'another chord is a slur');

// ---- the staff: one stem, as in the book ----
const heads = svg => [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="6\.0\d" fill="(\w+|#\w+)"/g)].map(m => [+m[1], +m[2]]);
const bar = svg => +svg.match(/<rect x="[\d.]+" y="([\d.]+)" width="15\.75"/)[1];
const vasu = (...p) => ({ ...N(...p), sym: 'vasu', dur: 0.5 });
put(vasu(P(MA), P(DA)));
let svg = row();
assert.deepEqual(heads(svg).map(h => h[1]).sort(), [noteY(DA, 0), noteY(MA, 0)].sort());
assert.equal(new Set(heads(svg).map(h => h[0])).size, 1, 'in one column');
assert.equal(svg.match(/width="15\.75"/g).length, 1, 'one bar for the chord');
assert.ok(bar(svg) > noteY(MA, 0), 'Ma+Da hangs');
put(vasu(P(GA), P(PA)));
assert.ok(bar(row()) < GTOP, 'Ga+Pa rises');
put(N(P(SA), P(RI), P(GA)));
assert.equal(new Set(heads(row()).map(h => h[0])).size, 2, 'a step apart: side by side');
put(N(P(GA, 0, 'o'), P(GA, 0, 'f')));
assert.equal(new Set(heads(row()).map(h => h[0])).size, 2, 'two tones of one rung: side by side');
assert.ok(!/fill="white"|fill="#fff"/.test(row()), 'golis are hollow, never white');
for (const lo of [-1, 0, 1]) for (const hi of [-1, 0, 1]) {
  put({ ...N(P(SA, lo), P(NI, hi)), sym: 'danta', dur: 0.125 });
  for (state.sys of ['DNG', 'DNR']) {
    const { yMin, yMax } = rowExtent(scoreRows()[0]);
    const ys = [...row().matchAll(/<(?:rect|circle)[^>]* c?y="([\d.-]+)"/g)].map(m => +m[1]);
    // The row box itself is written to one decimal.
    assert.ok(Math.min(...ys) >= yMin - 0.06 && Math.max(...ys) <= yMax, `${state.sys} ${lo} ${hi} fits its row: ${Math.min(...ys)} ${yMin} ${Math.max(...ys)} ${yMax}`);
  }
}
state.sys = 'DNR';
const letters = s => [...s.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>(\w)/g)].map(m => [m[3], +m[1], +m[2]]);
put(N(P(GA), P(SA)));
let l = letters(row());
assert.equal(l.map(x => x[0]).join(''), 'SG', 'DNR: low to high');
assert.ok(l[0][1] < l[1][1] && l[0][2] === l[1][2], 'side by side');
put({ ...N(P(RI), P(NI, -1)), dot: true, dur: 1.5 });
l = letters(row());
assert.ok(l[0][2] > l[1][2] && l[0][1] === l[1][1], 'mandra Ni under Ri');
assert.equal((row().match(/<circle/g) || []).length, 2, 'a chukki on each line');
state.sys = 'DNG';

// ---- MIDI file, save and load ----
put(N(P(SA), P(PA)), N(P(GA)));
const bytes = [...buildMidiFile(state.notes.map(n => ({ n })), { saMidi: 60 })];
const ons = [60, 67, 64].map(k => bytes.findIndex((v, i) => v === 0x90 && bytes[i + 1] === k));
const offs = [60, 67].map(k => bytes.findIndex((v, i) => v === 0x80 && bytes[i + 1] === k));
assert.ok(ons.every(i => i > 0) && offs.every(i => i > Math.max(ons[0], ons[1])), 'both start before either stops');
assert.ok(offs.some(i => bytes[i - 1] !== 1 || bytes[i - 2] >= 0x80), 'and last longer than a tick');
S.setNumeral(8, 'V');
const file = safeScore(JSON.parse(JSON.stringify(scoreData())));
assert.deepEqual(file.notes[0].chord, [P(PA)]);
assert.deepEqual(file.numerals, [{ unit: 8, deg: 'V' }]);
const bad = safeScore({
  notes: [{ ...N(P(SA)), chord: [{ svaraIndex: 99 }, null, { svaraIndex: 2, oct: 7, head: '"><b>', x: 1 }] }, { ...N(P(SA)), chord: 'x' }],
  numerals: [{ unit: 0, deg: '<b>' }, { unit: -1, deg: 'I' }, { unit: '8', deg: 'ii' }, null],
});
assert.deepEqual(bad.notes[0].chord, [{ svaraIndex: 2, oct: 1, head: 'auto' }]);
assert.equal(bad.notes[1].chord, undefined);
assert.deepEqual(bad.numerals, [{ unit: 8, deg: 'ii' }]);

// ---- numerals ----
put(...Array.from({ length: 40 }, () => N(P(SA))));
S.setNumeral(0, 'I'); S.setNumeral(0, 'IV');
assert.deepEqual(state.numerals, [{ unit: 0, deg: 'IV' }], 'another replaces it');
S.setNumeral(0, 'IV');
assert.deepEqual(state.numerals, [], 'the same one again takes it off');
NUMERALS.forEach((d, i) => S.setNumeral(i * 8, d));
assert.equal(scoreRows()[0].numerals.length, NUMERALS.length);
S.moveNumeral(0, 8);
assert.equal(state.numerals.find(v => v.unit === 8).deg, 'I');
assert.equal(state.numerals.length, NUMERALS.length - 1);
state.numerals = [{ unit: 0, deg: 'I' }, { unit: 136, deg: 'V' }];
assert.ok(rowExtent(scoreRows()[0]).yMin <= TOPY - 52);
S.deleteRow(0);
assert.deepEqual(state.numerals, [{ unit: 8, deg: 'V' }], 'a deleted row takes its numerals, later ones close up');
state.bars = [{ id: 'm', unit: 40, kind: 'open', count: 2 }];
state.numerals = [{ unit: 40, deg: 'V' }];
S.copySection(0); S.paste(0);
assert.deepEqual([state.bars[0].unit, state.numerals[0].unit], [72, 72], 'a pasted section pushes them along');
undo();
assert.deepEqual([state.bars[0].unit, state.numerals[0].unit], [40, 40], 'and undo puts them back');
assert.ok('numerals' in scoreOf());

console.log('chord: ok');
