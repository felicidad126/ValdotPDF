(() => {
const api = window.api;
const $ = s => document.querySelector(s);
const SVGNS = 'http://www.w3.org/2000/svg';
const viewer = $('#viewer'), pagesEl = $('#pages'), thumbsEl = $('#thumbs');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let uidN = 0; const nid = () => 'a' + (++uidN).toString(36) + Math.random().toString(36).slice(2, 7);

const COLORS = ['#1B2421', '#C62D2D', '#1E5FBF', '#1F7A4D', '#FFD43B', '#FF8FB1'];
// form: values the user has typed into the PDF's own form fields, keyed by "<source>:<field name>".
const S = { sources: [], pages: [], imgs: {}, form: {}, scale: 1, mode: 'auto', tool: 'select',
  color: '#C62D2D', hlColor: '#FFD43B', width: 2, size: 14, sel: null, name: '', cur: 0 };
let DOC = null; // library entry of the open document

function status(t, kind, action) {
  const m = $('#msg'); m.textContent = t; m.className = 'msg ' + (kind || ''); m.title = t;
  const b = $('#msgAction');
  if (action) { b.textContent = action.label; b.onclick = action.run; b.hidden = false; } else b.hidden = true;
}
function libStatus(t, kind) { const m = $('#libMsg'); m.textContent = t; m.className = 'msg ' + (kind || ''); }

const pdfjs = window.pdfjsLib;
pdfjs.GlobalWorkerOptions.workerSrc = '../node_modules/pdfjs-dist/build/pdf.worker.min.mjs';
const PDFJS_ROOT = '../node_modules/pdfjs-dist/';
// wasm: JPEG 2000 / JBIG2 images and ICC colours; iccs: the CMYK profile
const PDFJS_OPTS = { cMapUrl: PDFJS_ROOT + 'cmaps/', cMapPacked: true, standardFontDataUrl: PDFJS_ROOT + 'standard_fonts/', wasmUrl: PDFJS_ROOT + 'wasm/', iccUrl: PDFJS_ROOT + 'iccs/' };

/* ---------- geometry ---------- */
const pageById = id => S.pages.find(p => p.id === id);
function base(p) { return p.src < 0 ? { w: p.w, h: p.h, rot: 0 } : S.sources[p.src].info[p.idx]; }
function dims(p) { const b = base(p); const R = (((b.rot + p.rot) % 360) + 360) % 360; return R % 180 ? { W: b.h, H: b.w, R } : { W: b.w, H: b.h, R }; }
const mctx = document.createElement('canvas').getContext('2d');
// Fonts for added and edited text: the PDF standard fonts, shown on screen with their usual stand-ins.
const FONT_CSS = { sans: 'Helvetica, Arial, sans-serif', serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };
// a.face: an installed font matched to an OCR'd line (one of the names main.js knows)
const fontCss = a => `${a.italic ? 'italic ' : ''}${a.bold ? 'bold ' : ''}${a.size}px ${a.face ? `"${a.face}", ` : ''}${FONT_CSS[a.font || 'sans']}`;
function textBox(a) {
  const lines = a.text.split('\n'); mctx.font = fontCss(a);
  return { x: a.x, y: a.y, w: Math.max(4, ...lines.map(l => mctx.measureText(l).width)), h: lines.length * a.size * 1.2 };
}
function bbox(a) {
  if (a.type === 'text') return textBox(a);
  if (a.type === 'edit') {
    const t = textBox(a), b = a.box, x = Math.min(t.x, b.x), y = Math.min(t.y, b.y);
    return { x, y, w: Math.max(t.x + t.w, b.x + b.w) - x, h: Math.max(t.y + t.h, b.y + b.h) - y };
  }
  if (a.type === 'ink') {
    const xs = a.pts.map(p => p[0]), ys = a.pts.map(p => p[1]), r = a.width / 2;
    const x = Math.min(...xs) - r, y = Math.min(...ys) - r;
    return { x, y, w: Math.max(...xs) + r - x, h: Math.max(...ys) + r - y };
  }
  return { x: a.x, y: a.y, w: a.w, h: a.h };
}
const RESIZABLE = { hl: 1, rect: 1, cover: 1, redact: 1, img: 1 };

/* ---------- history & autosave ---------- */
const undoStack = [], redoStack = [];
// Undo steps are JSON snapshots. OCR word lists are large and never changed in place (only
// replaced or dropped), so a snapshot stores a reference to each list instead of a copy;
// a 300-page scan then costs a few kilobytes per step instead of megabytes.
const ocrIds = new WeakMap(), ocrById = new Map(); let ocrN = 0;
const snap = () => JSON.stringify({ pages: S.pages, form: S.form }, (k, v) => {
  if (k !== 'ocr' || !Array.isArray(v)) return v;
  let id = ocrIds.get(v);
  if (!id || !ocrById.has(id)) { id = '#ocr' + (++ocrN); ocrIds.set(v, id); ocrById.set(id, v); }
  return id;
});
const restore = s => {
  const o = JSON.parse(s, (k, v) => (k === 'ocr' && typeof v === 'string' ? ocrById.get(v) : v));
  S.pages = o.pages; S.form = o.form;
};
function pushUndo(prev) { undoStack.push(prev ?? snap()); if (undoStack.length > 150) undoStack.shift(); redoStack.length = 0; scheduleSave(); updateUI(); }
function undo() { commitEditor(); if (!undoStack.length) return; redoStack.push(snap()); restore(undoStack.pop()); afterHistory(); }
function redo() { commitEditor(); if (!redoStack.length) return; undoStack.push(snap()); restore(redoStack.pop()); afterHistory(); }
function afterHistory() { S.sel = null; S.cur = clamp(S.cur, 0, S.pages.length - 1); refresh(); scheduleSave(); }

let saveTimer = 0, dirty = false, saving = null;
function setSaveState(t, err) { const el = $('#saveState'); el.textContent = t; el.classList.toggle('err', !!err); }
function scheduleSave() { if (!DOC) return; dirty = true; setSaveState('Unsaved changes'); clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 800); }
async function saveNow() {
  clearTimeout(saveTimer);
  if (saving) await saving;
  if (!DOC || !dirty) return;
  dirty = false; setSaveState('Saving…');
  const doc = DOC;
  saving = (async () => {
    try {
      const used = {};
      for (const p of S.pages) for (const a of p.annots) if (a.type === 'img' && S.imgs[a.img]) used[a.img] = S.imgs[a.img];
      let thumb = null;
      try { thumb = await libraryThumb(S.pages[0]); } catch {}
      await api.lib.save({ id: doc.id, state: { v: 1, pages: S.pages, imgs: used, form: S.form }, thumb, pageCount: S.pages.length });
      if (DOC === doc) setSaveState(dirty ? 'Unsaved changes' : 'All changes saved');
    } catch (e) {
      dirty = true; setSaveState('Not saved', true);
      status(`Couldn't save your changes to the library: ${e.message}`, 'err');
    }
  })();
  await saving; saving = null;
}

// First page with its markups drawn on, for the library card.
async function libraryThumb(p) {
  const { W, H } = dims(p), sc = 240 / W;
  const off = await renderTo(p, sc, {}); if (!off) return null;
  if (p.annots.length) {
    const svg = `<svg xmlns="${SVGNS}" width="${off.width}" height="${off.height}" viewBox="0 0 ${W} ${H}">${p.annots.map(a => annotSVG(a, false)).join('')}</svg>`;
    const im = await loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
    off.getContext('2d').drawImage(im, 0, 0);
  }
  return off.toDataURL('image/png');
}

/* ---------- loading ---------- */
async function loadSource(bytes) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), ...PDFJS_OPTS }).promise;
  const info = [];
  for (let i = 1; i <= doc.numPages; i++) { const pg = await doc.getPage(i); const v = pg.view; info.push({ w: v[2] - v[0], h: v[3] - v[1], rot: pg.rotate || 0 }); }
  return { bytes, doc, info, pages: {}, text: {}, fields: {}, lines: {} };
}
async function getPg(si, idx) { const s = S.sources[si]; return s.pages[idx] || (s.pages[idx] = s.doc.getPage(idx + 1)); }

/* ---------- form fields ---------- */
// The PDF's own fill-in fields on a page, positioned in displayed-page points.
async function pageFields(p) {
  if (p.src < 0) return [];
  const { R } = dims(p), key = `${p.idx}|${R}`, src = S.sources[p.src];
  if (!src.fields[key]) src.fields[key] = (async () => {
    const pg = await getPg(p.src, p.idx), vp = pg.getViewport({ scale: 1, rotation: R });
    const annots = await pg.getAnnotations({ intent: 'display' });
    return annots.filter(a => a.annotationType === 20 && a.fieldName && !a.hidden && ['Tx', 'Btn', 'Ch'].includes(a.fieldType) && !a.pushButton).map(a => {
      const [x1, y1] = vp.convertToViewportPoint(a.rect[0], a.rect[1]), [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[3]);
      const kind = a.fieldType === 'Tx' ? 'text' : a.fieldType === 'Ch' ? 'choice' : a.checkBox ? 'check' : a.radioButton ? 'radio' : null;
      return {
        kind, name: a.fieldName, key: `${p.src}:${a.fieldName}`, readOnly: !!a.readOnly, multiLine: !!a.multiLine, maxLen: a.maxLen || 0,
        x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1),
        fontSize: (a.defaultAppearanceData && a.defaultAppearanceData.fontSize) || 0, align: a.textAlignment || 0,
        // initial value as stored in the PDF
        value: kind === 'check' ? (!!a.fieldValue && a.fieldValue !== 'Off' && a.fieldValue === a.exportValue) : Array.isArray(a.fieldValue) ? (a.fieldValue[0] ?? '') : (a.fieldValue ?? ''),
        on: a.exportValue || a.buttonValue, options: (a.options || []).map(o => ({ value: o.exportValue, label: o.displayValue })),
        combo: !!a.combo
      };
    }).filter(f => f.kind);
  })();
  return src.fields[key];
}
const fieldValue = f => (f.key in S.form ? S.form[f.key] : f.value);
// Text size for a form field: the PDF's own size ("0" means automatic), shrunk so the text fits.
// Used for both the on-screen input and the exported page, so they match.
function fieldFontSize(daSize, h, multiLine, value) {
  if (multiLine) {
    const lines = Math.max(1, String(value ?? '').split('\n').length);
    return clamp(daSize || 10, 6, Math.max(6, Math.min(14, (h - 4) / (lines * 1.15))));
  }
  return clamp(daSize || h * 0.68, 6, Math.max(6, h * 0.75));
}

/* ---------- existing text, for Edit text ---------- */
// Lines of text on a page in displayed-page points: the PDF's own text, or, on a page without any
// (a scan, or one printed with its letters drawn as shapes), the words found by Make searchable.
async function pageLines(p) {
  const own = await pdfLines(p);
  return own.length || !p.ocr ? own : ocrLines(p);
}
// OCR words grouped into lines. The old words are shapes or pixels, not text, so an edit on one of
// these lines hides them under a patch in the background colour (a.ocr) instead of removing them.
const ocrLineCache = new WeakMap();
function ocrLines(p) {
  if (ocrLineCache.has(p.ocr)) return ocrLineCache.get(p.ocr);
  const mid = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * 0.5)]; };
  // rows: words whose heights overlap by more than half; then a row splits where words are far apart
  const rows = [];
  for (const w of [...p.ocr].sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2))) {
    const r = rows.find(r => Math.min(r.y1, w.y + w.h) - Math.max(r.y0, w.y) > Math.min(r.y1 - r.y0, w.h) * 0.5);
    if (r) { r.ws.push(w); r.y0 = Math.min(r.y0, w.y); r.y1 = Math.max(r.y1, w.y + w.h); }
    else rows.push({ y0: w.y, y1: w.y + w.h, ws: [w] });
  }
  const groups = [];
  for (const r of rows) {
    const ws = r.ws.sort((a, b) => a.x - b.x), gap = mid(ws.map(w => w.h)) * 1.6;
    let g = null;
    for (const w of ws) {
      if (g && w.x - g.x1 < gap) { g.ws.push(w); g.x1 = Math.max(g.x1, w.x + w.w); }
      else groups.push(g = { x1: w.x + w.w, ws: [w] });
    }
  }
  const lines = groups.map(g => {
    const ws = g.ws;
    const x0 = ws[0].x, x1 = Math.max(...ws.map(w => w.x + w.w));
    const top = Math.min(...ws.map(w => w.y)), bottom = Math.max(...ws.map(w => w.y + w.h));
    const hs = ws.map(w => w.h), tall = hs.filter(h => h >= Math.max(...hs) * 0.5); // not dashes or dots
    const size = Math.max(4, mid(tall) / 0.75);
    // most words have no descender, so a lower-middle bottom edge is the baseline
    const bottoms = ws.map(w => w.y + w.h).sort((a, b) => a - b), base = bottoms[Math.floor((bottoms.length - 1) * 0.4)];
    return { text: ws.map(w => w.t).join(' '), x0, x1, base, size, font: 'sans', bold: false, italic: false, ocr: true,
      words: ws.map(({ t, x, y, w, h }) => ({ t, x, y, w, h })),
      box: { x: x0 - 1.5, y: top - 1.5, w: x1 - x0 + 3, h: bottom - top + 3 } };
  });
  // OCR boxes make sizes jitter from line to line; lines close to the body size get exactly that size
  if (lines.length) {
    const body = mid(lines.map(l => l.size));
    for (const l of lines) if (Math.abs(l.size - body) < body * 0.3) l.size = body;
  }
  ocrLineCache.set(p.ocr, lines);
  return lines;
}
/* ---------- matching the look of an OCR'd line ---------- */
// The lettering is only pixels or shapes, so the font is found by drawing each word in every
// installed candidate font and comparing its outline with the word on the page.
let sysFonts = null;
const sysFontList = () => sysFonts || (sysFonts = api.fonts().catch(() => []));
const GW = 64, GH = 20, R0 = 48; // comparison grid, and the size candidates are drawn at
const HI = 300 / 72; // the page is drawn at 300 dpi to compare against
let hiPage = null; // { key, cv }: the last page drawn for it
const inkCv = document.createElement('canvas'), inkCtx = inkCv.getContext('2d', { willReadFrequently: true });
// Ink of a pixel region as a GW×GH grid cropped to the ink's own bounds (null if there is none).
function inkGrid(data, w, h, dark) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (dark(data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11)) { ink[y * w + x] = 1; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  let count = 0; for (let i = 0; i < ink.length; i++) count += ink[i];
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, grid = new Uint8Array(GW * GH);
  for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) {
    const sx0 = x0 + Math.floor(gx * bw / GW), sx1 = x0 + Math.max(Math.floor(gx * bw / GW) + 1, Math.floor((gx + 1) * bw / GW));
    const sy0 = y0 + Math.floor(gy * bh / GH), sy1 = y0 + Math.max(Math.floor(gy * bh / GH) + 1, Math.floor((gy + 1) * bh / GH));
    let n = 0, t = 0;
    for (let y = sy0; y < sy1; y++) for (let x = sx0; x < sx1; x++) { t++; n += ink[y * w + x]; }
    grid[gy * GW + gx] = n * 3 >= t ? 1 : 0;
  }
  return { grid, x0, y0, bw, bh, density: count / ((x1 - x0 + 1) * (y1 - y0 + 1)) };
}
// A word drawn in a candidate font: its ink grid and where its ink sits relative to the pen.
const candCache = new Map();
function candidate(text, face, bold) {
  const key = `${face}|${bold}|${text}`;
  if (candCache.has(key)) return candCache.get(key);
  inkCtx.font = `${bold ? 'bold ' : ''}${R0}px "${face}"`;
  const m = inkCtx.measureText(text), pad = 8;
  const w = Math.ceil(m.actualBoundingBoxLeft + m.actualBoundingBoxRight) + pad * 2, h = Math.ceil(R0 * 1.6);
  inkCv.width = Math.max(4, w); inkCv.height = h;
  inkCtx.fillStyle = '#fff'; inkCtx.fillRect(0, 0, inkCv.width, h);
  inkCtx.font = `${bold ? 'bold ' : ''}${R0}px "${face}"`; inkCtx.fillStyle = '#000';
  const penX = pad + m.actualBoundingBoxLeft, baseY = Math.round(R0 * 1.15);
  inkCtx.fillText(text, penX, baseY);
  const g = inkGrid(inkCtx.getImageData(0, 0, inkCv.width, h).data, inkCv.width, h, l => l < 128);
  const c = g && { grid: g.grid, w: g.bw, h: g.bh, left: g.x0 - penX, descent: g.y0 + g.bh - baseY, density: g.density };
  if (candCache.size > 4000) candCache.clear();
  candCache.set(key, c);
  return c;
}
function gridScore(a, b) {
  let inter = 0, union = 0;
  for (let i = 0; i < a.length; i++) { inter += a[i] & b[i]; union += a[i] | b[i]; }
  return union ? inter / union : 0;
}
// Font, size, baseline and per-word weight of an OCR'd line, from the page drawn at 300 dpi.
async function matchLook(p, line, color, bg) {
  const faces = await sysFontList();
  if (!faces.length) return null;
  const key = `${p.id}|${p.src}|${p.idx}|${dims(p).R}`;
  if (!hiPage || hiPage.key !== key) { const cv = await renderTo(p, HI, {}); if (!cv) return null; hiPage = { key, cv }; }
  const n = { cv: hiPage.cv }, k = HI; // canvas pixels per point
  const lum = h => { const v = parseInt(h.slice(1), 16); return ((v >> 16) & 255) * 0.3 + ((v >> 8) & 255) * 0.59 + (v & 255) * 0.11; };
  const mid = (lum(color) + lum(bg)) / 2, darkText = lum(color) < lum(bg);
  const dark = l => darkText ? l < mid : l > mid;
  const ctx = n.cv.getContext('2d', { willReadFrequently: true });
  const words = line.words.map(w => {
    const x = Math.max(0, Math.floor((w.x - 1) * k)), y = Math.max(0, Math.floor((w.y - 1) * k));
    const ww = Math.min(n.cv.width - x, Math.ceil((w.w + 2) * k)), hh = Math.min(n.cv.height - y, Math.ceil((w.h + 2) * k));
    const g = ww > 2 && hh > 2 ? inkGrid(ctx.getImageData(x, y, ww, hh).data, ww, hh, dark) : null;
    // ink bounds in points
    return { ...w, g: g && { grid: g.grid, density: g.density, x: (x + g.x0) / k, y: (y + g.y0) / k, w: g.bw / k, h: g.bh / k } };
  });
  const usable = words.filter(w => w.g && w.g.w * k >= 6 && (w.t.match(/[\p{L}\p{N}]/gu) || []).length >= 2);
  if (!usable.length) return null;
  const fit = (w, c) => gridScore(w.g.grid, c.grid) - 0.6 * Math.abs(Math.log((w.g.h / w.g.w) / (c.h / c.w)));
  let best = null;
  for (const face of faces) {
    let total = 0;
    for (const w of usable) {
      const r = candidate(w.t, face, false), b = candidate(w.t, face, true);
      total += Math.max(r ? fit(w, r) : -1, b ? fit(w, b) : -1);
    }
    if (!best || total > best.total) best = { face, total };
  }
  const face = best.face, sizes = [], bases = [];
  const out = words.map(w => {
    let b = false, x = w.x;
    if (w.g && usable.includes(w)) {
      const r = candidate(w.t, face, false), bo = candidate(w.t, face, true);
      // bold or regular: whichever has strokes as thick (ink as dense) as the word on the page
      b = !!(bo && (!r || Math.abs(w.g.density - bo.density) < Math.abs(w.g.density - r.density)));
      const c = b ? bo : r;
      if (c) {
        const size = w.g.w / c.w * R0;
        sizes.push(size); bases.push(w.g.y + w.g.h - c.descent * size / R0);
        x = w.g.x - c.left * size / R0; // where the pen starts, so new words line up with the old
      }
    }
    return { t: w.t, x, y: w.y, w: w.w + w.x - x, h: w.h, b };
  });
  if (!sizes.length) return null;
  const med = a => [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)];
  return { face, size: Math.round(med(sizes) * 100) / 100, base: med(bases), words: out };
}
// What an edit of an OCR'd line does to the page. Only the words that changed are covered and
// written again, so the rest of the line keeps the page's own lettering. The words after the
// change are written again too when the new words don't fit the gap they leave.
function ocrPlan(a) {
  const W = a.words, O = W.map(w => w.t), N = a.text.split(/\s+/).filter(Boolean);
  let k = 0; while (k < O.length && k < N.length && O[k] === N[k]) k++;
  let m0 = 0; while (m0 < O.length - k && m0 < N.length - k && O[O.length - 1 - m0] === N[N.length - 1 - m0]) m0++;
  const base = a.y + a.size * 0.95;
  const width = (t, b) => { mctx.font = fontCss({ ...a, bold: b }); return mctx.measureText(t).width; };
  const sp = width(' ', false);
  const changed = W.slice(k, W.length - m0);
  const style = changed.length ? changed.filter(w => w.b).length * 2 > changed.length : !!(W[k - 1] || W[k] || {}).b;
  const make = m => {
    const old = W.slice(k, W.length - m);
    const runs = N.slice(k, N.length - m).map(t => ({ t, b: style }));
    const x = old.length ? old[0].x : k ? W[k - 1].x + W[k - 1].w + sp : W[0].x;
    const w = runs.reduce((s, r, i) => s + width(r.t, r.b) + (i ? sp : 0), 0);
    const oldW = old.length ? old[old.length - 1].x + old[old.length - 1].w - x : 0;
    const room = m ? W[W.length - m].x - sp - x : Infinity;
    return { old, runs, x, w, oldW, room, m };
  };
  let p = make(m0);
  if (p.m && (p.w > p.room || p.oldW - p.w > sp * 2.5)) {
    p = make(0);
    // the kept words keep their own weight when written again
    const tail = W.slice(W.length - m0);
    tail.forEach((w, i) => { p.runs[p.runs.length - m0 + i].b = w.b; });
  }
  if (!p.runs.length && !p.old.length) return { cover: null, x: p.x, base, runs: [] };
  const top = a.box.y, bottom = a.box.y + a.box.h;
  const cover = p.old.length ? { x: p.x - 1.5, y: top, w: p.oldW + 3, h: bottom - top } : null;
  return { cover, x: p.x, base, runs: p.runs };
}
async function pdfLines(p) {
  if (p.src < 0) return [];
  const { R } = dims(p), key = `${p.idx}|${R}`, src = S.sources[p.src];
  if (!src.lines[key]) src.lines[key] = (async () => {
    const pg = await getPg(p.src, p.idx), vp = pg.getViewport({ scale: 1, rotation: R });
    const tc = await pg.getTextContent();
    const runs = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const t = pdfjs.Util.transform(vp.transform, it.transform);
      const size = Math.hypot(t[2], t[3]);
      if (!(size > 1) || t[0] <= 0 || Math.abs(t[1]) > size * 0.05) continue; // only text that reads left to right
      const style = tc.styles[it.fontName] || {};
      runs.push({ str: it.str, x0: t[4], x1: t[4] + it.width, base: t[5], size, fontName: it.fontName, family: style.fontFamily || '' });
    }
    runs.sort((a, b) => a.base - b.base || a.x0 - b.x0);
    const lines = [];
    for (const r of runs) {
      const l = lines.find(g => Math.abs(g.base - r.base) < g.size * 0.25 && Math.abs(g.size - r.size) < g.size * 0.2 && r.x0 - g.x1 < g.size * 1.2 && r.x0 - g.x1 > -g.size * 0.5);
      if (l) { if (r.x0 - l.x1 > l.size * 0.15 && !/\s$/.test(l.text) && !/^\s/.test(r.str)) l.text += ' '; l.text += r.str; l.x1 = Math.max(l.x1, r.x1); }
      else lines.push({ text: r.str, x0: r.x0, x1: r.x1, base: r.base, size: r.size, fontName: r.fontName, family: r.family });
    }
    for (const l of lines) {
      l.text = l.text.replace(/\s+$/, '');
      Object.assign(l, guessFont(pg, l.fontName, l.family));
      l.box = { x: l.x0 - 0.5, y: l.base - l.size * 0.82, w: l.x1 - l.x0 + 1, h: l.size * 1.02 };
    }
    return lines;
  })();
  return src.lines[key];
}
function guessFont(pg, fontName, family) {
  let f = null;
  try { if (pg.commonObjs.has(fontName)) f = pg.commonObjs.get(fontName); } catch {}
  // pdf.js 4+ no longer exposes the font's name; its fallback family (from the font's flags and
  // name, worked out in the worker) says serif / sans-serif / monospace instead.
  const nm = ((f && f.name) || '').replace(/^[A-Z]{6}\+/, '');
  const fb = (f && f.fallbackName) || family;
  const mono = !!(f && f.isMonospace) || /courier|mono|consol/i.test(nm) || fb === 'monospace' || family === 'monospace';
  const serif = !mono && (!!(f && f.isSerifFont) || (/times|serif|roman|georgia|garamond|cambria|minion|book/i.test(nm) && !/sans/i.test(nm)) || (!nm && (fb === 'serif' || family === 'serif')));
  return {
    font: mono ? 'mono' : serif ? 'serif' : 'sans',
    bold: !!(f && (f.bold || f.black)) || /bold|black|heavy|semibold|demi/i.test(nm),
    italic: !!(f && f.italic) || /italic|oblique/i.test(nm)
  };
}
// Text colour and background colour of a line, sampled from the rendered page.
function sampleColors(n, box) {
  const fallback = { color: '#000000', bg: '#ffffff' };
  try {
    const k = n.cv.width / parseFloat(n.el.style.width) * S.scale;
    const x = Math.max(0, Math.floor(box.x * k)), y = Math.max(0, Math.floor(box.y * k));
    const w = Math.min(n.cv.width - x, Math.ceil(box.w * k)), h = Math.min(n.cv.height - y, Math.ceil(box.h * k));
    if (w < 2 || h < 2) return fallback;
    const d = n.cv.getContext('2d', { willReadFrequently: true }).getImageData(x, y, w, h).data;
    const px = i => [d[i], d[i + 1], d[i + 2]];
    const edge = [];
    for (let i = 0; i < w; i++) { edge.push(px(i * 4), px(((h - 1) * w + i) * 4)); }
    for (let j = 0; j < h; j++) { edge.push(px(j * w * 4), px((j * w + w - 1) * 4)); }
    const lum = c => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
    edge.sort((a, b) => lum(a) - lum(b));
    const bg = edge[Math.floor(edge.length * 0.7)];
    let best = bg, dist = 0;
    for (let i = 0; i < d.length; i += 4) { const c = px(i), dd = Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]); if (dd > dist) { dist = dd; best = c; } }
    const hex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
    return { color: dist > 60 ? hex(best) : '#000000', bg: hex(bg) };
  } catch { return fallback; }
}
function describeLoadError(e, name) {
  if (e && e.name === 'PasswordException') return `${name} is password-protected. Remove the password in another app, then add it again.`;
  return `${name} couldn't be read as a PDF.`;
}

/* ---------- page rendering ---------- */
async function renderTo(p, sc, holder) {
  const { W, H, R } = dims(p);
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.round(W * sc)); off.height = Math.max(1, Math.round(H * sc));
  const ctx = off.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, off.width, off.height);
  if (p.src < 0) return off;
  if (holder.task) { holder.task.cancel(); holder.task = null; }
  const pg = await getPg(p.src, p.idx);
  const t = pg.render({ canvas: off, canvasContext: ctx, viewport: pg.getViewport({ scale: sc, rotation: R }) });
  holder.task = t;
  try { await t.promise; } catch (e) { return null; } finally { if (holder.task === t) holder.task = null; }
  return off;
}
const dpr = () => Math.min(window.devicePixelRatio || 1, 2);

const nodes = new Map();
const io = new IntersectionObserver(ents => {
  for (const e of ents) { const n = nodes.get(e.target.dataset.pid); if (!n) continue; n.visible = e.isIntersecting; if (n.visible && n.dirty) paint(n); }
}, { root: viewer, rootMargin: '900px 0px' });

function makeNode(p) {
  const el = document.createElement('div'); el.className = 'page'; el.dataset.pid = p.id;
  const cv = document.createElement('canvas');
  const ov = document.createElementNS(SVGNS, 'svg'); ov.setAttribute('class', 'ov');
  const lab = document.createElement('div'); lab.className = 'plabel';
  const fl = document.createElement('div'); fl.className = 'fields';
  el.append(cv, ov, fl, lab);
  const n = { pid: p.id, el, cv, ov, fl, lab, key: '', fkey: '', inputs: [], dirty: true, visible: false, task: null };
  ov.addEventListener('pointerdown', e => onDown(e, n));
  ov.addEventListener('pointermove', e => onMove(e, n));
  ov.addEventListener('pointerup', e => onUp(e, n));
  ov.addEventListener('pointercancel', e => onUp(e, n));
  ov.addEventListener('pointerleave', () => showHover(n, null));
  io.observe(el);
  return n;
}
async function paint(n) {
  const p = pageById(n.pid); if (!p) return;
  n.dirty = false; const key = n.key, sig = editSig(p);
  try {
    // A page with edited text is drawn by the same engine as the export, with the old words
    // already removed, so what you see is what you'll get. Others are drawn by pdf.js.
    let off = null;
    if (sig && DOC && p.src >= 0) {
      try { off = await previewCanvas(p, S.scale * dpr()); } catch (e) { console.warn('Preview failed, showing a cover instead:', e); }
    }
    const clean = !!off;
    if (!off) off = await renderTo(p, S.scale * dpr(), n);
    if (!off || n.key !== key) return;
    n.cv.width = off.width; n.cv.height = off.height; n.cv.getContext('2d').drawImage(off, 0, 0);
    n.cleanSig = clean ? sig : '';
    drawOverlay(p, n);
    if (ED && ED.n === n && ED.a.type === 'edit') ED.ta.style.background = n.cleanSig && !ED.a.ocr ? 'transparent' : (ED.a.bg || '#fff');
  } catch (e) { console.warn(e); }
}
// The text-removal boxes on a page (saved edits plus a line being edited right now).
function editBoxes(p) {
  const boxes = p.annots.filter(a => a.type === 'edit' && !a.ocr).map(a => a.box);
  if (ED && ED.p === p && ED.a.type === 'edit' && !ED.a.ocr && !p.annots.includes(ED.a)) boxes.push(ED.a.box);
  return boxes;
}
const editSig = p => editBoxes(p).map(b => [b.x, b.y, b.w, b.h].map(v => v.toFixed(1)).join(',')).join(';');
// Boxes are kept in the page's displayed orientation; the export engine works in the PDF's own
// orientation, so undo any rotation added in the editor.
function toSourceRect(b, p) {
  let { W, H } = dims(p), pts = [[b.x, b.y], [b.x + b.w, b.y + b.h]];
  for (let k = (p.rot / 90) | 0; k > 0; k--) { pts = pts.map(([x, y]) => [y, W - x]); [W, H] = [H, W]; }
  const [[x0, y0], [x1, y1]] = pts;
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}
async function previewCanvas(p, sc) {
  const png = await api.previewPage({ id: DOC.id, src: p.src, idx: p.idx, rects: editBoxes(p).map(b => toSourceRect(b, p)), scale: sc, rot: p.rot });
  const bmp = await createImageBitmap(new Blob([png], { type: 'image/png' }));
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
  return c;
}
// Re-draw the page when its zoom, rotation or edited lines change.
function syncPaintKey(p, n) {
  const key = dims(p).R + '|' + S.scale + '|' + editSig(p);
  if (n.key !== key) { n.key = key; n.dirty = true; if (n.visible) paint(n); }
}

// clean: the page underneath already has the old words removed (no cover needed)
function annotSVG(a, ui, clean) {
  const id = a.id, c = esc(a.color || '#000');
  switch (a.type) {
    case 'hl': return `<rect data-aid="${id}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" fill="${c}" fill-opacity="0.38" style="mix-blend-mode:multiply"/>`;
    case 'rect': return `<rect data-aid="${id}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" fill="none" stroke="${c}" stroke-width="${a.width}" pointer-events="all"/>`;
    case 'cover': return `<rect data-aid="${id}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" fill="#fff"${ui ? ` stroke="rgba(0,0,0,.2)" stroke-dasharray="${4 / S.scale} ${3 / S.scale}" stroke-width="${1 / S.scale}"` : ''}/>`;
    case 'redact': return `<rect data-aid="${id}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" fill="#000" fill-opacity="${ui ? 0.78 : 1}"${ui ? ` style="stroke:var(--redact)" stroke-width="${1.5 / S.scale}"` : ''}/>`;
    case 'ink': {
      const d = 'M' + a.pts.map(q => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join(' L');
      return `<g data-aid="${id}"><path d="${d}" fill="none" stroke="transparent" stroke-width="${Math.max(10, a.width + 8)}" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${c}" stroke-width="${a.width}" stroke-linecap="round" stroke-linejoin="round"/></g>`;
    }
    case 'text':
    case 'edit': {
      const editing = ED && ED.a.id === id;
      // Where the page isn't drawn with the old words removed yet (thumbnails, or while the
      // preview loads), a patch in the background colour hides them. The export always removes them.
      const cover = a.type === 'edit' && (!clean || a.ocr) ? `<rect x="${a.box.x}" y="${a.box.y}" width="${a.box.w}" height="${a.box.h}" fill="${esc(a.bg || '#fff')}"/>` : '';
      if (editing) return a.type === 'edit' ? `<g data-aid="${id}">${cover}</g>` : '';
      if (a.type === 'edit' && a.ocr && a.words) {
        const pl = ocrPlan(a), bx = a.box;
        const patch = pl.cover ? `<rect x="${pl.cover.x}" y="${pl.cover.y}" width="${pl.cover.w}" height="${pl.cover.h}" fill="${esc(a.bg || '#fff')}"/>` : '';
        const spans = pl.runs.map((r, i) => `<tspan${i ? '' : ` x="${pl.x}" y="${pl.base}"`}${r.b ? ' font-weight="bold"' : ''}>${i ? ' ' : ''}${esc(r.t)}</tspan>`).join('');
        return `<g data-aid="${id}">${patch}<rect x="${bx.x}" y="${bx.y}" width="${bx.w}" height="${bx.h}" fill="transparent"/><text fill="${c}" style="white-space:pre;font:${esc(fontCss({ ...a, bold: false }))}">${spans}</text></g>`;
      }
      const b = textBox(a);
      const spans = a.text.split('\n').map((l, i) => `<tspan x="${a.x}" y="${a.y + a.size * (0.95 + 1.2 * i)}">${esc(l)}</tspan>`).join('');
      const style = `white-space:pre;font:${esc(fontCss(a))}`;
      return `<g data-aid="${id}">${cover}<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="transparent"/><text fill="${c}" style="${style}">${spans}</text></g>`;
    }
    case 'img': return `<image data-aid="${id}" href="${esc(S.imgs[a.img] || '')}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" preserveAspectRatio="none"/>`;
  }
  return '';
}
function selSVG(a) {
  const b = bbox(a), pad = 3 / S.scale, sw = 1.2 / S.scale;
  let s = `<rect x="${b.x - pad}" y="${b.y - pad}" width="${b.w + pad * 2}" height="${b.h + pad * 2}" fill="none" style="stroke:var(--accent)" stroke-width="${sw}" stroke-dasharray="${4 / S.scale} ${3 / S.scale}" pointer-events="none"/>`;
  if (RESIZABLE[a.type]) { const hs = 11 / S.scale; s += `<rect data-aid="${a.id}" data-handle="1" x="${b.x + b.w - hs / 2}" y="${b.y + b.h - hs / 2}" width="${hs}" height="${hs}" fill="#fff" style="stroke:var(--accent)" stroke-width="${sw * 1.4}"/>`; }
  return s;
}
function drawOverlay(p, n) {
  if (!p) return; n = n || nodes.get(p.id); if (!n) return;
  syncPaintKey(p, n);
  const clean = !!n.cleanSig && n.cleanSig === editSig(p);
  let s = p.annots.map(a => annotSVG(a, true, clean)).join('');
  if (S.sel && S.sel.pid === p.id) { const a = p.annots.find(q => q.id === S.sel.aid); if (a) s += selSVG(a); }
  n.ov.innerHTML = s;
}

/* ---------- form inputs over the page ---------- */
async function renderFields(p, n) {
  const fields = await pageFields(p);
  if (!nodes.has(p.id)) return;
  const { W, H, R } = dims(p);
  if (n.fkey !== String(R)) {
    n.fkey = String(R); n.fl.innerHTML = '';
    n.inputs = fields.map(f => makeFieldInput(f, W, H));
    n.inputs.forEach(x => n.fl.appendChild(x.el));
  }
  n.inputs.forEach(syncFieldInput);
}
function makeFieldInput(f, W, H) {
  let el;
  if (f.kind === 'text') {
    el = document.createElement(f.multiLine ? 'textarea' : 'input');
    if (!f.multiLine) el.type = 'text';
    if (f.maxLen) el.maxLength = f.maxLen;
    el.style.textAlign = ['left', 'center', 'right'][f.align] || 'left';
    el.spellcheck = false;
  } else if (f.kind === 'check' || f.kind === 'radio') {
    el = document.createElement('input'); el.type = f.kind === 'check' ? 'checkbox' : 'radio';
    if (f.kind === 'radio') { el.name = 'pdf-radio-' + f.key; el.value = f.on; }
  } else {
    el = document.createElement('select');
    for (const o of f.options) { const opt = document.createElement('option'); opt.value = o.value; opt.textContent = o.label || o.value; el.appendChild(opt); }
  }
  el.className = 'fld fld-' + f.kind;
  el.disabled = f.readOnly;
  el.title = f.name;
  el.setAttribute('aria-label', f.name);
  Object.assign(el.style, { left: f.x / W * 100 + '%', top: f.y / H * 100 + '%', width: f.w / W * 100 + '%', height: f.h / H * 100 + '%' });
  const x = { f, el, prev: null };
  x.fit = () => el.style.setProperty('--fs', fieldFontSize(f.fontSize, f.h, f.multiLine, f.kind === 'text' ? el.value : ''));
  x.fit();
  el.addEventListener('focus', () => { x.prev = snap(); });
  const read = () => f.kind === 'check' ? el.checked : f.kind === 'radio' ? (el.checked ? f.on : fieldValue(f)) : el.value;
  el.addEventListener('input', () => { S.form[f.key] = read(); x.fit(); syncFieldsByKey(f.key, x); });
  el.addEventListener('change', () => {
    S.form[f.key] = read(); syncFieldsByKey(f.key, x);
    const prev = x.prev ?? snap(); x.prev = snap();
    if (prev !== x.prev) pushUndo(prev);
  });
  el.addEventListener('keydown', e => { if (e.key === 'Escape') el.blur(); });
  return x;
}
function syncFieldInput(x) {
  const v = fieldValue(x.f), el = x.el;
  if (x.f.kind === 'check') el.checked = !!v;
  else if (x.f.kind === 'radio') el.checked = v === x.f.on;
  else if (document.activeElement !== el && el.value !== String(v ?? '')) { el.value = v ?? ''; x.fit(); }
}
// Fields with the same name share one value, even across pages.
function syncFieldsByKey(key, except) {
  for (const n of nodes.values()) for (const x of n.inputs) if (x !== except && x.f.key === key) syncFieldInput(x);
}
function blurField() { const a = document.activeElement; if (a && a.classList && a.classList.contains('fld')) a.blur(); }

function refresh() {
  const seen = new Set();
  pagesEl.style.setProperty('--zoom', S.scale);
  S.pages.forEach((p, i) => {
    let n = nodes.get(p.id); if (!n) { n = makeNode(p); nodes.set(p.id, n); }
    seen.add(p.id);
    const { W, H, R } = dims(p);
    n.el.style.width = W * S.scale + 'px'; n.el.style.height = H * S.scale + 'px';
    n.ov.setAttribute('viewBox', `0 0 ${W} ${H}`);
    n.lab.textContent = `${i + 1}`;
    if (pagesEl.children[i] !== n.el) pagesEl.insertBefore(n.el, pagesEl.children[i] || null);
    drawOverlay(p, n);
    renderFields(p, n);
  });
  for (const [id, n] of nodes) if (!seen.has(id)) { io.unobserve(n.el); if (n.task) n.task.cancel(); n.el.remove(); nodes.delete(id); }
  refreshThumbs();
  updateUI();
}

/* ---------- thumbnails ---------- */
const TW = 128;
const tnodes = new Map();
const tio = new IntersectionObserver(ents => {
  for (const e of ents) { const t = tnodes.get(e.target.dataset.pid); if (!t) continue; t.visible = e.isIntersecting; if (t.visible && t.dirty) paintThumb(t); }
}, { root: thumbsEl, rootMargin: '400px 0px' });
const ic = d => `<svg viewBox="0 0 24 24">${d}</svg>`;
function makeThumb(p) {
  const el = document.createElement('div'); el.className = 'thumb'; el.dataset.pid = p.id;
  el.innerHTML = `<button class="tbox" data-act="go"><canvas></canvas><svg></svg></button>
    <div class="tmeta"><span class="tnum"></span><span class="tacts">
      <button class="btn" data-act="rot" title="Rotate right" aria-label="Rotate page right">${ic('<path d="M20 4v5h-5"/><path d="M19 13a7 7 0 1 1-2-6l3 2"/>')}</button>
      <button class="btn" data-act="up" title="Move up" aria-label="Move page up">${ic('<path d="M12 19V5M6 11l6-6 6 6"/>')}</button>
      <button class="btn" data-act="down" title="Move down" aria-label="Move page down">${ic('<path d="M12 5v14M6 13l6 6 6-6"/>')}</button>
      <button class="btn" data-act="del" title="Delete page" aria-label="Delete page">${ic('<path d="M4 7h16M6 7l1 13h10l1-13M9 7V4h6v3"/>')}</button>
    </span></div>`;
  const t = { pid: p.id, el, box: el.querySelector('.tbox'), cv: el.querySelector('canvas'), svg: el.querySelector('svg'), num: el.querySelector('.tnum'), key: '', dirty: true, visible: false, task: null };
  tio.observe(el);
  return t;
}
async function paintThumb(t) {
  const p = pageById(t.pid); if (!p) return;
  t.dirty = false; const key = t.key;
  try { const off = await renderTo(p, TW / dims(p).W * dpr(), t); if (!off || t.key !== key) return; t.cv.width = off.width; t.cv.height = off.height; t.cv.getContext('2d').drawImage(off, 0, 0); } catch (e) { console.warn(e); }
}
function refreshThumb(p) { const t = p && tnodes.get(p.id); if (t) t.svg.innerHTML = p.annots.map(a => annotSVG(a, false)).join(''); }
function refreshThumbs() {
  const seen = new Set();
  S.pages.forEach((p, i) => {
    let t = tnodes.get(p.id); if (!t) { t = makeThumb(p); tnodes.set(p.id, t); }
    seen.add(p.id);
    const { W, H, R } = dims(p);
    t.box.style.width = TW + 'px'; t.box.style.height = Math.round(TW * H / W) + 'px';
    t.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    t.num.innerHTML = `${i + 1}${p.ocr ? ' <span class="badge" title="Text recognized with OCR">OCR</span>' : ''}`;
    t.box.setAttribute('aria-label', `Go to page ${i + 1}`);
    t.el.classList.toggle('active', i === S.cur);
    const key = String(R);
    if (t.key !== key) { t.key = key; t.dirty = true; if (t.visible) paintThumb(t); }
    if (thumbsEl.children[i] !== t.el) thumbsEl.insertBefore(t.el, thumbsEl.children[i] || null);
    refreshThumb(p);
  });
  for (const [id, t] of tnodes) if (!seen.has(id)) { tio.unobserve(t.el); t.el.remove(); tnodes.delete(id); }
}
function markThumb() {
  S.pages.forEach((p, i) => { const t = tnodes.get(p.id); if (t) t.el.classList.toggle('active', i === S.cur); });
  const t = S.pages[S.cur] && tnodes.get(S.pages[S.cur].id); if (!t) return;
  const top = t.el.offsetTop, bot = top + t.el.offsetHeight;
  if (top < thumbsEl.scrollTop) thumbsEl.scrollTop = top - 14;
  else if (bot > thumbsEl.scrollTop + thumbsEl.clientHeight) thumbsEl.scrollTop = bot - thumbsEl.clientHeight + 14;
}
thumbsEl.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const i = S.pages.findIndex(p => p.id === b.closest('.thumb').dataset.pid); if (i < 0) return;
  const act = b.dataset.act;
  if (act === 'go') goTo(i); else if (act === 'rot') rotatePage(i, 1);
  else if (act === 'up') movePage(i, -1); else if (act === 'down') movePage(i, 1); else if (act === 'del') deletePage(i);
});

/* ---------- navigation & zoom ---------- */
function goTo(i) {
  if (!S.pages.length) return;
  S.cur = clamp(i, 0, S.pages.length - 1);
  const n = nodes.get(S.pages[S.cur].id); if (n) viewer.scrollTo({ top: n.el.offsetTop - 18 });
  updateUI(); markThumb();
}
let scrollRaf = 0;
viewer.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const line = viewer.scrollTop + viewer.clientHeight * 0.35; let cur = 0;
    for (let i = 0; i < S.pages.length; i++) { const n = nodes.get(S.pages[i].id); if (n && n.el.offsetTop <= line) cur = i; else break; }
    if (cur !== S.cur) { S.cur = cur; updateUI(); markThumb(); }
  });
});
function fitScale() { const p = S.pages[S.cur] || S.pages[0]; if (!p) return 1; return clamp((viewer.clientWidth - 40) / dims(p).W, 0.25, 4); }
function autoScale() { S.scale = S.mode === 'fit' ? fitScale() : Math.min(fitScale(), 1.3); }
function setScale(sc, mode) {
  commitEditor();
  const ratio = viewer.scrollHeight ? viewer.scrollTop / viewer.scrollHeight : 0;
  const xr = viewer.scrollWidth ? (viewer.scrollLeft + viewer.clientWidth / 2) / viewer.scrollWidth : .5;
  S.scale = clamp(sc, 0.25, 4); S.mode = mode || null;
  refresh();
  viewer.scrollTop = ratio * viewer.scrollHeight;
  viewer.scrollLeft = xr * viewer.scrollWidth - viewer.clientWidth / 2;
}
const zoomBy = f => setScale(Math.round(S.scale * f * 100) / 100);
$('#zoomIn').onclick = () => zoomBy(1.2);
$('#zoomOut').onclick = () => zoomBy(1 / 1.2);
$('#fitBtn').onclick = () => setScale(fitScale(), 'fit');
viewer.addEventListener('wheel', e => { if (e.ctrlKey) { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1); } }, { passive: false });
let rsT = 0; window.addEventListener('resize', () => { clearTimeout(rsT); rsT = setTimeout(() => { if (DOC && S.mode) { const old = S.scale, m = S.mode; autoScale(); if (Math.abs(old - S.scale) > .01) setScale(S.scale, m); } }, 200); });
$('#pg').addEventListener('change', e => { const v = parseInt(e.target.value, 10); if (v) goTo(v - 1); else updateUI(); });
$('#pg').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });

/* ---------- find ---------- */
let lastQ = '';
async function pageText(si, idx) {
  const s = S.sources[si]; if (s.text[idx] != null) return s.text[idx];
  const pg = await getPg(si, idx); const tc = await pg.getTextContent();
  return (s.text[idx] = tc.items.map(it => it.str).join(' ').replace(/\s+/g, ' ').toLowerCase());
}
async function find(raw) {
  const q = raw.trim().replace(/\s+/g, ' ').toLowerCase(); if (!q) return;
  const again = q === lastQ; lastQ = q;
  const hits = []; let total = 0;
  for (let i = 0; i < S.pages.length; i++) {
    const p = S.pages[i];
    let t = p.src >= 0 ? await pageText(p.src, p.idx) : '';
    if (p.ocr) t += ' ' + p.ocr.map(w => w.t).join(' ').toLowerCase();
    t += ' ' + p.annots.filter(a => a.type === 'text' || a.type === 'edit').map(a => a.text.toLowerCase()).join(' ');
    let c = 0, k = t.indexOf(q); while (k >= 0) { c++; k = t.indexOf(q, k + q.length); }
    if (c) { hits.push(i); total += c; }
  }
  if (!hits.length) { status(`No matches for “${raw.trim()}”.`); return; }
  const next = hits.find(i => again ? i > S.cur : i >= S.cur) ?? hits[0];
  goTo(next);
  status(`“${raw.trim()}”: ${total} match${total > 1 ? 'es' : ''} on ${hits.length} page${hits.length > 1 ? 's' : ''}. Showing page ${next + 1}. Press Enter for the next page.`);
}
$('#find').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); find(e.target.value); } });

/* ---------- page operations ---------- */
function rotAnnot(a, W, H, dir) {
  const f = dir > 0 ? (x, y) => [H - y, x] : (x, y) => [y, W - x];
  if (a.type === 'ink') { a.pts = a.pts.map(([x, y]) => f(x, y)); return; }
  if (a.type === 'hl' || a.type === 'rect' || a.type === 'cover' || a.type === 'redact') {
    const [x1, y1] = f(a.x, a.y), [x2, y2] = f(a.x + a.w, a.y + a.h);
    a.x = Math.min(x1, x2); a.y = Math.min(y1, y2); a.w = Math.abs(x2 - x1); a.h = Math.abs(y2 - y1); return;
  }
  const b = bbox(a), cx = b.x + b.w / 2, cy = b.y + b.h / 2, [nx, ny] = f(cx, cy);
  a.x += nx - cx; a.y += ny - cy;
}
function rotatePage(i, dir) {
  commitEditor(); const p = S.pages[i]; if (!p) return;
  if (p.annots.some(a => a.type === 'edit')) { status(`Page ${i + 1} has edited text, which can't be rotated with it. Undo or delete those edits first, or rotate before editing.`, 'err'); return; }
  pushUndo(); const { W, H } = dims(p);
  p.annots.forEach(a => rotAnnot(a, W, H, dir));
  p.rot = (p.rot + dir * 90 + 360) % 360;
  const hadOcr = !!p.ocr; delete p.ocr;
  refresh(); status(`Rotated page ${i + 1}.${hadOcr ? ' Its recognized text was cleared; run Make searchable again for this page.' : ''}`);
}
function movePage(i, d) {
  const j = i + d; if (j < 0 || j >= S.pages.length) return;
  commitEditor(); pushUndo();
  const [p] = S.pages.splice(i, 1); S.pages.splice(j, 0, p);
  if (S.cur === i) S.cur = j;
  refresh(); markThumb(); status(`Moved page ${i + 1} to position ${j + 1}.`);
}
function deletePage(i) {
  if (S.pages.length <= 1) { status('A PDF needs at least one page, so the last page stays.', 'err'); return; }
  commitEditor(); pushUndo();
  const [p] = S.pages.splice(i, 1);
  if (S.sel && S.sel.pid === p.id) S.sel = null;
  S.cur = clamp(S.cur, 0, S.pages.length - 1);
  refresh(); status(`Deleted page ${i + 1}. Ctrl+Z brings it back.`);
}
function insertBlank(i) {
  commitEditor(); const ref = S.pages[i]; const { W, H } = ref ? dims(ref) : { W: 612, H: 792 };
  pushUndo(); S.pages.splice(i + 1, 0, { id: nid(), src: -1, w: W, h: H, rot: 0, annots: [] });
  refresh(); goTo(i + 1); status(`Inserted a blank page after page ${i + 1}.`);
}
$('#rotL').onclick = () => rotatePage(S.cur, -1);
$('#rotR').onclick = () => rotatePage(S.cur, 1);
$('#blankBtn').onclick = () => insertBlank(S.cur);
$('#delPage').onclick = () => deletePage(S.cur);

/* ---------- tools ---------- */
const HINTS = {
  select: 'Select: click a markup to pick it up, drag to move, drag the corner square to resize, Delete to remove.',
  text: 'Text: click on a page and type. Click away or press Ctrl+Enter to finish. Click existing text to edit it.',
  edit: 'Edit text: click a line of the PDF’s own text to change it, then press Enter. The old text is removed from the file when you export.',
  highlight: 'Highlight: drag across the lines you want to mark.',
  rect: 'Box: drag to draw an outline around something.',
  draw: 'Pen: drag to draw freehand.',
  cover: 'White-out: drag to cover an area with white. The content underneath stays in the file; use Redact to remove it.',
  redact: 'Redact: drag over text, drawings or images. On export they are permanently removed and replaced with a black box.'
};
function setTool(t) {
  commitEditor(); S.tool = t; pagesEl.dataset.mode = t;
  if (t !== 'select' && S.sel) setSel(null);
  status(HINTS[t]); updateUI(); renderSwatches();
}
const toolButtons = document.querySelectorAll('button[data-tool]');
toolButtons.forEach(b => b.onclick = () => setTool(b.dataset.tool));

function selAnnot() { const s = S.sel; if (!s) return null; const p = pageById(s.pid); const a = p && p.annots.find(q => q.id === s.aid); return a ? { p, a } : null; }
function setSel(sel) {
  const old = S.sel; S.sel = sel;
  if (old) drawOverlay(pageById(old.pid));
  if (sel && (!old || old.pid !== sel.pid || old.aid !== sel.aid)) drawOverlay(pageById(sel.pid));
  updateUI(); renderSwatches();
}
function applyToSel(fn) {
  const s = selAnnot(); if (!s) return;
  const before = snap(); if (fn(s.a) === false) return;
  pushUndo(before); drawOverlay(s.p); refreshThumb(s.p);
}
function deleteSel() {
  const s = selAnnot(); if (!s) return;
  pushUndo(); s.p.annots = s.p.annots.filter(a => a !== s.a); S.sel = null;
  drawOverlay(s.p); refreshThumb(s.p); updateUI(); status('Deleted the markup. Ctrl+Z brings it back.');
}
$('#delBtn').onclick = deleteSel;

function activeColor() { const s = selAnnot(); if (s && s.a.color) return s.a.color; if (ED) return ED.a.color; return S.tool === 'highlight' ? S.hlColor : S.color; }
function pickColor(c) {
  const s = selAnnot();
  if (ED) { ED.a.color = c; ED.ta.style.color = c; S.color = c; renderSwatches(); return; }
  if (S.tool === 'highlight' || (s && s.a.type === 'hl')) S.hlColor = c; else S.color = c;
  applyToSel(a => { if (!a.color) return false; a.color = c; });
  renderSwatches();
}
function renderSwatches() {
  const cur = (activeColor() || '').toLowerCase();
  $('#swatches').innerHTML = COLORS.map(c => `<button class="swatch" data-c="${c}" style="background:${c}" aria-label="Color ${c}" aria-pressed="${c.toLowerCase() === cur}"></button>`).join('')
    + `<label class="swatch custom" title="Custom color" aria-pressed="${!COLORS.some(c => c.toLowerCase() === cur)}"><input type="color" id="customColor" value="${esc(cur || '#000000')}" aria-label="Custom color"></label>`;
}
$('#swatches').addEventListener('pointerdown', e => { if (e.target.closest('.swatch:not(.custom)')) e.preventDefault(); });
$('#swatches').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) pickColor(b.dataset.c); });
$('#swatches').addEventListener('change', e => { if (e.target.id === 'customColor') pickColor(e.target.value); });
$('#widthSel').onchange = e => { S.width = +e.target.value; applyToSel(a => { if (a.type !== 'rect' && a.type !== 'ink') return false; a.width = S.width; }); };
$('#sizeSel').onchange = e => { S.size = +e.target.value; applyToSel(a => { if (a.type !== 'text' && a.type !== 'edit') return false; a.size = S.size; }); };

/* ---------- pointer interaction ---------- */
let G = null;
function pt(e, n) { const r = n.ov.getBoundingClientRect(); return [(e.clientX - r.left) / S.scale, (e.clientY - r.top) / S.scale]; }
function onDown(e, n) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (ED) { commitEditor(); if (S.tool === 'text') return; }
  const p = pageById(n.pid); if (!p) return;
  const i = S.pages.indexOf(p); if (i !== S.cur) { S.cur = i; updateUI(); markThumb(); }
  const [x, y] = pt(e, n);
  const hit = e.target.closest && e.target.closest('[data-aid]');
  const a = hit && p.annots.find(q => q.id === hit.dataset.aid);
  if (S.tool === 'select') {
    if (!a) { setSel(null); return; }
    e.preventDefault();
    setSel({ pid: p.id, aid: a.id });
    G = { kind: hit.dataset.handle ? 'resize' : 'move', n, p, a, x0: x, y0: y, orig: JSON.parse(JSON.stringify(a)), prev: snap(), moved: false };
  } else if (S.tool === 'text') {
    e.preventDefault();
    if (a && a.type === 'text') { openEditor(n, p, a, false); return; }
    openEditor(n, p, { id: nid(), type: 'text', x, y: y - S.size * 0.6, text: '', size: S.size, color: S.color }, true);
    return;
  } else if (S.tool === 'edit') {
    e.preventDefault();
    if (a && a.type === 'edit') { openEditor(n, p, a, false); return; }
    editLineAt(n, p, x, y);
    return;
  } else {
    e.preventDefault();
    G = { kind: 'create', tool: S.tool, n, p, x0: x, y0: y, pts: [[x, y]], prev: snap() };
    const draw = S.tool === 'draw';
    const el = document.createElementNS(SVGNS, draw ? 'path' : 'rect');
    if (draw) { el.setAttribute('fill', 'none'); el.setAttribute('stroke', S.color); el.setAttribute('stroke-width', S.width); el.setAttribute('stroke-linecap', 'round'); el.setAttribute('stroke-linejoin', 'round'); }
    else if (S.tool === 'highlight') { el.setAttribute('fill', S.hlColor); el.setAttribute('fill-opacity', '0.38'); el.style.mixBlendMode = 'multiply'; }
    else if (S.tool === 'rect') { el.setAttribute('fill', 'none'); el.setAttribute('stroke', S.color); el.setAttribute('stroke-width', S.width); }
    else if (S.tool === 'redact') { el.setAttribute('fill', '#000'); el.setAttribute('fill-opacity', '0.6'); }
    else { el.setAttribute('fill', '#fff'); el.setAttribute('stroke', 'rgba(0,0,0,.3)'); el.setAttribute('stroke-width', 1 / S.scale); }
    G.tmp = el; n.ov.appendChild(el);
  }
  try { n.ov.setPointerCapture(e.pointerId); } catch (_) {}
}
// Edit text: the line of PDF text under a point, if any.
async function lineAt(p, x, y) {
  const lines = await pageLines(p);
  return lines.find(l => x >= l.box.x - 1 && x <= l.box.x + l.box.w + 1 && y >= l.box.y - 1 && y <= l.box.y + l.box.h + 1) || null;
}
async function editLineAt(n, p, x, y) {
  const line = await lineAt(p, x, y);
  if (!line) {
    if (!p.ocr && !(await pdfLines(p)).length) status('This page has no real text, only a picture of it (a scan, or printed with its letters drawn as shapes). Run Make searchable to read the words, then click a line to edit it.', '', { label: 'Make searchable', run: runOcr });
    else status('There’s no PDF text here to edit. To add new words, use the Text tool.');
    return;
  }
  const same = p.annots.find(a => a.type === 'edit' && Math.abs(a.box.x - line.box.x) < 0.5 && Math.abs(a.box.y - line.box.y) < 0.5);
  if (same) { openEditor(n, p, same, false); return; }
  const { color, bg } = sampleColors(n, line.box);
  let look = null;
  if (line.ocr) { try { look = await matchLook(p, line, color, bg); } catch (e) { console.warn('Could not match the font:', e); } }
  if (ED || S.tool !== 'edit') return; // the user moved on while the font was being matched
  const size = look ? look.size : Math.round(line.size * 100) / 100, base = look ? look.base : line.base;
  openEditor(n, p, {
    id: nid(), type: 'edit', text: line.text, orig: line.text,
    x: line.x0, y: base - size * 0.95, size,
    font: line.font, bold: look ? look.words.filter(w => w.b).length * 2 > look.words.length : line.bold, italic: line.italic, color, bg, box: line.box,
    ...(line.ocr ? { ocr: true, words: look ? look.words : line.words.map(w => ({ ...w, b: false })) } : {}),
    ...(look ? { face: look.face } : {})
  }, true);
}
function showHover(n, line) {
  let h = n.ov.querySelector('.hov');
  if (!line) { if (h) h.remove(); return; }
  if (!h) { h = document.createElementNS(SVGNS, 'rect'); h.setAttribute('class', 'hov'); h.setAttribute('pointer-events', 'none'); n.ov.appendChild(h); }
  const b = line.box, pad = 2 / S.scale;
  h.setAttribute('x', b.x - pad); h.setAttribute('y', b.y - pad); h.setAttribute('width', b.w + pad * 2); h.setAttribute('height', b.h + pad * 2);
  h.setAttribute('stroke-width', 1.2 / S.scale); h.setAttribute('stroke-dasharray', `${3 / S.scale} ${2 / S.scale}`);
}
function onMove(e, n) {
  if (!G && S.tool === 'edit' && !ED) {
    const p = pageById(n.pid); if (!p) return;
    const [x, y] = pt(e, n);
    lineAt(p, x, y).then(l => { if (S.tool === 'edit' && !ED) showHover(n, l); });
    return;
  }
  if (!G || G.n !== n) return;
  const [x, y] = pt(e, n), dx = x - G.x0, dy = y - G.y0;
  if (G.kind === 'move') {
    const a = G.a, o = G.orig;
    if (a.type === 'ink') a.pts = o.pts.map(([px, py]) => [px + dx, py + dy]); else { a.x = o.x + dx; a.y = o.y + dy; }
    G.moved = true; drawOverlay(G.p, n);
  } else if (G.kind === 'resize') {
    const a = G.a, o = G.orig;
    a.w = Math.max(4, o.w + dx);
    a.h = a.type === 'img' ? a.w * o.h / o.w : Math.max(4, o.h + dy);
    G.moved = true; drawOverlay(G.p, n);
  } else if (G.tool === 'draw') {
    const last = G.pts[G.pts.length - 1];
    if (Math.hypot(x - last[0], y - last[1]) * S.scale < 1.5) return;
    G.pts.push([x, y]);
    G.tmp.setAttribute('d', 'M' + G.pts.map(q => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join(' L'));
  } else {
    const r = { x: Math.min(x, G.x0), y: Math.min(y, G.y0), w: Math.abs(dx), h: Math.abs(dy) };
    G.rect = r; G.tmp.setAttribute('x', r.x); G.tmp.setAttribute('y', r.y); G.tmp.setAttribute('width', r.w); G.tmp.setAttribute('height', r.h);
  }
}
function onUp(e, n) {
  if (!G || G.n !== n) return;
  const g = G; G = null;
  if (g.kind === 'move' || g.kind === 'resize') { if (g.moved) { pushUndo(g.prev); refreshThumb(g.p); } return; }
  g.tmp.remove();
  let a = null;
  if (g.tool === 'draw') { if (g.pts.length >= 2) a = { id: nid(), type: 'ink', pts: g.pts, color: S.color, width: S.width }; }
  else if (g.rect && g.rect.w * S.scale > 3 && g.rect.h * S.scale > 3) {
    const r = g.rect;
    if (g.tool === 'highlight') a = { id: nid(), type: 'hl', ...r, color: S.hlColor };
    else if (g.tool === 'rect') a = { id: nid(), type: 'rect', ...r, color: S.color, width: S.width };
    else if (g.tool === 'redact') a = { id: nid(), type: 'redact', ...r };
    else a = { id: nid(), type: 'cover', ...r };
  }
  if (a) { pushUndo(g.prev); g.p.annots.push(a); drawOverlay(g.p, n); refreshThumb(g.p); }
}

/* ---------- text editor ---------- */
let ED = null;
function openEditor(n, p, a, isNew) {
  const ta = document.createElement('textarea');
  ta.className = 'ted'; ta.value = a.text; ta.wrap = 'off'; ta.spellcheck = true; ta.setAttribute('aria-label', 'Text on page');
  const edit = a.type === 'edit';
  ta.style.left = a.x * S.scale + 'px'; ta.style.top = a.y * S.scale + 'px';
  ta.style.font = fontCss({ ...a, size: a.size * S.scale }); ta.style.lineHeight = '1.2'; ta.style.color = a.color;
  if (edit) { ta.style.background = a.bg || '#fff'; ta.setAttribute('aria-label', 'Edit PDF text'); }
  n.el.appendChild(ta);
  ED = { n, p, a, ta, isNew, prev: snap() };
  if (!isNew) setSel({ pid: p.id, aid: a.id });
  drawOverlay(p, n);
  const fit = () => {
    mctx.font = fontCss({ ...a, size: a.size * S.scale });
    const w = Math.max(...ta.value.split('\n').map(l => mctx.measureText(l).width), edit ? a.box.w * S.scale : 0);
    ta.style.width = Math.max(60, w + a.size * S.scale) + 'px';
    ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px';
  };
  fit(); ta.addEventListener('input', fit);
  ta.addEventListener('keydown', e => {
    e.stopPropagation();
    // an edited PDF line stays one line, so Enter finishes it
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || (edit && !e.shiftKey)))) { e.preventDefault(); commitEditor(); }
  });
  ta.addEventListener('blur', () => commitEditor());
  ta.addEventListener('pointerdown', e => e.stopPropagation());
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  requestAnimationFrame(() => { if (ED && ED.ta === ta && document.activeElement !== ta) ta.focus(); });
}
function commitEditor() {
  if (!ED) return;
  const { p, a, ta, isNew, prev } = ED; ED = null;
  const txt = ta.value.replace(/\s+$/, ''); ta.remove();
  if (!pageById(p.id)) return;
  if (a.type === 'edit') {
    // unchanged means no edit; an empty line means the original words are removed
    if (isNew) { if (txt !== a.orig) { pushUndo(prev); a.text = txt; p.annots.push(a); S.sel = { pid: p.id, aid: a.id }; } }
    else if (txt === a.orig) { pushUndo(prev); p.annots = p.annots.filter(q => q !== a); S.sel = null; status('The line is back to its original text.'); }
    else { const changed = txt !== a.text || prev !== snap(); a.text = txt; if (changed) pushUndo(prev); }
  }
  else if (isNew) { if (txt) { pushUndo(prev); a.text = txt; p.annots.push(a); S.sel = { pid: p.id, aid: a.id }; } }
  else if (!txt) { pushUndo(prev); p.annots = p.annots.filter(q => q !== a); S.sel = null; }
  else { const changed = txt !== a.text || prev !== snap(); a.text = txt; if (changed) pushUndo(prev); }
  drawOverlay(p); refreshThumb(p); updateUI();
}

/* ---------- images & signature ---------- */
function loadImage(src) { return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; }); }
function readAsDataURL(f) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); }); }
function placeImage(url, nw, nh, opts = {}) {
  const p = S.pages[S.cur]; if (!p) return;
  const { W, H } = dims(p);
  const w = Math.min(opts.width || nw * 0.75, W * (opts.maxFrac || 0.5)), h = w * nh / nw;
  const key = nid(); S.imgs[key] = url;
  const a = { id: nid(), type: 'img', img: key, x: (W - w) / 2, y: opts.y != null ? Math.min(opts.y, H - h - 10) : (H - h) / 2, w, h };
  pushUndo(); p.annots.push(a);
  S.tool = 'select'; pagesEl.dataset.mode = 'select'; S.sel = { pid: p.id, aid: a.id };
  drawOverlay(p); refreshThumb(p); updateUI(); renderSwatches();
}
async function addImageFile(f) {
  try {
    let url = await readAsDataURL(f);
    let im = await loadImage(url);
    const maxD = 2400, big = Math.max(im.naturalWidth, im.naturalHeight) > maxD;
    if (!/^data:image\/(png|jpe?g)/.test(url) || big) {
      const k = big ? maxD / Math.max(im.naturalWidth, im.naturalHeight) : 1;
      const c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      url = /jpe?g/.test(f.type) ? c.toDataURL('image/jpeg', 0.9) : c.toDataURL('image/png');
      im = await loadImage(url);
    }
    placeImage(url, im.naturalWidth, im.naturalHeight);
    status(`Placed ${f.name} on page ${S.cur + 1}. Drag it into position; drag the corner square to resize.`, 'ok');
  } catch (e) { status(`Couldn't read ${f.name} as an image.`, 'err'); }
}
$('#imgBtn').onclick = () => $('#imgIn').click();
$('#imgIn').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) addImageFile(f); };

const pad = $('#sigpad'), pctx = pad.getContext('2d', { willReadFrequently: true });
let sig = null, sigBounds = null;
function sigReset() { pctx.clearRect(0, 0, pad.width, pad.height); sigBounds = null; pctx.strokeStyle = '#9aa'; pctx.lineWidth = 2; pctx.setLineDash([8, 8]); pctx.beginPath(); pctx.moveTo(60, 320); pctx.lineTo(1140, 320); pctx.stroke(); pctx.setLineDash([]); }
function sigInk() { return S.color === '#FFD43B' || S.color === '#FF8FB1' ? '#1B2421' : S.color; }
function sigPt(e) { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height]; }
function grow(x, y) { const b = sigBounds || { x0: x, y0: y, x1: x, y1: y }; b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y); sigBounds = b; }
pad.addEventListener('pointerdown', e => { e.preventDefault(); try { pad.setPointerCapture(e.pointerId); } catch (_) {} const [x, y] = sigPt(e); sig = [x, y]; grow(x, y); pctx.fillStyle = sigInk(); pctx.beginPath(); pctx.arc(x, y, 3, 0, 7); pctx.fill(); });
pad.addEventListener('pointermove', e => { if (!sig) return; const [x, y] = sigPt(e); pctx.strokeStyle = sigInk(); pctx.lineWidth = 6; pctx.lineCap = 'round'; pctx.lineJoin = 'round'; pctx.beginPath(); pctx.moveTo(sig[0], sig[1]); pctx.lineTo(x, y); pctx.stroke(); sig = [x, y]; grow(x, y); });
const sigEnd = () => { sig = null; };
pad.addEventListener('pointerup', sigEnd); pad.addEventListener('pointercancel', sigEnd);
function openSig() { commitEditor(); sigReset(); $('#sigModal').hidden = false; }
function closeSig() { $('#sigModal').hidden = true; }
$('#sigBtn').onclick = openSig;
$('#sigClear').onclick = sigReset;
$('#sigCancel').onclick = closeSig;
$('#sigModal').addEventListener('pointerdown', e => { if (e.target.id === 'sigModal') closeSig(); });
$('#sigUse').onclick = () => {
  if (!sigBounds) { status('Draw a signature in the box first.', 'err'); return; }
  const m = 8, b = sigBounds, sx = Math.max(0, Math.floor(b.x0 - m)), sy = Math.max(0, Math.floor(b.y0 - m));
  const w = Math.min(pad.width - sx, Math.ceil(b.x1 - b.x0 + m * 2)), h = Math.min(pad.height - sy, Math.ceil(b.y1 - b.y0 + m * 2));
  // keep only ink-colored pixels, which drops the dashed guide line
  const src = pctx.getImageData(sx, sy, w, h);
  const ink = sigInk(), ir = parseInt(ink.slice(1, 3), 16), ig = parseInt(ink.slice(3, 5), 16), ib = parseInt(ink.slice(5, 7), 16);
  const d = src.data;
  for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - ir) + Math.abs(d[i + 1] - ig) + Math.abs(d[i + 2] - ib) >= 60) d[i + 3] = 0;
  const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').putImageData(src, 0, 0);
  closeSig();
  const p = S.pages[S.cur]; const { H } = p ? dims(p) : { H: 792 };
  placeImage(c.toDataURL('image/png'), w, h, { width: 170, maxFrac: 0.4, y: H * 0.7 });
  status(`Signature placed on page ${S.cur + 1}. Drag it onto the signature line.`, 'ok');
};

/* ---------- OCR ---------- */
let ocrRun = null;
api.onOcrProgress(m => {
  if (!ocrRun) return;
  if (m.status === 'recognizing text') status(`${ocrRun.label} ${Math.round((m.progress || 0) * 100)}%`);
  else if (/load|initializ/i.test(m.status || '')) status(`Preparing text recognition: ${m.status}…`);
});
async function runOcr() {
  if (ocrRun) { ocrRun.cancel = true; status('Stopping after this page…'); return; }
  commitEditor();
  const todo = [];
  for (const p of S.pages) {
    if (p.src < 0 || p.ocr) continue;
    const t = await pageText(p.src, p.idx);
    if (t.replace(/\s/g, '').length < 25) todo.push(p);
  }
  if (!todo.length) { status('Every page already has searchable text.', 'ok'); return; }
  ocrRun = { cancel: false, label: '' };
  $('#ocrLbl').textContent = 'Stop'; $('#ocrBtn').classList.add('busy');
  let done = 0, words = 0;
  try {
    for (const p of todo) {
      if (ocrRun.cancel || !pageById(p.id)) break;
      const num = S.pages.indexOf(p) + 1;
      ocrRun.label = `Reading page ${num} (${done + 1} of ${todo.length})…`;
      status(ocrRun.label);
      const { W, H } = dims(p);
      const sc = Math.min(300 / 72, 4200 / Math.max(W, H));
      const off = await renderTo(p, sc, {});
      if (!off) continue;
      const blob = await new Promise(r => off.toBlob(r, 'image/png'));
      const found = await api.ocr(new Uint8Array(await blob.arrayBuffer()));
      const list = found.filter(w => w.t && w.t.trim() && w.c >= 30).map(w => ({ t: w.t.trim(), x: w.b[0] / sc, y: w.b[1] / sc, w: (w.b[2] - w.b[0]) / sc, h: (w.b[3] - w.b[1]) / sc }));
      if (!pageById(p.id)) continue;
      pushUndo(); p.ocr = list; done++; words += list.length;
      refreshThumbs();
    }
    status(done ? `Recognized ${words.toLocaleString()} words on ${done} page${done > 1 ? 's' : ''}. They're searchable now and in the exported PDF.` : 'No pages were recognized.', done ? 'ok' : '');
  } catch (e) {
    console.error(e);
    status(`Text recognition failed: ${e.message}. The first run needs the English language data; check that the app was installed completely.`, 'err');
  } finally {
    ocrRun = null; $('#ocrLbl').textContent = 'Make searchable'; $('#ocrBtn').classList.remove('busy');
  }
}
$('#ocrBtn').onclick = runOcr;

/* ---------- export ---------- */
function hexRgb(h) { const { rgb } = PDFLib; const n = parseInt(h.replace('#', ''), 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); }
// Displayed-page points (top-left origin, rotation applied) -> PDF coordinates of a pdf-lib page.
function mapper(page, R) {
  const cb = page.getCropBox(), x0 = cb.x, y0 = cb.y, Wu = cb.width, Hu = cb.height;
  const P = (dx, dy) => R === 0 ? { x: x0 + dx, y: y0 + Hu - dy } : R === 90 ? { x: x0 + dy, y: y0 + dx } : R === 180 ? { x: x0 + Wu - dx, y: y0 + dy } : { x: x0 + Wu - dy, y: y0 + Hu - dx };
  const box = (x, y, w, h) => { const a = P(x, y), b = P(x + w, y + h); return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) }; };
  return { P, box };
}
// Characters a standard PDF font can't show become "?" instead of failing the export.
function encoder(font) {
  const cache = new Map();
  return s => [...s].map(ch => { if (!cache.has(ch)) { try { font.encodeText(ch); cache.set(ch, ch); } catch (_) { cache.set(ch, '?'); } } return cache.get(ch); }).join('');
}
const STD_FONTS = { sans: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'], serif: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'], mono: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'] };
const stdFont = a => STD_FONTS[a.font || 'sans'][(a.bold ? 1 : 0) + (a.italic ? 2 : 0)];

// Puts the values typed into a source PDF's form fields into the fields, then flattens the form so
// the values become part of the page (they survive merging and page changes). Returns the count.
async function fillForm(doc, si) {
  const changes = Object.entries(S.form).filter(([k]) => k.startsWith(si + ':'));
  if (!changes.length) return 0;
  const { PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList } = PDFLib;
  const form = doc.getForm();
  for (const [k, v] of changes) {
    const f = form.getField(k.slice(String(si).length + 1));
    if (f instanceof PDFTextField) {
      // Same text size as the editor showed. Left to itself, pdf-lib blows "automatic" or
      // oversized multi-line text up to fill the box and drops the lines that don't fit.
      const da = f.acroField.getDefaultAppearance() || '', m = da.match(/([\d.]+)\s+Tf/);
      const h = (f.acroField.getWidgets()[0]?.getRectangle().height) || 20;
      f.setFontSize(fieldFontSize(m ? +m[1] : 0, h, f.isMultiline(), v));
      f.setText(String(v ?? ''));
    }
    else if (f instanceof PDFCheckBox) { if (v) f.check(); else f.uncheck(); }
    else if (f instanceof PDFRadioGroup) {
      // many PDFs number their radio buttons ("0", "1", …) and keep the names in a list
      const opts = f.getOptions(); let val = String(v ?? '');
      if (val && !opts.includes(val) && /^\d+$/.test(val) && opts[+val] !== undefined) val = opts[+val];
      if (val) f.select(val); else f.clear();
    }
    else if (f instanceof PDFDropdown || f instanceof PDFOptionList) { if (v) f.select(String(v)); else f.clear(); }
  }
  form.flatten({ updateFieldAppearances: true });
  return changes.length;
}
// Fallback when a form can't be flattened (unusual forms): draw the values on the page instead.
async function drawFormValues(page, p, P, box, font, safe) {
  const { rgb } = PDFLib;
  for (const f of await pageFields(p)) {
    if (!(f.key in S.form)) continue;
    const v = S.form[f.key];
    page.drawRectangle({ ...box(f.x, f.y, f.w, f.h), color: rgb(1, 1, 1) });
    if (f.kind === 'check' || f.kind === 'radio') {
      if (f.kind === 'check' ? v : v === f.on) { const s = Math.min(f.w, f.h); page.drawRectangle({ ...box(f.x + f.w / 2 - s * 0.3, f.y + f.h / 2 - s * 0.3, s * 0.6, s * 0.6), color: rgb(0, 0, 0) }); }
    } else {
      const label = f.kind === 'choice' ? ((f.options.find(o => o.value === v) || {}).label || v) : String(v ?? '');
      const size = fieldFontSize(f.fontSize, f.h, f.multiLine, label);
      label.split('\n').forEach((line, i) => { if (line) page.drawText(safe(line), { ...P(f.x + 2, f.y + (f.multiLine ? size * (1 + 1.15 * i) + 1 : f.h / 2 + size * 0.35)), size, font }); });
    }
  }
}

async function buildPdf() {
  const { PDFDocument, StandardFonts, degrees, BlendMode, LineCapStyle } = PDFLib;
  const out = await PDFDocument.create();
  const font = await out.embedFont(StandardFonts.Helvetica);
  const safe = encoder(font);
  const libDocs = {}, embedded = {}, removals = [], edits = [], formFallback = new Set();
  let formFields = 0;
  for (let pi = 0; pi < S.pages.length; pi++) {
    const p = S.pages[pi];
    let page;
    if (p.src < 0) page = out.addPage([p.w, p.h]);
    else {
      if (!libDocs[p.src]) {
        // pdf-lib can't decrypt; owner-password PDFs are unlocked first, or their pages come out blank
        const srcBytes = (await api.unlock(S.sources[p.src].bytes)) || S.sources[p.src].bytes;
        libDocs[p.src] = await PDFDocument.load(srcBytes);
        try { formFields += await fillForm(libDocs[p.src], p.src); }
        catch (e) {
          console.warn('Form could not be flattened, drawing values instead:', e);
          libDocs[p.src] = await PDFDocument.load(srcBytes);
          formFallback.add(p.src);
        }
      }
      const [cp] = await out.copyPages(libDocs[p.src], [p.idx]); page = out.addPage(cp);
    }
    const { R } = dims(p);
    page.setRotation(degrees(R));
    const { P, box } = mapper(page, R);
    if (formFallback.has(p.src)) await drawFormValues(page, p, P, box, font, safe);
    // invisible OCR text layer, so scanned pages can be searched and copied
    // what an edit of an OCR'd line covers (older edits without word boxes cover the whole line)
    const ocrCover = a => a.words ? ocrPlan(a).cover : a.box;
    const ocrEdits = p.annots.filter(a => a.type === 'edit' && a.ocr).map(ocrCover).filter(Boolean);
    const under = (w, b) => { const cx = w.x + w.w / 2, cy = w.y + w.h / 2; return cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h; };
    if (p.ocr) for (const w of p.ocr) {
      if (ocrEdits.some(b => under(w, b))) continue; // replaced by an edit
      const t = safe(w.t); const unit = font.widthOfTextAtSize(t, 1); if (!unit) continue;
      const size = clamp(w.w / unit, 1, Math.max(2, w.h * 1.6));
      page.drawText(t, { ...P(w.x, w.y + w.h * 0.8), size, font, opacity: 0, rotate: degrees(R) });
    }
    const rects = [], textOnly = [];
    for (const a of p.annots) {
      if (a.type === 'hl') page.drawRectangle({ ...box(a.x, a.y, a.w, a.h), color: hexRgb(a.color), opacity: 0.38, blendMode: BlendMode.Multiply });
      else if (a.type === 'cover') page.drawRectangle({ ...box(a.x, a.y, a.w, a.h), color: PDFLib.rgb(1, 1, 1) });
      else if (a.type === 'redact') rects.push([a.x, a.y, a.x + a.w, a.y + a.h]);
      else if (a.type === 'edit' && a.ocr) {
        const cv = ocrCover(a);
        if (cv) page.drawRectangle({ ...box(cv.x, cv.y, cv.w, cv.h), color: hexRgb(a.bg || '#ffffff') });
        edits.push({ pi, a });
      }
      else if (a.type === 'edit') { textOnly.push([a.box.x, a.box.y, a.box.x + a.box.w, a.box.y + a.box.h]); edits.push({ pi, a }); }
      else if (a.type === 'rect') page.drawRectangle({ ...box(a.x, a.y, a.w, a.h), borderColor: hexRgb(a.color), borderWidth: a.width });
      else if (a.type === 'ink') {
        for (let i = 1; i < a.pts.length; i++) page.drawLine({ start: P(...a.pts[i - 1]), end: P(...a.pts[i]), thickness: a.width, color: hexRgb(a.color), lineCap: LineCapStyle.Round });
      } else if (a.type === 'text') {
        a.text.split('\n').forEach((line, i) => { if (line) page.drawText(safe(line), { ...P(a.x, a.y + a.size * (0.95 + 1.2 * i)), size: a.size, font, color: hexRgb(a.color), rotate: degrees(R) }); });
      } else if (a.type === 'img') {
        const url = S.imgs[a.img]; if (!url) continue;
        if (!embedded[a.img]) embedded[a.img] = /^data:image\/jpe?g/.test(url) ? await out.embedJpg(url) : await out.embedPng(url);
        page.drawImage(embedded[a.img], { ...P(a.x, a.y + a.h), width: a.w, height: a.h, rotate: degrees(R) });
      }
    }
    if (rects.length || textOnly.length) removals.push({ index: pi, rects, textOnly });
  }
  let bytes = await out.save();
  // remove the old words under edits (keeping backgrounds and lines) and everything under redactions
  if (removals.length) bytes = await api.redact(bytes, removals);
  // then write the new words in
  if (edits.length) bytes = await drawEdits(bytes, edits);
  return { bytes, redacted: removals.reduce((n, r) => n + r.rects.length, 0), edited: edits.length, formFields: formFields + formFallback.size };
}
async function drawEdits(bytes, edits) {
  const { PDFDocument, StandardFonts, degrees } = PDFLib;
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages(), fonts = {};
  // an installed font matched to an OCR'd line, embedded (only the letters used); null if it can't be
  const sysFont = async (face, bold) => {
    const key = `${face}|${bold}`;
    if (!(key in fonts)) {
      fonts[key] = null;
      try {
        const bytes = window.fontkit && await api.readFont(face, bold, false);
        if (bytes) { if (!doc.fontkit) doc.registerFontkit(window.fontkit); const f = await doc.embedFont(bytes, { subset: true }); fonts[key] = { f, safe: s => s }; }
      } catch (e) { console.warn(`Could not embed ${face}:`, e); }
    }
    return fonts[key];
  };
  const stdFace = async a => {
    const name = stdFont(a);
    if (!fonts[name]) { const f = await doc.embedFont(StandardFonts[name]); fonts[name] = { f, safe: encoder(f) }; }
    return fonts[name];
  };
  for (const { pi, a } of edits) {
    const page = pages[pi], R = ((page.getRotation().angle % 360) + 360) % 360, { P } = mapper(page, R);
    if (a.ocr && a.words) {
      // only the changed words, in the font matched to the line, each word in its own weight
      const pl = ocrPlan(a); let x = pl.x;
      for (const [i, r] of pl.runs.entries()) {
        const { f, safe } = (a.face && await sysFont(a.face, r.b)) || await stdFace({ ...a, bold: r.b });
        const t = (i ? ' ' : '') + safe(r.t);
        page.drawText(t, { ...P(x, pl.base), size: a.size, font: f, color: hexRgb(a.color), rotate: degrees(R) });
        x += f.widthOfTextAtSize(t, a.size);
      }
      continue;
    }
    if (!a.text) continue;
    const { f, safe } = await stdFace(a);
    a.text.split('\n').forEach((line, i) => { if (line) page.drawText(safe(line), { ...P(a.x, a.y + a.size * (0.95 + 1.2 * i)), size: a.size, font: f, color: hexRgb(a.color), rotate: degrees(R) }); });
  }
  return doc.save();
}
async function exportPdf() {
  if (!DOC) return;
  commitEditor(); blurField();
  const btn = $('#exportBtn'); btn.disabled = true;
  status('Building the PDF…');
  try {
    const { bytes, redacted, edited, formFields } = await buildPdf();
    const file = await api.exportPdf(bytes, `${S.name}-edited.pdf`);
    if (!file) { status('Export cancelled.'); return; }
    const notes = [redacted && `${redacted} area${redacted > 1 ? 's' : ''} permanently redacted`, edited && `${edited} line${edited > 1 ? 's' : ''} of text changed`, formFields && 'form values filled in'].filter(Boolean);
    status(`Exported to ${file}${notes.length ? ', with ' + notes.join(', ') : ''}.`, 'ok', { label: 'Show in folder', run: () => api.showItem(file) });
  } catch (e) { console.error(e); status(`Couldn't export the PDF: ${e.message}`, 'err'); }
  finally { btn.disabled = false; }
}
$('#exportBtn').onclick = exportPdf;

/* ---------- documents ---------- */
function resetEditor() {
  S.sources.forEach(s => { try { s.doc.loadingTask.destroy(); } catch {} });
  S.sources = []; S.pages = []; S.imgs = {}; S.form = {}; S.sel = null; S.cur = 0;
  undoStack.length = 0; redoStack.length = 0; ocrById.clear(); dirty = false;
  refresh();
}
async function openDoc(id) {
  libStatus('Opening…');
  try {
    const { meta, sources, state } = await api.lib.load(id);
    const srcs = [];
    for (const b of sources) srcs.push(await loadSource(b));
    resetEditor();
    S.sources = srcs; DOC = meta; S.name = meta.name;
    S.imgs = (state && state.imgs) || {};
    S.form = (state && state.form) || {};
    S.pages = state && state.pages && state.pages.length ? state.pages : srcs[0].info.map((_, i) => ({ id: nid(), src: 0, idx: i, rot: 0, annots: [] }));
    showView('ed');
    document.title = `${meta.name} – ValdotPDF`;
    S.mode = 'auto'; autoScale(); viewer.scrollTop = 0;
    setTool('select');
    refresh();
    setSaveState(state ? 'All changes saved' : '');
    if (!state) { dirty = true; saveNow(); }
    status(`${meta.name}: ${S.pages.length} page${S.pages.length > 1 ? 's' : ''}. ${HINTS.select}`);
    libStatus('');
  } catch (e) {
    console.error(e);
    libStatus(`Couldn't open the document: ${e.message}`, 'err');
  }
}
async function closeDoc() {
  commitEditor(); blurField();
  await saveNow();
  DOC = null; resetEditor();
  document.title = 'ValdotPDF';
  // Refresh before showing, so nobody can start a rename on a card that's about to be redrawn.
  await loadLibrary();
  showView('lib');
}
$('#backBtn').onclick = closeDoc;

async function appendFile(name, bytes) {
  try {
    const src = await loadSource(bytes);
    const index = await api.lib.addSource(DOC.id, bytes);
    S.sources[index] = src;
    const fresh = src.info.map((_, i) => ({ id: nid(), src: index, idx: i, rot: 0, annots: [] }));
    pushUndo(); S.pages.push(...fresh); refresh();
    status(`Added ${fresh.length} page${fresh.length > 1 ? 's' : ''} from ${name} at the end.`, 'ok');
  } catch (e) { status(describeLoadError(e, name), 'err'); }
}
$('#appendBtn').onclick = async () => { const files = await api.openPdfDialog(); for (const f of files) await appendFile(f.name, f.bytes); };

/* ---------- library ---------- */
let libItems = [];
function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
async function loadLibrary() {
  try { libItems = await api.lib.list(); } catch (e) { libItems = []; libStatus(`Couldn't read the library: ${e.message}`, 'err'); }
  renderLibrary();
}
function renderLibrary() {
  const q = $('#libFilter').value.trim().toLowerCase();
  const items = libItems.filter(d => !q || d.name.toLowerCase().includes(q));
  $('#libCount').textContent = libItems.length ? `${libItems.length} document${libItems.length > 1 ? 's' : ''}, newest first. Edits save automatically.` : 'No documents yet.';
  $('#libEmpty').hidden = libItems.length > 0;
  $('#libFilter').hidden = libItems.length === 0;
  $('#libGrid').innerHTML = items.map(d => `
    <article class="card" data-id="${esc(d.id)}">
      <button class="cthumb" data-act="open" aria-label="Open ${esc(d.name)}">${d.thumb ? `<img src="${esc(d.thumb)}" alt="">` : '<span class="ph">No preview</span>'}</button>
      <div class="cmeta">
        <div class="ctext"><div class="cname" title="${esc(d.name)}">${esc(d.name)}</div><div class="csub">${d.pageCount ? `${d.pageCount} page${d.pageCount > 1 ? 's' : ''} · ` : ''}Edited ${ago(d.updated)}</div></div>
        <button class="btn" data-act="rename" title="Rename" aria-label="Rename ${esc(d.name)}">${ic('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>')}</button>
        <button class="btn" data-act="trash" title="Move to Recycle Bin" aria-label="Move ${esc(d.name)} to the Recycle Bin">${ic('<path d="M4 7h16M6 7l1 13h10l1-13M9 7V4h6v3"/>')}</button>
      </div>
    </article>`).join('');
  if (libItems.length && !items.length) $('#libGrid').innerHTML = `<p class="sub">No documents match “${esc(q)}”.</p>`;
}
$('#libFilter').addEventListener('input', renderLibrary);
$('#libGrid').addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const card = b.closest('.card'), id = card.dataset.id, item = libItems.find(d => d.id === id);
  const act = b.dataset.act;
  if (act === 'open') openDoc(id);
  else if (act === 'rename') {
    const box = card.querySelector('.cname');
    box.innerHTML = `<input class="field" value="${esc(item.name)}" aria-label="New name">`;
    const inp = box.querySelector('input'); inp.focus(); inp.select();
    let done = false;
    const finish = async save => {
      if (done) return; done = true;
      if (save && inp.value.trim() && inp.value.trim() !== item.name) { item.name = await api.lib.rename(id, inp.value); libStatus(`Renamed to ${item.name}.`, 'ok'); }
      renderLibrary();
    };
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); });
    inp.addEventListener('blur', () => finish(true));
  } else if (act === 'trash') {
    if (!b.classList.contains('confirm')) {
      b.classList.add('confirm'); b.textContent = 'Move to Recycle Bin?';
      setTimeout(() => { if (b.isConnected) renderLibrary(); }, 4000);
      return;
    }
    try { await api.lib.trash(id); libItems = libItems.filter(d => d.id !== id); renderLibrary(); libStatus(`Moved ${item.name} to the Recycle Bin. Restore it from there if you need it back.`, 'ok'); }
    catch (err) { libStatus(`Couldn't remove ${item.name}: ${err.message}`, 'err'); }
  }
});

async function importFiles(files) {
  const added = [];
  for (const f of files) {
    try {
      const probe = pdfjs.getDocument({ data: f.bytes.slice(), ...PDFJS_OPTS });
      try { await probe.promise; } finally { probe.destroy(); }
      added.push(await api.lib.create(f.name, f.bytes));
    } catch (e) { libStatus(describeLoadError(e, f.name), 'err'); }
  }
  if (added.length === 1) openDoc(added[0]);
  else if (added.length) { await loadLibrary(); libStatus(`Added ${added.length} documents to the library.`, 'ok'); }
}
$('#libOpen').onclick = async () => importFiles(await api.openPdfDialog());
$('#libFolder').onclick = () => api.lib.openFolder();
api.onOpenFiles(async files => {
  if (DOC) { await closeDoc(); }
  importFiles(files);
});

function showView(v) { $('#libView').hidden = v !== 'lib'; $('#edView').hidden = v !== 'ed'; }

/* ---------- drag & drop ---------- */
let dragDepth = 0;
const isFileDrag = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
document.addEventListener('dragenter', e => {
  if (!isFileDrag(e)) return; e.preventDefault(); dragDepth++;
  $('#drop').textContent = DOC ? 'Drop a PDF to add its pages to the end, or an image to place it on this page' : 'Drop PDFs to add them to the library';
  $('#drop').hidden = false;
});
document.addEventListener('dragover', e => { if (isFileDrag(e)) e.preventDefault(); });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
document.addEventListener('drop', async e => {
  if (!isFileDrag(e)) return; e.preventDefault(); dragDepth = 0; $('#drop').hidden = true;
  const files = [...e.dataTransfer.files];
  const pdfs = files.filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (!DOC) { importFiles(await Promise.all(pdfs.map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })))); return; }
  for (const f of files) {
    if (pdfs.includes(f)) await appendFile(f.name, new Uint8Array(await f.arrayBuffer()));
    else if (f.type.startsWith('image/')) await addImageFile(f);
    else status(`${f.name} isn't a PDF or an image.`, 'err');
  }
});

/* ---------- keyboard ---------- */
document.addEventListener('keydown', e => {
  if (!DOC) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (!$('#sigModal').hidden) { if (e.key === 'Escape') closeSig(); return; }
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); exportPdf(); return; }
  if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#find').focus(); return; }
  if (mod) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel) { e.preventDefault(); deleteSel(); return; }
  if (e.key === 'Escape') { setSel(null); return; }
  if (e.key === '+' || e.key === '=') { zoomBy(1.2); return; }
  if (e.key === '-') { zoomBy(1 / 1.2); return; }
  if (e.key === 'PageDown') { e.preventDefault(); goTo(S.cur + 1); return; }
  if (e.key === 'PageUp') { e.preventDefault(); goTo(S.cur - 1); return; }
  const tk = { v: 'select', t: 'text', e: 'edit', h: 'highlight', r: 'rect', d: 'draw', w: 'cover', x: 'redact' }[e.key.toLowerCase()];
  if (tk) { setTool(tk); return; }
  if (S.sel && e.key.startsWith('Arrow')) {
    e.preventDefault(); const st = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -st : e.key === 'ArrowRight' ? st : 0, dy = e.key === 'ArrowUp' ? -st : e.key === 'ArrowDown' ? st : 0;
    applyToSel(a => { if (a.type === 'ink') a.pts = a.pts.map(([x, y]) => [x + dx, y + dy]); else { a.x += dx; a.y += dy; } });
  }
});
$('#undoBtn').onclick = undo; $('#redoBtn').onclick = redo;

function updateUI() {
  $('#docname').textContent = S.name; $('#docname').title = S.name;
  const pg = $('#pg'); if (document.activeElement !== pg) pg.value = S.pages.length ? S.cur + 1 : 0;
  $('#pgCount').textContent = '/ ' + S.pages.length;
  $('#zoomLbl').textContent = Math.round(S.scale * 100) + '%';
  $('#undoBtn').disabled = !undoStack.length; $('#redoBtn').disabled = !redoStack.length;
  toolButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === S.tool)));
  $('#delBtn').disabled = !S.sel;
  $('#delPage').disabled = S.pages.length <= 1;
}

/* ---------- closing ---------- */
api.onClosing(async () => {
  try { commitEditor(); blurField(); await saveNow(); } finally { api.closeReady(); }
});

// Handles for the end-to-end test (test/e2e.mjs); only present when started with VALDOTPDF_TEST=1.
if (api.isTest) window.__pd = { S, buildPdf, importFiles, appendFile, openDoc, saveNow, pageLines, pageFields, msg: () => $('#msg').textContent, undoCount: () => undoStack.length, snap, docId: () => DOC && DOC.id };

renderSwatches();
showView('lib');
loadLibrary();
})();
