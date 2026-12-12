const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fss = require('fs');
const crypto = require('crypto');
const { pathToFileURL, fileURLToPath } = require('url');
const { safeFileName, isNewer } = require('./util');

const TEST = process.env.VALDOTPDF_TEST === '1';
// Lets the end-to-end test use a throwaway library instead of the real one.
if (TEST && process.env.VALDOTPDF_USERDATA) app.setPath('userData', process.env.VALDOTPDF_USERDATA);

const REPO = 'felicidad126/ValdotPDF';
const RELEASES_URL = `https://github.com/${REPO}/releases`;
const SOURCE_URL = `https://github.com/${REPO}`;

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
async function loadMeta(dir) {
  const meta = await readJSON(path.join(dir, 'meta.json'), null);
  if (!meta) throw new Error('This document is no longer in the library.');
  return meta;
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

/* ---------- checks on what the window sends ---------- */
// Only the app's own window may call in, and only with the kinds of values it normally sends.
const APP_PAGE = path.join(__dirname, 'src', 'index.html').toLowerCase();
function fromAppPage(frame) {
  try { return path.resolve(fileURLToPath(frame.url.split(/[?#]/)[0])).toLowerCase() === APP_PAGE; } catch { return false; }
}
function handle(channel, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!win || e.sender !== win.webContents || !e.senderFrame || !fromAppPage(e.senderFrame)) throw new Error('Not allowed');
    return fn(...args);
  });
}
function toBytes(v, what = 'file') {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  throw new Error(`The ${what} is missing.`);
}
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isRect = r => Array.isArray(r) && r.length === 4 && r.every(isNum);
function rectList(v) {
  if (v == null) return [];
  if (!Array.isArray(v) || !v.every(isRect)) throw new Error('Invalid area');
  return v;
}
function pageIndex(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error('Invalid page');
  return n;
}

/* ---------- library ---------- */
handle('lib:list', async () => {
  await fs.mkdir(libDir(), { recursive: true });
  const out = [];
  for (const id of await fs.readdir(libDir())) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) continue;
    const meta = await readJSON(path.join(libDir(), id, 'meta.json'), null);
    if (!meta) continue;
    let thumb = null;
    try { thumb = 'data:image/png;base64,' + (await fs.readFile(path.join(libDir(), id, 'thumb.png'))).toString('base64'); } catch {}
    out.push({ ...meta, thumb });
  }
  return out.sort((a, b) => b.updated - a.updated);
});

handle('lib:create', async ({ name, bytes } = {}) => {
  const data = toBytes(bytes, 'PDF');
  const id = crypto.randomUUID();
  const dir = path.join(libDir(), id);
  await fs.mkdir(path.join(dir, 'sources'), { recursive: true });
  await fs.writeFile(path.join(dir, 'sources', '0.pdf'), data);
  const now = Date.now();
  const title = String(name ?? '').replace(/\.pdf$/i, '').trim().slice(0, 200) || 'Untitled';
  await writeJSON(path.join(dir, 'meta.json'), { id, name: title, created: now, updated: now, pageCount: 0, sources: 1 });
  return id;
});

handle('lib:load', async id => {
  const dir = docDir(id);
  const meta = await loadMeta(dir);
  const sources = [];
  for (let i = 0; i < meta.sources; i++) sources.push(new Uint8Array(await fs.readFile(path.join(dir, 'sources', `${i}.pdf`))));
  const state = await readJSON(path.join(dir, 'state.json'), null);
  return { meta, sources, state };
});

handle('lib:addSource', async ({ id, bytes } = {}) => {
  const dir = docDir(id), data = toBytes(bytes, 'PDF');
  const meta = await loadMeta(dir);
  const index = meta.sources;
  await fs.writeFile(path.join(dir, 'sources', `${index}.pdf`), data);
  meta.sources = index + 1; meta.updated = Date.now();
  await writeJSON(path.join(dir, 'meta.json'), meta);
  return index;
});

handle('lib:save', async ({ id, state, thumb, pageCount } = {}) => {
  const dir = docDir(id);
  if (!state || typeof state !== 'object' || !Array.isArray(state.pages)) throw new Error('Nothing to save');
  const meta = await loadMeta(dir);
  await writeJSON(path.join(dir, 'state.json'), state);
  if (typeof thumb === 'string' && thumb.startsWith('data:image/png;base64,')) {
    await fs.writeFile(path.join(dir, 'thumb.png'), Buffer.from(thumb.slice(22), 'base64'));
  }
  meta.updated = Date.now();
  if (Number.isInteger(pageCount) && pageCount >= 0) meta.pageCount = pageCount;
  await writeJSON(path.join(dir, 'meta.json'), meta);
  return meta.updated;
});

handle('lib:rename', async ({ id, name } = {}) => {
  const dir = docDir(id);
  const meta = await loadMeta(dir);
  meta.name = String(name ?? '').trim().slice(0, 200) || meta.name;
  await writeJSON(path.join(dir, 'meta.json'), meta);
  return meta.name;
});

// Moves the document folder to the Windows Recycle Bin, so it can be restored from there.
handle('lib:trash', async id => { await shell.trashItem(docDir(id)); });

handle('lib:folder', async () => { await fs.mkdir(libDir(), { recursive: true }); return shell.openPath(libDir()); });

/* ---------- files ---------- */
handle('dialog:openPdf', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Open PDF', properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF documents', extensions: ['pdf'] }] });
  return r.canceled ? [] : readFiles(r.filePaths);
});

// Files this session exported; "Show in folder" only opens these.
const exported = new Set();
handle('pdf:export', async ({ bytes, name } = {}) => {
  const data = toBytes(bytes, 'PDF');
  // The end-to-end test can't click through the save window, so it names the file itself.
  if (TEST && process.env.VALDOTPDF_EXPORT_PATH) {
    await fs.writeFile(process.env.VALDOTPDF_EXPORT_PATH, data);
    exported.add(process.env.VALDOTPDF_EXPORT_PATH);
    return process.env.VALDOTPDF_EXPORT_PATH;
  }
  const r = await dialog.showSaveDialog(win, {
    title: 'Export PDF',
    defaultPath: path.join(app.getPath('documents'), safeFileName(name)),
    filters: [{ name: 'PDF document', extensions: ['pdf'] }]
  });
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, data);
  exported.add(r.filePath);
  return r.filePath;
});

handle('shell:showItem', p => { if (typeof p === 'string' && exported.has(p) && fss.existsSync(p)) shell.showItemInFolder(p); });

/* ---------- redaction (MuPDF) ---------- */
let redactMod = null;
const redactLib = async () => (redactMod = redactMod || await import(pathToFileURL(path.join(__dirname, 'redact.mjs')).href));
handle('pdf:redact', async ({ bytes, pages } = {}) => {
  if (!Array.isArray(pages)) throw new Error('Invalid pages');
  const clean = pages.map(p => ({ index: pageIndex(p && p.index), rects: rectList(p.rects), textOnly: rectList(p.textOnly) }));
  return (await redactLib()).redactPdf(toBytes(bytes, 'PDF'), clean);
});
// Decrypted copy of an owner-password PDF for building the export (null when not encrypted).
handle('pdf:unlock', async bytes => (await redactLib()).unlockPdf(toBytes(bytes, 'PDF')));
// Page preview with edited text already removed, so the editor shows what the export will.
const sourceCache = new Map();
handle('pdf:preview', async ({ id, src, idx, rects, scale, rot } = {}) => {
  const sc = Number(scale), r = Number(rot) || 0;
  if (!(sc > 0 && sc <= 16)) throw new Error('Invalid zoom');
  if (![0, 90, 180, 270].includes(r)) throw new Error('Invalid rotation');
  const file = path.join(docDir(id), 'sources', `${pageIndex(src)}.pdf`);
  let bytes = sourceCache.get(file);
  if (!bytes) { bytes = new Uint8Array(await fs.readFile(file)); sourceCache.set(file, bytes); if (sourceCache.size > 8) sourceCache.delete(sourceCache.keys().next().value); }
  return (await redactLib()).previewPage(bytes, pageIndex(idx), rectList(rects), sc, r);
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
handle('ocr:recognize', async png => {
  const worker = await getOcr();
  const { data } = await worker.recognize(Buffer.from(toBytes(png, 'image')));
  return (data.words || []).map(w => ({ t: w.text, c: w.confidence, b: [w.bbox.x0, w.bbox.y0, w.bbox.x1, w.bbox.y1] }));
});

/* ---------- system fonts, to match the look of OCR'd text ---------- */
// Files of each family: regular, bold, italic, bold italic. Only these names are ever read.
const SYS_FONTS = {
  'Segoe UI': ['segoeui.ttf', 'segoeuib.ttf', 'segoeuii.ttf', 'segoeuiz.ttf'],
  'Calibri': ['calibri.ttf', 'calibrib.ttf', 'calibrii.ttf', 'calibriz.ttf'],
  'Arial': ['arial.ttf', 'arialbd.ttf', 'ariali.ttf', 'arialbi.ttf'],
  'Verdana': ['verdana.ttf', 'verdanab.ttf', 'verdanai.ttf', 'verdanaz.ttf'],
  'Tahoma': ['tahoma.ttf', 'tahomabd.ttf', 'tahoma.ttf', 'tahomabd.ttf'],
  'Times New Roman': ['times.ttf', 'timesbd.ttf', 'timesi.ttf', 'timesbi.ttf'],
  'Georgia': ['georgia.ttf', 'georgiab.ttf', 'georgiai.ttf', 'georgiaz.ttf'],
  'Consolas': ['consola.ttf', 'consolab.ttf', 'consolai.ttf', 'consolaz.ttf'],
  'Courier New': ['cour.ttf', 'courbd.ttf', 'couri.ttf', 'courbi.ttf']
};
const fontDirs = () => [path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts'), path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'Fonts')];
const fontFile = name => fontDirs().map(d => path.join(d, name)).find(f => fss.existsSync(f)) || null;
handle('fonts:list', () => Object.keys(SYS_FONTS).filter(f => fontFile(SYS_FONTS[f][0])));
handle('fonts:read', async ({ family, bold, italic } = {}) => {
  if (!Object.hasOwn(SYS_FONTS, family)) throw new Error('Unknown font');
  const f = fontFile(SYS_FONTS[family][(bold ? 1 : 0) + (italic ? 2 : 0)]);
  return f ? new Uint8Array(await fs.readFile(f)) : null;
});

/* ---------- updates ---------- */
// Asks GitHub for the latest release (a plain request; nothing about the user is sent) and
// offers to open the download page. The app contacts no server unless the user asks it to:
// "Check for updates…" does it once, and automatic daily checks run only after the user says
// yes when first asked (or ticks the option in the Help menu).
// autoUpdateCheck: null = not asked yet, true/false = the user's answer. (1.3.0 kept a
// different key, checkUpdates, that was on without asking; it is ignored.)
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { autoUpdateCheck: null, lastUpdateCheck: 0 };
const saveSettings = () => writeJSON(settingsFile(), settings).catch(e => console.error('Could not save settings:', e));
async function checkForUpdates(manual) {
  settings.lastUpdateCheck = Date.now(); saveSettings();
  let rel;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'User-Agent': 'ValdotPDF', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    rel = await r.json();
  } catch (e) {
    if (manual && win) dialog.showMessageBox(win, { type: 'warning', title: 'Check for updates', message: 'Couldn\'t check for updates.', detail: `${e.message}. You can look for new versions at ${RELEASES_URL}.` });
    return;
  }
  const version = String(rel.tag_name || '').replace(/^v/, '');
  if (!win) return;
  if (version && isNewer(version, app.getVersion())) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'info', title: 'Update available', buttons: ['Open download page', 'Later'], defaultId: 0, cancelId: 1,
      message: `ValdotPDF ${version} is available.`, detail: `You have version ${app.getVersion()}. Download the new installer and run it; your library is kept.`
    });
    if (response === 0) shell.openExternal(/^https:\/\/github\.com\//.test(rel.html_url || '') ? rel.html_url : RELEASES_URL);
  } else if (manual) {
    dialog.showMessageBox(win, { type: 'info', title: 'Check for updates', message: 'ValdotPDF is up to date.', detail: `Version ${app.getVersion()} is the latest.` });
  }
}
function setAutoUpdateCheck(on) {
  settings.autoUpdateCheck = on; saveSettings(); buildMenu();
}
// Asked once, the first time the installed app opens.
async function askAboutUpdates() {
  if (!win) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', title: 'Updates', buttons: ['Check automatically', 'Don\'t check'], defaultId: 0, cancelId: 1,
    message: 'Should ValdotPDF check for new versions?',
    detail: 'Once a day it would ask GitHub whether a newer release exists. Only that request is sent; nothing about you or your documents. You can change this any time in Help > Check for updates automatically.'
  });
  setAutoUpdateCheck(response === 0);
  if (response === 0) checkForUpdates(false);
}

/* ---------- window ---------- */
ipcMain.on('app:closeReady', e => { if (!win || e.sender !== win.webContents) return; allowClose = true; win.close(); });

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

function buildMenu() {
  // Reload skips the save-before-close step and DevTools are for development, so the installed
  // app doesn't offer them.
  const dev = !app.isPackaged || TEST;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ label: 'Show library folder', click: () => shell.openPath(libDir()) }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [...(dev ? [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }] : []), { role: 'togglefullscreen' }] },
    { label: 'Help', submenu: [
      { label: 'Check for updates…', click: () => checkForUpdates(true) },
      { label: 'Check for updates automatically', type: 'checkbox', checked: settings.autoUpdateCheck === true, click: item => setAutoUpdateCheck(item.checked) },
      { type: 'separator' },
      { label: 'Source code and licence', click: () => shell.openExternal(SOURCE_URL) },
      { label: 'About ValdotPDF', click: () => dialog.showMessageBox(win, {
        type: 'info', title: 'About ValdotPDF', message: `ValdotPDF ${app.getVersion()}`,
        detail: `Desktop PDF viewer and editor.\n\nFree software under the GNU AGPL v3 or later. It includes MuPDF (AGPL), PDF.js and Tesseract.js (Apache-2.0), pdf-lib (MIT) and Electron (MIT); see THIRD_PARTY_NOTICES.md in the app folder.\n\nSource code: ${SOURCE_URL}`
      }) }
    ] }
  ]));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    sendFiles(pdfArgs(argv.slice(1)));
  });
  app.whenReady().then(async () => {
    settings = { ...settings, ...(await readJSON(settingsFile(), {})) };
    buildMenu();
    migrateLibrary();
    createWindow();
    sendFiles(pdfArgs(process.argv.slice(1)));
    if (!TEST && app.isPackaged) {
      if (settings.autoUpdateCheck === null) win.once('ready-to-show', () => setTimeout(askAboutUpdates, 1500));
      else if (settings.autoUpdateCheck === true && Date.now() - settings.lastUpdateCheck > 24 * 3600 * 1000) setTimeout(() => checkForUpdates(false), 8000);
    }
  });
  app.on('window-all-closed', async () => {
    if (ocrWorker) { try { await ocrWorker.terminate(); } catch {} }
    app.quit();
  });
}
