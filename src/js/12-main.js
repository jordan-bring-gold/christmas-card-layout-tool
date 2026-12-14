/* ==========================================================================
   SECTION 12 — MAIN: startup, global keyboard shortcuts, OS file drop, help sheet
   ========================================================================== */
const SHORTCUTS = [
  ['General', [
    ['Ctrl+Z', 'Undo'], ['Ctrl+Y  /  Ctrl+Shift+Z', 'Redo'], ['Ctrl+S', 'Save now (autosave runs anyway)'],
    ['Ctrl+P', 'Print / Save as PDF'], ['Ctrl+E', 'Export to Word (.docx)'], ['?', 'This shortcut sheet'],
    ['Ctrl+\\', 'Show / hide the right panel'], ['Ctrl+Shift+D', 'Show / hide the document pane'],
  ]],
  ['View', [
    ['Ctrl + scroll', 'Zoom at the mouse pointer'], ['Ctrl+=  /  Ctrl+−', 'Zoom in / out'], ['Ctrl+0', 'Fit the page in the window'],
    ["Ctrl+'", 'Show / hide the grid'],
  ]],
  ['Selection', [
    ['Click', 'Select an image'], ['Shift+click', 'Add / remove from the selection'], ['Drag on the desk', 'Marquee select'],
    ['Ctrl+A', 'Select all images'], ['Esc', 'Clear the selection / leave crop mode / close dialogs'],
  ]],
  ['Move & size', [
    ['Arrow keys', 'Nudge by the nudge step (default 1/16 in)'], ['Shift+arrows', 'Nudge 10×'],
    ['Drag a corner', 'Resize, keeping the shape'], ['Shift+drag a corner', 'Resize freely'],
    ['Alt while dragging', 'Turn snapping off temporarily'], ['Drag the round top handle', 'Rotate (Shift = 15° steps)'],
  ]],
  ['Arrange', [
    ['Ctrl+]  /  Ctrl+[', 'Bring forward / send backward'], ['Ctrl+Shift+]  /  Ctrl+Shift+[', 'Bring to front / send to back'],
    ['Delete / Backspace', 'Remove from the page (photo goes back to the library)'], ['Ctrl+D', 'Swap two selected images'],
    ['Alt + drop a photo on an image', 'Replace that image’s photo'], ['Double-click an image', 'Crop mode'],
  ]],
  ['Crop mode', [
    ['Drag the photo', 'Pan inside the frame'], ['Scroll', 'Zoom the photo'], ['Drag the frame corners', 'Change the crop frame'],
    ['Enter / Esc', 'Finish cropping'],
  ]],
];

const Help = {
  open() {
    if (Modal.isOpen() && $('.modal.help')) return;
    const body = el('div', { class: 'help-grid' },
      ...SHORTCUTS.map(([title, rows]) => el('div', { class: 'help-col' },
        el('h4', {}, title),
        el('table', {}, ...rows.map(([k, d]) => el('tr', {}, el('td', {}, ...k.split(/(\s+\/\s+|\s\+\s)/).map(part =>
          /^\s*(\/|\+)\s*$/.test(part) ? document.createTextNode(part) : el('kbd', {}, part.trim()))), el('td', {}, d)))))));
    const tips = el('div', { class: 'help-tips' },
      el('p', { html: '<b>Getting started:</b> <i>Choose Folder</i> (or drop photos anywhere on the window) → <i>Add All to Page</i> or drag photos onto the page → <i>Auto Layout</i> tab to arrange → <b>Export</b> to Word.' }),
      el('p', { html: '<b>Adding to an existing Word file:</b> <i>Choose base docx</i> (▾ next to the project name) first. Export then writes a <u>new</u> file “… - with photos.docx” with your photo page appended — the original file is never changed.' }),
      el('p', { html: 'Everything saves automatically in this browser. Use <i>Projects ▸ Export backup</i> before clearing browser data.' }));
    Modal.open({ title: '⌨ Shortcuts & quick help', body: el('div', {}, tips, body), width: 860, cls: 'help', buttons: [{ label: 'Close', cls: 'primary', value: 1 }] });
  },
};

const Keys = {
  isTyping(e) {
    const t = e.target;
    if (!t || !t.tagName) return false;
    if (t.isContentEditable) return true;
    if (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true;
    if (t.tagName === 'INPUT') return !/^(checkbox|radio|button|range|color|file)$/.test(t.type);
    return false;
  },
  onKey(e) {
    const ctrl = e.ctrlKey || e.metaKey, k = e.key;
    if (Modal.isOpen()) {
      if (k === 'Escape') { e.preventDefault(); Modal.closeTop(); }
      return;
    }
    if (k === 'Escape' && Menu.cur) { Menu.close(); return; }
    if (this.isTyping(e)) {
      if (ctrl && (k === 's' || k === 'S')) { e.preventDefault(); Autosave.flush(); }
      return;
    }
    if (App.mode === 'crop' && window.CropUI && CropUI.onKey(e)) return;
    if (window.AutoLayout && AutoLayout.previewing && AutoLayout.previewing() && k === 'Escape') { e.preventDefault(); AutoLayout.cancelPreview(); return; }
    const lk = k.length === 1 ? k.toLowerCase() : k;
    // --- Ctrl shortcuts
    if (ctrl) {
      if (lk === 'z' && !e.shiftKey) { e.preventDefault(); History.undo(); return; }
      if (lk === 'y' || (lk === 'z' && e.shiftKey)) { e.preventDefault(); History.redo(); return; }
      if (lk === 's') { e.preventDefault(); Autosave.flush(); toast('Saved.', 'ok', 1200); return; }
      if (lk === 'a') { e.preventDefault(); Editor.setSel(App.proj.items.map(i => i.id)); return; }
      if (lk === 'p') { e.preventDefault(); window.Print ? Print.run() : window.print(); return; }
      if (lk === 'e') { e.preventDefault(); window.Docx && Docx.exportDialog(); return; }
      if (lk === 'd' && e.shiftKey) { e.preventDefault(); Panels.toggleRef(); return; }
      if (lk === 'd') { e.preventDefault(); Editor.swap(); return; }
      if (k === '\\') { e.preventDefault(); Panels.togglePanel(); return; }
      if (k === '=' || k === '+') { e.preventDefault(); Canvas.stepZoom(1); return; }
      if (k === '-' || k === '_') { e.preventDefault(); Canvas.stepZoom(-1); return; }
      if (k === '0') { e.preventDefault(); App.zoomMode = 'fit'; Canvas.fit(); return; }
      if (k === "'") { e.preventDefault(); Editor.setSetting('grid', !App.proj.settings.grid); return; }
      if (e.code === 'BracketRight' || k === ']' || k === '}') { e.preventDefault(); Editor.zorder(e.shiftKey ? 'front' : 'forward'); return; }
      if (e.code === 'BracketLeft' || k === '[' || k === '{') { e.preventDefault(); Editor.zorder(e.shiftKey ? 'back' : 'backward'); return; }
      return;
    }
    if (e.altKey) return;
    // --- plain keys
    if (k === '?') { e.preventDefault(); Help.open(); return; }
    if (k === 'Escape') { if (App.sel.length) Editor.setSel([]); return; }
    if (k === 'Delete' || k === 'Backspace') { if (App.sel.length) { e.preventDefault(); Editor.removeItems(App.sel.slice()); } return; }
    if (k === 'Enter' && App.sel.length === 1 && window.CropUI) { e.preventDefault(); CropUI.enter(App.sel[0]); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[k] && App.sel.length) {
      e.preventDefault();
      const step = Panels.currentNudge() * (e.shiftKey ? 10 : 1);
      Editor.nudge(arrows[k][0] * step, arrows[k][1] * step);
    }
  },
};

/* ---------- drop photos from the OS anywhere on the window ---------- */
const OSDrop = {
  depth: 0,
  hasFiles(e) { return e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'); },
  init() {
    const ov = $('#dropOverlay');
    window.addEventListener('dragenter', e => { if (!this.hasFiles(e)) return; this.depth++; ov.hidden = false; });
    window.addEventListener('dragleave', e => { if (!this.hasFiles(e)) return; this.depth = Math.max(0, this.depth - 1); if (!this.depth) ov.hidden = true; });
    window.addEventListener('dragover', e => { if (this.hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    window.addEventListener('drop', async e => {
      if (!this.hasFiles(e)) return;
      e.preventDefault();
      this.depth = 0; ov.hidden = true;
      const pageRect = $('#page').getBoundingClientRect();
      const onPage = e.clientX >= pageRect.left && e.clientX <= pageRect.right && e.clientY >= pageRect.top && e.clientY <= pageRect.bottom;
      const pt = Canvas.toPt(e.clientX, e.clientY);
      const dt = e.dataTransfer;
      const all = await Library.fromDataTransfer(dt);
      const docx = all.filter(f => /\.docx$/i.test(f.name));
      const imgs = all.filter(f => !/\.docx$/i.test(f.name));
      if (docx.length && window.Docx) { Docx.openFile(docx[0]); if (!imgs.length) return; }
      if (!imgs.length) { toast('No photos found in what was dropped.', 'warn'); return; }
      const added = await Library.addFiles(imgs);
      if (onPage && added.length) {
        History.seal();
        const ids = [];
        added.forEach((p, i) => {
          const off = i * 18;
          const it = Editor.addPhotoAt(p.id, pt.x + off, pt.y + off, { noCommit: true });
          if (it) ids.push(it.id);
        });
        if (ids.length) { History.commit('drop'); History.seal(); Editor.setSel(ids); }
      }
    });
  },
};

/* ---------- browser check ---------- */
function isSupportedBrowser() {
  const brands = (navigator.userAgentData && navigator.userAgentData.brands || []).map(b => b.brand);
  const chromium = brands.some(b => /Chromium|Google Chrome|Microsoft Edge/.test(b)) || (!!window.chrome && /Chrome\//.test(navigator.userAgent));
  return chromium && typeof createImageBitmap === 'function' && 'indexedDB' in window && typeof OffscreenCanvas === 'function';
}

async function main() {
  if (!isSupportedBrowser()) { $('#unsupported').hidden = false; document.body.classList.add('unsupported'); return; }
  // top-level const bindings are not window properties — publish the modules other sections probe with window.X
  const pub = { App, History, Model, Render, Units, DB, Bus, Library, LibraryUI, Work, Canvas, Editor, Panels, CropUI, Projects, Autosave, Backup, Settings, Help, Keys };
  if (typeof AutoLayout !== 'undefined') pub.AutoLayout = AutoLayout;
  if (typeof Docx !== 'undefined') pub.Docx = Docx;
  if (typeof Print !== 'undefined') pub.Print = Print;
  if (typeof SelfTest !== 'undefined') pub.SelfTest = SelfTest;
  Object.assign(window, pub);
  window.CLS = pub;

  Tip.init();
  await Work.init();
  // an empty placeholder project so UI modules can initialise before the saved one loads
  App.proj = defaultProject('Untitled');
  App.rebuildPhotoIndex();
  Canvas.init();
  LibraryUI.init();
  Panels.init();
  CropUI.init();
  Projects.init();
  if (window.AutoLayout) AutoLayout.init();
  if (window.Docx) Docx.init();
  if (window.Print) Print.init();
  OSDrop.init();

  $('#btnUndo').onclick = () => History.undo();
  $('#btnRedo').onclick = () => History.redo();
  $('#btnSettings').onclick = () => Settings.open();
  $('#btnHelp').onclick = () => Help.open();
  document.addEventListener('keydown', e => Keys.onKey(e));

  await Projects.restoreLast();
  DB.persist().catch(() => {});
  document.body.classList.add('ready');
  if (TEST_MODE && window.SelfTest) SelfTest.run();
}

window.addEventListener('DOMContentLoaded', () => { main().catch(err => { console.error(err); toast('Startup failed: ' + (err && err.message || err), 'err', 15000); }); });
