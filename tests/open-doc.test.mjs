// Opening, importing and closing: no path may replace or drop unsaved work, and
// nothing of one score may be left on the next.
const el = new Proxy(function () {}, {
  get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el),
  set: () => true,
  apply: () => el,
});
globalThis.document = new Proxy({}, { get: () => el, set: () => true });
let asked = 0, answer = false;
globalThis.confirm = () => { asked++; return answer; };

const assert = (await import('node:assert/strict')).default;
const { state, docs, getActiveDoc, snapshot } = await import('../src/renderer/state.js');
const { openDoc, newDoc, closeDoc, loadDoc, saveDoc } = await import('../src/renderer/tabs.js');
const { presetDoc } = await import('../src/renderer/score.js');
const { safeScore } = await import('../src/renderer/config.js');
const { normaliseTala } = await import('../src/renderer/timesig.js');
const note = svaraIndex => ({ type: 'note', svaraIndex, oct: 0, head: 'o', sym: 'bindu', dur: 1 });

// The first document takes the untouched tab; the next opens beside work.
openDoc(presetDoc('twinkle'));
assert.equal(docs.length, 1);
newDoc();
state.notes = [note(0), note(1)];
state.texts = [{ x: 1, y: 1, size: 1, text: 'mine' }];
state.boxTakes = { 0: { takes: [[note(0)]], pick: -1, orig: false, span: 1 } };
state.raga = [false, true, true, true, false, true, true];
state.saMidi = 62;
openDoc({ notes: [note(4)], title: 'File', saMidi: 67 });
assert.equal(docs.length, 3, 'opened in its own tab');
assert.equal(docs[1].notes.length, 2, 'the unsaved work is still there');
assert.deepEqual([state.texts, state.boxTakes, state.raga], [[], {}, null], 'nothing of the old score is on the new one');
assert.equal(state.saMidi, 67);
loadDoc(1);
assert.equal(state.saMidi, 62, 'each tab keeps its own Sa');
assert.equal(state.texts[0].text, 'mine');

// Closing asks when there is something to lose, and No keeps everything.
closeDoc(1);
assert.equal(asked, 1);
assert.equal(docs.length, 3);
answer = true;
closeDoc(0);
assert.equal(docs.length, 2);
assert.equal(getActiveDoc(), 0, 'closing a tab on the left stays on the same score');
assert.equal(state.notes.length, 2);
newDoc();
asked = 0;
closeDoc(2);
assert.equal(asked, 0, 'an empty tab closes without a question');
assert.equal(state.title, 'File');

// Undo carries every per-score field.
saveDoc();
assert.deepEqual(Object.keys(JSON.parse(snapshot())).sort(),
  ['bars', 'boxQ', 'boxTakes', 'breaks', 'lastBreak', 'notes', 'numerals', 'raga', 'tala', 'texts', 'tonesOff']);

// Somebody else's file: no markup gets through, no unreadable pitch is drawn.
const d = safeScore({
  notes: [{ ...note(1), head: '"><img src=q>', sym: '"><b>' }, { type: 'note', dur: 2 }, { ...note(99) }, { ...note(3), oct: 9 }],
  bars: [{ id: '"><img>', unit: 0, kind: '"><img>' }],
});
assert.deepEqual([d.notes[0].head, d.notes[0].sym], ['auto', 'bindu']);
assert.deepEqual([d.notes[1].type, d.notes[1].dur, d.notes[2].type], ['rest', 2, 'rest'], 'silence of the same length');
assert.equal(d.notes[3].oct, 1);
assert.deepEqual([d.bars[0].id, d.bars[0].kind], [undefined, 'open']);
const t = normaliseTala({ key: 'x"<', label: '<img src=q>5', formula: '5' });
assert.ok(!/[<>"]/.test(t.key + t.label));
for (const k of ['twinkle', 'mandra', 'tara']) {
  const p = presetDoc(k), before = JSON.stringify(p.notes);
  assert.equal(JSON.stringify(safeScore(p).notes), before, 'the check changes nothing in a good score');
}

console.log('open-doc tests passed');
