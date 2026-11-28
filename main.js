const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fss = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const TEST = process.env.VALDOTPDF_TEST === '1';
// Lets the end-to-end test use a throwaway library instead of the real one.
if (TEST && process.env.VALDOTPDF_USERDATA) app.setPath('userData', process.env.VALDOTPDF_USERDATA);

// The app was called Proofdesk before 1.1. On first start, copy that library across
// (the old folder is left in place as a backup).
function migrateLibrary() {
  const old = TEST ? process.env.VALDOTPDF_OLD_LIBRARY : path.join(app.getPath('appData'), 'proofdesk', 'library');
  if (!old || fss.existsSync(libDir()) || !fss.existsSync(old)) return;
  try { fss.cpSync(old, libDir(), { recursive: true, errorOnExist: false }); }
  catch (e) { console.error('Could not copy the Proofdesk library:', e); }
}

let win = null;
let allowClose = false;
let pendingFiles = [];

const libDir = () => path.join(app.getPath('userData'), 'library');
const docDir = id => {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Unknown document');
  return path.join(libDir(), id);
};
async function readJSON(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJSON(file, value) {
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(value));
  await fs.rename(tmp, file);
}
const pdfArgs = argv => argv.filter(a => /\.pdf$/i.test(a) && fss.existsSync(a));
async function readFiles(paths) {
  return Promise.all(paths.map(async f => ({ name: path.basename(f), bytes: new Uint8Array(await fs.readFile(f)) })));
}
async function sendFiles(paths) {
  if (!paths.length) return;
  const files = await readFiles(paths);
  if (win && !win.webContents.isLoading()) win.webContents.send('app:openFiles', files);
  else pendingFiles.push(...files);
}

/* ---------- library ---------- */
ipcMain.handle('lib:list', async () => {
  await fs.mkdir(libDir(), { recursive: true });
  const out = [];
  for (const id of await fs.readdir(libDir())) {
    const meta = await readJSON(path.join(libDir(), id, 'meta.json'), null);
    if (!meta) continue;
    let thumb = null;
    try { thumb = 'data:image/png;base64,' + (await fs.readFile(path.join(libDir(), id, 'thumb.png'))).toString('base64'); } catch {}
    out.push({ ...meta, thumb });
  }
  return out.sort((a, b) => b.updated - a.updated);
});

ipcMain.handle('lib:create', async (_e, { name, bytes }) => {
  const id = crypto.randomUUID();
  const dir = path.join(libDir(), id);
  await fs.mkdir(path.join(dir, 'sources'), { recursive: true });
  await fs.writeFile(path.join(dir, 'sources', '0.pdf'), Buffer.from(bytes));
  const now = Date.now();
  await writeJSON(path.join(dir, 'meta.json'), { id, name: String(name).replace(/\.pdf$/i, ''), created: now, updated: now, pageCount: 0, sources: 1 });
  return id;
});

ipcMain.handle('lib:load', async (_e, id) => {
  const dir = docDir(id);
  const meta = await readJSON(path.join(dir, 'meta.json'), null);
  if (!meta) throw new Error('This document is no longer in the library.');
  const sources = [];
  for (let i = 0; i < meta.sources; i++) sources.push(new Uint8Array(await fs.readFile(path.join(dir, 'sources', `${i}.pdf`))));
  const state = await readJSON(path.join(dir, 'state.json'), null);
  return { meta, sources, state };
});

ipcMain.handle('lib:addSource', async (_e, { id, bytes }) => {
  const dir = docDir(id);
  const meta = await readJSON(path.join(dir, 'meta.json'), null);
  const index = meta.sources;
  await fs.writeFile(path.join(dir, 'sources', `${index}.pdf`), Buffer.from(bytes));
  meta.sources = index + 1; meta.updated = Date.now();
  await writeJSON(path.join(dir, 'meta.json'), meta);
  return index;
});

ipcMain.handle('lib:save', async (_e, { id, state, thumb, pageCount }) => {
  const dir = docDir(id);
  const meta = await readJSON(path.join(dir, 'meta.json'), null);
  if (!meta) throw new Error('This document is no longer in the library.');
  await writeJSON(path.join(dir, 'state.json'), state);
  if (typeof thumb === 'string' && thumb.startsWith('data:image/png;base64,')) {
    await fs.writeFile(path.join(dir, 'thumb.png'), Buffer.from(thumb.slice(22), 'base64'));
  }
  meta.updated = Date.now(); meta.pageCount = pageCount;
  await writeJSON(path.join(dir, 'meta.json'), meta);
  return meta.updated;
});

ipcMain.handle('lib:rename', async (_e, { id, name }) => {
  const dir = docDir(id);
  const meta = await readJSON(path.join(dir, 'meta.json'), null);
  meta.name = String(name).trim().slice(0, 200) || meta.name;
  await writeJSON(path.join(dir, 'meta.json'), meta);
  return meta.name;
});

// Moves the document folder to the Windows Recycle Bin, so it can be restored from there.
ipcMain.handle('lib:trash', async (_e, id) => { await shell.trashItem(docDir(id)); });

ipcMain.handle('lib:folder', () => shell.openPath(libDir()));

/* ---------- files ---------- */
ipcMain.handle('dialog:openPdf', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Open PDF', properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF documents', extensions: ['pdf'] }] });
  return r.canceled ? [] : readFiles(r.filePaths);
});

ipcMain.handle('pdf:export', async (_e, { bytes, name }) => {
  // The end-to-end test can't click through the save window, so it names the file itself.
  if (TEST && process.env.VALDOTPDF_EXPORT_PATH) {
    await fs.writeFile(process.env.VALDOTPDF_EXPORT_PATH, Buffer.from(bytes));
    return process.env.VALDOTPDF_EXPORT_PATH;
  }
  const r = await dialog.showSaveDialog(win, {
    title: 'Export PDF',
    defaultPath: path.join(app.getPath('documents'), name),
    filters: [{ name: 'PDF document', extensions: ['pdf'] }]
  });
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, Buffer.from(bytes));
  return r.filePath;
});

ipcMain.handle('shell:showItem', (_e, p) => { if (typeof p === 'string' && fss.existsSync(p)) shell.showItemInFolder(p); });

/* ---------- redaction (MuPDF) ---------- */
let redactMod = null;
ipcMain.handle('pdf:redact', async (_e, { bytes, pages }) => {
  redactMod = redactMod || await import(pathToFileURL(path.join(__dirname, 'redact.mjs')).href);
  return redactMod.redactPdf(new Uint8Array(bytes), pages);
});
// Decrypted copy of an owner-password PDF for building the export (null when not encrypted).
ipcMain.handle('pdf:unlock', async (_e, bytes) => {
  redactMod = redactMod || await import(pathToFileURL(path.join(__dirname, 'redact.mjs')).href);
  return redactMod.unlockPdf(new Uint8Array(bytes));
});
// Page preview with edited text already removed, so the editor shows what the export will.
const sourceCache = new Map();
ipcMain.handle('pdf:preview', async (_e, { id, src, idx, rects, scale, rot }) => {
  redactMod = redactMod || await import(pathToFileURL(path.join(__dirname, 'redact.mjs')).href);
  const file = path.join(docDir(id), 'sources', `${Number(src)}.pdf`);
  let bytes = sourceCache.get(file);
  if (!bytes) { bytes = new Uint8Array(await fs.readFile(file)); sourceCache.set(file, bytes); if (sourceCache.size > 8) sourceCache.delete(sourceCache.keys().next().value); }
  return redactMod.previewPage(bytes, Number(idx), rects, Number(scale), Number(rot) || 0);
});

/* ---------- OCR (Tesseract) ---------- */
let ocrWorker = null, ocrStarting = null;
function getOcr() {
  if (ocrWorker) return Promise.resolve(ocrWorker);
  ocrStarting = ocrStarting || startOcr().finally(() => { ocrStarting = null; });
  return ocrStarting;
}
async function startOcr() {
  const { createWorker } = require('tesseract.js');
  const cachePath = path.join(app.getPath('userData'), 'ocr-cache');
  // Inside Electron, tesseract.js treats a local langPath as a web address and tries to
  // download it. Its cache is read from disk first, so seed the cache with the English
  // model that ships with the app; OCR then works offline. (It accepts the gzipped file.)
  const cached = path.join(cachePath, 'eng.traineddata');
  if (!fss.existsSync(cached)) {
    const dataRoot = path.join(__dirname, 'node_modules', '@tesseract.js-data', 'eng');
    const src = ['4.0.0_best_int', '4.0.0'].map(d => path.join(dataRoot, d, 'eng.traineddata.gz')).find(f => fss.existsSync(f));
    if (!src) throw new Error('The English OCR data is missing from the app folder.');
    await fs.mkdir(cachePath, { recursive: true });
    await fs.copyFile(src, cached);
  }
  ocrWorker = await createWorker('eng', 1, {
    cachePath,
    logger: m => { if (win) win.webContents.send('ocr:progress', { status: m.status, progress: m.progress }); }
  });
  return ocrWorker;
}
ipcMain.handle('ocr:recognize', async (_e, png) => {
  const worker = await getOcr();
  const { data } = await worker.recognize(Buffer.from(png));
  return (data.words || []).map(w => ({ t: w.text, c: w.confidence, b: [w.bbox.x0, w.bbox.y0, w.bbox.x1, w.bbox.y1] }));
});

/* ---------- window ---------- */
ipcMain.on('app:closeReady', () => { allowClose = true; if (win) win.close(); });

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600,
    title: 'ValdotPDF', backgroundColor: '#E4E7E2', autoHideMenuBar: true, show: false,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      additionalArguments: TEST ? ['--pd-test'] : [],
      // The end-to-end test must keep drawing even when the window is behind other windows.
      backgroundThrottling: !TEST
    }
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('did-finish-load', () => { if (pendingFiles.length) { win.webContents.send('app:openFiles', pendingFiles); pendingFiles = []; } });
  // Let the editor finish its autosave before the window goes away.
  win.on('close', e => {
    if (allowClose) return;
    e.preventDefault();
    win.webContents.send('app:closing');
    setTimeout(() => { allowClose = true; if (win) win.close(); }, 4000);
  });
  win.on('closed', () => { win = null; });
}

Menu.setApplicationMenu(Menu.buildFromTemplate([
  { label: 'File', submenu: [{ label: 'Show library folder', click: () => shell.openPath(libDir()) }, { type: 'separator' }, { role: 'quit' }] },
  { label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] }
]));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    sendFiles(pdfArgs(argv.slice(1)));
  });
  app.whenReady().then(() => {
    migrateLibrary();
    createWindow();
    sendFiles(pdfArgs(process.argv.slice(1)));
  });
  app.on('window-all-closed', async () => {
    if (ocrWorker) { try { await ocrWorker.terminate(); } catch {} }
    app.quit();
  });
}
