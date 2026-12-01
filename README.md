<div align="center">

<img src="build/icon-256.png" alt="ValdotPDF icon" width="96" height="96">

# ValdotPDF

**A Windows desktop PDF viewer and editor with a document library, true redaction, text editing and OCR.**

[![Latest release](https://img.shields.io/github/v/release/felicidad126/ValdotPDF?label=download)](https://github.com/felicidad126/ValdotPDF/releases/latest)
![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D6)
![Electron](https://img.shields.io/badge/Electron-33-47848F)
[![License](https://img.shields.io/badge/license-AGPL--3.0-blue)](#license)

</div>

---

## Download

Get the latest installer from the **[Releases page](https://github.com/felicidad126/ValdotPDF/releases/latest)** and run it.

- Installs for the current user: no admin rights needed, and you choose the folder.
- The installer is not code-signed, so Windows SmartScreen may warn the first time. Choose **More info → Run anyway**.

## Features

| | |
|---|---|
| **Library** | Every PDF you add is copied into the library. Markups and page changes save automatically, and the originals on disk are never changed. |
| **Markup** | Text, highlight, box, freehand pen, white-out, images and drawn signatures, with undo/redo. |
| **Pages** | Rotate, reorder, delete, insert blank pages, or append another PDF. |
| **Redact** | Boxes drawn with the Redact tool permanently remove the text, drawings and image pixels underneath on export (MuPDF). |
| **Fill in forms** | Text, multi-line, checkbox, radio and dropdown fields become input boxes on the page. On export the values are written into the fields and the form is flattened. |
| **Edit text** (`E`) | Click a line of the PDF's own text to change it, such as a price, date or name. Position, size, colour and font style are matched. |
| **Make searchable** | OCR for scanned pages (Tesseract, English). The recognised text is searchable in the app and embedded as an invisible text layer in the exported PDF. |

<details>
<summary><b>How text editing works</b></summary>

The editor matches the line's position, size, colour and font style (sans, serif or monospace; bold, italic). On export only the old text under the line is removed, so backgrounds, table lines and images stay. The new text is then written in the matching standard PDF font.

Pages with edits are drawn with the same engine as the export, so what you see on screen matches the exported file. Each line is edited on its own: text doesn't reflow like in Word. Pages with edited text can't be rotated until the edits are removed.

If a form can't be flattened, its values are drawn onto the page instead.

</details>

## Building from source

### Requirements

- Windows 10 or 11
- [Node.js](https://nodejs.org/) 20 or newer

### Run

```powershell
git clone https://github.com/felicidad126/ValdotPDF.git
cd ValdotPDF
npm install
npm start
```

### Build an installer

```powershell
npm run dist
```

The installer is written to `dist\ValdotPDF Setup <version>.exe`.

The icon is drawn in `build/icon.svg`. After changing it, run `npm run icon` to regenerate `build/icon.ico` and the PNGs. `build/afterPack.js` writes the icon and name into the .exe during the build.

## Tests

| Command | What it checks |
|---|---|
| `npm test` | Redaction really removes text from a PDF, including on a rotated page. |
| `npm run e2e` | Starts the real app with a throwaway library: imports a PDF, redacts with the mouse, types text, runs OCR, checks autosave, then exports and reads the text back. |
| `npm run test:full` | About 2 minutes. Uses every feature the way a person would, then renders the exported PDF and checks the pixels where each markup should be. Moves one throwaway document to the Recycle Bin per run. |
| `npm run test:input` | Drives the app with genuine mouse and keyboard input (Chromium's input pipeline, not script events) to catch bugs that depend on real clicks and focus. |
| `npm run test:edit` | Fills in a form and edits text (serif, bold on a coloured cell, rotated page), then checks the export: new values present, old values gone, fonts matched, form flattened. |

Screenshots and exported PDFs go to `test\output`. To run a test against the packaged app:

```powershell
$env:VALDOTPDF_EXE = "dist\win-unpacked\ValdotPDF.exe"; npm run test:full
```

## Where data is stored

```
%APPDATA%\ValdotPDF\library\<document id>\
├── sources\0.pdf, 1.pdf …   original PDFs (unchanged copies)
├── state.json               page order, rotation, markups, OCR text
├── meta.json                name and dates
└── thumb.png                preview
```

Deleting a document in the app moves its folder to the Recycle Bin.

Before version 1.1 the app was called Proofdesk and kept its library in `%APPDATA%\proofdesk\library`. On first start, ValdotPDF copies that library across and leaves the old folder in place as a backup.

## Project layout

```
main.js       Electron main process: library storage, dialogs, OCR worker, redaction
preload.js    the small API the window is allowed to call
redact.mjs    MuPDF content removal (redaction, and old text under edited lines)
src/          user interface: pdf.js for viewing, pdf-lib for building the export
build/        icon sources and build hooks
test/         automated tests
```

Inside Electron, tesseract.js tries to download a local language file as if it were a web address, so the app copies the bundled English model into the OCR cache and reads it from disk.

## Known limitations

- White-out only covers content. Use **Redact** when the content must be removed.
- Text you add uses Helvetica, so characters outside Western European (WinAnsi) are replaced with `?`.
- Password-protected PDFs need the password removed before adding them.
- OCR recognises English only.

## Built with

[Electron](https://www.electronjs.org/) · [pdf.js](https://mozilla.github.io/pdf.js/) · [pdf-lib](https://pdf-lib.js.org/) · [MuPDF](https://mupdf.com/) · [Tesseract.js](https://tesseract.projectnaptha.com/)

## License

ValdotPDF is licensed under **AGPL-3.0-or-later**.

It uses MuPDF, which is licensed under AGPL-3.0. Using ValdotPDF inside your organization is fine. Distributing it to outside parties means offering them the source code, or buying a commercial MuPDF license from Artifex.
