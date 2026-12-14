/* ==========================================================================
   SECTION 05 — IMAGES: worker pool, library ingest (folder / files / drag-drop),
   working-copy bitmap cache, library panel UI
   ========================================================================== */
const UIPrefs = Object.assign({ libView: 'list', thumbSize: 96, sort: 'name', panelW: 340, refW: 420, panelOpen: true, refOpen: true },
  (() => { try { return JSON.parse(localStorage.getItem('cls-ui') || '{}'); } catch (e) { return {}; } })());
UIPrefs.save = () => { try { localStorage.setItem('cls-ui', JSON.stringify(UIPrefs)); } catch (e) { /* ignore */ } };

/* ---------- worker pool (falls back to main thread) ---------- */
const Work = {
  workers: [], idle: [], queue: [], pending: new Map(), seq: 0, ok: false,
  async init() {
    try {
      const src = $('#worker-src').textContent;
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      const n = clamp(Math.floor((navigator.hardwareConcurrency || 4) / 2), 1, 4);
      for (let i = 0; i < n; i++) {
        const w = new Worker(url);
        w.onmessage = e => this.onMsg(w, e.data);
        w.onerror = e => { console.warn('worker error', e.message); };
        this.workers.push(w);
      }
      const ping = await Promise.race([
        Promise.all(this.workers.map(w => this.post(w, { type: 'ping' }))),
        sleep(4000).then(() => null),
      ]);
      this.ok = !!ping;
      this.idle = this.ok ? [...this.workers] : [];
    } catch (e) { console.warn('Worker unavailable, using main thread', e); this.ok = false; }
    if (!this.ok) for (const w of this.workers) w.terminate();
    return this.ok;
  },
  post(w, msg) {
    return new Promise((res, rej) => {
      const id = ++this.seq;
      this.pending.set(id, { res, rej, w });
      w.postMessage(Object.assign({ id }, msg));
    });
  },
  onMsg(w, m) {
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    m.ok ? p.res(m.result) : p.rej(new Error(m.error));
    if (this.ok && !this.idle.includes(w)) { this.idle.push(w); this.pump(); }
  },
  pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.shift();
      const job = this.queue.shift();
      this.post(w, job.msg).then(job.res, job.rej);
    }
  },
  /** run a job: type 'ingest' | 'export' | 'renderPrint' */
  run(msg) {
    if (!this.ok) return this.local(msg);
    return new Promise((res, rej) => { this.queue.push({ msg, res, rej }); this.pump(); });
  },
  async local(m) {
    await sleep(0);
    if (m.type === 'ingest') return Render.ingest(m.blob);
    if (m.type === 'export') return Render.exportItem(m.blob, m.item, m.dpi, m.alpha);
    if (m.type === 'renderPrint') {
      const bmp = await createImageBitmap(m.blob, { imageOrientation: 'from-image' });
      const r = Render.renderItem(bmp, m.item, m.s, {});
      const blob = await r.canvas.convertToBlob({ type: 'image/png' });
      return { blob, ox: r.ox, oy: r.oy, w: r.w, h: r.h };
    }
    throw new Error('unknown job');
  },
};

/* ---------- working-copy bitmap LRU (decoded ~1600px images for screen rendering) ---------- */
const Bitmaps = {
  map: new Map(), MAX: 40, loading: new Map(),
  get(photoId) {
    if (this.map.has(photoId)) {
      const b = this.map.get(photoId); this.map.delete(photoId); this.map.set(photoId, b);
      return Promise.resolve(b);
    }
    if (this.loading.has(photoId)) return this.loading.get(photoId);
    const p = (async () => {
      let blob = await DB.get('blobs', 'work:' + photoId);
      if (!blob) blob = await DB.get('blobs', 'orig:' + photoId);
      if (!blob) return null;
      const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      this.map.set(photoId, bmp);
      while (this.map.size > this.MAX) {
        const k = this.map.keys().next().value;
        const old = this.map.get(k); this.map.delete(k); old && old.close && old.close();
      }
      return bmp;
    })().finally(() => this.loading.delete(photoId));
    this.loading.set(photoId, p);
    return p;
  },
  drop(photoId) { const b = this.map.get(photoId); if (b) { b.close && b.close(); this.map.delete(photoId); } },
};

/* ---------- thumbnail object URLs ---------- */
const Thumbs = {
  urls: new Map(),
  async url(photoId) {
    if (this.urls.has(photoId)) return this.urls.get(photoId);
    const b = await DB.get('blobs', 'thumb:' + photoId);
    if (!b) return '';
    const u = URL.createObjectURL(b);
    this.urls.set(photoId, u);
    return u;
  },
};

/* ---------- library ingest ---------- */
const IMG_EXT = /\.(jpe?g|png|webp|gif)$/i;
const HEIC_EXT = /\.(heic|heif)$/i;

const Library = {
  busy: 0,
  photoIdFor(file) { return 'p' + hashStr(file.name + '|' + file.size + '|' + file.lastModified); },

  /** Add File objects to the library. Returns number added. */
  async addFiles(files, opts = {}) {
    const proj = App.proj;
    const heic = files.filter(f => HEIC_EXT.test(f.name));
    if (heic.length) toast(`${heic.length} HEIC/HEIF photo${heic.length > 1 ? 's are' : ' is'} not supported — please convert to JPEG first (e.g. export from Photos).`, 'warn', 7000);
    const imgs = files.filter(f => IMG_EXT.test(f.name) || /^image\/(jpeg|png|webp|gif)$/.test(f.type));
    const existing = new Set(proj.photos.map(p => p.id));
    const todo = [];
    let dup = 0;
    for (const f of imgs) {
      const id = this.photoIdFor(f);
      if (existing.has(id)) { dup++; continue; }
      existing.add(id);
      todo.push({ f, id });
    }
    if (!todo.length) {
      if (dup && !opts.quiet) toast(`All ${dup} photo${dup > 1 ? 's are' : ' is'} already in the library.`);
      return [];
    }
    this.busy++;
    const msg = $('#libMsg');
    let done = 0, failed = 0;
    const added = [];
    const setMsg = () => { msg.textContent = `Importing photos… ${done}/${todo.length}`; msg.hidden = false; };
    setMsg();
    const one = async ({ f, id }) => {
      try {
        const blob = f.type ? f : new Blob([f], { type: guessType(f.name) });
        await DB.put('blobs', 'orig:' + id, blob);
        const r = await Work.run({ type: 'ingest', blob });
        await DB.put('blobs', 'thumb:' + id, r.thumb);
        if (r.work !== blob) await DB.put('blobs', 'work:' + id, r.work);
        const photo = { id, name: f.name, w: r.w, h: r.h, date: r.date || f.lastModified || 0, size: f.size, type: blob.type, lastModified: f.lastModified || 0, alpha: !!r.alpha, hasWork: r.work !== blob };
        App.proj.photos.push(photo);
        App.photoById.set(id, photo);
        added.push(photo);
      } catch (e) {
        failed++; console.warn('ingest failed', f.name, e);
      }
      done++; setMsg();
      if (done % 8 === 0) LibraryUI.render();
    };
    // limited parallelism
    const par = Work.ok ? Math.max(2, Work.workers.length) : 2;
    let idx = 0;
    await Promise.all(Array.from({ length: par }, async () => { while (idx < todo.length) await one(todo[idx++]); }));
    this.busy--;
    msg.hidden = true;
    LibraryUI.render();
    Autosave.schedule();
    if (!opts.quiet) toast(`Added ${added.length} photo${added.length === 1 ? '' : 's'} to the library${dup ? ` (${dup} duplicate${dup > 1 ? 's' : ''} skipped)` : ''}${failed ? `, ${failed} failed` : ''}.`, failed ? 'warn' : 'ok');
    return added;
  },

  /** folders added to this project, listed under the Upload button: [{ id, name }].
      Their directory handles live in DB 'handles' under 'dir:<projId>' as { [id]: handle }. */
  folders() {
    const p = App.proj;
    if (!p.folders) { p.folders = p.folderName ? [{ id: 'f0', name: p.folderName }] : []; delete p.folderName; }
    return p.folders;
  },
  async dirMap() {
    const v = await DB.get('handles', 'dir:' + App.proj.id).catch(() => null);
    if (!v) return {};
    return v.kind === 'directory' ? { f0: v } : v; // older projects kept a single handle
  },
  /** "Upload" menu */
  addMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    Menu.open(r.left, r.bottom + 4, [
      { label: '🖼 Image files…', tip: 'Pick one or more photos', action: () => $('#fileInput').click() },
      { label: '📁 Folder…', tip: 'Add every photo in a folder (and its sub-folders); the folder is listed so you can rescan it later', action: () => this.chooseFolder() },
    ]);
  },
  async chooseFolder() {
    if (!window.showDirectoryPicker) { $('#dirInput').click(); return; }
    let dir;
    try { dir = await showDirectoryPicker({ id: 'cls-photos', mode: 'read' }); } catch (e) { return; }
    const map = await this.dirMap();
    let fid = null;
    for (const [k, h] of Object.entries(map)) if (await h.isSameEntry(dir).catch(() => false)) { fid = k; break; }
    if (!fid) { fid = uid('dir'); map[fid] = dir; await DB.put('handles', 'dir:' + App.proj.id, map); }
    this.listFolder(fid, dir.name);
    LibraryUI.needPerm.delete(fid);
    LibraryUI.updateFolder();
    const files = await this.readDir(dir);
    await this.addFiles(files);
  },
  listFolder(id, name) {
    const fs = this.folders();
    if (!fs.some(f => f.id === id)) { fs.push({ id, name }); Autosave.schedule(); }
  },
  /** browsers without showDirectoryPicker: <input webkitdirectory> (no rescan later) */
  async addFolderFiles(files) {
    if (!files.length) return;
    const name = (files[0].webkitRelativePath || '').split('/')[0] || 'Folder';
    if (!this.folders().some(f => f.name === name)) this.listFolder(uid('dir'), name);
    LibraryUI.updateFolder();
    await this.addFiles(files);
  },
  async forgetFolder(fid) {
    const map = await this.dirMap();
    if (map[fid]) { delete map[fid]; await DB.put('handles', 'dir:' + App.proj.id, map); }
    App.proj.folders = this.folders().filter(f => f.id !== fid);
    LibraryUI.needPerm.delete(fid);
    LibraryUI.updateFolder();
    Autosave.schedule();
  },
  async readDir(dir, depth = 0) {
    const out = [];
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'file' && (IMG_EXT.test(name) || HEIC_EXT.test(name))) out.push(await h.getFile());
      else if (h.kind === 'directory' && depth < 3 && !name.startsWith('.')) out.push(...await this.readDir(h, depth + 1));
    }
    return out;
  },
  async rescan(fid) {
    const dir = (await this.dirMap())[fid];
    if (!dir) { toast('This browser can\'t rescan that folder — add it again with "Upload › Folder…" to pick up new photos.'); return; }
    if (!(await this.ensurePermission(dir))) return;
    LibraryUI.needPerm.delete(fid);
    LibraryUI.updateFolder();
    const files = await this.readDir(dir);
    const added = await this.addFiles(files, { quiet: true });
    toast(added.length ? `Rescan of "${dir.name}": ${added.length} new photo${added.length > 1 ? 's' : ''} added.` : `Rescan of "${dir.name}": no new photos.`, 'ok');
  },
  async ensurePermission(h) {
    try {
      if ((await h.queryPermission({ mode: 'read' })) === 'granted') return true;
      return (await h.requestPermission({ mode: 'read' })) === 'granted';
    } catch (e) { return false; }
  },
  async checkReconnect() {
    const need = LibraryUI.needPerm;
    need.clear();
    const map = await this.dirMap();
    for (const [k, h] of Object.entries(map)) {
      try { if ((await h.queryPermission({ mode: 'read' })) !== 'granted') need.add(k); } catch (e) { /* */ }
    }
    LibraryUI.updateFolder();
  },
  /** files and folders dropped from the OS */
  async fromDataTransfer(dt) {
    const items = Array.from(dt.items || []).filter(i => i.kind === 'file');
    const entries = items.map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    const files = [];
    const walk = async (ent, depth) => {
      if (ent.isFile) { files.push(await new Promise((res, rej) => ent.file(res, rej))); return; }
      if (ent.isDirectory && depth < 4) {
        const rd = ent.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => rd.readEntries(res, rej));
          for (const e of batch) await walk(e, depth + 1);
        } while (batch.length);
      }
    };
    if (entries.length) { for (const e of entries) await walk(e, 0); }
    else files.push(...Array.from(dt.files || []));
    return files;
  },
  isAdded(photoId) { return App.proj.items.some(i => i.photoId === photoId); },
  itemFor(photoId) { return App.proj.items.find(i => i.photoId === photoId); },
};

function guessType(name) {
  const e = (name.split('.').pop() || '').toLowerCase();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[e] || 'application/octet-stream';
}

/* ---------- library panel UI ---------- */
const LibraryUI = {
  io: null,
  init() {
    $('#btnAddFiles').onclick = e => Library.addMenu(e.currentTarget);
    $('#fileInput').onchange = async e => { const f = Array.from(e.target.files); e.target.value = ''; await Library.addFiles(f); };
    $('#dirInput').onchange = async e => { const f = Array.from(e.target.files); e.target.value = ''; await Library.addFolderFiles(f); };
    $('#btnAddAll').onclick = e => { e.stopPropagation(); Editor.addAllToPage(); };
    $('#libSort').value = UIPrefs.sort;
    $('#libSort').onchange = e => { UIPrefs.sort = e.target.value; UIPrefs.save(); this.render(); };
    const setView = v => {
      UIPrefs.libView = v; UIPrefs.save();
      $('#libViewList').classList.toggle('on', v === 'list'); $('#libViewThumbs').classList.toggle('on', v === 'thumbs');
      $('#libThumbSize').hidden = v !== 'thumbs';
      this.render();
    };
    $('#libViewList').onclick = () => setView('list');
    $('#libViewThumbs').onclick = () => setView('thumbs');
    $('#libThumbSize').value = UIPrefs.thumbSize;
    $('#libThumbSize').oninput = e => { UIPrefs.thumbSize = +e.target.value; UIPrefs.save(); this.applyThumbSize(); };
    for (const s of ['#secNotAdded', '#secAdded']) $(s + ' .lib-head').onclick = () => $(s).classList.toggle('collapsed');
    setView(UIPrefs.libView);
    this.io = new IntersectionObserver(ents => {
      for (const en of ents) if (en.isIntersecting) {
        const img = en.target; this.io.unobserve(img);
        Thumbs.url(img.dataset.pid).then(u => { if (u) img.src = u; });
      }
    }, { root: $('#tab-images'), rootMargin: '300px' });
    // the library accepts drops of placed images (= remove from page)
    const lib = $('#tab-images');
    lib.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('application/x-cls-item')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } });
    lib.addEventListener('drop', e => {
      const id = e.dataTransfer.getData('application/x-cls-item');
      if (id) { e.preventDefault(); Editor.removeItems([id]); }
    });
    Bus.on('changed', () => this.renderSoon());
    Bus.on('selection', () => this.markSelection());
  },
  applyThumbSize() { for (const l of $$('.lib-list')) l.style.setProperty('--ts', UIPrefs.thumbSize + 'px'); },
  renderSoon: null,
  needPerm: new Set(), // folder ids whose access must be re-granted (after a reload)
  updateFolder() {
    const box = $('#libFolders');
    const fs = App.proj ? Library.folders() : [];
    const sig = JSON.stringify([fs, [...this.needPerm]]);
    if (sig === box._sig) return;
    box._sig = sig;
    box.hidden = !fs.length;
    box.replaceChildren(...fs.map(f => {
      const lost = this.needPerm.has(f.id);
      return el('div', { class: 'lib-folder' + (lost ? ' lost' : '') },
        el('span', { class: 'nm', text: '📁 ' + f.name, 'data-tip': lost ? `Access to "${f.name}" needs to be re-granted` : `Photos from "${f.name}" were added to the library` }),
        el('button', { class: 'btn sm', text: lost ? '🔌 Reconnect' : '⟳', 'data-tip': lost ? 'Re-grant access to this folder and rescan it' : 'Rescan this folder for new photos', onclick: () => Library.rescan(f.id) }),
        el('button', { class: 'btn sm', text: '✕', 'data-tip': 'Remove this folder from the list (its photos stay in the library)', onclick: () => Library.forgetFolder(f.id) }));
    }));
  },
  sorted(list) {
    const l = list.slice();
    if (UIPrefs.sort === 'date') l.sort((a, b) => (a.date || 0) - (b.date || 0) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    else l.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return l;
  },
  render() {
    const proj = App.proj;
    if (!proj) return;
    const addedIds = new Set(proj.items.map(i => i.photoId));
    const notAdded = this.sorted(proj.photos.filter(p => !addedIds.has(p.id)));
    const added = this.sorted(proj.photos.filter(p => addedIds.has(p.id)));
    $('#cntNotAdded').textContent = notAdded.length;
    $('#cntAdded').textContent = added.length;
    $('#tabImgCnt').textContent = proj.photos.length ? `${added.length}/${proj.photos.length}` : '';
    $('#btnAddAll').disabled = !notAdded.length;
    this.fill($('#listNotAdded'), notAdded, false);
    this.fill($('#listAdded'), added, true);
    this.applyThumbSize();
    this.updateFolder();
    const empty = !proj.photos.length;
    let em = $('#tab-images .empty-lib');
    if (empty && !em) {
      em = el('div', { class: 'empty-lib' },
        el('div', { style: { fontSize: '34px' }, text: '🎄' }),
        el('p', { html: '<b>No photos yet.</b><br>Click <b>Upload</b> to pick photos or a folder, or drop photos / folders anywhere on the window.' }));
      $('#secNotAdded').before(em);
    } else if (!empty && em) em.remove();
    this.markSelection();
  },
  fill(list, photos, isAdded) {
    list.className = 'lib-list ' + UIPrefs.libView;
    // reuse nodes by id for speed
    const old = new Map($$(':scope > .photo', list).map(n => [n.dataset.pid, n]));
    const frag = document.createDocumentFragment();
    for (const p of photos) {
      let n = old.get(p.id);
      if (!n || n._added !== isAdded) n = this.node(p, isAdded);
      else old.delete(p.id);
      this.updateNode(n, p, isAdded);
      frag.append(n);
    }
    for (const n of old.values()) n.remove();
    list.replaceChildren(frag);
  },
  node(p, isAdded) {
    const img = el('img', { class: 'th', alt: '', draggable: false, 'data-pid': p.id });
    this.io.observe(img);
    const n = el('div', { class: 'photo', draggable: true, 'data-pid': p.id },
      img,
      el('div', { class: 'meta' }, el('div', { class: 'nm' }), el('div', { class: 'dm' })),
      el('span', { class: 'dpi', hidden: true }),
      isAdded ? el('button', { class: 'rm btn icon sm', text: '✕', 'data-tip': 'Remove from page (returns to "Not added yet")' }) : null);
    n._added = isAdded;
    n.addEventListener('dragstart', e => {
      e.dataTransfer.setData('application/x-cls-photo', p.id);
      e.dataTransfer.setData('text/plain', p.name);
      e.dataTransfer.effectAllowed = 'copyMove';
      const t = n.querySelector('img');
      if (t && t.complete && t.naturalWidth) e.dataTransfer.setDragImage(t, 20, 20);
      Canvas.dragPhotoId = p.id;
    });
    n.addEventListener('dragend', () => { Canvas.dragPhotoId = null; Canvas.clearDropHint(); });
    n.addEventListener('dblclick', () => { if (!Library.isAdded(p.id)) Editor.addPhotoAt(p.id); else Editor.selectPhoto(p.id); });
    n.addEventListener('click', e => {
      if (e.target.closest('.rm')) { const it = Library.itemFor(p.id); if (it) Editor.removeItems([it.id]); return; }
      if (Library.isAdded(p.id)) Editor.selectPhoto(p.id);
    });
    return n;
  },
  updateNode(n, p, isAdded) {
    n.querySelector('.nm').textContent = p.name;
    n.dataset.tip = `${p.name}\n${p.w} × ${p.h} px${p.date ? ' · ' + fmtDate(p.date) : ''}${isAdded ? '\nClick to select on page · drag back here to remove' : '\nDrag onto the page or double-click to add'}`;
    n.querySelector('.dm').textContent = `${p.w}×${p.h}${p.date ? ' · ' + fmtDate(p.date) : ''}`;
    const dpi = n.querySelector('.dpi');
    if (isAdded) {
      const it = Library.itemFor(p.id);
      const d = it ? Model.effDpi(it, p) : 999;
      dpi.hidden = !(d < 150);
      dpi.textContent = Math.round(d) + ' dpi';
      dpi.dataset.tip = `Low resolution: about ${Math.round(d)} DPI at its placed size (150+ recommended for print)`;
    } else dpi.hidden = true;
  },
  markSelection() {
    const selPhotos = new Set(App.selItems().map(i => i.photoId));
    for (const n of $$('#listAdded .photo')) n.classList.toggle('sel', selPhotos.has(n.dataset.pid));
  },
  reveal(photoId) {
    const n = $(`#listAdded .photo[data-pid="${CSS.escape(photoId)}"]`);
    if (n) n.scrollIntoView({ block: 'nearest' });
  },
};
LibraryUI.renderSoon = debounce(() => LibraryUI.render(), 120);
