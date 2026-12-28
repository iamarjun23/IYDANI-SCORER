// The sheet's raga: which form of R G M D N a plain key writes and what the
// legend shows. Notes already written keep their sound when it changes.
import assert from 'node:assert/strict';
const el = new Proxy(function () {}, {
  get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el),
  set: () => true,
  apply: () => el,
});
globalThis.document = new Proxy({}, { get: () => el, set: () => true });
const { state } = await import('../src/renderer/state.js');
const { setRaga } = await import('../src/renderer/score.js');
const { semiOf, scaleFilled, RAGAS, safeScore } = await import('../src/renderer/config.js');
const { headFor } = await import('../src/renderer/note-drag.js');
const { undo } = await import('../src/renderer/history.js');

const A = svi => ({ type: 'note', svaraIndex: svi, oct: 0, head: 'auto', sym: 'bindu', dot: false, dur: 1 });
state.notes.splice(0, state.notes.length, A(1), A(5), A(2));
state.hist = [];
const sounds = () => state.notes.map(n => semiOf(n.svaraIndex, n.head));
const before = sounds();
assert.deepEqual(before, [1, 8, 4], 'base reading: R1, D1, G3');
assert.equal(scaleFilled(1), true);

setRaga(RAGAS.Shankarabharana.map(Boolean));
assert.deepEqual(sounds(), before, 'written notes keep their sound');
assert.deepEqual(state.notes.map(n => n.head), ['f', 'f', 'o'], 'auto heads were written out');
assert.equal(scaleFilled(1), false, 'Shankarabharana: a plain Ri is hollow (R2)');
assert.equal(headFor(1, false), 'o', 'a plain drop writes hollow Ri');
assert.equal(headFor(1, true), 'f', 'shift still writes the other form');
assert.equal(scaleFilled(3), false);

setRaga(RAGAS.Kalyani.map(Boolean));
assert.equal(scaleFilled(3), true, 'Kalyani: the raised Ma');
undo();
assert.deepEqual(state.raga, RAGAS.Shankarabharana.map(Boolean), 'undo puts the raga back');
setRaga(null);
assert.equal(scaleFilled(1), true, 'no raga: the base reading again');

// From a file: Sa and Pa forced natural, anything else refused.
assert.deepEqual(safeScore({ raga: [1, 1, 0, 1, 1, 0, 1] }).raga, [false, true, false, true, false, false, true]);
assert.equal(safeScore({ raga: 'x' }).raga, null);
assert.equal(safeScore({ raga: [1, 2] }).raga, null);
// Free text from a file: typed, capped, junk dropped.
const tx = safeScore({ texts: [{ x: 10, y: '20', text: 'ಸರಿಗಮ hello', size: 2 }, { x: 'a', y: 1, text: 'x' },
  { x: 1, y: 1, text: 'y'.repeat(900), size: 9 }, null, '<b>'] }).texts;
assert.deepEqual(tx[0], { x: 10, y: 20, text: 'ಸರಿಗಮ hello', size: 2 });
assert.equal(tx.length, 2);
assert.equal(tx[1].text.length, 500);
assert.equal(tx[1].size, 1);
console.log('raga: ok');
