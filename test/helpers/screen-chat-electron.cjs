// test/helpers/screen-chat-electron.cjs - screen-chat.html in an Electron window, for the windows-latest
// job: the stand-in chat page in the kind of app the ghost met, not only in a browser's app window.
// The window's place comes from the environment (CHAT_X, CHAT_Y, CHAT_W, CHAT_H), the page from CHAT_URL
// (the check serves it) or CHAT_PAGE (a file, for the probe).
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

const n = (k, d) => (Number.isFinite(Number(process.env[k])) && process.env[k] !== '' ? Number(process.env[k]) : d);
app.whenReady().then(() => {
  const w = new BrowserWindow({ x: n('CHAT_X', 200), y: n('CHAT_Y', 160), width: n('CHAT_W', 520), height: n('CHAT_H', 420), autoHideMenuBar: true });
  if (process.env.CHAT_URL) w.loadURL(process.env.CHAT_URL);
  else w.loadFile(process.env.CHAT_PAGE || path.join(__dirname, 'screen-chat.html'));
});
app.on('window-all-closed', () => app.quit());
