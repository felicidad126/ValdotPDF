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

/** Plain text of every page, used by the tests to prove removed words are gone. */
export function pdfText(bytes) {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const out = [];
  for (let i = 0; i < doc.countPages(); i++) out.push(doc.loadPage(i).toStructuredText().asText());
  return out;
}
