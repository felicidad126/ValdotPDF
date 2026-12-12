# Third-party software in ValdotPDF

ValdotPDF is licensed under the GNU Affero General Public License v3.0 or later (see `LICENSE`).
It includes the components below. Their full licence texts ship with the app, in each package's
folder under `resources\app\node_modules\`.

| Component | Version | Licence | Used for |
|---|---|---|---|
| [MuPDF](https://mupdf.com) (`mupdf`) | 1.28.1 | AGPL-3.0-or-later | Redaction, removing edited text, page previews |
| [PDF.js](https://mozilla.github.io/pdf.js/) (`pdfjs-dist`) | 6.5.438 | Apache-2.0 | Showing pages, text search, form fields |
| PDF.js image and colour decoders (`pdfjs-dist/wasm`: OpenJPEG, JBIG2, qcms) | bundled | see `pdfjs-dist\wasm\LICENSE_*` | JPEG 2000 / JBIG2 images, ICC colours |
| [pdf-lib](https://pdf-lib.js.org) | 1.17.1 | MIT | Building the exported PDF |
| `@pdf-lib/standard-fonts`, `@pdf-lib/upng` | 1.0.0, 1.0.1 | MIT | pdf-lib |
| `@pdf-lib/fontkit` | 1.1.1 | MIT | Embedding the installed font matched to an edited OCR'd line |
| pako | 1.0.11 | MIT AND Zlib | pdf-lib |
| tslib | 1.14.1 | 0BSD | pdf-lib |
| [Tesseract.js](https://tesseract.projectnaptha.com) (`tesseract.js`, `tesseract.js-core`) | 5.1.1 | Apache-2.0 | OCR ("Make searchable") |
| `@tesseract.js-data/eng` (Tesseract English model) | 1.0.0 | MIT (model: Apache-2.0) | OCR |
| bmp-js, is-electron, is-url, node-fetch, opencollective-postinstall, regenerator-runtime, whatwg-url, tr46, zlibjs | various | MIT | Tesseract.js |
| idb-keyval, wasm-feature-detect | 6.3.0, 1.9.0 | Apache-2.0 | Tesseract.js |
| webidl-conversions | 3.0.1 | BSD-2-Clause | Tesseract.js |
| [Electron](https://www.electronjs.org) | 45.5.0 | MIT | Application shell; Chromium's licences are in `LICENSES.chromium.html` next to `ValdotPDF.exe` |

## Source code

Because ValdotPDF includes MuPDF under the AGPL, anyone who receives the app is entitled to its
complete source code under the same licence. Publish the source of each release (for example on a
public repository, tagged with the version) and keep the link in the release notes, or ship the
source alongside the installer. Alternatively, a commercial MuPDF licence from Artifex removes this
requirement.
