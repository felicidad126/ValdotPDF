// End-to-end test: starts the real app with a throwaway library, imports a PDF, draws a
// redaction with the mouse, adds text, runs OCR on a scanned page, checks autosave, builds
// the export and inspects its text with MuPDF. Run with: npm run e2e
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { pdfText } from '../redact.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test', 'output');
fs.mkdirSync(outDir, { recursive: true });
const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'valdotpdf-e2e-'));
const PORT = 9339;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// VALDOTPDF_EXE=dist\win-unpacked\ValdotPDF.exe tests the packaged app instead of the source tree.
const exe = process.env.VALDOTPDF_EXE;
// require('electron') gives the Electron binary's path and downloads it first if npm install didn't.
const child = spawn(exe || createRequire(import.meta.url)('electron'), exe ? [`--remote-debugging-port=${PORT}`] : [root, `--remote-debugging-port=${PORT}`], {
  env: { ...process.env, VALDOTPDF_USERDATA: appData, VALDOTPDF_TEST: '1' }, stdio: ['ignore', 'pipe', 'pipe']
});
let mainLog = '';
child.stdout.on('data', d => { mainLog += d; });
child.stderr.on('data', d => { mainLog += d; });

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };
const pageErrors = [], consoleLog = [];

async function connect() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const t = list.find(x => x.type === 'page' && x.url.includes('index.html'));
      if (t) return t.webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error('The app window did not open.');
}
const ws = new WebSocket(await connect());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const waiting = new Map();
ws.onmessage = ev => {
  const m = JSON.parse(ev.data);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled') {
    const line = m.params.args.map(a => a.value ?? a.description).join(' ');
    consoleLog.push(`[${m.params.type}] ${line}`);
    if (m.params.type === 'error') pageErrors.push(line);
  }
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') pageErrors.push(m.params.entry.text);
};
const send = (method, params = {}) => new Promise(res => { const id = ++seq; waiting.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
}
async function until(expression, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await ev(expression)) return true; } catch {} await sleep(200); }
  return false;
}
// Best effort: a window hidden behind others may not produce a frame to capture.
async function shot(name) {
  await send('Page.bringToFront');
  const r = await Promise.race([send('Page.captureScreenshot', { format: 'png' }), sleep(8000).then(() => null)]);
  if (!r?.result?.data) { console.log(`      (screenshot ${name} skipped: window not visible)`); return null; }
  const f = path.join(outDir, name); fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); return f;
}

try {
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  check('window loads with pdf.js, pdf-lib and the app API', await until('!!(window.__pd && window.pdfjsLib && window.PDFLib && window.api)'));
  await shot('1-library-empty.png');

  await ev(`(async () => {
    const { PDFDocument, StandardFonts } = PDFLib;
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    const p = d.addPage([612, 792]);
    p.drawText('Account SECRET-4471 belongs to the client', { x: 72, y: 700, size: 14, font: f });
    p.drawText('This public line must survive', { x: 72, y: 600, size: 14, font: f });
    const c = document.createElement('canvas'); c.width = 1700; c.height = 2200;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 1700, 2200); x.fillStyle = '#111';
    x.font = 'bold 72px Arial'; x.fillText('INVOICE NUMBER 88213', 150, 320);
    x.font = '52px Arial'; x.fillText('Scanned copy for the records office', 150, 450);
    const png = await d.embedPng(c.toDataURL('image/png'));
    d.addPage([612, 792]).drawImage(png, { x: 0, y: 0, width: 612, height: 792 });
    await __pd.importFiles([{ name: 'e2e-sample.pdf', bytes: await d.save() }]);
  })()`);
  check('PDF is imported and opens in the editor', await until(`__pd.S.pages.length === 2 && !document.querySelector('#edView').hidden`));
  await sleep(800);

  // Redaction drawn with the mouse over "SECRET-4471" (x 126.5–219.1 pt, baseline 92 pt from the top)
  const types = await ev(`(() => {
    document.querySelector('[data-tool="redact"]').click();
    const ov = document.querySelector('.page .ov'), r = ov.getBoundingClientRect(), s = __pd.S.scale;
    const fire = (type, [px, py]) => ov.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: r.left + px * s, clientY: r.top + py * s, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1 }));
    fire('pointerdown', [124, 76]); fire('pointermove', [170, 86]); fire('pointermove', [221, 97]); fire('pointerup', [221, 97]);
    return __pd.S.pages[0].annots.map(a => a.type);
  })()`);
  check('redact box drawn with the mouse', types.includes('redact'), types.join(','));

  const textOk = await ev(`(async () => {
    document.querySelector('[data-tool="text"]').click();
    const ov = document.querySelector('.page .ov'), r = ov.getBoundingClientRect(), s = __pd.S.scale;
    ov.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 72 * s, clientY: r.top + 300 * s, pointerId: 2, pointerType: 'mouse', button: 0, buttons: 1 }));
    await new Promise(r => setTimeout(r, 100));
    const ta = document.querySelector('.ted'); ta.value = 'Approved by QA'; ta.dispatchEvent(new Event('input'));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    document.querySelector('[data-tool="select"]').click();
    return __pd.S.pages[0].annots.some(a => a.type === 'text' && a.text === 'Approved by QA');
  })()`);
  check('text typed onto the page', textOk);

  await ev(`document.querySelector('#ocrBtn').click()`);
  const ocrDone = await until(`/Recognized|failed|No pages/.test(__pd.msg())`, 120000);
  const ocrMsg = await ev('__pd.msg()');
  const ocrWords = await ev(`(__pd.S.pages[1].ocr || []).map(w => w.t).join(' ')`);
  check('OCR reads the scanned page', ocrDone && /88213/.test(ocrWords), ocrMsg);
  check('undo steps refer to OCR words instead of copying them', await ev(`!__pd.snap().includes('88213')`));
  const key = (k, shift) => ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', ctrlKey: true, shiftKey: ${!!shift}, bubbles: true }))`);
  await key('z');
  const undone = await ev(`!__pd.S.pages[1].ocr`);
  await key('z', true);
  check('Ctrl+Z removes the OCR text, Ctrl+Shift+Z brings it back', undone && /88213/.test(await ev(`(__pd.S.pages[1].ocr || []).map(w => w.t).join(' ')`)));
  const refused = await ev(`(async () => {
    const no = p => p.then(() => false, () => true);
    return [
      await no(api.lib.save({ id: '../../outside', state: { pages: [] } })),
      await no(api.lib.load('not-a-document')),
      await no(api.lib.addSource('00000000-0000-0000-0000-000000000000', new Uint8Array(4))),
      await no(api.redact(new Uint8Array(4), [{ index: -1, rects: [[0, 0, 1, 1]] }])),
      await no(api.previewPage({ id: __pd.docId(), src: 0, idx: 0, rects: [], scale: 1e9 })),
      await no(api.ocr('not an image'))
    ];
  })()`);
  check('main process refuses malformed requests', refused.every(Boolean), JSON.stringify(refused));
  check('page buttons under thumbnails show their icons', await ev(`(() => {
    const b = document.querySelector('.thumb [data-act="rot"]'), r = b.getBoundingClientRect(), s = b.querySelector('svg').getBoundingClientRect();
    return s.width > 0 && s.left >= r.left && s.right <= r.right && s.top >= r.top && s.bottom <= r.bottom;
  })()`));
  await shot('2-editor.png');

  await ev('__pd.saveNow()');
  const libRoot = path.join(appData, 'library');
  const docs = fs.existsSync(libRoot) ? fs.readdirSync(libRoot) : [];
  const state = docs.length ? JSON.parse(fs.readFileSync(path.join(libRoot, docs[0], 'state.json'), 'utf8')) : null;
  check('autosave writes markups and OCR text to the library', !!state && state.pages[0].annots.length === 2 && state.pages[1].ocr?.length > 0,
    state ? `${state.pages[0].annots.length} markups, ${state.pages[1].ocr?.length || 0} OCR words` : 'no state.json');

  const built = await ev(`(async () => {
    const { bytes, redacted } = await __pd.buildPdf(); const b = new Uint8Array(bytes); let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return { b64: btoa(s), redacted };
  })()`);
  const outPdf = path.join(outDir, 'e2e-export.pdf');
  fs.writeFileSync(outPdf, Buffer.from(built.b64, 'base64'));
  const [p1, p2] = pdfText(fs.readFileSync(outPdf));
  check('export: redacted text is gone from the file', !p1.includes('SECRET') && !p1.includes('4471'));
  check('export: text around the redaction is kept', p1.includes('belongs to the client') && p1.includes('public line must survive'));
  check('export: added text is real PDF text', p1.includes('Approved by QA'));
  check('export: scanned page is searchable', p2.includes('88213'), p2.trim().replace(/\s+/g, ' ').slice(0, 60));

  await ev(`document.querySelector('#backBtn').click()`);
  check('library lists the document after going back', await until(`document.querySelectorAll('#libGrid .card').length === 1`));
  await sleep(400);
  await shot('3-library.png');
  check('no errors in the window console', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (e) {
  check('test run', false, e.message);
  if (pageErrors.length) console.log('\nWindow errors:\n' + pageErrors.slice(0, 5).join('\n'));
  try { console.log('Library message: ' + await ev(`document.querySelector('#libMsg').textContent`)); } catch {}
} finally {
  try { ws.close(); } catch {}
  child.kill();
  await sleep(500);
  try { fs.rmSync(appData, { recursive: true, force: true }); } catch {}
}
const failed = results.filter(r => !r).length;
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
if (failed && mainLog.trim()) console.log('\nMain process output:\n' + mainLog.trim().slice(-2000));
if (failed && consoleLog.length) console.log('\nWindow console:\n' + consoleLog.slice(-40).join('\n'));
console.log(`Screenshots and export: ${outDir}`);
process.exit(failed ? 1 : 0);
