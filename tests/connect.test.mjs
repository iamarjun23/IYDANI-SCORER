// Connect (tie / slur): an arc stored on its first note as `slur = k`.
import assert from 'node:assert/strict';
const el = new Proxy(function () {}, {
  get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el),
  set: () => true,
  apply: () => el,
});
globalThis.document = new Proxy({}, { get: () => el, set: () => true });
const { state } = await import('../src/renderer/state.js');
const { connectNotes, removeNote } = await import('../src/renderer/score.js');
const { expandScore, scoreRows, slurEnd } = await import('../src/renderer/notation.js');
const { safeScore } = await import('../src/renderer/config.js');
const { undo } = await import('../src/renderer/history.js');

const N = (svi, head = 'o') => ({ type: 'note', svaraIndex: svi, oct: 0, head, sym: 'bindu', dot: false, dur: 1 });
const R = () => ({ type: 'rest', sym: 'rest_symbol_1', dur: 1 });
const set = (...ns) => { state.notes.splice(0, state.notes.length, ...ns); state.hist = []; };
const played = () => expandScore().notes.filter(n => n.type === 'note' && !n.tie).map(n => [n.svaraIndex, n.full]);

// Tie: two Sa bindus play as one 2-beat Sa.
set(N(0), N(0), N(1));
assert.equal(connectNotes(0, 1), true);
assert.equal(state.notes[0].slur, 1);
assert.deepEqual(played(), [[0, 2], [1, 1]], 'tie: one attack, held for both');
assert.equal(connectNotes(1, 0), true, 'the same two again (either way round) takes the arc off');
assert.equal(state.notes[0].slur, undefined);
assert.deepEqual(played(), [[0, 1], [0, 1], [1, 1]]);
undo();
assert.equal(state.notes[0].slur, 1, 'undo puts it back');

// Slur: different pitches, or a rest between, is drawn but plays as written.
set(N(0), N(1), R(), N(2));
connectNotes(0, 3);
assert.equal(state.notes[0].slur, 2, 'counted in notes, rests skipped');
assert.equal(slurEnd(state.notes, 0), 3);
assert.deepEqual(played(), [[0, 1], [1, 1], [2, 1]], 'a slur does not change the sound');
const rows = scoreRows();
assert.deepEqual(rows[0].slurs, [{ a: 0, b: 3 }], 'the row knows the arc it draws');
set(N(0), R(), N(0));
connectNotes(0, 2);
assert.deepEqual(played(), [[0, 3]], 'a rest between: still one held note');
set(N(0), R(), N(1));
connectNotes(0, 2);
assert.deepEqual(played(), [[0, 1], [1, 1]], 'two different notes: a slur, both play');
set({ ...N(0), dur: 7 / 8 }, { ...R(), dur: 1 / 8 }, N(0), N(0), N(1));
connectNotes(0, 2);
connectNotes(2, 3);
assert.deepEqual(played(), [[0, 3], [1, 1]], 'three in a chain, a small gap in it: one attack');

// Deleting an end takes the arc; a note inside shortens it.
set(N(0), N(1), N(2));
connectNotes(0, 2);
removeNote(1);
assert.equal(slurEnd(state.notes, 0), 2, 'still ends on the same note');
removeNote(2);
assert.equal(state.notes[0].slur, undefined, 'its end deleted: the arc goes');

// Rests and nonsense from a file are refused.
assert.equal(connectNotes(0, 1), false, 'a rest cannot be connected');
const d = safeScore({ notes: [{ ...N(0), slur: '2' }, { ...N(1), slur: -4 }, { ...N(2), slur: 'x' }] });
assert.deepEqual(d.notes.map(n => n.slur), [2, undefined, undefined]);
// Save and reopen: the file holds split pieces; arcs and ties come back the same.
const { scoreData } = await import('../src/renderer/io.js');
const G = svi => ({ ...N(svi), sym: 'guru', dur: 3 });   // 3 beats: split across a division
set({ ...N(0), dur: 2 }, G(1), N(1), N(2), N(2));
assert.ok(expandScore().notes.length > 5, 'the guru really is split');
connectNotes(0, 2);                                       // a slur over the split note
connectNotes(3, 4);                                       // a tie
const before = played();
const file = safeScore(JSON.parse(JSON.stringify(scoreData())));
set(...file.notes);
assert.deepEqual(played(), before, 'reopened: plays the same (tie included)');
const arcs = scoreRows().flatMap(r => r.slurs).filter(x => x.a != null);
assert.equal(arcs.length, 2, 'reopened: both arcs still drawn');

// An arc stays on its two notes through every edit around them.
const { placeAt, deleteLast, setNoteDuration } = await import('../src/renderer/score.js');
const { slurArcs, rowExtent } = await import('../src/renderer/notation.js');
const ends = () => state.notes.flatMap((n, i) => (slurEnd(state.notes, i) < 0 ? []
  : [[n.svaraIndex, state.notes[slurEnd(state.notes, i)].svaraIndex]]));
set(N(0), R(), N(2), R(), N(4));
connectNotes(0, 2);
placeAt({ ...N(5) }, 8);                                  // dropped on the rest between them
assert.deepEqual(state.notes.filter(n => n.type === 'note').map(n => n.svaraIndex), [0, 5, 2, 4]);
assert.deepEqual(ends(), [[0, 2]], 'a note put between: still the same two');
undo();
assert.deepEqual(ends(), [[0, 2]], 'and after undo');
placeAt({ svaraIndex: 3, oct: 0, head: 'o' }, 24, 2);     // drag its end note along, new pitch
assert.deepEqual(ends(), [[0, 3]], 'its end moved: the arc follows it');
placeAt({ svaraIndex: 1, oct: 0, head: 'o' }, 40, 0);     // drag its first note past the end
assert.deepEqual(ends(), [[3, 1]], 'dragged past each other: the same two, other way round');
set(N(0), N(1));
connectNotes(0, 1);
setNoteDuration(0, 2);
assert.deepEqual(ends(), [[0, 1]], 'a new length keeps the arc');
undo();
assert.equal(state.notes[0].dur, 1, 'undo puts the length back');
deleteLast();
state.notes.push(N(6));
assert.deepEqual(ends(), [], 'its end deleted: the next note typed does not inherit the arc');

// The arc is inside the row's box, ends by its own notes, and clears those between.
set({ ...N(5), oct: 1, slur: 2 }, { ...N(6), oct: 1 }, N(4));
{
  const row = scoreRows()[0];
  const [a] = slurArcs(row);
  const { yMin, yMax } = rowExtent(row);
  const peak = Math.min(...Array.from({ length: 41 }, (_, k) => k / 40)
    .map(t => a.y0 + (a.y1 - a.y0) * t + 2 * t * (1 - t) * a.bow));
  assert.ok(peak > yMin && Math.max(a.y0, a.y1) < yMax, 'nothing of the arc is cut off');
  assert.ok(a.y1 > a.y0, 'the end by the lower note is lower');
}
console.log('connect: ok');
