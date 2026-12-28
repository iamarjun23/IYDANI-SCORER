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
const { placeAt, fillAt, deleteRow } = await import('../src/renderer/score.js');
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
assert.deepEqual(svis(), ['r', 1, 2, 5]);             // it leaves silence where it was
assert.equal(state.notes[3].sym, 'bindu');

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
// A palette glyph carries its own goli: hollow writes hollow, filled writes filled.
assert.equal(headFor(RI, false, { head: 'o' }), 'o');
assert.equal(headFor(GA, false, { head: 'f' }), 'f');
assert.equal(headFor(GA, true, { head: 'f' }), 'o');     // shift still flips
assert.equal(headFor(SA, false, { head: 'f' }), 'o');    // filled on Sa: Sa has only one
// And the drop itself writes it: a hollow Ri moved to the end stays hollow.
state.notes.splice(0, state.notes.length, { ...N(1), head: 'o' }, N(2), N(4));
placeAt({ svaraIndex: 1, oct: 0, head: headFor(1, false, state.notes[0]) }, 24, 0);
assert.equal(state.notes[3].svaraIndex, 1);
assert.equal(state.notes[3].head, 'o');

// A section keeps its length: an edit in one division never moves the next.
// Section 1 = S R and two bindu rests, section 2 = G M P D (four beats each).
const { setNoteDuration, removeNote, nudgeNote, toggleChukki, copySection, copyItem, paste } = await import('../src/renderer/score.js');
const { scoreRows: rowsOf, restMark } = await import('../src/renderer/notation.js');
const R = () => ({ type: 'rest', sym: 'rest_symbol_1', dur: 1 });
const two = () => { state.notes.splice(0, state.notes.length, N(0), N(1), R(), R(), N(2), N(3), N(4), N(5)); state.hist = []; };
const gaAt = () => { let u = 0; for (const n of state.notes) { if (n.type === 'note' && n.svaraIndex === 2) return u; u += Math.round(n.dur * 8); } return -1; };
two();
assert.equal(placeAt(N(4), 8), true);                     // drop Pa between S and R
assert.deepEqual(svis(), [0, 4, 1, 'r', 2, 3, 4, 5]);     // R slides into the silence
assert.equal(gaAt(), 32, 'section 2 has not moved');
assert.equal(placeAt(N(6), 8), true);
assert.deepEqual(svis(), [0, 6, 4, 1, 2, 3, 4, 5]);
assert.equal(placeAt(N(5), 8), false, 'section 1 is full now: refused');
assert.deepEqual(svis(), [0, 6, 4, 1, 2, 3, 4, 5], '...and nothing changed');
two();
assert.equal(placeAt({ svaraIndex: 6, oct: 0, head: 'o' }, 8, 5), true); // Ma from section 2 into 1
assert.deepEqual(svis(), [0, 6, 1, 'r', 2, 'r', 4, 5]);   // section 2 keeps a rest where Ma was
assert.equal(gaAt(), 32);
two();
assert.equal(setNoteDuration(0, 2), true);                // S becomes a guru: takes a rest
assert.equal(gaAt(), 32);
assert.equal(setNoteDuration(1, 3), false, 'longer than the silence left: refused');
two();
assert.equal(removeNote(2), true);                        // deleting a rest: silence goes to the end
assert.equal(gaAt(), 32);
two();
assert.equal(nudgeNote(1, 8), 8);                         // R a beat later, into the silence
assert.deepEqual(svis(), [0, 'r', 1, 'r', 2, 3, 4, 5]);
assert.equal(gaAt(), 32);
assert.equal(nudgeNote(0, 40), 16, 'S moves only as far as the silence in its section');
assert.deepEqual(svis(), ['r', 'r', 0, 1, 2, 3, 4, 5]);
assert.equal(gaAt(), 32);

// A drop in the section's roll fills the silence under it; nothing else moves.
const starts = () => { let u = 0; const o = []; for (const n of state.notes) { if (n.type === 'note') o.push(`${n.svaraIndex}@${u}`); u += Math.round(n.dur * 8); } return o.join(' '); };
state.notes.splice(0, state.notes.length, R(), N(1), R(), R(), N(2)); state.hist = [];
assert.equal(fillAt({ ...N(4), sym: 'praya', dur: 0.25 }, 2), true);
assert.equal(starts(), '4@2 1@8 2@32');
fillAt(N(6), 20);                                         // across two rests
assert.equal(starts(), '4@2 1@8 6@20 2@32');
fillAt(N(5), 48);                                         // past the music
assert.equal(starts(), '4@2 1@8 6@20 2@32 5@48');
fillAt({ ...N(3), sym: 'guru', dur: 2 }, 40);             // Da is in the way: inserted
assert.equal(starts(), '4@2 1@8 6@20 2@32 3@40 5@64');
undo();
assert.equal(starts(), '4@2 1@8 6@20 2@32 5@48', 'one undo');

// Several notes at once (right-drag in the roll).
const { moveNotes, groupRoom, removeNotes, copyNotes } = await import('../src/renderer/score.js');
const V = svi => ({ ...N(svi), sym: 'vasu', dur: 0.5 });
const group = () => { state.notes.splice(0, state.notes.length, R(), V(1), V(2), R(), V(4), { type: 'rest', sym: 'rest_2', dur: 0.5 }, N(6)); state.hist = []; };
group();
assert.equal(starts(), '1@8 2@12 4@24 6@32');
assert.deepEqual(groupRoom([1, 2], 20, 0), { delta: 8, steps: 0 }, 'up to the next note');
assert.deepEqual(groupRoom([1, 2], -20, 99), { delta: -8, steps: 11 }, 'the section start, and the top of the ladder');
assert.equal(moveNotes([1, 2], 6, 2), true);
assert.equal(starts(), '3@14 4@18 4@24 6@32', 'both moved, the rest of the music did not');
undo();
assert.equal(starts(), '1@8 2@12 4@24 6@32', 'one undo');
moveNotes([1, 4], -4, 0);                                 // with an unselected note between them
assert.equal(starts(), '1@4 2@12 4@20 6@32');
group();
moveNotes([1, 2], 0, 7);
assert.deepEqual(state.notes.filter(n => n.type === 'note').map(n => n.oct), [1, 1, 0, 0]);
group();
moveNotes([1, 4], 0, -2);                                 // Ri goes under Sa: mandra Ni
assert.deepEqual([state.notes[1], state.notes[4]].map(n => [n.svaraIndex, n.oct]), [[6, -1], [2, 0]]);
group();
assert.equal(moveNotes([1, 2], 0, 0), false);
removeNotes([1, 4]);
assert.equal(starts(), '2@12 6@32');
group();
copyNotes([1, 4]);                                        // Ri . . Pa, the gap kept
state.notes.splice(0, state.notes.length, N(0)); state.hist = [];
assert.equal(paste(0, 0).filter(n => n.type === 'note').length, 2);
assert.equal(starts(), '0@0 1@8 4@24');

// Chukki: on a note, on a rest, never on a danta; it grows inside its section.
two();
assert.equal(toggleChukki(0), true);                       // S bindu -> bindu with chukki
assert.equal(state.notes[0].dur, 1.5);
assert.equal(state.notes[0].dot, true);
assert.equal(gaAt(), 32, 'section 2 has not moved');
assert.equal(toggleChukki(0), true);                       // again: off
assert.equal(state.notes[0].dur, 1);
assert.equal(state.notes[0].dot, false);
two();
assert.equal(toggleChukki(2), true);                       // a bindu rest gets one too
assert.equal(state.notes[2].dur, 1.5);
assert.equal(gaAt(), 32);
const restEntries = rowsOf()[0].boxes[0].entries.filter(e => e.index === 2);
assert.equal(restEntries.length, 1, 'a dotted rest is drawn as ONE rest');
assert.equal(restEntries[0].note.dot, true, '...carrying its chukki');
assert.ok((restMark(10, 'rest_symbol_1', '#000', true).match(/<circle/g) || []).length === 1, 'restMark draws the dot');
state.notes.splice(0, state.notes.length, { ...N(0), sym: 'danta', dur: 0.125 });
assert.equal(toggleChukki(0), false, 'danta takes no chukki');
state.notes.splice(0, state.notes.length, N(0), N(1), N(2), N(3), N(4));
assert.equal(toggleChukki(0), false, 'a full section has no room for it');

// A note dropped ON a rest takes the rest's place: inside a guru rest it starts
// right there, and the silence after it is what makes room.
state.notes.splice(0, state.notes.length, N(0), { type: 'rest', sym: 'rest_5', dur: 2 }, N(1), N(2), N(3));
state.hist = [];
assert.equal(placeAt(N(4), 16), true);                      // the middle of the guru rest
assert.deepEqual(svis(), [0, 'r', 4, 1, 2, 3]);
assert.equal(gaAt(), 32, 'the next section has not moved');
// Your case: a bindu dropped on a short rest right before a note slides back
// into the longer silence before it instead of being refused.
state.notes.splice(0, state.notes.length, { ...N(1), dur: 1.5, dot: true }, R(), { type: 'rest', sym: 'rest_2', dur: 0.5 }, N(3), N(2), N(3), N(4), N(5));
assert.equal(placeAt(N(4), 20), true);
assert.deepEqual(svis(), [1, 4, 'r', 3, 2, 3, 4, 5]);   // Pa at 12, Ma still at 24
assert.equal(gaAt(), 32);

// Copy section 1, paste after section 2: a whole section goes in between, and
// section 2's music and the marks after it move along by exactly one section.
two();
state.bars = [{ id: 'm', unit: 40, kind: 'open', count: 2 }];
state.breaks = [2];
assert.equal(copySection(0), true);
assert.equal(paste(32), true);
assert.deepEqual(svis(), [0, 1, 'r', 'r', 2, 3, 4, 5, 0, 1, 'r', 'r']);
assert.deepEqual(state.bars.map(b => b.unit), [40]);        // inside section 2: unmoved
assert.deepEqual(state.breaks, [3]);                         // after the paste: one later
assert.equal(paste(0), true);                         // after section 1, before 2
assert.deepEqual(svis().slice(4, 8), [0, 1, 'r', 'r']);
assert.equal(gaAt(), 64, 'section 2 moved exactly one section on');
undo();
assert.equal(gaAt(), 32, 'undo takes the paste back');
state.notes.splice(0, state.notes.length, N(0), N(1));      // a part-full last section
assert.equal(copySection(0), true);
assert.equal(paste(0), true);
assert.deepEqual(svis(), [0, 1, 'r', 'r', 0, 1, 'r', 'r'], 'padded to a whole section');
// An empty section you picked (a new row past the music, or one all rests)
// is filled by the paste, not skipped.
two();
assert.equal(copySection(0), true);
assert.equal(paste(96), true);                         // the 4th section: empty, past the music
assert.deepEqual(svis(), [0, 1, 'r', 'r', 2, 3, 4, 5, 'r', 'r', 'r', 'r', 0, 1, 'r', 'r']);
assert.equal(paste(64), true);                         // the 3rd: all rests now, filled in place
assert.deepEqual(svis(), [0, 1, 'r', 'r', 2, 3, 4, 5, 0, 1, 'r', 'r', 0, 1, 'r', 'r']);
two();
assert.equal(copyItem(0), true);
assert.ok(paste(64));                                  // one note into an empty section: its start
assert.deepEqual(svis(), [0, 1, 'r', 'r', 2, 3, 4, 5, 0]);

// One symbol: copy S, paste after R — it goes into section 1's silence; the
// pasted note is returned so the next paste follows it. A rest copies too.
two();
assert.equal(copyItem(0), true);
let [pasted] = paste(0, 1);
assert.ok(pasted && pasted.svaraIndex === 0);
assert.deepEqual(svis(), [0, 1, 0, 'r', 2, 3, 4, 5]);
assert.equal(gaAt(), 32, 'section 2 has not moved');
[pasted] = paste(0, state.notes.indexOf(pasted));          // chained: after the pasted one
assert.deepEqual(svis(), [0, 1, 0, 0, 2, 3, 4, 5]);
assert.equal(paste(0, 3), false, 'section 1 is full now: refused');
two();
assert.equal(copyItem(0), true);
assert.equal(paste(32), false, 'section 2 is full: refused, nothing pushed');
assert.deepEqual(svis(), [0, 1, 'r', 'r', 2, 3, 4, 5]);
assert.ok(paste(0));                                     // no note selected: after section 1's last note
assert.deepEqual(svis(), [0, 1, 0, 'r', 2, 3, 4, 5]);
state.notes.splice(0, state.notes.length, { type: 'rest', sym: 'rest_symbol_1', dur: 1 }, N(1));
assert.equal(copyItem(0), true);                         // a rest copies too
assert.ok(paste(0, 1));
assert.deepEqual(svis(), ['r', 1, 'r']);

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
