// The 14 expression marks: all present, drawn in ink only, and kept by a load.
import assert from 'node:assert/strict';
import { MARKS, markSVG, safeScore } from '../src/renderer/config.js';

assert.equal(Object.keys(MARKS).length, 14);
for (const [k, m] of Object.entries(MARKS)) {
  assert.ok(m.kn && m.en, `${k} has both names`);
  assert.ok(!/white|#fff/i.test(m.svg), `${k} is never painted white`);
  assert.match(markSVG(k, 24), /^<svg[^>]*viewBox="0 0 24 24"/);
}

const d = safeScore({ texts: [
  { x: 10, y: 20, mark: 'chimmu', size: 2 },
  { x: 1, y: 2, mark: 'nope' },              // unknown mark, no text: dropped
  { x: 3, y: 4, text: 'hi' },
] });
assert.deepEqual(d.texts, [
  { x: 10, y: 20, size: 2, mark: 'chimmu' },
  { x: 3, y: 4, size: 1, text: 'hi' },
]);
console.log('marks: ok');
