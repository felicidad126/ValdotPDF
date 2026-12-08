// Real-input test: drives ValdotPDF with genuine (trusted) mouse and keyboard events through
// Chromium's input pipeline, so clicks, focus and default browser behaviour happen exactly as
// they do for a person. Run with: npm run test:input
//   VALDOTPDF_EXE=<path to ValdotPDF.exe> runs it against an installed or packaged copy.
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test', 'output');
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valdotpdf-input-'));
const PORT = 9345;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };

const exe = process.env.VALDOTPDF_EXE;
// require('electron') gives the Electron binary's path and downloads it first if npm install didn't.
const child = spawn(exe || createRequire(import.meta.url)('electron'), exe ? [`--remote-debugging-port=${PORT}`] : [root, `--remote-debugging-port=${PORT}`], {
  env: { ...process.env, VALDOTPDF_TEST: '1', VALDOTPDF_USERDATA: tmp }, stdio: 'ignore'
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

// ---- real input ----
const mouse = (type, x, y, buttons = 0, clickCount = 1) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount });
async function click(x, y) { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, 1); await mouse('mouseReleased', x, y, 0); await sleep(120); }
async function drag(points) {
  const [x0, y0] = points[0]; await mouse('mouseMoved', x0, y0); await mouse('mousePressed', x0, y0, 1);
  for (const [x, y] of points.slice(1)) { await mouse('mouseMoved', x, y, 1); await sleep(16); }
  const [x1, y1] = points[points.length - 1]; await mouse('mouseReleased', x1, y1, 0); await sleep(150);
}
const KEYS = { Enter: ['Enter', 13], Escape: ['Escape', 27], Delete: ['Delete', 46] };
async function press(key, mods = {}) {
  const [code, vk] = KEYS[key] || [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)];
  const modifiers = (mods.ctrl ? 2 : 0) | (mods.shift ? 8 : 0);
  // A real Enter key press carries "\r" as its text; that is what types a new line.
  const text = mods.ctrl ? undefined : key.length === 1 ? key : key === 'Enter' ? '\r' : undefined;
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(120);
}
const type = async text => { await send('Input.insertText', { text }); await sleep(120); };
// page point (in PDF points, top-left origin) -> window pixel
const at = (x, y, page = 0) => ev(`(() => { const r = document.querySelectorAll('#pages .page .ov')[${page}].getBoundingClientRect(), s = __pd.S.scale; return [r.left + ${x} * s, r.top + ${y} * s]; })()`);
const centre = sel => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
const texts = () => ev(`__pd.S.pages[0].annots.filter(a => a.type === 'text').map(a => a.text)`);
const types = () => ev(`__pd.S.pages[0].annots.map(a => a.type)`);
const tool = () => ev('__pd.S.tool');

try {
  await send('Runtime.enable'); await send('Page.enable'); await send('Page.bringToFront');
  check('app window loads', await until('!!(window.__pd && window.PDFLib)'));
  await ev(`(async () => { const { PDFDocument, StandardFonts } = PDFLib; const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    d.addPage([612, 792]).drawText('Existing PDF text here', { x: 72, y: 700, size: 14, font: f }); await __pd.importFiles([{ name: 'input-test.pdf', bytes: await d.save() }]); })()`);
  await until(`__pd.S.pages.length === 1 && !document.querySelector('#edView').hidden`);
  await sleep(600);

  // ---------- Text tool ----------
  await click(...await centre('button[data-tool="text"]'));
  check('click Text tool button', await tool() === 'text');
  await click(...await at(150, 300));
  check('click on page opens a text box with the cursor in it', await ev(`!!document.querySelector('.ted') && document.activeElement === document.querySelector('.ted')`));
  await type('Hello hd'); await press('Enter'); await type('second line');
  check('typing goes into the box (letters like h/d do not switch tools)', await ev(`document.querySelector('.ted')?.value`) === 'Hello hd\nsecond line' && await tool() === 'text');
  await click(...await at(400, 650));
  check('clicking away keeps the text on the page', JSON.stringify(await texts()) === JSON.stringify(['Hello hd\nsecond line']), JSON.stringify(await texts()));
  check('...and does not open a new empty box', await ev(`!document.querySelector('.ted')`) || await ev(`document.querySelector('.ted').value === ''`));
  if (await ev(`!!document.querySelector('.ted')`)) await press('Escape');

  await click(...await at(160, 306));
  check('clicking existing text opens it for editing', await ev(`document.querySelector('.ted')?.value`) === 'Hello hd\nsecond line');
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 2 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 2 });
  await type(' (edited)'); await press('Escape');
  check('edit and press Escape saves the change', JSON.stringify(await texts()) === JSON.stringify(['Hello hd\nsecond line (edited)']), JSON.stringify(await texts()));

  await click(...await at(150, 500)); await type('Ctrl+Enter test'); await press('Enter', { ctrl: true });
  check('Ctrl+Enter finishes a text box', (await texts()).includes('Ctrl+Enter test') && await ev(`!document.querySelector('.ted')`));

  await click(...await at(150, 550)); await press('Escape');
  check('an empty text box is discarded', (await texts()).length === 2);

  // ---------- shortcuts & drawing tools ----------
  await press('h');
  check('H key picks the highlight tool', await tool() === 'highlight');
  await drag([await at(70, 80), await at(150, 90), await at(250, 98)]);
  check('drag with real mouse draws a highlight', (await types()).includes('hl'));
  await press('d');
  await drag([await at(80, 420), await at(130, 470), await at(180, 420), await at(230, 470)]);
  check('D key + drag draws with the pen', (await types()).includes('ink'));
  await press('r');
  await drag([await at(320, 380), await at(380, 420), await at(450, 460)]);
  check('R key + drag draws a box', (await types()).includes('rect'));

  // ---------- select, move, delete, undo ----------
  await press('v');
  const before = await ev(`(() => { const a = __pd.S.pages[0].annots.find(a => a.type === 'rect'); return [a.x, a.y]; })()`);
  await click(...await at(320, 420));
  check('V + click selects the box', await ev(`__pd.S.sel && __pd.S.pages[0].annots.find(a => a.id === __pd.S.sel.aid)?.type === 'rect'`));
  await drag([await at(320, 420), await at(360, 450), await at(400, 480)]);
  const afterMove = await ev(`(() => { const a = __pd.S.pages[0].annots.find(a => a.type === 'rect'); return [a.x, a.y]; })()`);
  check('drag moves the selected box', Math.abs(afterMove[0] - before[0] - 80) < 1 && Math.abs(afterMove[1] - before[1] - 60) < 1, `moved ${(afterMove[0] - before[0]).toFixed(1)}, ${(afterMove[1] - before[1]).toFixed(1)}`);
  await press('Delete');
  check('Delete key removes it', !(await types()).includes('rect'));
  await press('z', { ctrl: true });
  check('Ctrl+Z brings it back', (await types()).includes('rect'));
  await click(...await at(560, 760));
  check('clicking empty paper clears the selection', await ev('!__pd.S.sel'));

  await send('Page.bringToFront');
  const shot = await Promise.race([send('Page.captureScreenshot', { format: 'png' }), sleep(8000).then(() => null)]);
  if (shot?.result?.data) fs.writeFileSync(path.join(outDir, 'real-input.png'), Buffer.from(shot.result.data, 'base64'));
  check('no errors in the window console', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (e) {
  check('test run', false, e.stack || e.message);
} finally {
  try { ws.close(); } catch {}
  child.kill(); await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
