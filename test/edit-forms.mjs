// Form filling and Edit text, driven with genuine mouse and keyboard input, then the exported
// PDF is checked with MuPDF and pdf-lib. Run with: npm run test:edit
//   VALDOTPDF_EXE=<path to ValdotPDF.exe> runs it against an installed or packaged copy.
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import * as mupdf from 'mupdf';

const require = createRequire(import.meta.url);
const { PDFDocument, StandardFonts, degrees, rgb } = require('pdf-lib');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test', 'output');
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valdotpdf-edit-'));
const exportPath = path.join(outDir, 'edit-forms-export.pdf');
if (fs.existsSync(exportPath)) fs.rmSync(exportPath);
const PORT = 9347;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };

// ---------- the test document ----------
async function makePdf() {
  const d = await PDFDocument.create();
  const times = await d.embedFont(StandardFonts.TimesRoman), helv = await d.embedFont(StandardFonts.Helvetica), bold = await d.embedFont(StandardFonts.HelveticaBold);
  const p1 = d.addPage([612, 792]);
  p1.drawText('Invoice date: 12 Oktober 2026', { x: 72, y: 700, size: 14, font: times });
  p1.drawText('Customer', { x: 72, y: 628, size: 9, font: helv });
  p1.drawText('Notes', { x: 72, y: 446, size: 9, font: helv });
  p1.drawText('I agree', { x: 94, y: 344, size: 10, font: helv });
  p1.drawText('Bank', { x: 94, y: 304, size: 10, font: helv }); p1.drawText('Cash', { x: 172, y: 304, size: 10, font: helv });
  p1.drawRectangle({ x: 60, y: 480, width: 300, height: 30, color: rgb(0.85, 0.85, 0.85) });
  p1.drawLine({ start: { x: 60, y: 492 }, end: { x: 360, y: 492 }, thickness: 1.5, color: rgb(0, 0, 0.8) });
  p1.drawText('Total: Rp 1.500.000', { x: 72, y: 490, size: 14, font: bold });
  p1.drawText('Status: Paid', { x: 400, y: 490, size: 14, font: helv });
  const form = d.getForm();
  form.createTextField('customer_name').addToPage(p1, { x: 72, y: 600, width: 250, height: 22 });
  const notes = form.createTextField('notes'); notes.enableMultiline(); notes.addToPage(p1, { x: 72, y: 380, width: 300, height: 60 });
  form.createCheckBox('agree').addToPage(p1, { x: 72, y: 340, width: 16, height: 16 });
  const pay = form.createRadioGroup('payment');
  pay.addOptionToPage('bank', p1, { x: 72, y: 300, width: 16, height: 16 }); pay.addOptionToPage('cash', p1, { x: 150, y: 300, width: 16, height: 16 });
  const city = form.createDropdown('city'); city.addOptions(['Jakarta', 'Bandung', 'Surabaya']); city.select('Jakarta'); city.addToPage(p1, { x: 72, y: 250, width: 150, height: 22 });
  const p2 = d.addPage([612, 792]);
  p2.setRotation(degrees(90));
  p2.drawText('Rotated value 42', { x: 300, y: 100, size: 16, font: helv, rotate: degrees(90) }); // reads left to right once the page is turned
  return Array.from(await d.save());
}

// ---------- app + DevTools ----------
const exe = process.env.VALDOTPDF_EXE;
// require('electron') gives the Electron binary's path and downloads it first if npm install didn't.
const child = spawn(exe || createRequire(import.meta.url)('electron'), exe ? [`--remote-debugging-port=${PORT}`] : [root, `--remote-debugging-port=${PORT}`], {
  env: { ...process.env, VALDOTPDF_TEST: '1', VALDOTPDF_USERDATA: tmp, VALDOTPDF_EXPORT_PATH: exportPath }, stdio: 'ignore'
});
let url;
for (let i = 0; i < 80 && !url; i++) { try { url = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(x => x.type === 'page' && x.url.includes('index.html'))?.webSocketDebuggerUrl; } catch {} await sleep(250); }
const ws = new WebSocket(url);
await new Promise(r => { ws.onopen = r; });
let id = 0; const waiting = new Map(); const errors = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
};
const send = (method, params = {}) => new Promise(r => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async x => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
async function until(x, ms = 10000) { const end = Date.now() + ms; while (Date.now() < end) { try { if (await ev(x)) return true; } catch {} await sleep(150); } return false; }

// genuine input
const mouse = (type, x, y, buttons = 0) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: 1 });
async function click(x, y) { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, 1); await mouse('mouseReleased', x, y, 0); await sleep(150); }
const KEYS = { Enter: ['Enter', 13, '\r'], Escape: ['Escape', 27], Delete: ['Delete', 46], Tab: ['Tab', 9, '\t'], ArrowDown: ['ArrowDown', 40], End: ['End', 35] };
async function press(key, mods = {}) {
  const [code, vk, txt] = KEYS[key] || [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0), key];
  const modifiers = (mods.ctrl ? 2 : 0) | (mods.shift ? 8 : 0);
  const text = mods.ctrl || key === 'Tab' ? undefined : txt;
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(150);
}
const type = async text => { await send('Input.insertText', { text }); await sleep(120); };
const at = (x, y, page = 0) => ev(`(() => { const r = document.querySelectorAll('#pages .page .ov')[${page}].getBoundingClientRect(), s = __pd.S.scale; return [r.left + ${x} * s, r.top + ${y} * s]; })()`);
const centre = (sel, i = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${i}]; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
const scrollTo = page => ev(`(() => { const el = document.querySelectorAll('#pages .page')[${page}]; document.querySelector('#viewer').scrollTop = el.offsetTop - 20; })()`);
const form = () => ev('JSON.stringify(__pd.S.form)');
const edits = () => ev(`__pd.S.pages.map(p => p.annots.filter(a => a.type === 'edit').map(a => a.text))`);
const editor = () => ev(`(() => { const t = document.querySelector('.ted'); return t ? { value: t.value, font: t.style.font, bg: t.style.background } : null; })()`);

try {
  await send('Runtime.enable'); await send('Page.enable'); await send('Page.bringToFront');
  check('app window loads', await until('!!(window.__pd && window.PDFLib)'));
  const bytes = await makePdf();
  await ev(`__pd.importFiles([{ name: 'invoice-test.pdf', bytes: new Uint8Array(${JSON.stringify(bytes)}) }])`);
  check('test PDF opens', await until(`__pd.S.pages.length === 2 && !document.querySelector('#edView').hidden`));
  check('form fields appear as inputs on the page', await until(`document.querySelectorAll('#pages .page:first-child .fld').length === 6`), `${await ev(`document.querySelectorAll('.fld').length`)} inputs`);
  await sleep(500);

  // ---------- 1. fill in the form ----------
  await click(...await centre('.fld[title="customer_name"]')); await type('PT Contoh Jaya');
  await click(...await centre('.fld[title="notes"]')); await type('Line one'); await press('Enter'); await type('Line two');
  await click(...await centre('.fld[title="agree"]'));
  await click(...await centre('.fld[title="payment"]', 1)); // the second radio button, "Cash"
  await press('Tab'); await press('ArrowDown');
  await click(...await at(560, 760));
  const f1 = JSON.parse(await form());
  check('type into a text field', f1['0:customer_name'] === 'PT Contoh Jaya', f1['0:customer_name']);
  check('type two lines into a multi-line field', f1['0:notes'] === 'Line one\nLine two');
  check('tick a checkbox', f1['0:agree'] === true);
  // pdf.js 4+ reports the option's name ("Cash"); older versions gave its appearance state ("1")
  check('choose a radio button', ['1', 'cash'].includes(String(f1['0:payment']).toLowerCase()) && await ev(`document.querySelectorAll('.fld[title="payment"]')[1].checked`), f1['0:payment']);
  check('change a dropdown with the keyboard', f1['0:city'] === 'Bandung', f1['0:city']);
  await press('z', { ctrl: true });
  const afterUndo = JSON.parse(await form());
  await press('z', { ctrl: true, shift: true });
  check('Ctrl+Z / Ctrl+Shift+Z undo and redo a form change', afterUndo['0:city'] !== 'Bandung' && JSON.parse(await form())['0:city'] === 'Bandung' && await ev(`document.querySelector('.fld[title="city"]').value`) === 'Bandung');

  // ---------- 2. Edit text ----------
  await press('e');
  check('E key picks Edit text', await ev('__pd.S.tool') === 'edit');
  await scrollTo(0);
  await mouse('mouseMoved', ...await at(150, 297)); await sleep(250);
  check('hovering shows which line can be edited', await ev(`!!document.querySelector('.ov .hov')`));
  await click(...await at(150, 297));
  const e1 = await editor();
  check('click opens the line for editing', e1?.value === 'Total: Rp 1.500.000', e1?.value);
  check('...in the same font style (bold sans)', /bold/.test(e1?.font || '') && /Helvetica|Arial/.test(e1?.font || ''), e1?.font);
  // grey while the preview loads, then see-through once the page shows the old words removed
  check('...on the line’s grey background', /rgb\((2[01]\d), \1, \1\)/.test(e1?.bg || '') || e1?.bg === 'transparent', e1?.bg);
  await press('a', { ctrl: true }); await type('Total: Rp 2.750.000'); await press('Enter');
  await click(...await at(160, 88));
  const e2 = await editor();
  check('serif line opens in a serif font', e2?.value === 'Invoice date: 12 Oktober 2026' && /Times/.test(e2?.font || ''), e2?.font);
  await press('a', { ctrl: true }); await type('Invoice date: 20 Oktober 2026'); await press('Enter');
  await click(...await at(440, 297)); await press('Escape');
  check('neighbouring cell is a separate line; unchanged means no edit', JSON.stringify((await edits())[0]) === JSON.stringify(['Total: Rp 2.750.000', 'Invoice date: 20 Oktober 2026']), JSON.stringify((await edits())[0]));
  await scrollTo(1); await sleep(400);
  await click(...await at(150, 294, 1));
  check('text on a rotated page can be edited', (await editor())?.value === 'Rotated value 42', (await editor())?.value);
  await press('a', { ctrl: true }); await type('Rotated value 99'); await press('Enter');
  await scrollTo(0); await sleep(200);
  await click(...await at(150, 297));
  check('clicking an edited line reopens the new text', (await editor())?.value === 'Total: Rp 2.750.000');
  await press('Escape');

  // the editor itself should show the page as the export will: old words gone, background kept,
  // and no flat patch drawn over it
  const view = await (async () => { await until(`(() => { const n = document.querySelectorAll('#pages .page')[0]; return !n.querySelector('.ov g[data-aid] > rect[fill^="#"]'); })()`, 8000);
    return ev(`(() => {
      const el = document.querySelectorAll('#pages .page')[0], cv = el.querySelector('canvas'), k = cv.width / parseFloat(el.style.width) * __pd.S.scale;
      const a = __pd.S.pages[0].annots.find(a => a.type === 'edit' && a.text.includes('2.750.000')), b = a.box;
      const d = cv.getContext('2d').getImageData(Math.round(b.x * k), Math.round(b.y * k), Math.round(b.w * k), Math.round(b.h * k)).data;
      let dark = 0, grey = 0, all = d.length / 4;
      for (let i = 0; i < d.length; i += 4) { if (d[i] < 80 && d[i + 1] < 80 && d[i + 2] < 80) dark++; if (Math.abs(d[i] - 217) < 12 && Math.abs(d[i + 2] - 217) < 12) grey++; }
      return { dark: dark / all, grey: grey / all, patch: !!el.querySelector('.ov g[data-aid] > rect[fill^="#"]') };
    })()`); })();
  check('editor shows the old words removed, background kept, no patch', view.dark < 0.01 && view.grey > 0.6 && !view.patch, JSON.stringify(view));

  // delete an edit = back to the original; undo brings the edit back
  await press('v');
  await click(...await at(110, 88));
  await press('Delete');
  const afterDel = (await edits())[0].length;
  await press('z', { ctrl: true });
  check('Delete reverts an edit, Ctrl+Z restores it', afterDel === 1 && (await edits())[0].length === 2);
  await ev(`document.querySelector('.thumb [data-act="rot"]').click()`);
  check('rotating a page with edits is refused with an explanation', await ev(`__pd.S.pages[0].rot === 0 && /edited text/.test(__pd.msg())`));

  // ---------- 3. saved and reopened ----------
  await ev('__pd.saveNow()');
  await ev(`document.querySelector('#backBtn').click()`);
  await until(`!document.querySelector('#libView').hidden && document.querySelectorAll('#libGrid .card').length === 1`);
  await ev(`document.querySelector('#libGrid .card [data-act="open"]').click()`);
  await until(`!document.querySelector('#edView').hidden && __pd.S.pages.length === 2`);
  check('reopen: form values restored into the inputs', await until(`document.querySelector('.fld[title="customer_name"]')?.value === 'PT Contoh Jaya' && document.querySelector('.fld[title="agree"]').checked`));
  check('reopen: text edits restored', JSON.stringify(await edits()) === JSON.stringify([['Total: Rp 2.750.000', 'Invoice date: 20 Oktober 2026'], ['Rotated value 99']]));
  await send('Page.bringToFront');
  const shot = await Promise.race([send('Page.captureScreenshot', { format: 'png' }), sleep(8000).then(() => null)]);
  if (shot?.result?.data) fs.writeFileSync(path.join(outDir, 'edit-forms.png'), Buffer.from(shot.result.data, 'base64'));

  // ---------- 4. export ----------
  await ev(`document.querySelector('#exportBtn').click()`);
  check('Export PDF writes the file', await until(`/Exported to/.test(__pd.msg())`, 60000) && fs.existsSync(exportPath), await ev('__pd.msg()'));
  check('no errors in the window console', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (e) {
  check('test run', false, e.stack || e.message);
} finally {
  try { ws.close(); } catch {}
  child.kill(); await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

// ---------- the exported file ----------
if (fs.existsSync(exportPath)) {
  console.log('\nExported PDF');
  const buf = fs.readFileSync(exportPath);
  const doc = mupdf.Document.openDocument(buf, 'application/pdf');
  const text = [0, 1].map(i => doc.loadPage(i).toStructuredText().asText());
  const json = JSON.parse(doc.loadPage(0).toStructuredText().asJSON());
  const fontOf = s => { for (const b of json.blocks || []) for (const l of b.lines || []) if ((l.text || '').includes(s)) return l.font?.name || ''; return ''; };
  check('new values are in the file', text[0].includes('Rp 2.750.000') && text[0].includes('20 Oktober 2026') && text[1].includes('Rotated value 99'));
  check('old values are gone from the file', !text[0].includes('1.500.000') && !text[0].includes('12 Oktober') && !text[1].includes('value 42'));
  check('text next to an edit is untouched', text[0].includes('Status: Paid') && text[0].includes('Customer'));
  check('edited total uses Helvetica-Bold', /Helvetica-Bold/.test(fontOf('2.750.000')), fontOf('2.750.000'));
  check('edited date uses Times-Roman', /Times-Roman/.test(fontOf('20 Oktober')), fontOf('20 Oktober'));
  check('form values are on the page', text[0].includes('PT Contoh Jaya') && text[0].includes('Line one') && text[0].includes('Line two') && text[0].includes('Bandung'));
  const lib = await PDFDocument.load(buf);
  check('form is flattened (values fixed, no editable fields left)', lib.getForm().getFields().length === 0);
  const pix = doc.loadPage(0).toPixmap([2, 0, 0, 2, 0, 0], mupdf.ColorSpace.DeviceRGB, false);
  fs.writeFileSync(path.join(outDir, 'edit-forms-export-page1.png'), pix.asPNG());
  fs.writeFileSync(path.join(outDir, 'edit-forms-export-page2.png'), doc.loadPage(1).toPixmap([2, 0, 0, 2, 0, 0], mupdf.ColorSpace.DeviceRGB, false).asPNG());
  const px = pix.getPixels(), stride = pix.getStride(), n = pix.getNumberOfComponents();
  const rgbAt = (x, y) => { const i = Math.round(y * 2) * stride + Math.round(x * 2) * n; return [px[i], px[i + 1], px[i + 2]]; };
  const share = (x0, y0, x1, y1, t) => { let h = 0, a = 0; for (let y = y0; y <= y1; y += 0.5) for (let x = x0; x <= x1; x += 0.5) { a++; if (t(rgbAt(x, y))) h++; } return h / a; };
  check('grey background under the edited total kept', share(250, 284, 355, 296, c => c.every(v => v > 200 && v < 230)) > 0.9);
  check('blue line through the edited total kept', share(75, 300, 230, 300, ([r, g, b]) => b > 120 && r < 90) > 0.4);
  check('checkbox ticked on the page', share(74, 438, 86, 450, c => c[0] < 100) > 0.05);
  check('Cash radio selected, Bank not', share(153, 478, 163, 490, c => c[0] < 100) > 0.05 && share(75, 478, 85, 490, c => c[0] < 100) < 0.02);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
