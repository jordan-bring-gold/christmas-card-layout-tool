/* ==========================================================================
   PRINT / PDF — rebuild the page in #printRoot at print resolution
   Photos are rendered by the same export pipeline as Word (effects baked in),
   captions use the same styling code as the canvas, and an @page rule sets
   the paper size to the project page with zero margins.
   ========================================================================== */
const Print = {
  PX: 96 / 72,           // CSS px per pt
  urls: [],
  init() {
    const b = $('#btnPrint');
    if (b) b.addEventListener('click', () => Print.run());
    window.addEventListener('afterprint', () => Print.cleanup());
  },

  /** Build the print page. Returns the .ppage element (used by tests). */
  async build(prog) {
    const P = App.proj, PX = this.PX;
    this.cleanup();
    const root = $('#printRoot');
    const page = el('div', { class: 'ppage', style: {
      width: P.page.w * PX + 'px', height: P.page.h * PX + 'px', background: P.page.bg || '#ffffff' } });
    const dpi = Math.min(300, P.settings.exportDpi || 300);
    const items = P.items.slice(), imgs = new Array(items.length);
    let done = 0;
    await Promise.all(items.map(async (it, idx) => {
      const ph = App.photo(it.photoId);
      const blob = (await DB.get('blobs', 'orig:' + it.photoId)) || (await DB.get('blobs', 'work:' + it.photoId));
      if (!blob || (prog && prog.cancelled)) return;
      const r = await Work.run({ type: 'export', blob, item: deepClone(it), dpi, alpha: !!(ph && ph.alpha) });
      const url = URL.createObjectURL(r.blob);
      this.urls.push(url);
      imgs[idx] = el('img', { src: url, alt: '', style: {
        left: (it.x + r.ox) * PX + 'px', top: (it.y + r.oy) * PX + 'px', width: r.w * PX + 'px', height: r.h * PX + 'px' } });
      if (prog) prog.set(++done / Math.max(1, items.length) * 0.9, `Preparing photo ${done} of ${items.length}…`);
    }));
    for (const im of imgs) if (im) page.append(im);
    // captions on their own layer above every photo, as on screen
    for (const it of items) if (Model.captionOn(it)) page.append(Captions.apply(el('div', { class: 'caption' }), it, PX));
    root.replaceChildren(page);
    await Promise.all([...page.querySelectorAll('img')].map(im => im.decode().catch(() => {})));
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const st = el('style', { id: 'printPageRule' });
    st.textContent = `@page { size: ${P.page.w}pt ${P.page.h}pt; margin: 0; }`;
    document.head.append(st);
    return page;
  },

  async run() {
    if (!App.proj.items.length) { toast('The page is empty: add some photos first.', 'warn'); return; }
    const prog = Progress.open('Preparing to print…');
    try {
      await this.build(prog);
      if (prog.cancelled) { this.cleanup(); return; }
      prog.close();
    } catch (e) {
      prog.close(); this.cleanup();
      console.error(e); toast('Could not prepare the page for printing: ' + e.message, 'err');
      return;
    }
    await sleep(50);
    window.print();   // blocks until the dialog closes in Chromium; afterprint also cleans up
    this.cleanup();
  },

  cleanup() {
    const root = $('#printRoot');
    if (root) root.replaceChildren();
    const st = $('#printPageRule');
    if (st) st.remove();
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls = [];
  },
};
window.Print = Print;
