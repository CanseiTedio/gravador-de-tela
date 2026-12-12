const { app, BrowserWindow, Menu, desktopCapturer, session, globalShortcut } = require('electron');
const path = require('path');
let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 720, backgroundColor: '#07090a', autoHideMenuBar: true,
    title: 'Gravador de Tela',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true }
  });
  win.loadFile('index.html');

  // Escolha da tela/janela: mostra um menu com as fontes disponíveis
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const menu = Menu.buildFromTemplate([
        { label: 'O que você quer gravar?', enabled: false },
        { type: 'separator' },
        ...sources.map(s => ({
          label: (s.id.startsWith('screen') ? 'Tela: ' : 'Janela: ') + s.name.slice(0, 60),
          click: () => callback({ video: s, audio: request.audioRequested ? 'loopback' : undefined })
        })),
        { type: 'separator' },
        { label: 'Cancelar', click: () => callback({}) }
      ]);
      menu.popup({ window: win, callback: () => {} });
    } catch (e) { callback({}); }
  });
}

app.whenReady().then(() => {
  createWindow();
  // Atalho global: funciona mesmo com o app em segundo plano
  globalShortcut.register('Alt+Z', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.webContents.send('toggle-panel');
  });
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
