'use strict';

const { app, BrowserWindow, ipcMain, safeStorage } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

const defaultUrl = app.isPackaged ? 'https://udmlibrary.onrender.com' : 'http://localhost:3000';
const startUrl = process.env.DIALIBRARY_URL || defaultUrl;
const trustedOrigin = new URL(startUrl).origin;
const accountFile = path.join(app.getPath('userData'), 'offline-student.bin');

function assertTrustedSender(event) {
  if (!event.senderFrame || new URL(event.senderFrame.url).origin !== trustedOrigin) {
    throw new Error('Untrusted desktop-app request');
  }
}

async function readCachedStudent() {
  if (!safeStorage.isEncryptionAvailable()) return null;
  try {
    const encrypted = await fs.readFile(accountFile);
    const value = JSON.parse(safeStorage.decryptString(encrypted));
    if (value.user && value.user.role === 'student' && value.user.mustChangePassword === false && value.user.id && value.user.name) return value;
    return null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

ipcMain.handle('offline-student:read', async (event) => {
  assertTrustedSender(event);
  return readCachedStudent();
});

ipcMain.handle('offline-student:write', async (event, value) => {
  assertTrustedSender(event);
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('OS secure storage is unavailable; offline sign-in was not saved.');
  }
  if (!value || !value.user || value.user.role !== 'student' || value.user.mustChangePassword || !value.user.id || !value.user.name) {
    throw new Error('Only a student who has chosen a permanent password can be saved for offline access.');
  }
  const cached = {
    user: {
      id: value.user.id,
      name: value.user.name,
      username: value.user.username,
      role: 'student',
      mustChangePassword: false,
    },
    settings: value.settings || {},
  };
  await fs.mkdir(path.dirname(accountFile), { recursive: true });
  await fs.writeFile(accountFile, safeStorage.encryptString(JSON.stringify(cached)));
});

ipcMain.handle('offline-student:clear', async (event) => {
  assertTrustedSender(event);
  try {
    await fs.unlink(accountFile);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
});

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 760,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, navigationUrl) => {
    if (new URL(navigationUrl).origin !== trustedOrigin) event.preventDefault();
  });
  window.loadURL(new URL('/app', startUrl).toString());
}

app.whenReady().then(() => {
  if (!['https:', 'http:'].includes(new URL(startUrl).protocol)
    || (new URL(startUrl).protocol === 'http:' && !['localhost', '127.0.0.1'].includes(new URL(startUrl).hostname))) {
    throw new Error('DIALIBRARY_URL must use HTTPS, except for localhost development.');
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
