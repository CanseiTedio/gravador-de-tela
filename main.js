const { app, BrowserWindow, Menu, desktopCapturer, session, globalShortcut, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');

app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-zero-copy');

let ffmpeg = null;
try { ffmpeg = require('ffmpeg-static'); if (ffmpeg) ffmpeg = ffmpeg.replace('app.asar', 'app.asar.unpacked'); } catch (e) {}

const children = new Set();
// Roda o ffmpeg com prioridade baixa (não trava o PC)
function runP(args, onData) {
  return new Promise((res, rej) => {
    if (!ffmpeg) return rej(new Error('ffmpeg não encontrado'));
    const p = spawn(ffmpeg, args, { windowsHide: true });
    children.add(p);
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) {}
    let err = '';
    p.stderr.on('data', d => { const s = String(d); err = (err + s).slice(-4000); onData && onData(s, 'e'); });
    p.stdout.on('data', d => onData && onData(String(d), 'o'));
    p.on('error', e => { children.delete(p); rej(e); });
    p.on('close', c => { children.delete(p); c === 0 ? res() : rej(new Error(err.slice(-300))); });
  });
}
const outDir = () => { const d = path.join(app.getPath('videos'), 'É Bolacha'); fs.mkdirSync(d, { recursive: true }); return d; };
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
const freeBytes = () => { try { const s = fs.statfsSync(outDir()); return s.bavail * s.bsize; } catch (e) { return Infinity; } };
const fmtT = s => new Date(s * 1000).toISOString().slice(11, 19);
function cleanup() {   // apaga só restos de processamentos interrompidos; nunca os vídeos
  try { for (const n of fs.readdirSync(outDir())) if (/\.fix\.\w+$|-hq\.tmp\.mp4$/.test(n)) fs.unlinkSync(path.join(outDir(), n)); } catch (e) {}
}

let win, ws = null, wsErr = false, curFile = null, chunkN = 0;
let recording = false, quitAfterSave = false, quitting = false;
const notify = o => { if (win && !win.isDestroyed()) win.webContents.send('job', o); };

function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 720, backgroundColor: '#07090a', autoHideMenuBar: true, title: 'É Bolacha',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, backgroundThrottling: false }
  });
  win.loadFile('index.html');

  // Proteção: não deixa fechar sem salvar a gravação
  win.on('close', async e => {
    if (quitting) return;
    if (recording) {
      e.preventDefault();
      const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Parar, salvar e sair', 'Continuar gravando'], defaultId: 0, cancelId: 1,
        title: 'Gravação em andamento', message: 'Há uma gravação em andamento.', detail: 'Se sair agora, o vídeo será parado e salvo.' });
      if (r.response === 0) { quitAfterSave = true; win.webContents.send('action', 'rec-stop'); }
    } else if (children.size) {
      e.preventDefault();
      const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Esperar terminar', 'Sair mesmo assim'], defaultId: 0, cancelId: 0,
        title: 'Processando', message: 'Um vídeo está sendo processado em segundo plano.', detail: 'O vídeo original já está salvo. Se sair, o processamento será cancelado.' });
      if (r.response === 1) { quitting = true; app.quit(); }
    }
  });

  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
      let chosen = false;
      const menu = Menu.buildFromTemplate([
        { label: 'O que você quer gravar?', enabled: false },
        { type: 'separator' },
        ...sources.map(s => ({
          label: (s.id.startsWith('screen') ? 'Tela: ' : 'Janela: ') + s.name.slice(0, 60),
          click: () => { chosen = true; callback({ video: s, audio: request.audioRequested ? 'loopback' : undefined }); }
        })),
        { type: 'separator' },
        { label: 'Cancelar', click: () => { chosen = true; callback({}); } }
      ]);
      menu.popup({ window: win, callback: () => setTimeout(() => { if (!chosen) callback({}); }, 150) });
    } catch (e) { callback({}); }
  });
}

// ---- Gravação: cada pedaço vai direto para o disco (no máximo 1 s se perde num travamento)
ipcMain.handle('rec:open', (_, ext) => {
  if (freeBytes() < 3e9) return { error: 'Pouco espaço em disco (menos de 3 GB livres). Libere espaço e tente de novo.' };
  curFile = path.join(outDir(), `gravacao-${stamp()}.${ext}`);
  wsErr = false; chunkN = 0;
  ws = fs.createWriteStream(curFile);
  ws.on('error', () => { wsErr = true; });
  recording = true;
  return { file: curFile };
});
ipcMain.handle('rec:chunk', (_, buf) => new Promise(r => {
  if (!ws || wsErr) return r('error');
  chunkN++;
  const low = chunkN % 60 === 0 && freeBytes() < 5e8;
  ws.write(Buffer.from(buf), e => r(e || wsErr ? 'error' : low ? 'low' : 'ok'));
}));
ipcMain.handle('rec:close', async () => {
  const w = ws;
  await new Promise(r => w ? w.end(r) : r());
  ws = null; recording = false;
  const f = curFile, url = pathToFileURL(f).href;
  if (quitAfterSave) { quitting = true; setImmediate(() => app.quit()); return { file: f, url, optimizing: false }; }
  optimize(f);   // em segundo plano: o vídeo já está salvo
  return { file: f, url, optimizing: true };
});

// Corrige duração/barra de tempo sem tocar no original até estar tudo certo
async function optimize(f) {
  const tmp = f.replace(/(\.\w+)$/, '.fix$1');
  notify({ text: 'Vídeo salvo. Ajustando a barra de tempo em segundo plano… você já pode usar o PC.', busy: true });
  try {
    await runP(['-y', '-i', f, '-c', 'copy', tmp]);
    if (fs.statSync(tmp).size < fs.statSync(f).size * 0.9) throw new Error('saída incompleta');
    fs.renameSync(tmp, f);
    notify({ text: 'Vídeo pronto: ' + f, url: pathToFileURL(f).href, file: f, busy: false });
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    notify({ text: 'Vídeo salvo (sem ajuste da barra de tempo): ' + f, url: pathToFileURL(f).href, file: f, busy: false });
  }
}

// ---- Replay
ipcMain.handle('replay:save', async (_, { bufs, ext }) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-'));
  try {
    const names = bufs.map((b, i) => { const p = path.join(tmp, `s${i}.${ext}`); fs.writeFileSync(p, Buffer.from(b)); return p; });
    const list = path.join(tmp, 'list.txt');
    fs.writeFileSync(list, names.map(p => `file '${p.replace(/\\/g, '/')}'`).join('\n'));
    const joined = path.join(tmp, 'joined.' + ext), out = path.join(outDir(), `replay-${stamp()}.${ext}`);
    await runP(['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', joined]);
    try { await runP(['-y', '-sseof', '-30', '-i', joined, '-c', 'copy', out]); } catch (e) { fs.copyFileSync(joined, out); }
    return { ok: true, file: out, url: pathToFileURL(out).href };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// ---- Melhorar qualidade: só quando você pede, em segundo plano, e o original é sempre mantido
ipcMain.handle('hq', (_, a) => { hq(a.f, a.a); return true; });
async function hq(f, clean) {
  const out = f.replace(/(\.\w+)$/, '-hq.mp4'), tmp = f.replace(/(\.\w+)$/, '-hq.tmp.mp4');
  let dur = 0, last = 0;
  notify({ text: 'Melhorando a qualidade em segundo plano… 0%', busy: true });
  try {
    await runP(['-y', '-i', f, '-vf', "scale=-2:'max(ih,1080)':flags=lanczos,hqdn3d=1:1:3:3,unsharp=5:5:0.6:5:5:0",
      ...(clean ? ['-af', 'highpass=f=80,afftdn=nr=8:nf=-30,loudnorm=I=-16:TP=-1.5:LRA=11'] : []),
      '-c:v', 'libx264', '-preset', 'faster', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', tmp], (s, k) => {
      if (k === 'e') { const m = s.match(/Duration:\s*(\d+):(\d+):([\d.]+)/); if (m && !dur) dur = +m[1] * 3600 + +m[2] * 60 + +m[3]; }
      else {
        const m = s.match(/out_time_ms=(\d+)/g);
        if (m && Date.now() - last > 2000) {
          last = Date.now();
          const t = parseInt(m[m.length - 1].split('=')[1]) / 1e6;
          notify({ text: 'Melhorando a qualidade em segundo plano… ' + (dur ? Math.min(99, Math.round(t / dur * 100)) + '%' : fmtT(t) + ' processados'), busy: true });
        }
      }
    });
    fs.renameSync(tmp, out);
    notify({ text: 'Versão em alta qualidade pronta: ' + out + ' (o original foi mantido)', url: pathToFileURL(out).href, file: out, busy: false, hqdone: true });
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    notify({ text: 'Não foi possível melhorar o vídeo (o original está salvo): ' + String(e.message || e).slice(0, 120), err: true, busy: false });
  }
}

ipcMain.handle('show', (_, f) => shell.showItemInFolder(f));

app.whenReady().then(() => {
  cleanup();
  createWindow();
  const keys = { 'Alt+Z': 'panel', 'Alt+F9': 'rec-toggle', 'Alt+F8': 'rec-pause', 'Alt+F10': 'replay-save', 'Alt+F6': 'replay-toggle' };
  Object.entries(keys).forEach(([k, a]) => globalShortcut.register(k, () => {
    if (!win) return;
    if (a === 'panel' && win.isMinimized()) win.restore();
    win.webContents.send('action', a);
  }));
});
app.on('will-quit', () => { globalShortcut.unregisterAll(); children.forEach(p => { try { p.kill(); } catch (e) {} }); });
app.on('window-all-closed', () => app.quit());
