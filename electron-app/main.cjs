'use strict';

// Minimal Electron shell for the DSH Electron browser plugin. It deliberately owns
// no browser chrome or automation logic: the Host drives this window through the
// Chromium DevTools Protocol on a loopback-only debugging port.

const { app, BrowserWindow, Menu, screen, session } = require('electron');

app.setName('DSH Electron Browser');

const argv = process.argv.slice(1);
const hidden = argv.includes('--dsh-hidden');
const parentArg = argv.find((entry) => entry.startsWith('--dsh-parent-pid='));
const parentPid = parentArg ? Number(parentArg.slice('--dsh-parent-pid='.length)) : NaN;

// Bind the DevTools endpoint to an ephemeral loopback port. The Host reads the
// actual URL from stderr ("DevTools listening on ws://127.0.0.1:<port>/...").
app.commandLine.appendSwitch('remote-debugging-port', '0');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

let mainWindow = null;
let quitting = false;

function createWindow() {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.max(720, Math.min(1280, workArea.width - 80));
  const height = Math.max(560, Math.min(900, workArea.height - 80));

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 640,
    minHeight: 480,
    show: false,
    title: 'DSH Electron Browser',
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
      safeDialogs: false,
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.setMenuBarVisibility(false);

  // Present a normal Chrome user agent. Some sites reject the Electron token,
  // and the window is otherwise an ordinary Chromium browser.
  const userAgent = session.defaultSession.getUserAgent().replace(/\s(?:Electron|DSH Electron Browser)\/\S+/g, '');
  mainWindow.webContents.setUserAgent(userAgent);

  // Keep automation in one page: target=_blank and window.open navigate the same
  // window instead of creating targets the Host does not track.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|file:|about:|data:)/i.test(url) && mainWindow && !mainWindow.isDestroyed()) {
      setImmediate(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(url).catch(() => {});
      });
    }
    return { action: 'deny' };
  });

  // Keep unexpected protocols (mailto:, tel:, custom app schemes) from leaving
  // the page or invoking an OS handler during an automated click.
  const allowedProtocol = /^(https?:|file:|about:|data:)/i;
  const blockUnsupportedNavigation = (event, url) => {
    if (!allowedProtocol.test(String(url || ''))) event.preventDefault();
  };
  mainWindow.webContents.on('will-navigate', blockUnsupportedNavigation);
  mainWindow.webContents.on('will-redirect', blockUnsupportedNavigation);

  // Never allow embedded <webview> guests in automated pages.
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());

  mainWindow.once('ready-to-show', () => {
    if (!hidden && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (!quitting) {
      quitting = true;
      app.quit();
    }
  });

  mainWindow.loadURL('about:blank').catch(() => {});

  // ready-to-show can be skipped for a hidden or occluded first paint.
  const revealTimer = setTimeout(() => {
    if (!hidden && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
      mainWindow.focus();
    }
  }, 900);
  revealTimer.unref?.();
}

function installSessionPolicy() {
  // This browser is for reading and interacting with pages. Deny device and
  // notification permissions instead of inheriting Electron's approval default.
  const deny = (_webContents, permission, callback) => callback(false);
  session.defaultSession.setPermissionRequestHandler(deny);
  session.defaultSession.setPermissionCheckHandler(() => false);

  // Downloads would write to the user's Downloads folder behind the agent's back.
  session.defaultSession.on('will-download', (event, item) => {
    item.cancel();
    event.preventDefault();
  });
}

app.whenReady().then(() => {
  installSessionPolicy();
  createWindow();
});

app.on('window-all-closed', () => {
  quitting = true;
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('before-quit', () => {
  quitting = true;
});

// Close the window when the DSH Host that spawned it goes away, so an abnormal
// Host exit does not leave an orphaned Electron window behind.
if (Number.isInteger(parentPid) && parentPid > 0) {
  const parentCheck = setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      app.quit();
    }
  }, 2000);
  parentCheck.unref?.();
}

process.on('uncaughtException', (error) => {
  console.error('[dsh-electron-browser] uncaught exception:', error);
});
process.on('unhandledRejection', (error) => {
  console.error('[dsh-electron-browser] unhandled rejection:', error);
});
