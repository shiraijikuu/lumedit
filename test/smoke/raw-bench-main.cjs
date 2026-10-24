const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('use-gl', 'angle');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 800, height: 600,
    webPreferences: { contextIsolation: true, nodeIntegration: false } });
  const timer = setTimeout(() => { console.error('RAW_BENCH_LOCAL_TIMEOUT'); app.exit(1); }, 60000);
  let received = false;
  win.webContents.on('console-message', event => {
    if (event.message.startsWith('RAW_BENCH_LOCAL_JSON ')) { received = true; console.log(event.message); }
    else if (event.level === 3) console.error(event.message);
  });
  win.webContents.on('page-title-updated', (_event, title) => {
    if (title === 'RAW_BENCH_LOCAL_PASS' || title === 'RAW_BENCH_LOCAL_FAIL') {
      clearTimeout(timer); app.exit(title === 'RAW_BENCH_LOCAL_PASS' && received ? 0 : 1);
    }
  });
  await win.loadFile(process.argv[2]).catch(error => { console.error(error.message); app.exit(1); });
});
