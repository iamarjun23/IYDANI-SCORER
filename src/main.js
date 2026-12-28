const { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, screen, session, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { setupAutoUpdater } = require('./updater');
const activity = require('./activity-log');
const { ACCESS_URL, createAccess } = require('./access');

const isDev = !app.isPackaged;

// Null = no sign-in: a developer's `npm start`, unless a test names a server.
const accessUrl = isDev ? process.env.DNG_ACCESS_URL : ACCESS_URL;
const access = accessUrl ? createAccess({
  dir: app.getPath('userData'), url: accessUrl, version: app.getVersion(),
  platform: process.platform, computer: os.hostname(), fetch: net.fetch,
}) : null;

// Everything the app says goes to <userData>/logs/app.log as well as the
// console: the main process's console (the updater), its crashes, and the
// renderer's console and crashes, so a user's report can come with a file.
// ponytail: one rollover to app.old.log at 5 MB; a log library if that is ever too little.
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
const LOG_FILE = path.join(LOG_DIR, 'app.log');
try {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  if (fs.statSync(LOG_FILE, { throwIfNoEntry: false })?.size > 5e6) {
    fs.renameSync(LOG_FILE, path.join(LOG_DIR, 'app.old.log'));
  }
} catch { /* logging must never stop the app starting */ }

function logLine(source, level, text) {
  try {
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} [${source}] ${level}: ${text}\n`);
  } catch { /* disk full or read-only: drop the line */ }
}

for (const level of ['log', 'info', 'warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    const text = args.map((a) => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    logLine('main', level, text);
    if (level === 'error') activity.recordError('main', text);
  };
}
process.on('uncaughtException', (err) => { logLine('main', 'crash', err?.stack || String(err)); activity.recordError('main crash', err); });
process.on('unhandledRejection', (err) => { logLine('main', 'rejection', err?.stack || String(err)); activity.recordError('main rejection', err); });
logLine('main', 'info', `start ${app.getVersion()} electron ${process.versions.electron} ${process.platform}`);

// Note samples are served over their own scheme instead of being read with
// fetch() from file://, which Chromium refuses. Declaring it standard+secure
// also keeps it out of the way of the CSP's 'self'.
protocol.registerSchemesAsPrivileged([
  // corsEnabled: the page is file://, a different origin from dng://, and newer
  // Chromium (Electron 45) enforces CORS on that fetch where 33 did not.
  { scheme: 'dng', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// Only `<instrument folder>/<name>.wav` inside renderer/samples ever resolves —
// exactly two path segments, each matched against a strict pattern (no dots in
// the folder, so no `..`), and the joined path re-checked to sit directly in a
// folder of SAMPLE_DIR, so a crafted URL cannot walk out of it.
const SAMPLE_DIR = path.join(__dirname, 'renderer', 'samples');

function registerSampleProtocol() {
  protocol.handle('dng', (request) => {
    let parts;
    try {
      parts = decodeURIComponent(new URL(request.url).pathname).split('/').filter(Boolean);
    } catch {
      return new Response('bad request', { status: 400 });
    }
    const [dir, name] = parts;
    if (parts.length !== 2 || !/^[a-z0-9-]+$/.test(dir) || !/^[A-Za-z0-9_-]+\.wav$/.test(name)) {
      return new Response('not found', { status: 404 });
    }
    const file = path.join(SAMPLE_DIR, dir, name);
    if (path.dirname(path.dirname(file)) !== SAMPLE_DIR) {
      return new Response('not found', { status: 404 });
    }
    return net.fetch(pathToFileURL(file).toString()).then((res) => {
      // A file:// page has the opaque origin "null", so only '*' matches it.
      // These are the app's own public sample files.
      const headers = new Headers(res.headers);
      headers.set('Access-Control-Allow-Origin', '*');
      return new Response(res.body, { status: res.status, headers });
    });
  });
}


// The whole app is laid out for a 1600x1000 window; a smaller window shows that
// same layout scaled down, rather than a re-flowed one, so nothing moves, wraps
// or drops out in a mini window. Never scaled UP: a bigger window just has more
// room. Chromium zoom, so text, controls, the sheet and the piano all scale
// together (the sheet's true-size measure shrinks with it, by design).
const DESIGN_W = 1600;
const DESIGN_H = 1000;
const MIN_SCALE = 0.4; // ponytail: below this the text is unreadable; raise minWidth/minHeight if it matters
function scaleToWindow(win) {
  if (win.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  win.webContents.setZoomFactor(Math.max(MIN_SCALE, Math.min(1, w / DESIGN_W, h / DESIGN_H)));
}

// The editor, or the sign-in page in its place. The activity log asks its
// question over the editor, so it starts there, once per window.
const editorShown = new WeakSet();
function showPage(win, view) {
  if (win.isDestroyed()) return;
  if (view === 'open' && !editorShown.has(win)) {
    editorShown.add(win);
    activity.installActivityLog(win);
  }
  win.loadFile(path.join(__dirname, 'renderer', view === 'open' ? 'index.html' : 'gate.html'))
    .catch(() => {});   // replaced by the next page before it finished
}

function registerAccessIpc() {
  const settle = (e, result) => {
    if (result.view === 'open') showPage(BrowserWindow.fromWebContents(e.sender), 'open');
    return result;
  };
  ipcMain.handle('access:check', async (e) => settle(e, await access.check()));
  ipcMain.handle('access:request', async (e, details) => settle(e, await access.request(details)));
}

function createWindow() {
  // What the screen can actually show. 1600x1000 is larger than the whole
  // desktop on most laptops — a 1920x1080 panel at the 125% or 150% scaling
  // Windows picks for it is 1536x864 or 1280x720 — and a window opened past
  // the edge of the screen has its right-hand controls and its piano off it.
  const area = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    // The sheet is a 21 cm page — 794 CSS px at 96 dpi — and the chrome around
    // it is a 176 px tool rail plus the 460 px section rail. 1440 left the
    // staff being squeezed below true size the moment the roll widened the
    // right-hand side, so the default window is sized to hold the page at 100%
    // zoom with both rails open rather than to a round number.
    width: Math.min(1600, area.width),
    height: Math.min(1000, area.height),
    // A mini window is allowed: the app scales to it (scaleToWindow), 0.4 at
    // this size.
    minWidth: 640,
    minHeight: 400,
    backgroundColor: '#191919',
    title: 'IYDANI SCORER',
    // build/icon.png is what electron-builder stamps onto the EXE, but it is
    // NOT inside the asar (the files list is src/** only), so the window icon
    // has to point at the copy that ships with the renderer.
    icon: path.join(__dirname, 'renderer', 'brand', 'iydani-icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
      spellcheck: false,
      webSecurity: true,
      // Playback and the metronome schedule on a 25 ms timer. Chromium slows
      // timers in a window that is not in front, and a late pump plays the
      // note AND its click late together — measured 41 ms on one beat with the
      // window behind another. A music app has to keep time in the background.
      backgroundThrottling: false,
    },
  });

  // A screen with no room to spare gets all of it.
  if (area.width < 1600 || area.height < 1000) win.maximize();

  const view = access ? access.view() : 'open';
  showPage(win, view);
  // Signed in: the editor opens without waiting for the Sheet, and gives way to
  // the blocked page if that is the answer. Leaving it autosaves the score.
  if (access && view === 'open') {
    access.check().then((r) => { if (r.view !== 'open') showPage(win, r.view); });
  }
  win.on('resize', () => scaleToWindow(win));
  win.webContents.on('did-finish-load', () => scaleToWindow(win));
  win.webContents.on('console-message', (e) => {
    const where = e.sourceId ? ` (${path.basename(e.sourceId)}:${e.lineNumber})` : '';
    logLine('renderer', e.level, e.message + where);
  });
  win.webContents.on('render-process-gone', (_e, details) => logLine('renderer', 'crash', JSON.stringify(details)));
  win.on('unresponsive', () => logLine('renderer', 'warn', 'window unresponsive'));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // The editor never navigates itself. Every file:// URL shares the origin
  // "null", so an origin check let a dropped file replace the editor.
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (url.startsWith('http://') || url.startsWith('https://')) shell.openExternal(url);
  });

  // DevTools is opened by hand in dev, not at launch. The application menu is
  // null, so the accelerator Electron's default menu would supply is gone too
  // and has to be bound here.
  if (isDev) {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = input.key.toLowerCase();
      if (key === 'f12' || (key === 'i' && input.shift && (input.control || input.meta))) {
        event.preventDefault();
        win.webContents.toggleDevTools();
      }
    });
  }


  setupAutoUpdater(win);
}

// Web MIDI needs an explicit grant. Chromium asks for it the first time
// navigator.requestMIDIAccess() runs; with no handler installed Electron
// denies, and the renderer sees a plain rejection it cannot distinguish from
// "no device".
//
// The permission NAME is 'midiSysex', even for a sysex-free request. This is
// not what it looks like. Chromium routes every requestMIDIAccess() through
// the MIDI_SYSEX permission type, so a renderer asking with sysex:false still
// arrives here as 'midiSysex' — measured on Electron 33.4.11: granting only
// 'midi' rejects with NotAllowedError and the input list comes back EMPTY,
// which is exactly the "connected keyboard, no device in the dock" report this
// replaced. Nothing ever asks for plain 'midi', so that entry was dead and the
// feature could not work.
//
// Granting it does NOT hand the renderer sysex. Whether sysex is live is
// decided by the OPTION on the request, not by this name: with the permission
// granted, sysex:false yields sysexEnabled === false and sysex:true yields
// true. midi-input.js calls WebMidi.enable({ sysex: false }) and is the only
// caller, so the access object cannot carry sysex and an instrument's memory
// stays unreachable — the rule this used to enforce by denial is now enforced
// at the request. Keep that option false; it is the whole guard.
//
// Electron gives the handler no sysex flag in `details`, so the distinction
// cannot be made here — which is why it is made in the renderer instead.
function applyPermissions() {
  const ALLOWED = new Set(['midiSysex']);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED.has(permission));
}

function applyCsp() {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "font-src 'self' data:",
            "img-src 'self' data: file: blob:",
            "connect-src 'self' dng:",
            "media-src 'self' blob: dng:",
            "object-src 'none'",
            "base-uri 'self'",
            "frame-ancestors 'none'",
          ].join('; '),
        ],
      },
    });
  });
}

// One copy at a time: two would share one profile and overwrite each other's
// autosave.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(() => {
    registerSampleProtocol();
    applyCsp();
    applyPermissions();
    activity.registerActivityIpc();
    if (access) {
      registerAccessIpc();
      activity.startUpload(access.sendLog);
    }
    // PDF export IS the print layout: the same page the Print command sends to a
    // printer, written to a file. Chromium lays it out, so there is no second
    // drawing of the sheet to keep in step with the first.
    ipcMain.handle('pdf:export', async (e, name) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        defaultPath: String(name || 'score').replace(/[\\/:*?"<>|]+/g, '_') + '.pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) return null;
      fs.writeFileSync(filePath, await e.sender.printToPDF({
        pageSize: 'A4', printBackground: true, margins: { marginType: 'none' },
      }));
      activity.recordSavedFile(filePath, 'pdf');
      return path.basename(filePath);
    });

    // Electron already shows the Save dialog for an <a download>; this only
    // reports back the NAME chosen there, so the tab can show it. The basename
    // and nothing else — the renderer has no use for where on disk it went.
    session.defaultSession.on('will-download', (_event, item, contents) => {
      item.once('done', (_e, result) => {
        if (result === 'completed') activity.recordSavedFile(item.getSavePath(), 'download');
        if (result === 'completed' && !contents.isDestroyed()) {
          contents.send('file:saved', path.basename(item.getSavePath()));
        }
      });
    });

    Menu.setApplicationMenu(null);
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
});
