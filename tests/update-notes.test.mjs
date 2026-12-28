// A compulsory update is recognised whatever shape the notes arrive in.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { isCriticalUpdate, notesOf } = require('../src/release-notes.js');

assert.equal(isCriticalUpdate({ releaseNotes: '<li>fix: [critical] save</li>' }), true);
assert.equal(isCriticalUpdate({ releaseNotes: [
  { version: '1.0.1', note: '<p>tidy</p>' },
  { version: '1.0.0', note: '<p>[SECURITY] links</p>' },
] }), true);
assert.equal(isCriticalUpdate({ releaseNotes: [{ version: '1.0.0', note: 'critical path' }] }), false);
assert.equal(isCriticalUpdate({}), false);
assert.equal(notesOf({ releaseNotes: '<ul><li>a &amp; b</li></ul>' }), '• a & b');
