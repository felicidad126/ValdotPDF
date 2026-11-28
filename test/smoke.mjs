// Checks the two removal modes in redact.mjs. Run with: npm test
//  - redaction removes the words under a box (not just covers them), upright and on a page
//    rotated 90 degrees;
//  - text-only removal (used by Edit text) removes the words but keeps the background fill
//    and the line drawn underneath.
import { createRequire } from 'module';
import * as mupdf from 'mupdf';
import { redactPdf, pdfText, unlockPdf } from '../redact.mjs';
const require = createRequire(import.meta.url);
const { PDFDocument, StandardFonts, degrees, rgb } = require('pdf-lib');

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
for (const rot of [0, 90]) {
  const page = doc.addPage([612, 792]);
  page.drawText('Account SECRET-4471 belongs to the client', { x: 72, y: 700, size: 14, font });
  page.drawText('This public line must survive', { x: 72, y: 600, size: 14, font });
  page.setRotation(degrees(rot));
}
const p3 = doc.addPage([612, 792]);
p3.drawRectangle({ x: 60, y: 480, width: 300, height: 30, color: rgb(0.85, 0.85, 0.85) });
p3.drawLine({ start: { x: 60, y: 488 }, end: { x: 360, y: 488 }, thickness: 2, color: rgb(0, 0, 0.8) });
p3.drawText('Total: Rp 1.500.000', { x: 72, y: 490, size: 14, font });
p3.drawText('Neighbour stays', { x: 400, y: 490, size: 14, font });
const bytes = await doc.save();

const w = font.widthOfTextAtSize('Account ', 14), sw = font.widthOfTextAtSize('SECRET-4471', 14);
const boxUpright = [72 + w - 1, 792 - 700 - 13, 72 + w + sw + 1, 792 - 700 + 4];
const boxRotated = [700 - 4, 72 + w - 1, 700 + 13, 72 + w + sw + 1]; // displayed (dx, dy) = (pdfY, pdfX)
const tw = font.widthOfTextAtSize('Total: Rp 1.500.000', 14);
const textBox = [71, 792 - 490 - 11, 72 + tw + 1, 792 - 490 + 3];

const out = redactPdf(bytes, [{ index: 0, rects: [boxUpright] }, { index: 1, rects: [boxRotated] }, { index: 2, textOnly: [textBox] }]);
const text = pdfText(out);
let ok = true;
const report = (name, pass) => { console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`); ok = ok && pass; };
text.slice(0, 2).forEach((t, i) => {
  report(`redaction page ${i + 1}: secret removed`, !t.includes('SECRET'));
  report(`redaction page ${i + 1}: other text kept`, t.includes('public line must survive') && t.includes('belongs to the client'));
});
report('text-only: old value removed', !text[2].includes('1.500.000') && !text[2].includes('Total'));
report('text-only: neighbouring text kept', text[2].includes('Neighbour stays'));

const pix = mupdf.Document.openDocument(out, 'application/pdf').loadPage(2).toPixmap([1, 0, 0, 1, 0, 0], mupdf.ColorSpace.DeviceRGB, false);
const px = pix.getPixels(), stride = pix.getStride(), n = pix.getNumberOfComponents();
const at = (x, y) => { const i = y * stride + x * n; return [px[i], px[i + 1], px[i + 2]]; };
const grey = at(200, 792 - 500), line = at(200, 792 - 488);
report('text-only: background fill kept', grey.every(c => c > 200 && c < 230));
report('text-only: line underneath kept', line[2] > 150 && line[0] < 60);

// Redaction must also reach form fields and comments, which keep their own copy of the text.
// One page upright, one rotated 90 degrees; each has a filled field under the box, a field
// elsewhere, and a sticky note (with pop-up) under the box.
const fdoc = await PDFDocument.create();
const form = fdoc.getForm();
for (const rot of [0, 90]) {
  const pg = fdoc.addPage([612, 792]);
  const secret = form.createTextField(`acct${rot}`); secret.setText(`FIELD-SECRET-${rot}`);
  secret.addToPage(pg, { x: 72, y: 680, width: 200, height: 24 });
  const keep = form.createTextField(`name${rot}`); keep.setText(`KEEP-ME-${rot}`);
  keep.addToPage(pg, { x: 72, y: 300, width: 200, height: 24 });
  pg.setRotation(degrees(rot));
}
const mdoc = mupdf.Document.openDocument(await fdoc.save(), 'application/pdf').asPDF();
const boxes = [[60, 792 - 710, 290, 792 - 670], [670, 60, 710, 290]]; // displayed coordinates
boxes.forEach((b, i) => {
  const note = mdoc.loadPage(i).createAnnotation('Text');
  note.setRect([b[0] + 5, b[1] + 5, b[0] + 25, b[1] + 25]); note.setContents(`NOTE-SECRET-${i}`);
  note.setPopup([400, 400, 550, 500]); note.update();
});
const formOut = redactPdf(mdoc.saveToBuffer('').asUint8Array().slice(), boxes.map((b, i) => ({ index: i, rects: [b] })));
const raw = Buffer.from(mupdf.Document.openDocument(formOut, 'application/pdf').asPDF().saveToBuffer('decompress').asUint8Array()).toString('latin1');
const ftext = pdfText(formOut);
// field values are stored as hex strings, so read them back rather than searching the bytes
const values = (await PDFDocument.load(formOut)).getForm().getFields().map(f => f.getText?.() ?? '');
report('form field under a box: value gone from fields and page', !values.some(v => v.includes('FIELD-SECRET')) && !ftext.some(t => t.includes('FIELD-SECRET')));
report('sticky note under a box: comment gone from the whole file', !raw.includes('NOTE-SECRET'));
report('form field elsewhere: value still shown on the page', ftext[0].includes('KEEP-ME-0') && ftext[1].includes('KEEP-ME-90'));

// Owner-password PDFs (open freely, edits "restricted") must be unlocked before pdf-lib copies pages.
const plain = await PDFDocument.create();
plain.addPage([612, 792]).drawText('Statement total 4.250.000', { x: 72, y: 700, size: 14, font: await plain.embedFont(StandardFonts.Helvetica) });
const locked = mupdf.Document.openDocument(await plain.save(), 'application/pdf').asPDF()
  .saveToBuffer('encrypt=aes-128,owner-password=owner,user-password=').asUint8Array().slice();
const unlocked = unlockPdf(locked);
const copy = await PDFDocument.create();
const [cp] = await copy.copyPages(await PDFDocument.load(unlocked), [0]); copy.addPage(cp);
report('owner-password PDF: pages copy with their text', pdfText(await copy.save())[0].includes('Statement total 4.250.000'));
report('unencrypted PDF: left as it is', unlockPdf(bytes) === null);
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
