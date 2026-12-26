/* -------------------------------------------------------
 * ipc/updater.js — Auto-Update Handlers
 *
 * Wires electron-updater events to IPC events that the
 * renderer can listen to. Uses GitHub Releases as the
 * update provider.
 * ------------------------------------------------------- */

const { ipcMain, app } = require('electron');

let autoUpdater = null;
let readyVersion = null; // downloaded and waiting to install

// People leave the app open for days; checking only at launch would miss them.
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/**
 * Lazy-load electron-updater.
 * In dev mode, autoUpdater is unavailable — all calls
 * become no-ops gracefully.
 */
function getAutoUpdater() {
  if (autoUpdater) return autoUpdater;

  try {
    const { autoUpdater: updater } = require('electron-updater');
    autoUpdater = updater;

    // Downloaded in the background, installed on quit or when the user asks
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    return autoUpdater;
  } catch (err) {
    console.log('[Updater] electron-updater not available:', err.message);
    return null;
  }
}

function registerUpdaterHandlers() {
  const updater = getAutoUpdater();

  // Wire up updater events → renderer IPC events
  if (updater) {
    updater.on('update-available', (info) => {
      sendToRenderer('update:available', info);
    });

    updater.on('download-progress', (progress) => {
      sendToRenderer('update:progress', progress);
    });

    updater.on('update-downloaded', (info) => {
      readyVersion = info.version;
      sendToRenderer('update:downloaded', info);
    });

    updater.on('error', (err) => {
      // Silently log — don't show error to user
      console.error('[Updater] Error:', err.message);
    });

    // Check for updates on startup (after a brief delay)
    if (app.isPackaged) {
      const check = () => {
        if (readyVersion) return;
        try {
          updater.checkForUpdates().catch(() => {
            // Silently ignore — update server unreachable
          });
        } catch { /* ignore */ }
      };
      setTimeout(check, 5000);
      setInterval(check, CHECK_EVERY_MS);
    }
  }

  /* ── IPC Handlers ── */

  ipcMain.handle('update:check', async () => {
    if (!updater) return { error: 'Updater not available in development mode' };
    try {
      const result = await updater.checkForUpdates();
      return result;
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('update:install', () => {
    if (!updater) return;
    updater.quitAndInstall(false, true);
  });

  ipcMain.handle('update:ready', () => readyVersion);

  /* ── App Info ── */

  ipcMain.handle('app:get-version', () => app.getVersion());
}

/**
 * Send an event to the renderer's focused window.
 */
function sendToRenderer(channel, data) {
  const { BrowserWindow } = require('electron');
  const wins = BrowserWindow.getAllWindows();
  wins.forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, data);
    }
  });
}

module.exports = { registerUpdaterHandlers };
