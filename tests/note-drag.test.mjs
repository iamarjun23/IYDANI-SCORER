// npm run test:note-drag — drag-and-drop on the sheet: the y -> rung snap and
// what a drop does to state.notes (insert and push, move, pad past the end).

const el = new Proxy(function () {}, {
  get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el),
  set: () => true,
  apply: () => el,
});
globalThis.document = new Proxy({}, { get: () => el, set: () => true });

const assert = (await import('node:assert/strict')).default;
const { state } = await import('../src/renderer/state.js');
const { noteY } = await import('../src/renderer/notation.js');
const { placeAt, deleteRow } = await import('../src/renderer/score.js');
const { undo } = await import('../src/renderer/history.js');
const { pitchAtY, headFor } = await import('../src/renderer/note-drag.js');

// Every writable rung snaps back to itself; the magic line goes to a neighbour.
for (const oct of [-1, 0, 1]) {
  for (let svi = 0; svi < 7; svi++) {
    assert.deepEqual(pitchAtY(noteY(svi, oct)), { svi, oct });
  }
}
const ga = noteY(2, 0), ma = noteY(3, 0);
assert.deepEqual(pitchAtY((ga + ma) / 2 + 1), { svi: 2, oct: 0 });
assert.deepEqual(pitchAtY((ga + ma) / 2 - 1), { svi: 3, oct: 0 });
assert.deepEqual(pitchAtY(-500), { svi: 6, oct: 1 });
assert.deepEqual(pitchAtY(500), { svi: 0, oct: -1 });

const N = svi => ({ type: 'note', svaraIndex: svi, oct: 0, head: 'o', sym: 'bindu', dot: false, dur: 1 });
const svis = () => state.notes.map(n => (n.type === 'rest' ? 'r' : n.svaraIndex));
const reset = () => { state.notes.splice(0, state.notes.length, N(0), N(1), N(2)); state.hist = []; };

reset();
placeAt(N(4), 8);                       // before the second note
assert.deepEqual(svis(), [0, 4, 1, 2]);

reset();
placeAt(N(4), 40);                      // two beats past the end: rests fill the gap
assert.deepEqual(svis(), [0, 1, 2, 'r', 'r', 4]);

state.notes.splice(0); state.hist = [];
placeAt({ ...N(0), sym: 'maguru', dur: 4 }, 13);  // Maguru on an empty 4/4 staff: starts it
assert.deepEqual(svis(), [0]);

reset();
placeAt(N(4), 43);                      // past the end, snapped down to the beat
assert.deepEqual(svis(), [0, 1, 2, 'r', 'r', 4]);

reset();
assert.equal(placeAt({ svaraIndex: 0, oct: 0, head: 'o' }, 0, 0), false);  // dropped in place
placeAt({ svaraIndex: 5, oct: 0, head: 'o' }, 24, 0);  // first note to the end, new pitch
assert.deepEqual(svis(), [1, 2, 5]);
assert.equal(state.notes[2].sym, 'bindu');

// The goli a drop writes. From the palette: the scale's own (Ri and Da filled,
// the rest hollow), the other one with shift. A note MOVED keeps its own goli,
// so a hollow Ri moved anywhere is still hollow (and still sounds R, not r).
const RI = 1, GA = 2, DA = 5, SA = 0;
assert.equal(headFor(RI, false), 'f');
assert.equal(headFor(RI, true), 'o');
assert.equal(headFor(GA, false), 'o');
assert.equal(headFor(GA, true), 'f');
const moved = (svaraIndex, head) => ({ type: 'note', svaraIndex, oct: 0, head });
assert.equal(headFor(RI, false, moved(RI, 'o')), 'o');   // the bug: this was 'f'
assert.equal(headFor(DA, false, moved(RI, 'o')), 'o');   // hollow stays hollow on a new svara
assert.equal(headFor(GA, false, moved(RI, 'f')), 'f');   // filled stays filled
assert.equal(headFor(RI, false, moved(RI, 'auto')), 'f'); // auto reads as the scale's goli
assert.equal(headFor(RI, true, moved(RI, 'o')), 'f');    // shift still flips it
assert.equal(headFor(SA, false, moved(RI, 'f')), 'o');   // Sa has no variant
// And the drop itself writes it: a hollow Ri moved to the end stays hollow.
state.notes.splice(0, state.notes.length, { ...N(1), head: 'o' }, N(2), N(4));
placeAt({ svaraIndex: 1, oct: 0, head: headFor(1, false, state.notes[0]) }, 24, 0);
assert.equal(state.notes[2].svaraIndex, 1);
assert.equal(state.notes[2].head, 'o');

// Delete row: 24 bindus are six divisions — row 1 holds four (16 notes), row 2
// two. Deleting row 1 leaves row 2's eight; a repeat mark on row 2 and a break
// after it move up by the units and the divisions taken out.
state.notes.splice(0, state.notes.length, ...Array.from({ length: 24 }, (_, i) => N(i % 7)));
state.bars = [{ id: 'a', unit: 136, kind: 'open', count: 2 }, { id: 'b', unit: 8, kind: 'close', count: 2 }];
state.breaks = [5];
state.hist = [];
assert.equal(deleteRow(0), true);
assert.equal(state.notes.length, 8);
assert.deepEqual(state.notes.map(n => n.svaraIndex), [2, 3, 4, 5, 6, 0, 1, 2]);
assert.deepEqual(state.bars.map(b => b.unit), [8]);      // row 1's mark goes, row 2's moves up 128
assert.deepEqual(state.breaks, [1]);
undo();
assert.equal(state.notes.length, 24);                     // undo brings it back
// An empty extra row (New row) just takes one away; nothing to delete otherwise.
state.notes.splice(0, state.notes.length);
state.extraRows = 2;
assert.equal(deleteRow(1), true);
assert.equal(state.extraRows, 1);
state.extraRows = 0;
assert.equal(deleteRow(0), false);
assert.equal(deleteRow(9), false);

console.log('note-drag: ok');
