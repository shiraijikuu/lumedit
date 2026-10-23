const { app, BrowserWindow } = require('electron');
const path = require('node:path');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('use-gl', 'angle');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 800, height: 600,
    webPreferences: { contextIsolation: true, nodeIntegration: false } });
  const timer = setTimeout(() => { console.error('RAW_EXPORT_TIMEOUT'); app.exit(1); }, 30000);
  win.webContents.on('console-message', event => console.log(event.message));
  win.webContents.on('page-title-updated', (_event, title) => {
    if (title === 'RAW_EXPORT_PASS' || title === 'RAW_EXPORT_FAIL') {
      clearTimeout(timer); app.exit(title === 'RAW_EXPORT_PASS' ? 0 : 1);
    }
  });
  await win.loadFile(path.join(__dirname, 'raw-export.html')).catch(error => { console.error(error.message); app.exit(1); });
});
