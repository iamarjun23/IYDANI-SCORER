// The tester activity log records keys, clicks and the score once switched on.
//   npx electron . --remote-debugging-port=9335 --user-data-dir=<dir>
//   node tests/activity.smoke.mjs 9335 <dir>
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from './cdp.mjs';

const dir = process.argv[3];
if (!dir) throw new Error('pass the --user-data-dir the app was started with');
const { socket, command, evaluate } = await connect(9335);

const was = await evaluate('window.hamsleka.activity.isOn()');
await evaluate('window.hamsleka.activity.setOn(true)');
const key = (type, k, code) => command('Input.dispatchKeyEvent', { type, key: k, code, text: type === 'keyDown' ? k : undefined });
for (const [k, code] of [['a', 'KeyA'], ['s', 'KeyS']]) { await key('keyDown', k, code); await key('keyUp', k, code); }
await evaluate(`document.querySelector('[data-menu="Help"]').click()`);
await evaluate(`document.querySelector('[data-act="activityToggle"]')?.textContent.startsWith('✓')`).then(t => { if (!t) throw new Error('Help menu does not tick "Record my activity"'); });
await evaluate('new Promise(r => setTimeout(r, 3500))');
if (!was) await evaluate('window.hamsleka.activity.setOn(false)');
socket.close();

const actDir = join(dir, 'activity');
const events = readdirSync(actDir).filter(f => f.endsWith('.jsonl'))
  .flatMap(f => readFileSync(join(actDir, f), 'utf8').trim().split('\n').map(l => JSON.parse(l)));
const has = (pred, what) => { if (!events.some(pred)) throw new Error('not recorded: ' + what); console.log('  ok ', what); };
has(e => e.type === 'recording-on', 'switching recording on');
has(e => e.type === 'key' && e.key === 'a', 'the key "a"');
has(e => e.type === 'click' && /Help/.test(e.on), 'the click on Help');
console.log(`activity: ${events.length} events in ${actDir}`);
