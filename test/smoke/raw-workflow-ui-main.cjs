const { app, BrowserWindow } = require('electron');
const path = require('node:path');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  let completed = false;
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  const timer = setTimeout(() => { console.error('RAW_WORKFLOW_UI_TIMEOUT'); app.exit(1); }, 30000);
  win.webContents.on('console-message', event => console.log(event.message));
  win.webContents.on('page-title-updated', (_event, title) => {
    if (title === 'RAW_WORKFLOW_UI_PASS' || title === 'RAW_WORKFLOW_UI_FAIL') {
      completed = true;
      clearTimeout(timer); app.exit(title === 'RAW_WORKFLOW_UI_PASS' ? 0 : 1);
    }
  });
  await win.loadFile(path.join(__dirname, 'raw-workflow-ui.html')).catch(error => {
    if (!completed) { console.error(error.message); app.exit(1); }
  });
});
