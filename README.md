# ValdotPDF

A Windows desktop PDF viewer and editor.

- **Library**: every PDF you add is copied into the library; markups and page changes save automatically. Originals on disk are never changed.
- **Markup**: text, highlight, box, freehand pen, white-out, images, drawn signatures. Undo/redo.
- **Pages**: rotate, reorder, delete, insert blank pages, append another PDF.
- **Redact**: boxes drawn with the Redact tool permanently remove the text, drawings and image pixels underneath when you export (MuPDF). Comments, sticky notes and links that touch a box are deleted too. If a box touches a form field, the form is flattened first so the field's value is removed with the rest (the exported form is then no longer fillable).
- **Fill in forms**: a PDF's own form fields (text, multi-line, checkboxes, radio buttons, dropdowns) appear as input boxes on the page. Values save with the document; on export they are written into the fields and the form is flattened, so the values become part of the page. If a form can't be flattened, the values are drawn onto the page instead.
- **Edit text** (E): click a line of the PDF's own text to change it, e.g. a price, date or name. The editor matches its position, size, colour and font style (sans, serif or monospace; bold, italic). On export, only the old text under the line is removed (backgrounds, table lines and images stay), then the new text is written in the matching standard PDF font. The editor draws pages that have edits with the same engine as the export, so the old words are already gone on screen and backgrounds, gradients and lines look exactly as they will in the exported file. Each line is edited on its own; text doesn't reflow like in Word. Pages with edited text can't be rotated until the edits are removed.
- **Make searchable**: OCR for scanned pages (Tesseract, English). The recognized text is searchable in the app and is embedded as an invisible text layer in the exported PDF.

## Install

Download `ValdotPDF-Setup-<version>.exe` from the [Releases page](https://github.com/felicidad126/ValdotPDF/releases) and run it. It installs for the current user (no admin rights needed) and lets you choose the folder. If the installer is not code-signed, Windows SmartScreen may warn the first time: choose **More info → Run anyway**.

To update, run the newer installer; your library is kept. Once a day ValdotPDF asks GitHub whether a newer release exists (no personal data is sent) and offers to open the download page. Switch this off, or check by hand, in the **Help** menu (press Alt to show the menu bar).

## Requirements for building

- Windows 10 or 11
- Node.js 20 or newer, with npm (check with `node -v`)

## Run from source

```
npm install
npm start
```

## Tests

```
npm test
npm run e2e
```

- `npm test` checks that redaction really removes text from a PDF, including on a rotated page, and clears form-field values and comments under a box; and that PDFs with an owner password export with their content.
- `npm run e2e` starts the real app with a throwaway library and drives it: imports a PDF, draws a redaction with the mouse, types text, runs OCR on a scanned page, checks autosave, builds the export and reads its text back. Screenshots and the exported PDF go to `test\output`.
- `npm run test:full` (about 2 minutes) uses every feature the way a person would: all markup tools, select/move/resize/recolour, Delete and undo/redo, image and signature, rotate/insert/move/delete pages, adding pages, find, zoom, OCR, autosave and reopen, rename, Recycle Bin, migration from Proofdesk, and Export PDF. It then renders the exported PDF and checks the pixels where each markup should be. Rendered pages go to `test\output\full-export-page*.png`. Each run moves one throwaway test document to the Recycle Bin.
- `npm run test:input` drives the app with genuine mouse and keyboard input (Chromium's own input pipeline, not script events): Text tool create/type/edit/Escape/Ctrl+Enter, tool shortcut keys, drawing by dragging, select and drag, Delete and Ctrl+Z. Script-dispatched events in the other tests can't catch bugs that depend on real clicks and focus; this one can.
- `npm run test:edit` fills in a form (text, multi-line, checkbox, radio, dropdown) and edits text in a serif line, a bold line on a coloured cell crossed by a line, and on a rotated page, all with genuine input. It then checks the export: new values present, old values gone from the file, the matching fonts used, neighbouring text, backgrounds and lines kept, and the form flattened.
- To run any of these tests against the packaged app: `$env:VALDOTPDF_EXE = "dist\win-unpacked\ValdotPDF.exe"; npm run test:full`

## Build an installer

```
npm run dist
```

The installer is written to `dist\ValdotPDF-Setup-<version>.exe`.

### Code signing

An unsigned installer triggers a SmartScreen warning. To sign, get an OV or EV code-signing certificate as a `.pfx` file and, in the same PowerShell window:

```
$env:CSC_LINK = "C:\path\to\certificate.pfx"
$env:CSC_KEY_PASSWORD = "<certificate password>"
npm run dist
```

`build/afterPack.js` signs `ValdotPDF.exe` with `signtool.exe` (from `SIGNTOOL_PATH`, the Windows SDK, or electron-builder's download); electron-builder signs the installer and uninstaller. Signatures are timestamped; `SIGN_TIMESTAMP_URL` changes the server. Check the result with `Get-AuthenticodeSignature "dist\ValdotPDF-Setup-<version>.exe"`. Without Windows Developer Mode, electron-builder prints "Cannot create symbolic link" errors while unpacking its signing tools; they concern macOS files only and the signing still completes.

### Releasing

1. Raise `version` in `package.json`, run the tests, then `npm run dist`.
2. Create a GitHub release tagged `v<version>` and attach the installer. The app's update check compares its own version with the latest release's tag.
3. The tagged source on GitHub is the published source for that version, as the AGPL requires.

The icon is drawn in `build/icon.svg`. After changing it, run `npm run icon` to regenerate `build/icon.ico` and the PNGs. `build/afterPack.js` writes the icon and name into the .exe during the build.

## Where data is stored

`%APPDATA%\ValdotPDF\library\<document id>\`

Before version 1.1 the app was called Proofdesk and kept its library in `%APPDATA%\proofdesk\library`. On first start, ValdotPDF copies that library across; the old folder is left in place as a backup.

- `sources\0.pdf, 1.pdf …`: the original PDFs (unchanged copies)
- `state.json`: page order, rotation, markups, OCR text
- `meta.json`, `thumb.png`: name, dates, preview

`%APPDATA%\ValdotPDF\settings.json` holds the automatic update-check setting.

Deleting a document in the app moves its folder to the Recycle Bin.

## Notes

- White-out only covers content. Use **Redact** when the content must be removed.
- Text you add uses Helvetica, so characters outside Western European (WinAnsi) are replaced with `?`.
- PDFs that need a password to open must have it removed before adding them. PDFs with only an owner password (they open freely but restrict editing) work; the exported copy has no restrictions.
- ValdotPDF is licensed under AGPL-3.0-or-later (`LICENSE`) because it includes MuPDF. Third-party components and their licences are listed in `THIRD_PARTY_NOTICES.md`. Using ValdotPDF inside your organization is fine; distributing it to outside parties means offering them the source code, or buying a commercial MuPDF license from Artifex.

## Project layout

- `main.js`: Electron main process (library storage, dialogs, OCR worker, redaction). Inside Electron, tesseract.js tries to download a local language file as if it were a web address, so the app copies the bundled English model into the OCR cache, which is read from disk.
- `preload.js`: the small API the window is allowed to call
- `redact.mjs`: MuPDF content removal (redaction, and removing old text under edited lines)
- `src/`: the user interface (pdf.js for viewing, pdf-lib for building the exported PDF)
