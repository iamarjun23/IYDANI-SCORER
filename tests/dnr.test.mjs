// DNR: the same score drawn with svara letters instead of golis. Placement is
// measured off the notation author's picture; see
// docs/superpowers/specs/2026-12-23-dnr-notation-design.md.

const el = new Proxy(function () {}, {
  get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el),
  set: () => true,
  apply: () => el,
});
globalThis.document = new Proxy({}, { get: () => el, set: () => true });

const assert = (await import('node:assert/strict')).default;
const { state } = await import('../src/renderer/state.js');
const { TOPY, BOTY, STAFF, GOLI_R, NOTE_SCALE, SCRIPTS } = await import('../src/renderer/config.js');
const { rowSVG, scoreRows, rowExtent, headY, noteY, stemDown, dnrLetter, dnrOct } = await import('../src/renderer/notation.js');
const { pitchAtY, dropSvara } = await import('../src/renderer/note-drag.js');
const { soundArt } = await import('../src/renderer/palettes.js');
const { loadSettings, setSetting } = await import('../src/renderer/settings.js');

const N = (svaraIndex, oct = 0, head = 'o', sym = 'bindu', dur = 1) =>
  ({ type: 'note', svaraIndex, oct, head, sym, dot: false, dur });
const draw = (...notes) => {
  state.notes.splice(0, state.notes.length, ...notes);
  return rowSVG(scoreRows()[0], null, null, false);
};
const letters = svg => [...svg.matchAll(/<text[^>]*>([^<]*)/g)].map(m => m[1]);
const goli = new RegExp(`<circle[^>]*r="${(GOLI_R * NOTE_SCALE).toFixed(2)}"`);

// DNG is the default and draws golis.
loadSettings();
assert.equal(state.sys, 'DNG');
const before = draw(N(0), N(1), N(2, 1), N(3, -1));
assert.match(before, goli);
assert.ok(before.includes(STAFF.greenFill));

state.sys = 'DNR';
state.lang = 'en';
let svg = draw(N(0), N(1), N(2, 1), N(3, -1));
assert.deepEqual(letters(svg), ['S', 'R', 'G', 'm']);
assert.ok(!goli.test(svg), 'no goli in DNR');
assert.ok(!svg.includes(STAFF.greenFill), 'no green band');
const across = [...svg.matchAll(/<line x1="16" y1="([\d.]+)" x2="961"/g)].map(m => +m[1]);
assert.deepEqual(across, [TOPY, BOTY, 20.5, 166], 'two staff lines and two dotted rules');

// Every svara of a sthayi stands at one height, on its own side of the staff.
for (const oct of [-1, 0, 1]) {
  assert.equal(new Set([0, 1, 2, 3, 4, 5, 6].map(s => headY(s, oct))).size, 1);
}
assert.ok(headY(0, -1) > BOTY && headY(0, 0) < BOTY && headY(0, 0) > TOPY && headY(0, 1) < TOPY);
assert.deepEqual([-1, 0, 1].map(o => stemDown(0, o)), [false, false, true]);
// Sá closes a sthayi: it is the next one's Sa.
assert.equal(dnrOct(7, 0), 1);
assert.equal(headY(7, 0), headY(0, 1));

// Both tones of every pair read apart, in every script; Sa and Pa have one.
assert.equal([0, 1, 2, 3, 4, 5, 6].map(s => dnrLetter(s, 'o').text).join(''), 'SRGmPDN');
assert.equal([1, 2, 3, 5, 6].map(s => dnrLetter(s, 'f').text).join(''), 'rgMdn');
for (const lang of ['kn', 'hi', 'te', 'ta']) {
  state.lang = lang;
  assert.deepEqual(dnrLetter(1, 'f'), { text: SCRIPTS[lang][1], sub: '1' });
  assert.deepEqual(dnrLetter(1, 'o'), { text: SCRIPTS[lang][1], sub: '2' });
  assert.deepEqual(dnrLetter(3, 'o'), { text: SCRIPTS[lang][3], sub: '1' });  // shuddha Ma
  assert.deepEqual(dnrLetter(3, 'f'), { text: SCRIPTS[lang][3], sub: '2' });
  assert.equal(dnrLetter(0, 'o').sub, '');
  assert.equal(dnrLetter(4, 'o').sub, '');
}

// A crowded division shrinks its letters rather than running them together.
const size = s => +s.match(/<text[^>]*font-size="([\d.]+)"/)[1];
state.lang = 'kn';
const roomy = size(draw(N(1)));
const tight = size(draw(...Array.from({ length: 32 }, () => N(1, 0, 'o', 'danta', 0.125))));
assert.ok(tight < roomy, `${tight} < ${roomy}`);
state.lang = 'en';

// Rows stay one height whatever they hold, and nothing is outside the box.
const h = [N(0, -1), N(0), N(6, 1)].map(n => { draw(n); return rowExtent(scoreRows()[0]).height; });
assert.deepEqual(h, [151, 151, 151]);

// Dragging: height picks the sthayi, the svara stays.
for (const oct of [-1, 0, 1]) assert.deepEqual(pitchAtY(headY(4, oct), 4), { svi: 4, oct });
assert.equal(pitchAtY(-500, 2).oct, 1);
assert.equal(pitchAtY(500, 2).oct, -1);
// A palette symbol takes the last svara written, or Sa on an empty sheet.
state.notes.splice(0, state.notes.length, N(5));
assert.equal(dropSvara({ sym: 'bindu' }), 5);
assert.equal(dropSvara({ from: 0 }), 5);
state.notes.splice(0);
assert.equal(dropSvara({ sym: 'bindu' }), 0);

// The palette's Bindu to Maguru tiles show the letter that drop would write.
const SYMS = ['bindu', 'vasu', 'praya', 'danta', 'guru', 'Maguru'];
for (const s of SYMS) assert.deepEqual(letters(soundArt(s, 'o')), ['S']);
state.notes.splice(0, state.notes.length, N(1));
for (const s of SYMS) {
  assert.deepEqual([...letters(soundArt(s, 'o')), ...letters(soundArt(s, 'f'))], ['R', 'r']);
}
assert.ok(!goli.test(soundArt('bindu', 'f')), 'no goli in DNR');   // Maguru's ring is goli-sized

// Back to DNG, exactly as it was. An unknown saved value falls back to DNG.
setSetting('sys', 'nonsense');
assert.equal(state.sys, 'DNG');
assert.equal(draw(N(0), N(1), N(2, 1), N(3, -1)), before);
assert.equal(headY(3, 1), noteY(3, 1));
assert.match(soundArt('bindu', 'o'), goli);
assert.deepEqual(letters(soundArt('bindu', 'o')), []);
console.log('dnr: ok');
