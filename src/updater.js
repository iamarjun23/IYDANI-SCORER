const { autoUpdater } = require('electron-updater');
const { app, ipcMain, shell } = require('electron');

const MAC = process.platform === 'darwin';
let win = null;

// Re-activation on a Mac hands us a new window; an update already under way
// must report to that one, not the window that was closed.
const send = (channel, value) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, value);
};

// Function to check if release notes specify a security/critical update
const isCriticalUpdate = (info) => {
  if (!info || !info.releaseNotes) return false;
  const notes = String(info.releaseNotes).toLowerCase();
  return notes.includes('[security]') || notes.includes('[critical]');
};

// The release body as plain text for the "What's new" screen. GitHub's feed
// hands it over as HTML (or, for a multi-version gap, an array of {note}).
// The renderer shows it with textContent, so tags are stripped here, not trusted.
const notesOf = (info) => {
  let n = info?.releaseNotes;
  if (Array.isArray(n)) n = n.map((x) => x.note).join('\n');
  return String(n || '')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(p|h\d|ul|ol)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

// macOS: the app is ad-hoc signed, and Squirrel.Mac only installs an update
// signed by the same Developer ID, so on a Mac electron-updater only CHECKS and
// the player is sent to the release page to install by hand.
// ponytail: manual download on Mac; add Developer ID signing and let electron-updater install.
const RELEASES = 'https://github.com/iamarjun23/IYDANI-SCORER/releases/latest';

function setupAutoUpdater(mainWindow) {
  win = mainWindow;

  // Registered before the dev bail-out so the menubar button can say WHY it
  // did nothing: `npm start` has no app-update.yml to read. Returns the new
  // version or null — never the raw result, whose download promise cannot
  // cross IPC. removeHandler: a mac re-activation calls this again.
  ipcMain.removeHandler('updater:check');
  ipcMain.handle('updater:check', async () => {
    if (!app.isPackaged) throw new Error('Updates only work in the installed app');
    const r = await autoUpdater.checkForUpdates();
    return r?.isUpdateAvailable
      ? { version: r.updateInfo.version, notes: notesOf(r.updateInfo) }
      : null;
  });

  // Don't run updates in development mode
  if (!app.isPackaged) {
    return;
  }

  autoUpdater.autoDownload = !MAC;
  autoUpdater.autoInstallOnAppQuit = !MAC;

  autoUpdater.on('checking-for-update', () => {
    console.log('Checking for update...');
  });

  autoUpdater.on('update-available', (info) => {
    console.log('Update available:', info.version);
    send('updater:available', {
      version: info.version,
      notes: notesOf(info),
      critical: isCriticalUpdate(info),
    });
    // Nothing downloads on a Mac, so offer the install step straight away.
    if (MAC) send('updater:ready', { version: info.version, notes: notesOf(info), critical: isCriticalUpdate(info) });
  });

  autoUpdater.on('update-not-available', () => {
    console.log('App is up to date.');
  });

  autoUpdater.on('download-progress', (progressObj) => {
    send('updater:progress', progressObj.percent);
  });

  autoUpdater.on('update-downloaded', (info) => {
    console.log('Update downloaded:', info.version);
    send('updater:ready', {
      version: info.version,
      notes: notesOf(info),
      critical: isCriticalUpdate(info),
    });
  });

  autoUpdater.on('error', (err) => {
    console.error('Updater error:', err);
    send('updater:error', err.message);
  });

  ipcMain.removeHandler('updater:install');
  ipcMain.handle('updater:install', () => {
    if (!MAC) return autoUpdater.quitAndInstall(false, true); // isSilent=false, isForceRunAfter=true
    shell.openExternal(RELEASES);
  });

  // Check on startup
  autoUpdater.checkForUpdatesAndNotify();

  // Also check every 4 hours
  setInterval(() => {
    autoUpdater.checkForUpdatesAndNotify();
  }, 4 * 60 * 60 * 1000);
}

module.exports = { setupAutoUpdater };
