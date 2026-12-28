// Tester activity log. With the tester's consent (asked once, switchable in the
// Help menu), everything they do in the app is written to
// <userData>/activity/<date>.jsonl: keys, clicks, notes played, typed values, files
// opened and saved (with their contents), the score they are working on, and every
// error. log-upload.js sends those files to the owner once a minute.
// Nothing is recorded until the tester says yes.
const { app, dialog, ipcMain, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createUploader } = require('./log-upload');

const DIR = path.join(app.getPath('userData'), 'activity');
const SETTINGS = path.join(DIR, 'settings.json');
const LAUNCH = crypto.randomUUID();
const MAX_BATCH_CHARS = 8e6;

let enabled = null; // null = not asked yet
try { enabled = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).enabled ?? null; } catch { /* first run */ }

function setEnabled(on) {
  enabled = !!on;
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(SETTINGS, JSON.stringify({ enabled, decided: new Date().toISOString() }));
  } catch { /* the choice still holds for this run */ }
  record([{ t: Date.now(), type: enabled ? 'recording-on' : 'recording-off' }], true);
  return enabled;
}

function record(events, force = false) {
  if (!(enabled || force) || !Array.isArray(events) || !events.length) return;
  const stamp = { launch: LAUNCH, v: app.getVersion() };
  const text = events.map((e) => JSON.stringify({ ...stamp, ...e })).join('\n') + '\n';
  if (text.length > MAX_BATCH_CHARS) return;
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(path.join(DIR, `${new Date().toISOString().slice(0, 10)}.jsonl`), text);
  } catch { /* disk full or read-only: drop the batch */ }
}

// `send` is access.sendLog. The first run soon after the start brings in what
// the last run could not send, a crash included.
function startUpload(send) {
  const upload = createUploader({ dir: DIR, send });
  const run = () => upload(() => enabled === true);
  setTimeout(run, 5e3);
  setInterval(run, 60e3);
}

// A file the tester saved or exported: its name and size, and the content too
// when it is text (scores, SVG) and not huge.
function recordSavedFile(file, how) {
  try {
    const size = fs.statSync(file).size;
    const text = /\.(json|svg|xml|musicxml)$/i.test(file) && size < 2e6;
    record([{ t: Date.now(), type: 'file-saved', how, name: path.basename(file), size,
      ...(text ? { content: fs.readFileSync(file, 'utf8') } : {}) }]);
  } catch { /* the file went somewhere unreadable */ }
}

// Asks once, on the first launch after install, before anything is recorded.
async function askConsent(win) {
  if (enabled !== null || win.isDestroyed()) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'Help improve IYDANI',
    message: 'Record what you do in IYDANI for DNG Studios?',
    detail: 'This test build can record everything you do in this app: the keys you press, '
      + 'the notes you play, what you click and type, the files you open and save (including their contents), '
      + 'and any errors. It is saved on this computer and sent to DNG Studios so problems '
      + 'can be found and fixed. Nothing outside IYDANI is recorded.\n\n'
      + 'You can turn this off at any time: Help → Record my activity.',
    buttons: ['Allow recording', "Don't record"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  setEnabled(response === 0);
}

function installActivityLog(win) {
  win.webContents.once('did-finish-load', () => {
    record([{ t: Date.now(), type: 'launch', platform: process.platform, electron: process.versions.electron }]);
    askConsent(win);
  });
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') {
      record([{ t: Date.now(), type: 'console', level: e.level, message: e.message,
        where: e.sourceId ? `${path.basename(e.sourceId)}:${e.lineNumber}` : '' }]);
    }
  });
  win.webContents.on('render-process-gone', (_e, d) => record([{ t: Date.now(), type: 'crash', ...d }]));
  win.on('unresponsive', () => record([{ t: Date.now(), type: 'unresponsive' }]));
}

function registerActivityIpc() {
  ipcMain.on('activity:log', (_e, events) => record(events));
  ipcMain.handle('activity:status', () => enabled === true);
  ipcMain.handle('activity:set', (_e, on) => setEnabled(on));
  ipcMain.handle('activity:open-folder', () => {
    fs.mkdirSync(DIR, { recursive: true });
    return shell.openPath(DIR);
  });
}

module.exports = { installActivityLog, registerActivityIpc, recordSavedFile, startUpload, recordError: (where, err) =>
  record([{ t: Date.now(), type: 'error', where, message: err?.stack || String(err) }]) };
