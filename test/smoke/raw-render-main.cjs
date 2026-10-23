// Isolated real-WebGL runner; no release/installer assets or app/model startup.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('use-gl', 'angle');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 800, height: 600,
    webPreferences: { contextIsolation: true, nodeIntegration: false } });
  const timer = setTimeout(() => { console.error('RAW_RENDER_TIMEOUT'); app.exit(1); }, 30000);
  win.webContents.on('console-message', event => console.log(event.message));
  win.webContents.on('page-title-updated', (_event, title) => {
    if (title === 'RAW_RENDER_PASS' || title === 'RAW_RENDER_FAIL') {
      clearTimeout(timer); app.exit(title === 'RAW_RENDER_PASS' ? 0 : 1);
    }
  });
  await win.loadFile(path.join(__dirname, 'raw-render.html')).catch(error => { console.error(error.message); });
});
