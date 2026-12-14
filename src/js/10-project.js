/* ==========================================================================
   SECTION 10 — PROJECTS: autosave, restore, project menu, backup .zip
   Storage (IndexedDB 'card-layout-studio'):
     projects/<id>      project JSON
     blobs/orig:<pid>   original photo   blobs/work:<pid> ~1600px working copy   blobs/thumb:<pid>
     blobs/docx:<projId> base .docx      handles/dir:<projId> folder handle      meta/last
   ========================================================================== */
const Autosave = {
  t: null, dirty: false, saving: false, again: false, enabled: true,
  ind(text, cls) {
    const s = $('#saveIndicator');
    if (!s) return;
    s.textContent = text; s.className = cls || '';
  },
  schedule() {
    if (!App.proj || !this.enabled) return;
    this.dirty = true;
    this.ind('Saving…', 'saving');
    clearTimeout(this.t);
    this.t = setTimeout(() => this.flush(), 1000);
  },
  async flush() {
    clearTimeout(this.t);
    if (!App.proj || !this.enabled) return;
    if (this.saving) { this.again = true; return; }
    this.saving = true; this.dirty = false;
    const p = App.proj;
    p.modified = Date.now();
    try {
      await DB.put('projects', p.id, p);
      await DB.put('meta', 'last', p.id);
      try { localStorage.removeItem('cls-pending'); } catch (e) { /* */ }
      if (!this.dirty) this.ind('Saved ✓', 'ok');
    } catch (e) {
      console.error(e);
      this.ind('Save failed', 'err');
      toast('Autosave failed: ' + (e && e.message || e) + '. Export a backup from the Projects menu.', 'err', 8000);
    }
    this.saving = false;
    if (this.again || this.dirty) { this.again = false; this.schedule(); }
  },
  /** synchronous last-chance copy for page unload (IndexedDB may not finish) */
  emergency() {
    if (!App.proj || !this.dirty) return;
    try { localStorage.setItem('cls-pending', JSON.stringify(App.proj)); } catch (e) { /* too big — IDB attempt below */ }
    this.flush();
  },
};

const Projects = {
  /** load a project object into the app */
  async load(p) {
    if (App.mode === 'crop' && window.CropUI) CropUI.exit(true);
    migrateProject(p);
    App.proj = p;
    App.sel = [];
    App.rebuildPhotoIndex();
    History.reset();
    $('#projName').value = p.name;
    document.title = p.name + ' — Card Layout Studio';
    LibraryUI.render();
    Library.checkReconnect();
    Bus.emit('project:loaded', p);
    Bus.emit('changed', { full: true, history: true });
    Bus.emit('selection');
    App.zoomMode = 'fit';
    requestAnimationFrame(() => Canvas.fit());
    await DB.put('meta', 'last', p.id).catch(() => {});
  },
  async restoreLast() {
    let p = null;
    const lastId = await DB.get('meta', 'last').catch(() => null);
    if (lastId) p = await DB.get('projects', lastId).catch(() => null);
    // a pending copy written synchronously during the last unload wins if newer
    try {
      const pend = JSON.parse(localStorage.getItem('cls-pending') || 'null');
      if (pend && pend.id && (!p || (pend.id === p.id && pend.modified > p.modified))) p = pend;
    } catch (e) { /* */ }
    if (!p) {
      const all = await DB.all('projects').catch(() => []);
      all.sort((a, b) => b.modified - a.modified);
      p = all[0] || null;
    }
    if (!p) { p = defaultProject(); await DB.put('projects', p.id, p); }
    await this.load(p);
  },
  async list() {
    const all = await DB.all('projects');
    return all.sort((a, b) => b.modified - a.modified);
  },
  async switchTo(id) {
    if (App.proj && id === App.proj.id) return;
    await Autosave.flush();
    const p = await DB.get('projects', id);
    if (p) { await this.load(p); toast(`Opened "${p.name}".`, 'ok'); }
  },
  async create() {
    const name = await Modal.prompt('New project', 'Project name', 'Christmas Card ' + new Date().getFullYear());
    if (name == null) return;
    await Autosave.flush();
    const p = defaultProject(name.trim() || 'Untitled');
    // inherit the page + settings of the current project: usually what people want
    if (App.proj) { p.page = deepClone(App.proj.page); p.settings = deepClone(App.proj.settings); }
    await DB.put('projects', p.id, p);
    await this.load(p);
    toast(`Created "${p.name}".`, 'ok');
  },
  async rename(name) {
    if (name == null) name = await Modal.prompt('Rename project', 'Project name', App.proj.name);
    if (name == null) return;
    name = name.trim() || 'Untitled';
    if (name === App.proj.name) return;
    App.proj.name = name;
    $('#projName').value = name;
    document.title = name + ' — Card Layout Studio';
    History.seal(); History.commit('rename'); History.seal();
  },
  async duplicate() {
    await Autosave.flush();
    const p = deepClone(App.proj);
    p.id = uid('prj'); p.name = App.proj.name + ' (copy)'; p.created = p.modified = Date.now();
    const docx = await DB.get('blobs', 'docx:' + App.proj.id);
    if (docx) await DB.put('blobs', 'docx:' + p.id, docx);
    const dir = await DB.get('handles', 'dir:' + App.proj.id).catch(() => null);
    if (dir) await DB.put('handles', 'dir:' + p.id, dir).catch(() => {});
    await DB.put('projects', p.id, p);
    await this.load(p);
    toast(`Duplicated as "${p.name}".`, 'ok');
  },
  async remove(id) {
    id = id || App.proj.id;
    const p = await DB.get('projects', id);
    if (!p) return;
    const ok = await Modal.confirm('Delete project', `Delete <b>${escHtml(p.name)}</b> and its photos stored in this browser?<br><br>This can't be undone (export a backup first if unsure). Your original photo files on disk are not touched.`, 'Delete', true);
    if (!ok) return;
    const others = (await DB.all('projects')).filter(x => x.id !== id);
    const used = new Set(others.flatMap(x => x.photos.map(ph => ph.id)));
    for (const ph of p.photos) if (!used.has(ph.id)) for (const k of ['orig:', 'work:', 'thumb:']) await DB.del('blobs', k + ph.id).catch(() => {});
    await DB.del('blobs', 'docx:' + id).catch(() => {});
    await DB.del('handles', 'dir:' + id).catch(() => {});
    await DB.del('projects', id);
    if (App.proj && id === App.proj.id) {
      Autosave.dirty = false; clearTimeout(Autosave.t);
      const next = others.sort((a, b) => b.modified - a.modified)[0];
      if (next) await this.load(next);
      else { const np = defaultProject(); await DB.put('projects', np.id, np); await this.load(np); }
    }
    toast(`Deleted "${p.name}".`, 'ok');
  },

  async menu(anchor) {
    const r = anchor.getBoundingClientRect();
    const list = await this.list().catch(() => []);
    const est = await DB.estimate();
    const entries = [
      { label: '＋ New project…', tip: 'Start a new empty project (page settings are copied from this one)', action: () => this.create() },
      { label: '✎ Rename…', tip: 'Rename this project', action: () => this.rename() },
      { label: '⧉ Duplicate', tip: 'Make a copy of this project to try a different layout', action: () => this.duplicate() },
      { label: '🗑 Delete…', tip: 'Delete this project from the browser', action: () => this.remove() },
      '-',
      { label: '⬇ Export backup (.zip)…', tip: 'Save the project and its photos as a .zip you can import later or on another computer', action: () => Backup.exportZip() },
      { label: '⬆ Import backup (.zip)…', tip: 'Restore a project from a backup .zip', action: () => $('#zipInput').click() },
      '-',
      { label: '📄 Choose base docx…', tip: 'Choose a Word document: preview it and append the photo page to it on export', action: () => $('#docxInput').click() },
      '-',
    ];
    if (list.length > 1) {
      entries.push({ label: 'Switch to:', disabled: true });
      for (const p of list.slice(0, 15)) entries.push({
        label: (p.id === App.proj.id ? '● ' : '　') + p.name, key: fmtDate(p.modified), cls: p.id === App.proj.id ? 'cur' : '',
        tip: `${p.items.length} placed · ${p.photos.length} photos`, action: () => this.switchTo(p.id),
      });
      entries.push('-');
    }
    entries.push({ label: est ? `Storage used: ${fmtBytes(est.usage || 0)}` : 'Storage', disabled: true, tip: 'Space used by this tool in the browser' });
    Menu.open(r.left, r.bottom + 4, entries);
  },
  init() {
    const nm = $('#projName');
    nm.addEventListener('change', () => this.rename(nm.value));
    nm.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') nm.value = App.proj.name; nm.blur(); } });
    $('#btnProjects').onclick = e => this.menu(e.currentTarget);
    $('#zipInput').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await Backup.importZip(f); };
    Bus.on('changed', o => { if (!o || !o.noSave) Autosave.schedule(); if (App.proj && $('#projName') !== document.activeElement) $('#projName').value = App.proj.name; });
    window.addEventListener('beforeunload', () => Autosave.emergency());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && Autosave.dirty) Autosave.flush(); });
  },
};

/** bring old/partial project objects up to the current shape */
function migrateProject(p) {
  const d = defaultProject(p.name);
  p.page = Object.assign(d.page, p.page || {});
  p.page.margins = Object.assign({ t: 36, r: 36, b: 36, l: 36 }, p.page.margins || {});
  p.settings = Object.assign(d.settings, p.settings || {});
  p.settings.captionStyle = Object.assign(defaultCaptionStyle(), p.settings.captionStyle || {});
  p.photos = p.photos || []; p.items = p.items || [];
  for (const it of p.items) {
    const di = defaultItem({ id: it.photoId }, 0, 0, 1, 1);
    for (const k of Object.keys(di)) if (it[k] === undefined) it[k] = di[k];
    it.adj = Object.assign(di.adj, it.adj || {});
    it.shadow = Object.assign(di.shadow, it.shadow || {});
  }
  if (!p.id) p.id = uid('prj');
  if (!p.created) p.created = Date.now();
  if (!p.modified) p.modified = Date.now();
  return p;
}

/* ---------- backup zip ---------- */
const Backup = {
  async exportZip() {
    await Autosave.flush();
    const p = App.proj;
    const zip = new JSZip();
    zip.file('README.txt', 'Card Layout Studio backup.\r\nImport it with Projects ▾ → Import backup (.zip).\r\nproject.json holds the layout; photos/ holds the original photos.\r\n');
    zip.file('project.json', JSON.stringify(p, null, 1));
    const prog = Progress.open('Exporting backup…');
    let i = 0;
    for (const ph of p.photos) {
      const b = await DB.get('blobs', 'orig:' + ph.id);
      if (b) zip.file('photos/' + ph.id, b, { binary: true });
      const t = await DB.get('blobs', 'thumb:' + ph.id);
      if (t) zip.file('thumbs/' + ph.id, t, { binary: true });
      prog.set(++i / (p.photos.length + 1) * 0.6, `Collecting photos ${i}/${p.photos.length}`);
      if (prog.cancelled) return;
    }
    const docx = await DB.get('blobs', 'docx:' + p.id);
    if (docx) zip.file('base.docx', docx, { binary: true });
    const out = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, m => prog.set(0.6 + m.percent / 250, 'Writing zip…'));
    prog.close();
    downloadBlob(out, safeFileName(p.name) + ' backup ' + todayStr() + '.zip');
    toast('Backup saved. Keep it somewhere safe: clearing browser data deletes projects stored in the browser.', 'ok', 7000);
  },
  async importZip(file) {
    let zip;
    try { zip = await JSZip.loadAsync(file); } catch (e) { toast('That file is not a valid .zip.', 'err'); return; }
    const pj = zip.file('project.json');
    if (!pj) { toast('This zip is not a Card Layout Studio backup (no project.json).', 'err'); return; }
    let p;
    try { p = JSON.parse(await pj.async('string')); } catch (e) { toast('project.json in the backup is damaged.', 'err'); return; }
    migrateProject(p);
    await Autosave.flush();
    if (await DB.get('projects', p.id)) {
      const v = await Modal.choice('Import backup', `A project with this backup's ID already exists here (<b>${escHtml(p.name)}</b>).`,
        [{ label: 'Cancel', value: null }, { label: 'Import as a copy', value: 'copy', cls: 'green' }, { label: 'Replace it', value: 'replace' }]);
      if (!v) return;
      if (v === 'copy') { p.id = uid('prj'); p.name += ' (imported)'; }
    }
    const prog = Progress.open('Importing backup…');
    let i = 0;
    for (const ph of p.photos) {
      const f = zip.file('photos/' + ph.id);
      if (f && !(await DB.has('blobs', 'orig:' + ph.id))) {
        const blob = new Blob([await f.async('arraybuffer')], { type: ph.type || 'image/jpeg' });
        await DB.put('blobs', 'orig:' + ph.id, blob);
        try {
          const r = await Work.run({ type: 'ingest', blob });
          await DB.put('blobs', 'thumb:' + ph.id, r.thumb);
          if (r.work !== blob) await DB.put('blobs', 'work:' + ph.id, r.work);
        } catch (e) { console.warn(e); }
      }
      prog.set(++i / Math.max(1, p.photos.length), `Restoring photos ${i}/${p.photos.length}`);
    }
    const d = zip.file('base.docx');
    if (d) await DB.put('blobs', 'docx:' + p.id, new Blob([await d.async('arraybuffer')], { type: DOCX_MIME }));
    else p.base = null;
    p.modified = Date.now();
    await DB.put('projects', p.id, p);
    prog.close();
    await Projects.load(p);
    toast(`Imported "${p.name}" (${p.photos.length} photos).`, 'ok');
  },
};

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function downloadBlob(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/* ---------- progress dialog ---------- */
const Progress = {
  open(title) {
    const bar = el('div', { class: 'pbar' }, el('div'));
    const lbl = el('div', { class: 'small muted', text: 'Starting…' });
    const h = { cancelled: false };
    const d = Modal.open({ title, body: el('div', { class: 'col' }, bar, lbl), width: 420, cls: 'progress',
      buttons: [{ label: 'Cancel', value: 'cancel' }], onClose: v => { if (v === 'cancel' || v === null) h.cancelled = true; } });
    h.set = (f, text) => { bar.firstChild.style.width = clamp(f * 100, 0, 100).toFixed(1) + '%'; if (text) lbl.textContent = text; };
    h.close = () => { h.cancelled = h.cancelled || false; const c = d.close; h.closed = true; d.close = () => {}; c('done'); };
    return h;
  },
};
