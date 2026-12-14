/* ==========================================================================
   SECTION 03 — APP STATE + UNDO/REDO
   Every change to page, settings or items goes through History.commit(mergeKey).
   Continuous gestures (drags, sliders) pass the same mergeKey and merge into one step.
   ========================================================================== */
const App = {
  proj: null,
  sel: [],            // selected item ids (ordered, first = primary)
  zoom: 1, zoomMode: 'fit',
  mode: 'normal',     // 'normal' | 'crop'
  cropItemId: null,
  photoById: new Map(),
  itemById(id) { return this.proj.items.find(i => i.id === id); },
  photo(id) { return this.photoById.get(id); },
  selItems() { return this.sel.map(id => this.itemById(id)).filter(Boolean); },
  primary() { return this.sel.length ? this.itemById(this.sel[0]) : null; },
  rebuildPhotoIndex() { this.photoById = new Map(this.proj.photos.map(p => [p.id, p])); },
  units() { return this.proj.settings.units; },
};

const History = {
  undoStack: [], redoStack: [], cur: null, lastKey: null, lastTime: 0, MAX: 300,
  snap() {
    const p = App.proj;
    return JSON.stringify({ page: p.page, settings: p.settings, items: p.items, name: p.name });
  },
  reset() {
    this.undoStack = []; this.redoStack = []; this.cur = this.snap(); this.lastKey = null;
    this.updateButtons();
  },
  /** record a change already applied to App.proj */
  commit(mergeKey, opts = {}) {
    const s = this.snap();
    if (s === this.cur) { if (!opts.quiet) Bus.emit('changed', opts); return false; }
    const now = Date.now();
    const merge = mergeKey && mergeKey === this.lastKey && now - this.lastTime < 1500;
    if (!merge) {
      this.undoStack.push(this.cur);
      if (this.undoStack.length > this.MAX) this.undoStack.shift();
    }
    this.cur = s; this.redoStack = []; this.lastKey = mergeKey || null; this.lastTime = now;
    this.updateButtons();
    Bus.emit('changed', opts);
    return true;
  },
  /** break merging, so the next commit with the same key starts a new step */
  seal() { this.lastKey = null; },
  apply(s) {
    const o = JSON.parse(s);
    App.proj.page = o.page; App.proj.settings = o.settings; App.proj.items = o.items;
    if (o.name) App.proj.name = o.name;
    App.sel = App.sel.filter(id => App.itemById(id));
    if (App.mode === 'crop' && !App.itemById(App.cropItemId)) App.mode = 'normal';
    this.cur = s; this.lastKey = null;
    this.updateButtons();
    Bus.emit('changed', { full: true, history: true });
  },
  undo() {
    if (!this.undoStack.length) return;
    if (App.mode === 'crop') Bus.emit('crop:exit');
    this.redoStack.push(this.cur);
    this.apply(this.undoStack.pop());
  },
  redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(this.cur);
    this.apply(this.redoStack.pop());
  },
  updateButtons() {
    const u = $('#btnUndo'), r = $('#btnRedo');
    if (u) u.disabled = !this.undoStack.length;
    if (r) r.disabled = !this.redoStack.length;
  },
};
