// Removal of page content with MuPDF, used for two things:
//  - Redact boxes: text, vector art and image pixels under each box are removed and a black
//    box is painted in their place.
//  - Edited text: only the original text under the box is removed; backgrounds, table lines
//    and images stay exactly as they were. The new text is drawn afterwards.
// Unused objects are dropped from the file, so removed content can't be recovered from it.
import * as mupdf from 'mupdf';

const P = mupdf.PDFPage;

/**
 * @param {Uint8Array} bytes  the PDF
 * @param {{index:number, rects?:number[][], textOnly?:number[][]}[]} pages  boxes per page as
 *   [x0,y0,x1,y1] in page points, origin at the top-left of the page as displayed (rotation
 *   applied). `rects` are redactions, `textOnly` are areas whose text is being replaced.
 * @returns {Uint8Array} the new PDF
 */
export function redactPdf(bytes, pages) {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF();
  if (!doc) throw new Error('Not a PDF document');
  try {
    clearAnnotationsUnder(doc, pages);
    for (const { index, rects = [], textOnly = [] } of pages) {
      const page = doc.loadPage(index);
      if (textOnly.length) {
        for (const r of textOnly) page.createAnnotation('Redact').setRect(r);
        page.applyRedactions(false, P.REDACT_IMAGE_NONE, P.REDACT_LINE_ART_NONE, P.REDACT_TEXT_REMOVE);
      }
      if (rects.length) {
        for (const r of rects) page.createAnnotation('Redact').setRect(r);
        page.applyRedactions(true, P.REDACT_IMAGE_PIXELS, P.REDACT_LINE_ART_REMOVE_IF_COVERED, P.REDACT_TEXT_REMOVE);
      }
    }
    return doc.saveToBuffer('garbage=4,compress').asUint8Array().slice();
  } finally {
    doc.destroy?.();
  }
}

const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
// MuPDF reports annotation rects in the same displayed-page space as the boxes.
// MuPDF's redaction only rewrites page content. Annotations (comments, sticky notes, links)
// and form fields keep their own text, so content under a redaction box would survive there:
//  - annotations touching a box are deleted, with their pop-ups;
//  - if a form field touches a box, the form is flattened first, so the field's value becomes
//    page content and is removed with everything else under the box.
function clearAnnotationsUnder(doc, pages) {
  const hit = [];
  let widgetHit = false;
  for (const { index, rects = [] } of pages) {
    if (!rects.length) continue;
    const page = doc.loadPage(index);
    const touches = obj => rects.some(r => overlaps(obj.getRect(), r));
    if (page.getWidgets().some(touches)) widgetHit = true;
    hit.push({ page, touches });
  }
  if (widgetHit) doc.bake(false, true);
  for (const { page, touches } of hit) {
    const annots = page.getAnnotations();
    const gone = annots.filter(a => a.getType() !== 'Popup' && touches(a));
    const goneNums = new Set(gone.map(a => a.getObject().asIndirect()));
    for (const a of annots) {
      if (a.getType() !== 'Popup') continue;
      const parent = a.getObject().get('Parent');
      if (touches(a) || (parent.isIndirect() && goneNums.has(parent.asIndirect()))) gone.push(a);
    }
    for (const a of gone) page.deleteAnnotation(a);
  }
}

/**
 * The editor's view of a page with edited text: renders the page exactly as the export will
 * look underneath the new words (old text removed, backgrounds and graphics kept), as a PNG.
 * @param {number[][]} rects  text-only removal boxes, in the page's own displayed orientation
 * @param {number} rot  extra clockwise rotation the editor applies (0, 90, 180, 270)
 */
export function previewPage(bytes, index, rects, scale, rot = 0) {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF();
  try {
    const page = doc.loadPage(index);
    if (rects.length) {
      for (const r of rects) page.createAnnotation('Redact').setRect(r);
      page.applyRedactions(false, P.REDACT_IMAGE_NONE, P.REDACT_LINE_ART_NONE, P.REDACT_TEXT_REMOVE);
    }
    const m = mupdf.Matrix.concat(mupdf.Matrix.scale(scale, scale), mupdf.Matrix.rotate(rot));
    return page.toPixmap(m, mupdf.ColorSpace.DeviceRGB, false, true).asPNG().slice();
  } finally {
    doc.destroy?.();
  }
}

/**
 * A copy of the PDF without encryption, or null if it isn't encrypted. Many PDFs carry only an
 * owner password (opens freely, but edits are "restricted"). Viewers read them fine, but pdf-lib
 * can't decrypt, so pages copied from them would come out blank or broken.
 * Throws if the PDF needs a password to open at all.
 */
export function unlockPdf(bytes) {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF();
  if (!doc) throw new Error('Not a PDF document');
  try {
    if (doc.needsPassword()) throw new Error('This PDF is password-protected.');
    if (doc.getTrailer().get('Encrypt').isNull()) return null;
    return doc.saveToBuffer('encrypt=none').asUint8Array().slice();
  } finally {
    doc.destroy?.();
  }
}

/** Plain text of every page, used by the tests to prove removed words are gone. */
export function pdfText(bytes) {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const out = [];
  for (let i = 0; i < doc.countPages(); i++) out.push(doc.loadPage(i).toStructuredText().asText());
  return out;
}
