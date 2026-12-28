// Quantize per box, as Logic's region Q settings: each box keeps its own grid,
// Strength and Range, saved with the score, and moves only its own played notes.
import assert from 'node:assert/strict';
const el = new Proxy(function () {}, {
  get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el),
  set: () => true,
  apply: () => el,
});
globalThis.document = new Proxy({}, { get: () => el, set: () => true });
const { state } = await import('../src/renderer/state.js');
const { quantizeRange } = await import('../src/renderer/score.js');
const { safeScore } = await import('../src/renderer/config.js');
const { undo } = await import('../src/renderer/history.js');

// One played bindu per box, struck 3 dantas late (raw onset kept in `take`).
const played = (box, id) => [
  { type: 'rest', sym: 'rest4', dur: 3 / 8 },
  { type: 'note', svaraIndex: id, oct: 0, head: 'o', sym: 'bindu', dot: false, dur: 1,
    take: { id, from: box, on: box + 3, off: box + 11, at: box + 3 } },
  { type: 'rest', sym: 'rest4', dur: 21 / 8 },
];
const startOf = svi => {
  let u = 0;
  for (const n of state.notes) { if (n.type === 'note' && n.svaraIndex === svi) return u; u += Math.round(n.dur * 8); }
  return null;
};
state.tala = 'chatusra';
state.notes = [...played(0, 1), ...played(32, 2)];
state.hist = []; state.boxQ = {}; state.qStrength = 100; state.qRange = 0;

assert.equal(quantizeRange(0, 32, 8, 100, 0), true, 'box 1 moves');
assert.equal(startOf(1), 0, 'box 1 at bindu, full strength: onto the beat');
assert.equal(startOf(2), 35, 'box 2 is untouched');
assert.deepEqual(state.boxQ, { 0: { q: 8, s: 100, r: 0 } }, 'box 1 keeps its settings');

quantizeRange(32, 64, 8, 50, 0);
assert.equal(startOf(2), 34, 'box 2 at 50%: half way (35 -> 33.5, to the danta)');
assert.deepEqual(state.boxQ[0], { q: 8, s: 100, r: 0 }, 'box 1 settings do not leak into box 2');
assert.deepEqual(state.boxQ[32], { q: 8, s: 50, r: 0 });

quantizeRange(0, 32, 1, 100, 0);
assert.equal(startOf(1), 3, '"off" puts box 1 back as played');

undo();
assert.equal(startOf(1), 0, 'undo puts the quantize back');
assert.deepEqual(state.boxQ[0], { q: 8, s: 100, r: 0 }, 'and the settings with it');

const loaded = safeScore(JSON.parse(JSON.stringify({ notes: state.notes, boxQ: {
  ...state.boxQ, 64: { q: 3, s: 100, r: 0 }, x: { q: 8, s: 100, r: 0 } } })));
assert.deepEqual(loaded.boxQ, { 0: { q: 8, s: 100, r: 0 }, 32: { q: 8, s: 50, r: 0 } },
  'the settings survive a save; a bad grid or key is dropped on load');

// TYPED notes are lined up too; "off" puts them back; an edited length stands.
{
  const { setNoteDuration, requantizeTakes, pickTake } = await import('../src/renderer/score.js');
  const typed = () => [
    { type: 'rest', sym: 'rest4', dur: 3 / 8 },
    { type: 'note', svaraIndex: 1, oct: 0, head: 'o', sym: 'bindu', dot: false, dur: 1 },
    { type: 'rest', sym: 'rest4', dur: 21 / 8 },
  ];
  state.notes = typed(); state.boxQ = {}; state.hist = [];
  assert.equal(quantizeRange(0, 32, 8, 100, 0), true, 'a typed note moves');
  assert.equal(startOf(1), 0);
  assert.equal(quantizeRange(0, 32, 8, 100, 0), false, 'the same grid again changes nothing');
  requantizeTakes();
  assert.equal(startOf(1), 0, 'the Edit menu re-snaps recordings, not typed notes');
  const i = () => state.notes.findIndex(n => n.type === 'note');
  setNoteDuration(i(), 2);
  quantizeRange(0, 32, 1, 100, 0);
  assert.equal(startOf(1), 3, 'off: back where it was typed');
  assert.equal(state.notes[i()].dur, 2, 'with the length it was given since');

  // Quantizing the sheet leaves the kept take as it was recorded.
  const take = played(0, 1);
  state.notes = [{ type: 'rest', sym: 'rest_symbol_1', dur: 4 }];
  state.boxTakes = { 0: { takes: [typed(), take], pick: 0, span: 1 } };
  const kept = JSON.stringify(take);
  pickTake(0, 1);
  quantizeRange(0, 32, 8, 100, 0);
  assert.equal(startOf(1), 0);
  assert.equal(JSON.stringify(take), kept, 'the take itself is untouched');
}

// A box is exactly as long after quantizing, whatever is in it; no note is lost
// or crushed onto another; and "off" always brings back what was there.
{
  const SYM = { 1: 'danta', 2: 'praya', 4: 'vasu', 8: 'bindu', 16: 'guru', 32: 'maguru' };
  const N = (u, i) => ({ type: 'note', svaraIndex: i % 7, oct: 0, head: 'o', sym: SYM[u], dot: false, dur: u / 8 });
  const Z = u => ({ type: 'rest', sym: 'rest4', dur: u / 8 });
  const at = () => { let u = 0; return state.notes.flatMap(n => { const a = [u, n.dur * 8]; u += a[1]; return n.type === 'note' ? [a] : []; }); };
  const total = () => state.notes.reduce((u, n) => u + n.dur * 8, 0);
  const set = notes => { state.notes = notes; state.boxQ = {}; state.hist = []; };

  set([0, 1, 2, 3, 4, 5, 6, 7].map(i => N(4, i)));
  quantizeRange(0, 32, 8, 100, 0);
  assert.deepEqual(at(), [0, 4, 8, 12, 16, 20, 24, 28].map(u => [u, 4]), 'eight vasus at bindu stay eight vasus');

  // A second box of a 5-beat tala starts at 40, so its guru lines are 40, 56, 72.
  set([Z(32), Z(8), Z(3), N(8, 1), Z(29)]);
  quantizeRange(40, 80, 16, 100, 0);
  assert.deepEqual(at(), [[40, 8]], 'the grid is counted from the start of the box');

  let seed = 7;
  const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
  for (let k = 0; k < 4000; k++) {
    const notes = [];
    for (let u = 0; u < 32;) {
      const x = Math.min([1, 2, 4, 8, 16][rnd(5)], 2 ** Math.floor(Math.log2(32 - u)));
      notes.push(rnd(5) < 2 ? Z(x) : N(x, notes.length));
      u += x;
    }
    set([...notes, N(8, 0)]);
    const was = at();
    quantizeRange(0, 32, [2, 4, 8, 16, 32][rnd(5)], [100, 75, 50, 25][rnd(4)], [0, 0.5, 1, -0.5, -1][rnd(5)]);
    assert.equal(total(), 40, 'the box keeps its length');
    assert.equal(at().length, was.length, 'no note is lost');
    assert.deepEqual(at().at(-1), [32, 8], 'the next box does not move');
    quantizeRange(0, 32, 1, 100, 0);
    assert.deepEqual(at(), was, 'off puts every note back');
  }
}
console.log('box-quantize: ok');
