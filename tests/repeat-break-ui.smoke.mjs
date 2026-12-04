// A live check of the two staff drags that had only model tests: repeat
// braces (palette -> pair, move, click to select/cycle, throw off the sheet)
// and break badges (move to another division, throw off the sheet). Real,
// trusted pointer events through a running app, like section-ui.smoke.mjs.
//
//   npx electron . --remote-debugging-port=9335 --user-data-dir=<tmp>
//   node tests/repeat-break-ui.smoke.mjs 9335

import { connect } from './cdp.mjs';

const { socket, command, evaluate, mouse, wait } = await connect('9335');
// Press, travel in steps (a drag must pass the click slop), release.
async function drag(from, to, steps = 8) {
  await mouse('mouseMoved', from.x, from.y);
  await mouse('mousePressed', from.x, from.y);
  for (let i = 1; i <= steps; i++) {
    await mouse('mouseMoved', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await wait(16);
  }
  await mouse('mouseReleased', to.x, to.y);
  await wait(120);
}
async function click(p) {
  await mouse('mouseMoved', p.x, p.y);
  await mouse('mousePressed', p.x, p.y);
  await mouse('mouseReleased', p.x, p.y);
  await wait(120);
}
// Centre of the first element matching `sel` (scrolled into view first).
// Never scrolls: measuring a drop target must not move the thing about to be
// pressed. The score is two rows and is scrolled to the top once, below.
const centre = sel => evaluate(`(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width || r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
})()`);

let checks = 0;
const is = (a, b, m) => {
  checks += 1;
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}\n  expected ${JSON.stringify(b)}\n  actual   ${JSON.stringify(a)}`);
};
const ok = (v, m) => is(!!v, true, m);
const S = expr => evaluate(`(async () => { const { state } = await import('./state.js'); return ${expr}; })()`);

// A clean score of 32 bindus: eight CHATUSRA divisions, two rows.
await evaluate(`(async () => {
  const { state } = await import('./state.js');
  const { render } = await import('./notation.js');
  state.notes = Array.from({ length: 32 }, (_, i) => ({ type: 'note', svaraIndex: i % 7, oct: 0, head: 'auto', sym: 'bindu', dot: false, dur: 1, deco: null }));
  state.bars = []; state.breaks = []; state.lastBreak = null; state.selBar = null; state.tool = null;
  render();
  document.querySelector('.stage').scrollTop = 0;
})()`);
await wait(200);

// ---------- repeats ----------
// The Repeats palette may be a collapsed section of the Tools rail.
await evaluate(`(() => {
  const g = document.getElementById('repeatGrid');
  const sec = g && g.closest('details'); if (sec) sec.open = true;
})()`);
const brace = await centre('#repeatGrid [data-rcount]');
ok(brace, 'the palette shows a repeat brace');
const div3 = await centre('#score .boxhit[data-ord="2"]');
ok(div3, 'division 3 has a hit rect');
await drag(brace, div3);
let bars = await S('state.bars.map(b => ({ kind: b.kind, unit: b.unit, count: b.count }))');
is(bars.length, 2, 'palette brace dropped on the staff writes a PAIR');
is(bars.map(b => b.kind).sort(), ['close', 'open'], 'the pair is one open and one close');
const openUnit = bars.find(b => b.kind === 'open').unit;
ok(openUnit >= 2 * 4 * 8 && openUnit < 3 * 4 * 8, `the open lands inside division 3 (unit ${openUnit})`);
is(await evaluate(`document.querySelectorAll('#score .repmark').length`), 2, 'both marks are drawn');

// Move the open brace back into division 2.
const openMark = await centre('#score .repmark[data-kind="open"]');
const div2 = await centre('#score .boxhit[data-ord="1"]');
await drag(openMark, div2);
const moved = await S(`state.bars.find(b => b.kind === 'open').unit`);
ok(moved < openUnit && moved >= 4 * 8, `dragging the open brace left moves it (${openUnit} -> ${moved})`);
is(await S('state.bars.length'), 2, 'moving a brace keeps the pair');

// Click selects, a second click cycles x2 -> x3.
const markNow = await centre('#score .repmark[data-kind="open"]');
await click(markNow);
const openId = await S(`state.bars.find(b => b.kind === 'open').id`);
is(await S('state.selBar'), openId, 'clicking a brace selects it');
await click(await centre('#score .repmark[data-kind="open"]'));
is(await S(`state.bars.find(b => b.kind === 'open').count`), 3, 'clicking the selected brace cycles x2 -> x3');

// Throw it off the sheet.
const sheetLeft = await evaluate(`(() => { const r = document.querySelector('.sheet').getBoundingClientRect(); return { x: r.left - 40, y: r.top + 200 }; })()`);
await drag(await centre('#score .repmark[data-kind="open"]'), sheetLeft);
is(await S(`state.bars.some(b => b.id === ${JSON.stringify(openId)})`), false, 'a brace dragged off the sheet is discarded');

// ---------- breaks ----------
await evaluate(`(async () => {
  const { state } = await import('./state.js');
  const { render } = await import('./notation.js');
  state.bars = []; state.selBar = null; state.breaks = [2]; state.lastBreak = 2;
  render();
})()`);
await wait(200);
const badge = await centre('#score .brkmark');
ok(badge, 'a break draws its badge');
const div6 = await centre('#score .boxhit[data-ord="5"]');
await drag(badge, div6);
is(await S('state.breaks'), [5], 'dragging a badge onto division 6 moves the break there');
is(await S('state.lastBreak'), 5, 'the moved break is the current one');
await drag(await centre('#score .brkmark'), sheetLeft);
is(await S('state.breaks'), [], 'a badge dragged off the sheet removes the break');

console.log(`repeat-break-ui: ${checks} checks passed`);
socket.close();
