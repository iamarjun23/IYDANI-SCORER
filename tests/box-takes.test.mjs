// Takes, as Logic records them: Rec runs from a box until Stop, over as many
// boxes as you play into; nothing is drawn while you play, and Stop puts the
// pass in place of those boxes. Every pass is kept; one is picked.
import assert from 'node:assert/strict';
const el = new Proxy(function () {}, {
  get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el),
  set: () => true,
  apply: () => el,
});
globalThis.document = new Proxy({}, { get: () => el, set: () => true });
const { state } = await import('../src/renderer/state.js');
const { beginBoxTake, finishBoxTake, pickTake, dropTake, startTakeAt, entryBeatMs } = await import('../src/renderer/score.js');
const { boxUnits } = await import('../src/renderer/timesig.js');
const { safeScore } = await import('../src/renderer/config.js');
const { padRests } = await import('../src/renderer/notation.js');
const { undo } = await import('../src/renderer/history.js');

const N = (svi, dur = 1) => ({ type: 'note', svaraIndex: svi, oct: 0, head: 'o', sym: 'bindu', dot: false, dur });
const R = (dur = 1) => ({ type: 'rest', sym: 'rest_symbol_1', dur });
const cap = boxUnits();
assert.equal(cap, 32, 'a 4/4 box: four bindus');
const sv = ns => ns.map(n => (n.type === 'rest' ? 'r' : n.svaraIndex));
const svis = () => sv(state.notes);
const box = k => svis().slice(4 * k, 4 * k + 4);
const units = ns => ns.reduce((u, n) => u + Math.round(n.dur * 8), 0);
// The notes only, plus the total length: rests may be grouped either way.
const shape = ns => sv(ns).filter(x => x !== 'r').join() + ' / ' + units(ns);
state.notes.splice(0, state.notes.length, ...[0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2].map(s => N(s)));
state.hist = []; state.boxTakes = {};

// Pass 1 from box 2, played over five beats: it runs on into box 3.
beginBoxTake(cap);
state.notes.push(N(5), N(6, 2), N(4, 2));             // as the metronome entry appends it
assert.equal(shape(state.recView()), '0,0,0,0,1,1,1,1,2,2,2,2 / 96',
  'while recording: the sheet as it was — the pass shows only on Stop');
state.notes.push(R(2));                                // silence before Stop claims nothing
assert.equal(finishBoxTake(), true);
assert.equal(state.recView, null, 'the live view is put away');
assert.equal(shape(state.notes), '0,0,0,0,5,6,4 / 96', 'boxes 2–3 hold the pass; box 1 untouched');
assert.equal(state.boxTakes[cap].span, 2, 'the take covers two boxes');
assert.equal(state.boxTakes[cap].takes.length, 2, 'Before, and take 1');
assert.deepEqual(sv(state.boxTakes[cap].takes[0]), [1, 1, 1, 1, 2, 2, 2, 2], 'Before: both boxes as they were');
assert.equal(state.hist.length, 1, 'one pass, one undo');

// Pass 2, one box long: kept at the same span; box 3 of it is rest.
beginBoxTake(cap);
state.notes.push(N(3), N(3), N(3), N(3));
finishBoxTake();
assert.equal(shape(state.notes), '0,0,0,0,3,3,3,3 / 96', 'take 2 on the sheet, box 3 silent');
assert.equal(state.boxTakes[cap].takes.length, 3);

// Pick: Before puts both boxes back; take 1 again.
assert.equal(pickTake(cap, 0), true);
assert.deepEqual(svis(), [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2]);
pickTake(cap, 1);
assert.equal(shape(state.notes), '0,0,0,0,5,6,4 / 96');
undo();
assert.deepEqual(box(1), [1, 1, 1, 1], 'undo takes the pick back');
assert.equal(state.boxTakes[cap].pick, 0);

// Pass 3, three boxes long: every earlier take goes on with what box 4 held.
state.notes.push(...[3, 3, 3, 3].map(s => N(s)));      // a box 4 of music after the takes
beginBoxTake(cap);
state.notes.push(...[6, 6, 6, 6, 6, 6, 6, 6, 6].map(s => N(s)));
finishBoxTake();
const e = state.boxTakes[cap];
assert.equal(e.span, 3);
assert.deepEqual(sv(e.takes[0]), [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3], 'Before now includes box 4 as it was');
assert.deepEqual(svis().slice(0, 4), [0, 0, 0, 0], 'box 1 never moves');
assert.deepEqual(svis().slice(4, 13), [6, 6, 6, 6, 6, 6, 6, 6, 6]);
pickTake(cap, 0);
assert.deepEqual(svis(), [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3], 'Before puts all three boxes back');

// Delete one; keep only one.
dropTake(cap, 1);
assert.equal(e.takes.length, 3);
assert.equal(e.pick, 0, 'the picked one is still picked');
dropTake(cap, 2, true);
assert.equal(state.boxTakes[cap], undefined, 'keep only: the list goes');
assert.deepEqual(svis().slice(4, 13), [6, 6, 6, 6, 6, 6, 6, 6, 6], 'and that take is on the sheet');

// A pass with nothing played files nothing.
const before = svis();
beginBoxTake(0);
state.notes.push(R(4));
assert.equal(finishBoxTake(), false);
assert.deepEqual(svis(), before);

// After the music: straight in, no "Before".
const n0 = state.notes.length;
beginBoxTake(Math.ceil(state.notes.reduce((u, n) => u + n.dur * 8, 0) / cap) * cap);
state.notes.push(N(4), N(4));
finishBoxTake();
assert.deepEqual(svis().slice(n0, n0 + 2), [4, 4]);
assert.equal(Object.values(state.boxTakes).pop().orig, false);

// As Logic ends a region at the bar line after Stop: one note, Stop 9 beats
// in — the take runs to the end of box 3, not just the note's box.
{
  const total = () => state.notes.reduce((u, n) => u + Math.round(n.dur * 8), 0);
  const end = Math.ceil(total() / cap) * cap;
  state.metroOn = true; state.fill = 'metro';
  beginBoxTake(end);
  startTakeAt(performance.now() - 9 * entryBeatMs());   // recording opened 9 beats ago
  state.notes.push(...padRests(end - total(), total() % 8), N(5));   // the entry's silence up to the box line, then the note
  finishBoxTake();
  state.metroOn = false;
  assert.equal(total() - end, 3 * cap, 'stopped in box 3: the take runs to its box line');
  assert.equal(Object.values(state.boxTakes).pop().span, 3);
}

// HUMAN TIMING: the grid is read from the playing.
{
  const { humanOnsets } = await import('../src/renderer/score.js');
  const fit = (ons, danta = 125) => humanOnsets(ons, danta);
  assert.deepEqual(fit([0.3, 7.5, 16.6, 23.4]), [0, 8, 16, 24], 'on the beat');
  assert.deepEqual(fit([0.2, 4.4, 7.7, 12.3, 16.4]), [0, 4, 8, 12, 16], 'half beats');
  assert.deepEqual(fit([0.2, 7.6, 16.3, 20.4, 24.2, 31.8]), [0, 8, 16, 20, 24, 32], 'one off-beat note stays off the beat');
  assert.deepEqual(fit([0.1, 2.2, 3.8, 6.1, 8.2]), [0, 2, 4, 6, 8], 'quarter beats');
  assert.deepEqual(fit([0.1, 1.1, 2, 2.9, 8.2]), [0, 1, 2, 3, 8], 'a run of dantas is kept');
  assert.deepEqual(fit([0, 9.4, 16.3, 22.8], 62), [0, 8, 16, 24], 'fast tempo: 90 ms off is still the beat');
  assert.deepEqual(fit([]), []);

  // Through Stop: lined up, finger lifts closed, a real pause kept, raw edges kept.
  const total = () => state.notes.reduce((u, n) => u + Math.round(n.dur * 8), 0);
  const base = Math.ceil(total() / cap) * cap;
  state.notes.push(...padRests(base - total(), total() % 8));
  beginBoxTake(base);
  let u = 0;
  for (const [s, on, off] of [[1, 0.2, 7.1], [2, 8.7, 14.6], [3, 15.6, 19.8]]) {
    const a = Math.round(on), b = Math.round(off);
    state.notes.push(...padRests(a - u, u % 8), { ...N(s, (b - a) / 8),
      take: { id: 'h', from: base, on: base + on, off: base + off, at: base + a } });
    u = b;
  }
  finishBoxTake();
  const got = [];
  let at = -base;
  for (const n of state.notes) { if (at >= 0 && n.type === 'note') got.push([n.svaraIndex, at, n.dur * 8]); at += Math.round(n.dur * 8); }
  assert.deepEqual(got, [[1, 0, 8], [2, 8, 8], [3, 16, 4]]);
  const { quantizeRange } = await import('../src/renderer/score.js');
  quantizeRange(base, base + cap, 1);
  assert.deepEqual(state.notes.filter(n => n.type === 'note').slice(-3).map(n => n.dur * 8), [7, 6, 4], 'off: as played');
}

// From a file: kept, bounded, junk dropped.
const f = safeScore({ boxTakes: { 32: { takes: [[N(1)], 'x', [N(2)]], pick: 1, orig: true, span: 2 }, abc: { takes: [[N(1)]] }, 64: { takes: 'no' } } });
assert.deepEqual(Object.keys(f.boxTakes), ['32']);
assert.equal(f.boxTakes[32].takes.length, 2);
assert.equal(f.boxTakes[32].span, 2);
assert.equal(safeScore({ boxTakes: { 0: { takes: [[N(1)]], span: -3 } } }).boxTakes[0].span, 1);
console.log('box-takes: ok');
