// Checks the two removal modes in redact.mjs. Run with: npm test
//  - redaction removes the words under a box (not just covers them), upright and on a page
//    rotated 90 degrees;
//  - text-only removal (used by Edit text) removes the words but keeps the background fill
//    and the line drawn underneath.
import { createRequire } from 'module';
import * as mupdf from 'mupdf';
import { redactPdf, pdfText } from '../redact.mjs';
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
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
