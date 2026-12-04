// A live check of dragging notes on the staff, driven through the running app.
//
//   npx electron . --remote-debugging-port=9335 --user-data-dir=<scratch>
//   node tests/note-drag-ui.smoke.mjs 9335
//
// tests/note-drag.test.mjs covers placeAt() and the y -> rung snap. This covers
// the part a player meets first: whether pressing a note picks it up at all
// (a hollow head is fill="none", and once took the pointer only on its ring),
// and that a note grabbed by its stem keeps its pitch when moved sideways.

import { connect } from './cdp.mjs';

const { socket, command, evaluate, mouse, wait } = await connect('9335');

let checks = 0;
const is = (a, b, m) => {
  checks += 1;
  if (a !== b) throw new Error(`${m}\n  expected ${b}\n  actual   ${a}`);
};
const ok = (v, m) => { checks += 1; if (!v) throw new Error(m); };

const wait2 = () => wait(250);
const pitches = () => evaluate(`(async()=>{const {state}=await import('./state.js');
  return state.notes.filter(n=>n.type==='note').map(n=>n.svaraIndex+':'+n.oct).join(' ')})()`);
const reset = async () => {
  await evaluate(`(async()=>{const s=await import('./score.js');s.clearAll();
    for (const i of [0,1,2,3,4,5,6]) s.addNote(i,{playSound:false});
    // addNote() renders on the next frame, which a background window may never get.
    (await import('./notation.js')).render();})()`);
  await wait(300);
};
// Where to press on note i: its head's centre, or partway up its stem.
const point = (i, where) => evaluate(`(()=>{
  const g=document.querySelector('#score .glyph[data-kind="note"][data-src="${i}"]');
  const h=g.querySelector('circle, polygon').getBoundingClientRect();
  const s=g.querySelector('line').getBoundingClientRect();
  return ${JSON.stringify(where)}==='head'
    ? {x:h.x+h.width/2, y:h.y+h.height/2}
    : {x:s.x+s.width/2, y:s.y+s.height/2};
})()`);
async function drag(from, to) {
  await mouse('mouseMoved', from.x, from.y, { buttons: 0 });
  await mouse('mousePressed', from.x, from.y);
  for (let k = 1; k <= 8; k++) {
    await mouse('mouseMoved', from.x + (to.x - from.x) * k / 8, from.y + (to.y - from.y) * k / 8);
    await wait(15);
  }
  await mouse('mouseReleased', to.x, to.y);
  await wait2();
}

// A window behind others gets no input from CDP.
await command('Page.bringToFront');

const START = '0:0 1:0 2:0 3:0 4:0 5:0 6:0';
for (const where of ['head', 'stem']) {
  for (let i = 0; i < 7; i++) {
    await reset();
    is(await pitches(), START, 'reset');
    const from = await point(i, where);
    const last = await point(6, 'head');
    // Sideways only, to just past the last note's middle: the note moves to the
    // end of the music and keeps its pitch.
    await drag(from, { x: last.x + 6, y: from.y });
    const want = START.split(' ').filter((_, k) => k !== i);
    want.push(`${i}:0`);
    is(await pitches(), i === 6 ? START : want.join(' '),
      `note ${i} grabbed by its ${where} and moved sideways`);
  }
}

socket.close();
console.log(`note-drag-ui: ${checks} checks passed`);
