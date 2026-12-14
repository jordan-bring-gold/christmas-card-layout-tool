// Build script (developer only — end users just open index.html).
// Concatenates src/shell.html + css + vendor libs + worker + app JS into one self-contained index.html.
//   node dev/build.mjs
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const rd = p => readFileSync(join(src, p), 'utf8');
// make text safe inside a <script> element
const scriptSafe = s => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

const DOCS = `<!--
==============================================================================
 CARD LAYOUT STUDIO  ·  lay out many photos on one printable page, export to Word
==============================================================================
 Single self-contained file. Open it by double-clicking (file://) in Google
 Chrome or Microsoft Edge. Works fully offline: no server, no network, no build.

 QUICK START
  1. Choose Folder (or drop photos / a folder anywhere on the window, or use
     "Upload" in the Images tab). Photos appear under "Not added yet".
  2. Put photos on the page: "Add All to Page" (places everything and runs
     Auto Layout), drag one onto the page, or double-click it. Each photo can be
     on the page once; removing it (Delete) returns it to the library.
  3. Arrange: drag, resize from corners (Shift = free aspect), rotate with the
     round handle, arrow keys nudge (Shift = 10x). Smart guides snap to margins,
     page centre and other images (hold Alt to disable).
     The Auto Layout tab arranges everything (rows, grid, columns, collage)
     with a live preview: Apply or Cancel.
  4. Selected tab: exact position/size, crop (double-click an image), rotate,
     flip, straighten, colour adjustments, frame shapes, border, shadow,
     per-image padding and captions.
  5. Page tab: paper size, orientation, margins, background colour.
  6. Choose base docx (optional, in the ▾ menu next to the project name):
     shows a Word document read-only in the left pane and makes it the
     "base document". If it already holds a page made here,
     you can load that layout back as a project. "Import images from this
     document" adds the pictures inside it to your library.
  7. Export .docx: choose 150 / 300 / 600 DPI (300 is right for printing).
     With a base document the export is a NEW file "<name> - with photos.docx"
     holding the whole original plus the photo page as a new last section; the
     original file is never modified. Without one you get
     "<project name> <date>.docx". Re-exporting replaces the photo page instead
     of adding another. Pictures keep every effect; captions stay editable
     text boxes in Word.
  8. Print / PDF (Ctrl+P): prints just the page at its real size. Choose
     "Save as PDF" as the printer for a PDF; set margins to None if asked.

 SAVING: everything autosaves in this browser (IndexedDB). Projects menu (the
 arrow next to the project name): new / switch / duplicate / delete, and
 Export backup (.zip) / Import backup. Clearing browser data for local files
 deletes saved projects, so keep a backup of anything important.

 KEYS: press ? in the app for the full shortcut sheet. Ctrl+Z / Ctrl+Y undo/redo.
 SELF-TEST: open with ?test appended to the URL (index.html?test). It checks
 units, padding/gap maths, Auto Layout limits, one-photo-once and undo/redo in
 a separate test database (your projects are not touched) and shows a table.

 THIRD-PARTY LIBRARIES (inlined below, unmodified)
  * JSZip 3.10.2        (c) Stuart Knightley et al.  License: MIT OR GPL-3.0-or-later
                        https://stuk.github.io/jszip/  (used here under MIT)
  * docx-preview 0.4.1  (c) Volodymyr Baydalka         License: Apache-2.0
                        https://github.com/VolodymyrBaydalka/docxjs
==============================================================================
-->`;

let html = rd('shell.html');
const css = rd('css/app.css');
const vendor = ['vendor/jszip.min.js', 'vendor/docx-preview.min.js']
  .map(p => `/* ---- ${p.replace('vendor/', '')} ---- */\n` + rd(p)).join('\n;\n');
const jsFiles = readdirSync(join(src, 'js')).filter(f => f.endsWith('.js') && f !== 'worker.js').sort();
const app = jsFiles.map(f => `\n/* ===== ${f} ===== */\n` + rd('js/' + f)).join('\n');
const worker = rd('js/04-render.js') + '\n' + rd('js/worker.js');

// use function replacers so "$&" etc. in library code is not interpreted
const put = (marker, text) => {
  if (!html.includes(marker)) throw new Error('marker missing: ' + marker);
  html = html.replace(marker, () => text);
};
put('<!--DOCS-->', DOCS);
put('/*CSS*/', css.replace(/<\/style/gi, '<\\/style'));
put('/*VENDOR*/', scriptSafe(vendor));
put('/*WORKER*/', scriptSafe(worker));
put('/*APP*/', scriptSafe(`'use strict';\n` + app));

writeFileSync(join(root, 'index.html'), html);
console.log(`index.html written: ${(html.length / 1024).toFixed(0)} KB, app files: ${jsFiles.join(', ')}`);
