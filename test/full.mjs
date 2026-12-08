// Full feature test. Starts ValdotPDF with a throwaway library, uses every tool and page
// operation the way a person would (pointer events on the page, buttons, keyboard), exports,
// then renders the exported PDF with MuPDF and checks text and pixel colours where each
// markup should be. Run with: npm run test:full
//   VALDOTPDF_EXE=<path to ValdotPDF.exe> runs it against an installed or packaged copy.
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import * as mupdf from 'mupdf';

const require = createRequire(import.meta.url);
const { PDFDocument, StandardFonts } = require('pdf-lib');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test', 'output');
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valdotpdf-full-'));
const userData = path.join(tmp, 'userData'), oldLib = path.join(tmp, 'old-proofdesk-library'), exportPath = path.join(outDir, 'full-export.pdf');
const PORT = 9341;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };

// ---- an "old Proofdesk" library with one document, to test migration ----
{
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  d.addPage([612, 792]).drawText('From the old Proofdesk library', { x: 72, y: 700, size: 14, font: f });
  const id = crypto.randomUUID(), dir = path.join(oldLib, id);
  fs.mkdirSync(path.join(dir, 'sources'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sources', '0.pdf'), await d.save());
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, name: 'Migrated doc', created: Date.now(), updated: Date.now() - 1000, pageCount: 1, sources: 1 }));
}
if (fs.existsSync(exportPath)) fs.rmSync(exportPath);

const exe = process.env.VALDOTPDF_EXE;
// require('electron') gives the Electron binary's path and downloads it first if npm install didn't.
const child = spawn(exe || createRequire(import.meta.url)('electron'), exe ? [`--remote-debugging-port=${PORT}`] : [root, `--remote-debugging-port=${PORT}`], {
  env: { ...process.env, VALDOTPDF_TEST: '1', VALDOTPDF_USERDATA: userData, VALDOTPDF_OLD_LIBRARY: oldLib, VALDOTPDF_EXPORT_PATH: exportPath },
  stdio: ['ignore', 'pipe', 'pipe']
});
let mainLog = ''; child.stdout.on('data', d => { mainLog += d; }); child.stderr.on('data', d => { mainLog += d; });

// ---- DevTools connection ----
const pageErrors = [];
async function connect() {
  for (let i = 0; i < 80; i++) {
    try { const t = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(x => x.type === 'page' && x.url.includes('index.html')); if (t) return t.webSocketDebuggerUrl; } catch {}
    await sleep(250);
  }
  throw new Error('The app window did not open.');
}
const ws = new WebSocket(await connect());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const waiting = new Map();
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
};
const send = (method, params = {}) => new Promise(res => { const id = ++seq; waiting.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
}
async function until(expression, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await ev(expression)) return true; } catch {} await sleep(150); }
  return false;
}
const msg = () => ev('__pd.msg()');
const annots = i => ev(`__pd.S.pages[${i}].annots.map(a => a.type)`);

// In-page helpers that act like a person: pointer events on the page overlay, clicks, keys.
const HELPERS = `window.__t = {
  ov: i => document.querySelectorAll('#pages .page .ov')[i],
  at(i, x, y) { const r = this.ov(i).getBoundingClientRect(), s = __pd.S.scale; return { clientX: r.left + x * s, clientY: r.top + y * s }; },
  fire(el, type, i, [x, y]) { el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, ...this.at(i, x, y) })); },
  tool(t) { document.querySelector('[data-tool="' + t + '"]').click(); },
  drag(i, tool, pts) { if (tool) this.tool(tool); const ov = this.ov(i); this.fire(ov, 'pointerdown', i, pts[0]); for (const p of pts.slice(1)) this.fire(ov, 'pointermove', i, p); this.fire(ov, 'pointerup', i, pts[pts.length - 1]); },
  el(i, aid, handle) { return this.ov(i).querySelector('[data-aid="' + aid + '"]' + (handle ? '[data-handle]' : ':not([data-handle])')); },
  dragEl(i, aid, from, to, handle) { this.tool('select'); const ov = this.ov(i); this.fire(this.el(i, aid, handle), 'pointerdown', i, from); this.fire(ov, 'pointermove', i, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]); this.fire(ov, 'pointermove', i, to); this.fire(ov, 'pointerup', i, to); },
  select(i, aid, at) { this.tool('select'); this.fire(this.el(i, aid), 'pointerdown', i, at); this.fire(this.ov(i), 'pointerup', i, at); },
  key(key, opts = {}) { document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...opts })); },
  last(i, type) { return __pd.S.pages[i].annots.filter(a => a.type === type).slice(-1)[0]; },
  thumb(i, act) { document.querySelector('.thumb[data-pid="' + __pd.S.pages[i].id + '"] [data-act="' + act + '"]').click(); },
  find(q) { const f = document.querySelector('#find'); f.value = q; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }
};`;

async function makeTestPdf() {
  return ev(`(async () => {
    const { PDFDocument, StandardFonts } = PDFLib;
    const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica);
    const p1 = d.addPage([612, 792]);
    p1.drawText('Account SECRET-4471 belongs to the client', { x: 72, y: 700, size: 14, font: f });
    p1.drawText('This public line must survive', { x: 72, y: 600, size: 14, font: f });
    p1.drawText('Cover me 555', { x: 420, y: 262, size: 14, font: f });
    const c = document.createElement('canvas'); c.width = 1700; c.height = 2200;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 1700, 2200); x.fillStyle = '#111';
    x.font = 'bold 72px Arial'; x.fillText('INVOICE NUMBER 88213', 150, 320);
    x.font = '52px Arial'; x.fillText('Scanned copy for the records office', 150, 450);
    d.addPage([612, 792]).drawImage(await d.embedPng(c.toDataURL('image/png')), { x: 0, y: 0, width: 612, height: 792 });
    d.addPage([612, 792]).drawText('Third page marker', { x: 72, y: 700, size: 14, font: f });
    return Array.from(await d.save());
  })()`);
}

try {
  await send('Runtime.enable');
  check('app window loads (pdf.js, pdf-lib, app API)', await until('!!(window.__pd && window.pdfjsLib && window.PDFLib && window.api)'));
  await ev(HELPERS);

  // ---------- library & migration ----------
  check('migration: Proofdesk library copied into ValdotPDF', await until(`[...document.querySelectorAll('#libGrid .cname')].some(e => e.textContent === 'Migrated doc')`));

  const bytes = await makeTestPdf();
  await ev(`__pd.importFiles([{ name: 'full-test.pdf', bytes: new Uint8Array(${JSON.stringify(bytes)}) }])`);
  check('import: PDF added to library and opened', await until(`__pd.S.pages.length === 3 && !document.querySelector('#edView').hidden`));
  await sleep(600);

  // ---------- find (before OCR) ----------
  await ev(`__t.find('public')`);
  check('find: locates text on page 1', await until(`/1 match.*page 1/.test(__pd.msg())`), await msg());
  await ev(`__t.find('88213')`);
  check('find: scanned page has no text before OCR', await until(`/No matches/.test(__pd.msg())`), await msg());

  // ---------- markup tools on page 1 ----------
  await ev(`__t.drag(0, 'highlight', [[70, 178], [200, 188], [300, 197]])`);
  check('highlight tool', (await annots(0)).includes('hl'));
  await ev(`__t.drag(0, 'rect', [[320, 240], [370, 270], [420, 300]])`);
  check('box tool', (await annots(0)).includes('rect'));
  await ev(`__t.drag(0, 'draw', [[100, 420], [125, 445], [150, 470], [175, 445], [200, 420]])`);
  check('pen tool', (await annots(0)).includes('ink'));
  await ev(`__t.drag(0, 'cover', [[415, 512], [470, 525], [520, 536]])`);
  check('white-out tool', (await annots(0)).includes('cover'));
  await ev(`__t.drag(0, 'redact', [[124, 76], [170, 86], [221, 97]])`);
  check('redact tool', (await annots(0)).includes('redact'));

  const typed = await ev(`(async () => {
    __t.tool('text'); const ov = __t.ov(0); __t.fire(ov, 'pointerdown', 0, [72, 300]);
    await new Promise(r => setTimeout(r, 100));
    const ta = document.querySelector('.ted'); ta.value = 'Approved by QA'; ta.dispatchEvent(new Event('input'));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    return __t.last(0, 'text')?.text;
  })()`);
  check('text tool', typed === 'Approved by QA');

  // ---------- styling the selection ----------
  const styled = await ev(`(() => {
    const r = __t.last(0, 'rect'); __t.select(0, r.id, [320, 270]);
    document.querySelector('#swatches [data-c="#1E5FBF"]').click();
    const w = document.querySelector('#widthSel'); w.value = '5'; w.dispatchEvent(new Event('change'));
    const t = __t.last(0, 'text'); __t.select(0, t.id, [80, 300]);
    const s = document.querySelector('#sizeSel'); s.value = '24'; s.dispatchEvent(new Event('change'));
    return { color: r.color, width: r.width, size: __t.last(0, 'text').size };
  })()`);
  check('select + change colour', styled.color === '#1E5FBF', styled.color);
  check('select + change line width', styled.width === 5);
  check('select + change text size', styled.size === 24);

  const nudged = await ev(`(() => { const a = __t.last(0, 'ink'); __t.select(0, a.id, [150, 470]); const x0 = a.pts[0][0]; __t.key('ArrowRight', { shiftKey: true }); return __t.last(0, 'ink').pts[0][0] - x0; })()`);
  check('arrow keys nudge the selection', Math.abs(nudged - 10) < 0.01, `moved ${nudged} pt`);

  // ---------- delete, undo, redo ----------
  const delFlow = await ev(`(() => {
    __t.drag(0, 'rect', [[50, 700], [75, 720], [100, 740]]);
    const n = () => __pd.S.pages[0].annots.length, a = __t.last(0, 'rect'), start = n();
    __t.select(0, a.id, [50, 720]); __t.key('Delete'); const afterDel = n();
    __t.key('z', { ctrlKey: true }); const afterUndo = n();
    __t.key('z', { ctrlKey: true, shiftKey: true }); const afterRedo = n();
    return [start, afterDel, afterUndo, afterRedo];
  })()`);
  check('Delete key removes a markup', delFlow[1] === delFlow[0] - 1, delFlow.join('→'));
  check('Ctrl+Z restores it, Ctrl+Shift+Z removes it again', delFlow[2] === delFlow[0] && delFlow[3] === delFlow[1]);

  // ---------- image: place, move, resize ----------
  await ev(`(async () => {
    const c = document.createElement('canvas'); c.width = c.height = 100; const x = c.getContext('2d'); x.fillStyle = '#E00000'; x.fillRect(0, 0, 100, 100);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'red.png', { type: 'image/png' }));
    const inp = document.querySelector('#imgIn'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
  })()`);
  check('image: placed on the page', await until(`!!__t.last(0, 'img')`));
  const img = await ev(`(() => {
    const a = __t.last(0, 'img'), before = { x: a.x, y: a.y, w: a.w };
    __t.dragEl(0, a.id, [a.x + a.w / 2, a.y + a.h / 2], [a.x + a.w / 2 + 180, a.y + a.h / 2 + 240]);
    const m = __t.last(0, 'img');
    __t.dragEl(0, m.id, [m.x + m.w, m.y + m.h], [m.x + m.w + 25, m.y + m.h + 25], true);
    const r = __t.last(0, 'img'); return { before, x: r.x, y: r.y, w: r.w, h: r.h };
  })()`);
  check('image: dragged to a new position', Math.abs(img.x - img.before.x - 180) < 0.5 && Math.abs(img.y - img.before.y - 240) < 0.5, `x ${img.before.x.toFixed(1)}→${img.x.toFixed(1)}`);
  check('image: resized with the corner handle, keeping its shape', Math.abs(img.w - img.before.w - 25) < 0.5 && Math.abs(img.w - img.h) < 0.5, `w ${img.before.w}→${img.w}`);

  // ---------- signature ----------
  const sig = await ev(`(async () => {
    document.querySelector('#sigBtn').click();
    const pad = document.querySelector('#sigpad'), r = pad.getBoundingClientRect();
    const f = (type, fx, fy) => pad.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 3, pointerType: 'pen', buttons: 1, clientX: r.left + fx * r.width, clientY: r.top + fy * r.height }));
    f('pointerdown', .1, .6); for (let i = 1; i <= 20; i++) f('pointermove', .1 + i * .035, i % 2 ? .3 : .7); f('pointerup', .8, .6);
    const visibleBefore = !document.querySelector('#sigModal').hidden;
    document.querySelector('#sigUse').click();
    await new Promise(r => setTimeout(r, 100));
    const all = __pd.S.pages[0].annots.filter(a => a.type === 'img');
    return { visibleBefore, closed: document.querySelector('#sigModal').hidden, count: all.length, sig: all[all.length - 1] };
  })()`);
  check('signature: pad opens, drawing is placed on the page', sig.visibleBefore && sig.closed && sig.count === 2, `${sig.count} images on page`);

  // ---------- page operations ----------
  await ev(`__t.thumb(2, 'rot')`);
  check('rotate page (thumbnail button)', await until(`__pd.S.pages[2].rot === 90`));
  await sleep(300);
  await ev(`__t.drag(2, 'highlight', [[300, 200], [400, 230], [500, 260]])`);
  check('highlight on a rotated page', (await annots(2)).includes('hl'));

  await ev(`(() => { __pd.S.cur = 0; document.querySelector('#blankBtn').click(); })()`);
  check('insert blank page after page 1', await until(`__pd.S.pages.length === 4 && __pd.S.pages[1].src === -1`));
  await sleep(300);
  await ev(`(async () => {
    __t.tool('text'); __t.fire(__t.ov(1), 'pointerdown', 1, [100, 100]); await new Promise(r => setTimeout(r, 100));
    const ta = document.querySelector('.ted'); ta.value = 'Blank page note'; ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    __t.tool('select');
  })()`);
  check('text on the blank page', (await annots(1)).includes('text'));
  await ev(`__t.thumb(1, 'down')`);
  check('move page down (thumbnail button)', await until(`__pd.S.pages[2].src === -1 && __pd.S.pages[1].src === 0 && __pd.S.pages[1].idx === 1`));

  const extra = await ev(`(async () => {
    const { PDFDocument, StandardFonts } = PDFLib; const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    d.addPage([612, 792]).drawText('Appended page', { x: 72, y: 700, size: 14, font: f });
    await __pd.appendFile('extra.pdf', await d.save()); return __pd.S.pages.length;
  })()`);
  check('add pages from another PDF', extra === 5);
  await ev(`__t.thumb(4, 'del')`);
  const pd = [await ev('__pd.S.pages.length')];
  await ev(`__t.key('z', { ctrlKey: true })`); pd.push(await ev('__pd.S.pages.length'));
  await ev(`__t.key('y', { ctrlKey: true })`); pd.push(await ev('__pd.S.pages.length'));
  check('delete page, undo brings it back, redo deletes again', pd.join() === '4,5,4', pd.join('→'));

  // ---------- zoom ----------
  const zoom = await ev(`(() => { const s0 = __pd.S.scale; document.querySelector('#zoomIn').click(); const s1 = __pd.S.scale; document.querySelector('#zoomOut').click(); const s2 = __pd.S.scale; document.querySelector('#fitBtn').click(); return [s0, s1, s2, __pd.S.scale, document.querySelector('#zoomLbl').textContent]; })()`);
  check('zoom in / out / fit width', zoom[1] > zoom[0] && zoom[2] < zoom[1] && zoom[3] > 0, zoom.slice(0, 4).map(z => Math.round(z * 100) + '%').join(' → '));

  // ---------- OCR ----------
  await ev(`document.querySelector('#ocrBtn').click()`);
  const ocrDone = await until(`/Recognized|failed|No pages/.test(__pd.msg())`, 180000);
  check('OCR: scanned page recognised', ocrDone && /88213/.test(await ev(`(__pd.S.pages[1].ocr || []).map(w => w.t).join(' ')`)), await msg());
  await ev(`(() => { __pd.S.cur = 0; __t.find('88213'); })()`);
  check('find: OCR text is searchable', await until(`/match.*page 2/.test(__pd.msg())`), await msg());

  // ---------- autosave, close, reopen ----------
  await ev('__pd.saveNow()');
  const before = await ev(`JSON.stringify(__pd.S.pages.map(p => [p.src, p.idx, p.rot, p.annots.length, !!p.ocr]))`);
  await ev(`document.querySelector('#backBtn').click()`);
  check('back to library: both documents listed', await until(`!document.querySelector('#libView').hidden && document.querySelectorAll('#libGrid .card').length === 2`));
  await ev(`[...document.querySelectorAll('#libGrid .card')].find(c => c.querySelector('.cname').textContent === 'full-test').querySelector('[data-act="open"]').click()`);
  await until(`!document.querySelector('#edView').hidden && __pd.S.pages.length === 4`);
  const after = await ev(`JSON.stringify(__pd.S.pages.map(p => [p.src, p.idx, p.rot, p.annots.length, !!p.ocr]))`);
  check('reopen: pages, rotation, markups and OCR all restored', before === after, after);

  // ---------- export (Export PDF button) ----------
  await ev(`document.querySelector('#exportBtn').click()`);
  check('Export PDF button writes the file', await until(`/Exported to/.test(__pd.msg())`, 60000) && fs.existsSync(exportPath), await msg());
  await shot('full-editor.png');

  // ---------- rename & Recycle Bin ----------
  await ev(`document.querySelector('#backBtn').click()`);
  await until(`!document.querySelector('#libView').hidden && document.querySelectorAll('#libGrid .card').length === 2`);
  const renamed = await ev(`(async () => {
    const card = [...document.querySelectorAll('#libGrid .card')].find(c => c.querySelector('.cname').textContent === 'full-test');
    card.querySelector('[data-act="rename"]').click();
    const inp = card.querySelector('.cname input'); inp.value = 'Renamed report'; inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await new Promise(r => setTimeout(r, 400));
    return [...document.querySelectorAll('#libGrid .cname')].map(e => e.textContent);
  })()`);
  check('rename a document', renamed.includes('Renamed report'), renamed.join(', '));
  await ev(`(() => { const card = [...document.querySelectorAll('#libGrid .card')].find(c => c.querySelector('.cname').textContent === 'Migrated doc'); const b = card.querySelector('[data-act="trash"]'); b.click(); b.click(); })()`);
  check('move a document to the Recycle Bin (asks first)', await until(`document.querySelectorAll('#libGrid .card').length === 1`));
  await shot('full-library.png');
  check('no errors in the window console', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (e) {
  check('test run', false, e.stack || e.message);
} finally {
  try { ws.close(); } catch {}
  child.kill();
}

// ---------- inspect the exported PDF ----------
async function shot(name) {
  await send('Page.bringToFront');
  const r = await Promise.race([send('Page.captureScreenshot', { format: 'png' }), sleep(8000).then(() => null)]);
  if (r?.result?.data) fs.writeFileSync(path.join(outDir, name), Buffer.from(r.result.data, 'base64'));
}
if (fs.existsSync(exportPath)) {
  const doc = mupdf.Document.openDocument(fs.readFileSync(exportPath), 'application/pdf');
  const SC = 2;
  const pages = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    const pix = page.toPixmap([SC, 0, 0, SC, 0, 0], mupdf.ColorSpace.DeviceRGB, false);
    fs.writeFileSync(path.join(outDir, `full-export-page${i + 1}.png`), pix.asPNG());
    pages.push({ text: page.toStructuredText().asText(), bounds: page.getBounds(), pix: { w: pix.getWidth(), h: pix.getHeight(), n: pix.getNumberOfComponents(), stride: pix.getStride(), px: pix.getPixels().slice() } });
  }
  const rgb = (p, x, y) => { const { px, stride, n } = pages[p].pix, i = Math.round(y * SC) * stride + Math.round(x * SC) * n; return [px[i], px[i + 1], px[i + 2]]; };
  const region = (p, x0, y0, x1, y1, test) => { let hit = 0, all = 0; for (let y = y0; y <= y1; y += 0.5) for (let x = x0; x <= x1; x += 0.5) { all++; if (test(rgb(p, x, y))) hit++; } return hit / all; };
  // A highlight is see-through (38% yellow, multiplied), so on white it is a pale yellow.
  const isYellow = ([r, g, b]) => r > 240 && g > 220 && b < 215 && g - b > 25, isBlue = ([r, g, b]) => b > 140 && r < 100, isRed = ([r, g, b]) => r > 170 && g < 90 && b < 90;
  const isBlack = ([r, g, b]) => r < 40 && g < 40 && b < 40, isWhite = ([r, g, b]) => r > 245 && g > 245 && b > 245;

  console.log('\nExported PDF');
  check('export: 4 pages in the new order', pages.length === 4 && pages[1].text.includes('88213') && pages[2].text.includes('Blank page note') && pages[3].text.includes('Third page marker'));
  check('export: rotated page is landscape', pages[3].bounds[2] - pages[3].bounds[0] > pages[3].bounds[3] - pages[3].bounds[1], JSON.stringify(pages[3].bounds));
  check('export: redacted text removed from the file', !pages[0].text.includes('SECRET') && !pages[0].text.includes('4471'));
  check('export: redaction drawn as a black box', region(0, 130, 80, 215, 93, isBlack) > 0.95);
  check('export: surrounding text kept', pages[0].text.includes('belongs to the client') && pages[0].text.includes('public line must survive'));
  check('export: highlight in place', region(0, 275, 181, 297, 194, isYellow) > 0.9);
  check('export: box recoloured blue at 5 pt', region(0, 319, 250, 321, 290, isBlue) > 0.9 && region(0, 330, 250, 410, 290, isWhite) > 0.95);
  check('export: pen stroke in place (after nudge)', isRed(rgb(0, 160, 470)) && isRed(rgb(0, 110, 420)), `${rgb(0, 160, 470)}`);
  check('export: white-out covers the text visually', region(0, 418, 516, 517, 533, isWhite) > 0.99);
  check('export: added text, resized to 24 pt', pages[0].text.includes('Approved by QA'));
  check('export: image at its moved and resized position', region(0, 452, 602, 545, 695, isRed) > 0.95);
  check('export: signature placed', region(0, 221, 540, 391, 700, isBlue) > 0.002);
  check('export: highlight on the rotated page in place', region(3, 310, 205, 490, 255, isYellow) > 0.9);
  check('export: OCR text layer makes the scan searchable', pages[1].text.includes('88213') && pages[1].text.includes('records office'));
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
if (failed && mainLog.trim()) console.log('\nMain process output:\n' + mainLog.trim().slice(-1500));
console.log(`Screenshots and the exported PDF (rendered per page): ${outDir}`);
process.exit(failed ? 1 : 0);
