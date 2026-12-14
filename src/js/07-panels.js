/* ==========================================================================
   SECTION 07 — PANELS: right panel (Selected / Page tabs), settings dialog,
   panel + reference-pane collapse/resize, installed-font detection.
   Every control is a small binding: {get, set} over a list of targets
   (the selected items by default). Typing/dragging applies live and merges
   into one undo step per control; blur/release seals the step.
   ========================================================================== */

/* ---------- installed font detection (canvas measurement) ---------- */
const FontDetect = {
  cache: null,
  probe: 'mmmmmmmmmmlliiWWQQ@@##0123456789 The quick brown fox',
  installed() {
    if (this.cache) return this.cache;
    const c = new OffscreenCanvas(8, 8).getContext('2d');
    const gens = ['monospace', 'serif', 'sans-serif'];
    const base = {};
    for (const g of gens) { c.font = `60px ${g}`; base[g] = c.measureText(this.probe).width; }
    this.cache = WORD_FONTS.filter(f => gens.some(g => {
      c.font = `60px "${f}", ${g}`;
      return Math.abs(c.measureText(this.probe).width - base[g]) > 0.3;
    }));
    return this.cache;
  },
  has(f) { return this.installed().includes(f); },
};

/* ---------- binding builders ---------- */
const PB = {
  groups: { selected: [], page: [], modal: [], layout: [] },
  cur: 'selected',
  into(g) { this.cur = g; this.groups[g] = []; },
  reg(fn) { this.groups[this.cur].push(fn); try { fn(); } catch (e) { console.error(e); } return fn; },
  refresh(g) {
    const list = g ? [g] : Object.keys(this.groups);
    for (const k of list) for (const f of this.groups[k]) { try { f(); } catch (e) { console.error(e); } }
  },
  focused(n) { return document.activeElement === n; },
  sameAll(vals) { return vals.every(v => JSON.stringify(v) === JSON.stringify(vals[0])); },
  T: () => App.selItems(),

  /** visibility binding */
  vis(node, cond) { this.reg(() => { node.hidden = !cond(); }); return node; },

  sec(id, title, ...kids) {
    UIPrefs.sec = UIPrefs.sec || {};
    const open = UIPrefs.sec[id] != null ? UIPrefs.sec[id] : ['pos', 'pad', 'cap', 'page', 'margins'].includes(id);
    const d = el('details', { class: 'sec', open, 'data-sec': id }, el('summary', null, title), el('div', { class: 'body' }, ...kids));
    d.addEventListener('toggle', () => { UIPrefs.sec[id] = d.open; UIPrefs.save(); });
    return d;
  },

  /** numeric field. kind: len (pt shown in current units) | px (pt shown as 1/96 in pixels) | deg | pt | num | pct */
  num(o) {
    const targets = o.targets || this.T;
    const inp = el('input', { type: 'number', 'data-key': o.key, 'data-tip': o.tip, style: { width: o.width || '100%' } });
    const scale = v => o.kind === 'len' ? Units.toUnit(v, App.units()) : o.kind === 'px' ? v * PX_PER_PT : o.kind === 'pct' ? v * 100 : v;
    const unscale = v => o.kind === 'len' ? Units.fromUnit(v, App.units()) : o.kind === 'px' ? v / PX_PER_PT : o.kind === 'pct' ? v / 100 : v;
    const stepFor = () => o.step != null ? o.step : o.kind === 'len' ? (App.units() === 'cm' ? 0.1 : 0.0625) : 1;
    const apply = live => {
      if (inp.value === '' || isNaN(+inp.value)) return;
      let v = unscale(+inp.value);
      if (o.min != null) v = Math.max(typeof o.min === 'function' ? o.min() : o.min, v);
      if (o.max != null) v = Math.min(typeof o.max === 'function' ? o.max() : o.max, v);
      const ts = targets(); if (!ts.length) return;
      for (const t of ts) o.set(t, v, live);
      History.commit(o.key);
    };
    inp.addEventListener('input', () => apply(true));
    inp.addEventListener('change', () => { apply(false); if (o.onChange) o.onChange(); History.seal(); this.refresh(); });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); e.stopPropagation(); });
    this.reg(() => {
      inp.step = stepFor();
      const ts = targets();
      inp.disabled = !ts.length || (o.disabled ? o.disabled(ts) : false);
      if (this.focused(inp)) return;
      const vals = ts.map(t => o.get(t));
      if (!vals.length) { inp.value = ''; return; }
      if (vals.every(v => Math.abs((v || 0) - (vals[0] || 0)) < 1e-6)) {
        const d = o.kind === 'len' ? (App.units() === 'cm' ? 2 : 3) : o.digits != null ? o.digits : 1;
        inp.value = +(+scale(vals[0])).toFixed(d);
        inp.placeholder = '';
      } else { inp.value = ''; inp.placeholder = 'mixed'; }
    });
    if (!o.label) return inp;
    const unitLbl = el('span', { class: 'small muted' });
    if (o.kind === 'len') this.reg(() => { unitLbl.textContent = App.units(); });
    else unitLbl.textContent = o.kind === 'deg' ? '°' : o.kind === 'pt' ? 'pt' : o.kind === 'px' ? 'px' : o.kind === 'pct' ? '%' : (o.unit || '');
    return el('div', { class: 'field', 'data-tip': o.tip }, el('label', null, o.label), inp, unitLbl);
  },

  /** compact labelled number for grid4 */
  cell(label, o) {
    return el('label', { 'data-tip': o.tip }, label, this.num(Object.assign({}, o, { label: null })));
  },

  slider(o) {
    const targets = o.targets || this.T;
    const r = el('input', { type: 'range', 'data-key': o.key, min: o.min, max: o.max, step: o.step || 1, 'data-tip': o.tip });
    const out = el('output');
    const fmt = o.fmt || (v => (Math.round(v * 10) / 10) + (o.suffix || ''));
    const rs = el('button', { 'data-tip': 'Reset ' + o.label.toLowerCase(), text: '↺' });
    r.addEventListener('input', () => {
      const ts = targets(); if (!ts.length) return;
      for (const t of ts) o.set(t, +r.value);
      out.textContent = fmt(+r.value);
      History.commit(o.key);
    });
    r.addEventListener('change', () => History.seal());
    r.addEventListener('keydown', e => e.stopPropagation());
    rs.onclick = () => {
      const ts = targets(); if (!ts.length) return;
      for (const t of ts) o.set(t, o.def != null ? o.def : 0);
      History.seal(); History.commit(o.key); History.seal();
    };
    this.reg(() => {
      const ts = targets();
      r.disabled = !ts.length;
      if (this.focused(r) && r.matches(':active')) return;
      const vals = ts.map(t => o.get(t));
      const v = vals.length ? vals[0] : (o.def || 0);
      r.value = v; out.textContent = vals.length && !this.sameAll(vals) ? '—' : fmt(+v);
      rs.style.visibility = Math.abs(v - (o.def || 0)) > 1e-9 ? 'visible' : 'hidden';
    });
    return el('div', { class: 'slider', 'data-tip': o.tip }, el('label', null, o.label), r, out, rs);
  },

  check(o) {
    const targets = o.targets || this.T;
    const c = el('input', { type: 'checkbox', 'data-key': o.key });
    c.addEventListener('change', () => {
      const ts = targets(); if (!ts.length) return;
      for (const t of ts) o.set(t, c.checked);
      History.seal(); History.commit(o.key); History.seal();
      if (o.after) o.after(c.checked);
    });
    this.reg(() => {
      const ts = targets();
      const vals = ts.map(t => !!o.get(t));
      c.checked = vals.length ? vals[0] : false;
      c.indeterminate = vals.length > 1 && !this.sameAll(vals);
      c.disabled = !ts.length || (o.disabled ? o.disabled(ts) : false);
    });
    const lbl = el('label', { class: 'chk', 'data-tip': o.tip }, c, el('span', null, o.label));
    if (o.labelFn) this.reg(() => { lbl.lastChild.textContent = o.labelFn(); });
    return lbl;
  },

  select(o) {
    const targets = o.targets || this.T;
    const s = el('select', { 'data-key': o.key, 'data-tip': o.tip, class: o.cls });
    const fill = () => {
      const opts = typeof o.options === 'function' ? o.options() : o.options;
      s.innerHTML = '';
      for (const [v, l, style] of opts) s.append(el('option', { value: v, style: style || null }, l));
    };
    fill();
    s.addEventListener('change', () => {
      const ts = targets(); if (!ts.length) return;
      for (const t of ts) o.set(t, s.value);
      History.seal(); History.commit(o.key); History.seal();
    });
    s.addEventListener('keydown', e => e.stopPropagation());
    this.reg(() => {
      if (typeof o.options === 'function' && !this.focused(s)) fill();
      const ts = targets(); s.disabled = !ts.length;
      const vals = ts.map(t => String(o.get(t)));
      if (vals.length) s.value = vals[0];
      if (o.styleFromValue) s.style.fontFamily = `"${s.value}"`;
    });
    return o.label ? el('div', { class: 'field', 'data-tip': o.tip }, el('label', null, o.label), s) : s;
  },

  seg(o) {
    const targets = o.targets || this.T;
    const btns = o.options.map(([v, label, tip]) => {
      const b = el('button', { 'data-tip': tip, html: label });
      b.onclick = () => {
        const ts = targets(); if (!ts.length) return;
        for (const t of ts) o.set(t, v);
        History.seal(); History.commit(o.key); History.seal();
      };
      b._v = v; return b;
    });
    this.reg(() => {
      const ts = targets(); const cur = ts.length ? o.get(ts[0]) : null;
      for (const b of btns) { b.classList.toggle('on', String(b._v) === String(cur)); b.disabled = !ts.length; }
    });
    const seg = el('div', { class: 'seg' }, ...btns);
    return o.label ? el('div', { class: 'field' }, el('label', null, o.label), seg) : seg;
  },

  toggleBtn(o) {
    const targets = o.targets || this.T;
    const b = el('button', { class: 'btn sm' + (o.icon ? ' icon' : ''), 'data-key': o.key, 'data-tip': o.tip, html: o.label });
    b.onclick = () => {
      const ts = targets(); if (!ts.length) return;
      const v = !o.get(ts[0]);
      for (const t of ts) o.set(t, v);
      History.seal(); History.commit(o.key); History.seal();
    };
    this.reg(() => { const ts = targets(); b.classList.toggle('on', !!(ts.length && o.get(ts[0]))); b.disabled = !ts.length; });
    return b;
  },

  color(o) {
    const targets = o.targets || this.T;
    const c = el('input', { type: 'color', 'data-key': o.key, 'data-tip': o.tip });
    const sw = el('div', { class: 'swatches' });
    const setAll = (v, merge) => {
      const ts = targets(); if (!ts.length) return;
      for (const t of ts) o.set(t, v);
      if (!merge) { Panels.pushRecent(v); History.seal(); }
      History.commit(o.key);
      if (!merge) History.seal();
    };
    c.addEventListener('input', () => setAll(c.value, true));
    c.addEventListener('change', () => { Panels.pushRecent(c.value); History.commit(o.key); History.seal(); });
    this.reg(() => {
      const ts = targets(); c.disabled = !ts.length;
      if (!this.focused(c) && ts.length) c.value = o.get(ts[0]) || '#000000';
      const recent = Panels.palette();
      if (sw._key !== recent.join()) {
        sw._key = recent.join(); sw.innerHTML = '';
        for (const col of recent) sw.append(el('button', { style: { background: col }, 'data-tip': col, onclick: () => setAll(col, false) }));
      }
    });
    const row = el('div', { class: 'row' }, c, sw);
    return o.label ? el('div', { class: 'field', 'data-tip': o.tip }, el('label', null, o.label), row) : row;
  },

  btn(label, tip, onclick, cls = 'btn sm') { return el('button', { class: cls, 'data-tip': tip, html: label, onclick }); },
};

/* ---------- item mutation helpers ---------- */
const ItemOps = {
  setW(it, v) {
    if (it.lockSize) return;
    v = Math.max(9, v);
    const a = it.w / it.h;
    it.w = v;
    if (it.lockAspect) it.h = v / a; else this.refit(it);
  },
  setH(it, v) {
    if (it.lockSize) return;
    v = Math.max(9, v);
    const a = it.w / it.h;
    it.h = v;
    if (it.lockAspect) it.w = v * a; else this.refit(it);
  },
  refit(it) { const ph = App.photo(it.photoId); if (ph) it.crop = Model.fitCrop(it, ph, it.w / it.h, it.crop); },
  enforceMin(it) {
    const m = Model.minSizeOf(it, App.proj);
    if (Math.min(it.w, it.h) < m - 0.01) {
      const f = m / Math.min(it.w, it.h);
      const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
      it.w *= f; it.h *= f; it.x = cx - it.w / 2; it.y = cy - it.h / 2;
      return true;
    }
    return false;
  },
  /** set frame aspect (w/h), keeping area and center, crop refit */
  setAspect(it, r) {
    const ph = App.photo(it.photoId);
    if (!it.lockSize) {
      const area = it.w * it.h, cx = it.x + it.w / 2, cy = it.y + it.h / 2;
      it.w = Math.sqrt(area * r); it.h = it.w / r;
      it.x = cx - it.w / 2; it.y = cy - it.h / 2;
    }
    if (ph) it.crop = Model.fitCrop(it, ph, it.w / it.h);
  },
  cropZoom(it) {
    const ph = App.photo(it.photoId); if (!ph) return 1;
    const full = Model.fitCrop({ ...it, crop: { x: 0, y: 0, w: 1, h: 1 } }, ph, it.w / it.h);
    return full.w / it.crop.w;
  },
  setCropZoom(it, z) {
    const ph = App.photo(it.photoId); if (!ph) return;
    const full = Model.fitCrop({ ...it, crop: { x: 0, y: 0, w: 1, h: 1 } }, ph, it.w / it.h);
    const c = it.crop, cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    const w = full.w / z, h = full.h / z;
    it.crop = { x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h), w, h };
  },
  ensureCaption(it) {
    if (!it.caption) {
      const ph = App.photo(it.photoId);
      it.caption = Object.assign(deepClone(App.proj.settings.captionStyle), {
        on: false, text: ph && ph.name ? ph.name.replace(/\.[^.]+$/, '') : 'Caption', dx: 0, dy: 0,
      });
    }
    return it.caption;
  },
};
const CAPTION_STYLE_KEYS = ['font', 'size', 'bold', 'italic', 'underline', 'color', 'align', 'bg', 'outline', 'shadow', 'position', 'w'];

const ADJ_PRESETS = {
  none: { label: 'None', tip: 'Remove all adjustments', v: {} },
  bw: { label: 'B&W', tip: 'Black and white', v: { saturation: -100, contrast: 8 } },
  sepia: { label: 'Sepia', tip: 'Warm antique tone', v: { sepia: 80, saturation: -20 } },
  warm: { label: 'Warm', tip: 'Cosy warm tones', v: { warmth: 35, saturation: 10 } },
  cool: { label: 'Cool', tip: 'Wintry cool tones', v: { warmth: -35 } },
  vivid: { label: 'Vivid', tip: 'Punchy colours', v: { saturation: 40, contrast: 15 } },
};
const CROP_PRESETS = [['free', 'Free', null], ['orig', 'Original', null], ['1:1', '1:1', 1], ['4:3', '4:3', 4 / 3], ['3:2', '3:2', 3 / 2], ['5:7', '5:7', 7 / 5], ['16:9', '16:9', 16 / 9]];
const STEP_OPTIONS = [['global', 'Default'], [4.5, '1/16 in'], [9, '1/8 in'], [18, '1/4 in'], [1, '1 pt'], [PT_PER_CM / 10, '1 mm']];

/* ---------- the panel controller ---------- */
const Panels = {
  tab: 'images', sig: null, nudgeStep: 'global', refreshQ: false,

  init() {
    $$('#tabs button').forEach(b => b.addEventListener('click', () => this.show(b.dataset.tab)));
    Bus.on('selection', () => this.onSelection());
    Bus.on('changed', () => this.onChanged());
    Bus.on('live', () => this.queueRefresh());
    this.buildPage();
    this.buildSelected();
    this.initPanes();
    this.show(UIPrefs.tab && UIPrefs.tab !== 'selected' ? UIPrefs.tab : 'images');
  },
  show(tab) {
    if (!$('#tab-' + tab)) return;
    this.tab = tab;
    $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $$('.tabpage').forEach(p => p.classList.toggle('on', p.id === 'tab-' + tab));
    if (!UIPrefs.panelOpen) this.togglePanel(true);
    UIPrefs.tab = tab; UIPrefs.save();
    Bus.emit('tab', tab);
  },
  autoSwitch() {
    if (this.tab === 'layout') return; // Auto Layout: clicks select images to drag or swap
    if (this.tab !== 'selected') this.show('selected');
  },
  /** open the caption section of the Selected tab; focus=false only reveals it (inline editing keeps focus on the page) */
  focusCaption(focus = true) {
    const sec = $('#tab-selected details[data-sec="cap"]');
    if (!sec) return;
    sec.open = true;
    const ta = $('textarea', sec);
    if (!ta) return;
    sec.scrollIntoView({ block: focus ? 'nearest' : 'start' });
    if (focus) setTimeout(() => { ta.focus(); ta.select(); }, 30);
  },
  onSelection() {
    this.buildSelected();
  },
  onChanged() {
    const sig = this.selSig();
    if (sig !== this.sig) this.buildSelected(); else this.queueRefresh();
    if (this.pageUnits !== App.units()) { this.pageUnits = App.units(); }
  },
  queueRefresh() {
    if (this.refreshQ) return;
    this.refreshQ = true;
    requestAnimationFrame(() => { this.refreshQ = false; PB.refresh(); });
  },
  selSig() { return App.sel.join(',') + '|' + App.mode; },

  /* ----- colours ----- */
  pushRecent(c) {
    const s = App.proj.settings;
    s.recentColors = [c.toLowerCase(), ...(s.recentColors || []).filter(x => x !== c.toLowerCase())].slice(0, 8);
  },
  palette() {
    const base = ['#ffffff', '#000000', '#1f4d3a', '#b3261e', '#d4a845', '#f6f1e7'];
    const r = App.proj.settings.recentColors || [];
    return [...r, ...base.filter(b => !r.includes(b))].slice(0, 12);
  },

  /* ----- panes: collapse + resize ----- */
  initPanes() {
    const rp = $('#rightPanel');
    rp.style.width = clamp(UIPrefs.panelW || 340, 260, 640) + 'px';
    this.togglePanel(UIPrefs.panelOpen !== false);
    $('#btnTogglePanel').onclick = () => this.togglePanel();
    this.splitter($('#panelSplitter'), rp, -1, w => { UIPrefs.panelW = w; });
    const ref = $('#refPane');
    ref.style.width = clamp(UIPrefs.refW || 420, 200, 900) + 'px';
    $('#btnToggleRef').onclick = () => this.toggleRef();
    $('#refClose').onclick = () => this.toggleRef(false);
    this.splitter($('#refSplitter'), ref, 1, w => { UIPrefs.refW = w; });
  },
  togglePanel(open) {
    const v = open != null ? open : $('#rightPanel').hidden;
    $('#rightPanel').hidden = !v; $('#panelSplitter').hidden = !v;
    $('#btnTogglePanel').classList.toggle('on', v);
    UIPrefs.panelOpen = v; UIPrefs.save();
    if (App.zoomMode === 'fit') requestAnimationFrame(() => Canvas.fit());
  },
  toggleRef(open) {
    const v = open != null ? open : $('#refPane').hidden;
    $('#refPane').hidden = !v; $('#refSplitter').hidden = !v;
    $('#btnToggleRef').classList.toggle('on', v);
    UIPrefs.refOpen = v; UIPrefs.save();
    if (App.zoomMode === 'fit') requestAnimationFrame(() => Canvas.fit());
    Bus.emit('refpane', v);
  },
  splitter(sp, pane, dir, save) {
    sp.addEventListener('pointerdown', e => {
      e.preventDefault(); sp.setPointerCapture(e.pointerId); sp.classList.add('drag');
      const x0 = e.clientX, w0 = pane.getBoundingClientRect().width;
      const mv = ev => {
        const w = clamp(w0 + (ev.clientX - x0) * dir, dir < 0 ? 260 : 200, dir < 0 ? 640 : 900);
        pane.style.width = w + 'px'; save(Math.round(w));
      };
      const up = () => {
        sp.removeEventListener('pointermove', mv); sp.removeEventListener('pointerup', up); sp.classList.remove('drag');
        UIPrefs.save(); if (App.zoomMode === 'fit') Canvas.fit();
      };
      sp.addEventListener('pointermove', mv); sp.addEventListener('pointerup', up);
    });
    sp.addEventListener('dblclick', () => { pane.style.width = (dir < 0 ? 340 : 420) + 'px'; save(dir < 0 ? 340 : 420); UIPrefs.save(); });
  },

  /* =====================================================================
     SELECTED TAB
     ===================================================================== */
  buildSelected() {
    const root = $('#tab-selected');
    const keepScroll = root.scrollTop;
    this.sig = this.selSig();
    PB.into('selected');
    root.innerHTML = '';
    const items = App.selItems();
    if (!items.length) {
      root.append(el('div', { class: 'hint' }, 'Nothing selected. Click an image on the page (Shift-click or drag a marquee to select several). Double-click a photo in the library to add it.'));
      return;
    }
    const multi = items.length > 1;
    root.append(this.selHeader(items));
    if (multi) root.append(this.secArrangeMulti());
    root.append(this.secPos(), this.secNudge());
    root.append(this.secCrop(multi), this.secTransform(), this.secAdjust(), this.secShape(), this.secEffects());
    root.append(this.secPadding(), this.secCaption());
    if (!multi) root.append(this.secArrange());
    root.scrollTop = keepScroll;
  },

  selHeader(items) {
    const h = el('div', { class: 'sel-head' });
    PB.reg(() => {
      const its = App.selItems();
      h.innerHTML = '';
      if (its.length > 1) {
        h.append(el('b', null, `${its.length} images selected`), el('div', { class: 'small muted' }, 'Changes below apply to all of them. The first one selected is the reference for "match".'));
        return;
      }
      const it = its[0]; if (!it) return;
      const ph = App.photo(it.photoId) || {};
      const dpi = Math.round(Model.effDpi(it, ph));
      h.append(
        el('div', { class: 'row' }, el('b', { class: 'grow', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, 'data-tip': ph.name }, ph.name || 'Image'),
          el('span', { class: 'dpi-chip' + (dpi < 150 ? ' low' : ''), 'data-tip': dpi < 150 ? 'Effective resolution is below 150 DPI at this size; it may print soft. Make it smaller or use a larger photo.' : 'Effective print resolution at this size' }, dpi + ' DPI')),
        el('div', { class: 'small muted' }, `${ph.w || '?'} × ${ph.h || '?'} px` + (ph.date ? ' · ' + fmtDate(ph.date) : '')),
      );
    });
    return h;
  },

  secArrangeMulti() {
    const b = PB.btn.bind(PB);
    const A = (op, ic, tip) => b(ic, tip, () => Editor.align(op), 'btn sm icon');
    const swap = b('⇄ Swap', 'Swap the positions of the two selected images', () => Editor.swap());
    PB.vis(swap, () => App.sel.length === 2);
    return PB.sec('multi', 'Align & distribute',
      el('div', { class: 'row wrap' },
        A('left', '⇤', 'Align left edges'), A('hcenter', '↔', 'Align horizontal centres'), A('right', '⇥', 'Align right edges'),
        A('top', '⤒', 'Align top edges'), A('vcenter', '↕', 'Align vertical centres'), A('bottom', '⤓', 'Align bottom edges')),
      el('div', { class: 'row wrap' },
        b('Distribute ↔', 'Distribute horizontally with equal gaps (3+ images)', () => Editor.distribute('h')),
        b('Distribute ↕', 'Distribute vertically with equal gaps (3+ images)', () => Editor.distribute('v'))),
      el('div', { class: 'row wrap' },
        b('Match width', 'Make all the same width as the first selected', () => Editor.match('w')),
        b('Match height', 'Make all the same height as the first selected', () => Editor.match('h')), swap),
      el('div', { class: 'row wrap' },
        b('🗑 Remove', 'Remove from the page (photos go back to the library)', () => Editor.removeItems(App.sel.slice()), 'btn sm danger')),
    );
  },

  secPos() {
    const len = (get, set, key, tip, extra) => Object.assign({ kind: 'len', get, set, key, tip }, extra || {});
    const grid = el('div', { class: 'grid4' },
      PB.cell('X', len(it => it.x, (it, v) => { if (!it.lockPos) it.x = round(v, 3); }, 'px', 'Left edge, from the page edge', { disabled: ts => ts.every(t => t.lockPos) })),
      PB.cell('Y', len(it => it.y, (it, v) => { if (!it.lockPos) it.y = round(v, 3); }, 'py', 'Top edge, from the page edge', { disabled: ts => ts.every(t => t.lockPos) })),
      PB.cell('W', len(it => it.w, (it, v) => ItemOps.setW(it, v), 'pw', 'Width', { disabled: ts => ts.every(t => t.lockSize), onChange: () => this.minCheck() })),
      PB.cell('H', len(it => it.h, (it, v) => ItemOps.setH(it, v), 'ph', 'Height', { disabled: ts => ts.every(t => t.lockSize), onChange: () => this.minCheck() })),
    );
    const minField = PB.num({ label: 'Minimum', kind: 'len', key: 'imin', tip: 'Smallest allowed short side for this image (Auto Layout and resizing respect it)', min: 9,
      get: it => Model.minSizeOf(it, App.proj), set: (it, v) => { it.minSize = v; }, disabled: ts => ts.every(t => t.minSize == null) });
    return PB.sec('pos', 'Position & size', grid,
      el('div', { class: 'row wrap' },
        PB.check({ label: 'Lock aspect', key: 'lockAspect', tip: 'Keep the frame proportions when resizing (Shift-drag a corner to override once)',
          get: it => it.lockAspect, set: (it, v) => { it.lockAspect = v; } }),
        PB.check({ label: 'Lock size', key: 'lockSize', tip: 'Size never changes (also respected by Auto Layout)', get: it => it.lockSize, set: (it, v) => { it.lockSize = v; } }),
        PB.check({ label: 'Lock position', key: 'lockPos', tip: 'Position never changes; Auto Layout treats it as a fixed obstacle', get: it => it.lockPos, set: (it, v) => { it.lockPos = v; } }),
      ),
      PB.num({ label: 'Rotation', kind: 'deg', key: 'rot', min: -180, max: 180, step: 1, tip: 'Rotation of the frame on the page (drag the round handle above the image too)',
        get: it => it.rot || 0, set: (it, v) => { it.rot = round(v, 2); } }),
      PB.check({ label: 'Use global minimum', key: 'iminuse', tip: 'Use the minimum size from Settings. Uncheck to give this image its own minimum.',
        labelFn: () => 'Use global minimum (' + Units.fmtL(App.proj.settings.minSize, App.units()) + ')',
        get: it => it.minSize == null, set: (it, v) => { it.minSize = v ? null : App.proj.settings.minSize; } }),
      minField,
      PB.check({ label: '★ Feature image', key: 'feature', tip: 'Feature images get more space in Auto Layout (collage and rows)', get: it => it.feature, set: (it, v) => { it.feature = v; } }),
    );
  },
  minCheck() {
    let hit = false;
    for (const it of App.selItems()) if (!it.lockSize && ItemOps.enforceMin(it)) hit = true;
    if (hit) { History.commit('pw'); toast('Size raised to the minimum (' + Units.fmtL(App.proj.settings.minSize, App.units()) + '). Lower it in Settings or per image.'); }
  },

  secNudge() {
    const step = () => (this.nudgeStep === 'global' ? App.proj.settings.nudge : +this.nudgeStep);
    const hold = (dx, dy, ic, tip) => {
      const b = el('button', { 'data-tip': tip + ' (hold to repeat; Shift = 10×)', html: ic });
      let t1 = 0, t2 = 0;
      const stop = () => { clearTimeout(t1); clearInterval(t2); History.seal(); };
      b.addEventListener('pointerdown', e => {
        e.preventDefault();
        const k = step() * (e.shiftKey ? 10 : 1);
        const go = () => Editor.nudge(dx * k, dy * k);
        go();
        t1 = setTimeout(() => { t2 = setInterval(go, 60); }, 380);
      });
      for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, stop);
      return b;
    };
    const center = el('button', { 'data-tip': 'Centre on the page (both directions)', html: '◎', onclick: () => { Editor.centerOnPage('h'); Editor.centerOnPage('v'); } });
    const pad = el('div', { class: 'dpad' },
      el('span'), hold(0, -1, '▲', 'Nudge up'), el('span'),
      hold(-1, 0, '◀', 'Nudge left'), center, hold(1, 0, '▶', 'Nudge right'),
      el('span'), hold(0, 1, '▼', 'Nudge down'), el('span'));
    const sel = el('select', { 'data-tip': 'Nudge step for the D-pad and arrow keys' });
    const fillSel = () => {
      sel.innerHTML = '';
      for (const [v, l] of STEP_OPTIONS) sel.append(el('option', { value: v }, v === 'global' ? `Default (${Units.fmtL(App.proj.settings.nudge, App.units())})` : l));
      sel.value = String(this.nudgeStep);
    };
    sel.onchange = () => { this.nudgeStep = sel.value; };
    PB.reg(() => { if (!PB.focused(sel)) fillSel(); });
    return PB.sec('nudge', 'Move',
      el('div', { class: 'row', style: { alignItems: 'flex-start', gap: '12px' } }, pad,
        el('div', { class: 'col', style: { gap: '6px' } },
          el('label', { class: 'small muted' }, 'Step'), sel)),
      el('div', { class: 'small muted' }, 'Arrow keys nudge too; Shift+arrow = 10×.'));
  },
  currentNudge() { return this.nudgeStep === 'global' ? App.proj.settings.nudge : +this.nudgeStep; },

  secCrop(multi) {
    const presetBtns = CROP_PRESETS.map(([id, label, r]) => {
      const b = el('button', { class: 'btn sm', 'data-tip': id === 'free' ? 'Free: resize the frame to any shape; the photo is cropped to fill it' : id === 'orig' ? "Original: the photo's own proportions (no crop)" : `Crop to ${label} (the ⇄ button flips portrait / landscape)`, html: label });
      b.onclick = () => {
        const its = App.selItems(); if (!its.length) return;
        for (const it of its) {
          const ph = App.photo(it.photoId); if (!ph) continue;
          if (id === 'free') { it.lockAspect = false; continue; }
          it.lockAspect = true;
          let a;
          if (id === 'orig') { const cs = Model.contentSize(it, ph); a = cs.w / cs.h; } else { a = r; if (it.h > it.w * 1.001) a = 1 / a; }
          ItemOps.setAspect(it, a);
        }
        History.seal(); History.commit('crop-preset'); History.seal();
      };
      b._id = id; b._r = r; return b;
    });
    PB.reg(() => {
      const it = App.primary(); if (!it) return;
      const ph = App.photo(it.photoId);
      const fa = it.w / it.h;
      for (const b of presetBtns) {
        let on = false;
        if (b._id === 'free') on = !it.lockAspect;
        else if (it.lockAspect && b._id === 'orig' && ph) { const cs = Model.contentSize(it, ph); on = Math.abs(cs.w / cs.h - fa) < 0.01; }
        else if (it.lockAspect && b._r) on = Math.abs(b._r - fa) < 0.01 || Math.abs(1 / b._r - fa) < 0.01;
        b.classList.toggle('on', on);
      }
    });
    const flip = PB.btn('⇄', 'Flip the frame between portrait and landscape', () => {
      for (const it of App.selItems()) if (!it.lockSize) ItemOps.setAspect(it, it.h / it.w);
      History.seal(); History.commit('crop-flip'); History.seal();
    }, 'btn sm icon');
    const cropBtn = el('button', { class: 'btn sm', 'data-tip': 'Crop mode: drag the photo inside the frame to pan, drag the corners of the crop box or scroll to zoom (C, Enter/Esc to finish)' });
    cropBtn.onclick = () => { if (App.mode === 'crop') CropUI.exit(); else if (App.primary()) CropUI.enter(App.primary().id); };
    PB.reg(() => { const on = App.mode === 'crop'; cropBtn.innerHTML = on ? '✓ Done cropping' : '✂ Crop mode'; cropBtn.classList.toggle('on', on); cropBtn.disabled = multi; });
    return PB.sec('crop', 'Crop',
      el('div', { class: 'row wrap' }, cropBtn,
        PB.btn('Reset', 'Show the whole photo again (fit to the frame, centred)', () => {
          for (const it of App.selItems()) { const ph = App.photo(it.photoId); if (ph) { it.crop = Model.fitCrop({ ...it, crop: { x: 0, y: 0, w: 1, h: 1 } }, ph, it.w / it.h); it.straighten = 0; } }
          History.seal(); History.commit('crop-reset'); History.seal();
        })),
      el('div', { class: 'preset-row' }, ...presetBtns, flip),
      PB.slider({ label: 'Zoom', min: 1, max: 5, step: 0.01, def: 1, key: 'cropzoom', tip: 'Zoom into the photo inside its frame', fmt: v => v.toFixed(2) + '×',
        get: it => round(ItemOps.cropZoom(it), 2), set: (it, v) => ItemOps.setCropZoom(it, v) }),
      el('div', { class: 'small muted' }, 'Cropping is non-destructive: the original photo is always kept.'));
  },

  secTransform() {
    return PB.sec('xf', 'Rotate & flip',
      el('div', { class: 'row wrap' },
        PB.btn('⟲ 90°', 'Rotate the photo 90° left', () => Editor.rot90(-1)),
        PB.btn('⟳ 90°', 'Rotate the photo 90° right', () => Editor.rot90(1)),
        PB.toggleBtn({ label: '⇋ Flip H', key: 'flipH', tip: 'Mirror horizontally', get: it => it.flipH, set: (it, v) => { it.flipH = v; } }),
        PB.toggleBtn({ label: '⥮ Flip V', key: 'flipV', tip: 'Mirror vertically', get: it => it.flipV, set: (it, v) => { it.flipV = v; } })),
      PB.slider({ label: 'Straighten', min: -45, max: 45, step: 0.5, def: 0, key: 'straighten', suffix: '°', tip: 'Level a tilted horizon; the photo is enlarged automatically so no corners show',
        get: it => it.straighten || 0, set: (it, v) => { it.straighten = v; } }),
      PB.slider({ label: 'On page', min: -180, max: 180, step: 1, def: 0, key: 'rot', suffix: '°', tip: 'Rotate the whole frame on the page',
        get: it => it.rot || 0, set: (it, v) => { it.rot = v; } }));
  },

  secAdjust() {
    const A = (k, label, tip, min = -100, max = 100) => PB.slider({ label, min, max, step: 1, def: 0, key: 'adj-' + k, tip,
      get: it => it.adj[k] || 0, set: (it, v) => { it.adj[k] = v; } });
    const presets = Object.entries(ADJ_PRESETS).map(([id, p]) => PB.btn(p.label, p.tip, () => {
      for (const it of App.selItems()) it.adj = Object.assign({ brightness: 0, contrast: 0, saturation: 0, warmth: 0, exposure: 0, vignette: 0, sepia: 0 }, p.v);
      History.seal(); History.commit('adj-preset'); History.seal();
    }));
    return PB.sec('adj', 'Adjust colour & light',
      el('div', { class: 'preset-row' }, ...presets),
      A('exposure', 'Exposure', 'Overall exposure, in fractions of a stop'),
      A('brightness', 'Brightness', 'Lighten or darken'),
      A('contrast', 'Contrast', 'Difference between lights and darks'),
      A('saturation', 'Saturation', 'Colour intensity (−100 = black & white)'),
      A('warmth', 'Warmth', 'Warmer (orange) or cooler (blue)'),
      A('sepia', 'Sepia', 'Antique brown tone', 0, 100),
      A('vignette', 'Vignette', 'Darken (+) or lighten (−) the corners'),
      el('div', { class: 'row' }, el('span', { class: 'sp' }), PB.btn('Reset all', 'Reset every adjustment', () => {
        for (const it of App.selItems()) it.adj = { brightness: 0, contrast: 0, saturation: 0, warmth: 0, exposure: 0, vignette: 0, sepia: 0 };
        History.seal(); History.commit('adj-reset'); History.seal();
      })),
      el('div', { class: 'small muted' }, 'The page preview uses exactly the same processing as the export.'));
  },

  shapeIcon(type) {
    const cv = el('canvas', { width: 64, height: 52 });
    const c = cv.getContext('2d');
    const W = 44, H = 40;
    const sp = Render.shapePath({ type, radius: 30 }, W, H, 0.4);
    c.translate((64 - W) / 2, (52 - H) / 2);
    c.fillStyle = '#1f4d3a'; c.fill(sp.path, sp.rule);
    return cv;
  },
  secShape() {
    const btns = SHAPES.map(([t, name]) => {
      const b = el('button', { 'data-tip': name }, this.shapeIcon(t));
      b.onclick = () => {
        for (const it of App.selItems()) {
          it.shape = Object.assign({}, it.shape, { type: t });
          if ((t === 'circle') && !it.lockSize) { const s = Math.min(it.w, it.h), cx = it.x + it.w / 2, cy = it.y + it.h / 2; it.w = it.h = s; it.x = cx - s / 2; it.y = cy - s / 2; ItemOps.refit(it); }
        }
        History.seal(); History.commit('shape'); History.seal();
      };
      b._t = t; return b;
    });
    PB.reg(() => { const it = App.primary(); for (const b of btns) b.classList.toggle('on', !!it && it.shape.type === b._t); });
    const radius = PB.slider({ label: 'Corner radius', min: 0, max: 72, step: 1, def: 12, key: 'radius', suffix: ' pt', tip: 'Corner radius of the rounded rectangle',
      get: it => it.shape.radius != null ? it.shape.radius : 12, set: (it, v) => { it.shape.radius = v; } });
    PB.vis(radius, () => { const it = App.primary(); return it && it.shape.type === 'rounded'; });
    return PB.sec('shape', 'Frame shape', el('div', { class: 'shape-grid' }, ...btns), radius,
      el('div', { class: 'small muted' }, 'Circle makes the frame square; pick Ellipse for an oval.'));
  },

  secEffects() {
    const sh = (k, label, min, max, step, tip, suffix = ' pt') => PB.slider({ label, min, max, step, def: { dx: 3, dy: 3, blur: 6, opacity: 0.35 }[k], key: 'sh-' + k, tip, suffix,
      fmt: k === 'opacity' ? v => Math.round(v * 100) + '%' : null,
      get: it => it.shadow[k], set: (it, v) => { it.shadow[k] = v; } });
    const shBody = el('div', { class: 'col', style: { gap: '7px' } },
      sh('dx', 'Offset X', -30, 30, 0.5, 'Horizontal shadow offset'), sh('dy', 'Offset Y', -30, 30, 0.5, 'Vertical shadow offset'),
      sh('blur', 'Blur', 0, 40, 0.5, 'Shadow softness'), sh('opacity', 'Opacity', 0, 1, 0.01, 'Shadow strength', ''),
      PB.color({ label: 'Colour', key: 'sh-color', tip: 'Shadow colour', get: it => it.shadow.color, set: (it, v) => { it.shadow.color = v; } }));
    PB.vis(shBody, () => { const it = App.primary(); return it && it.shadow.on; });
    return PB.sec('fx', 'Border & shadow',
      PB.slider({ label: 'Border', min: 0, max: 24, step: 0.25, def: 0, key: 'bw', suffix: ' pt', tip: 'Border width (drawn inside the frame, follows the shape)',
        get: it => it.border.width, set: (it, v) => { it.border.width = v; } }),
      PB.color({ label: 'Border colour', key: 'bc', tip: 'Border colour', get: it => it.border.color, set: (it, v) => { it.border.color = v; } }),
      PB.check({ label: 'Drop shadow', key: 'sh-on', tip: 'Soft shadow behind the image', get: it => it.shadow.on, set: (it, v) => { it.shadow.on = v; } }),
      shBody);
  },

  secPadding() {
    UIPrefs.padLinked = UIPrefs.padLinked !== false;
    const sides = [['t', 'Top'], ['r', 'Right'], ['b', 'Bottom'], ['l', 'Left']];
    const cells = sides.map(([k, lbl]) => PB.cell(lbl, {
      kind: 'len', key: 'pad', tip: `${lbl} padding (negative values let images overlap)`,
      get: it => Model.effPadding(it, App.proj)[k],
      set: (it, v) => {
        if (!it.padding) it.padding = deepClone(App.proj.settings.padding);
        if (UIPrefs.padLinked) for (const [s] of sides) it.padding[s] = v; else it.padding[k] = v;
      },
    }));
    const link = el('button', { class: 'btn sm icon', 'data-tip': 'Link: editing one side changes all four' });
    const setLink = () => { link.textContent = UIPrefs.padLinked ? '🔗' : '⛓'; link.classList.toggle('on', UIPrefs.padLinked); };
    link.onclick = () => { UIPrefs.padLinked = !UIPrefs.padLinked; UIPrefs.save(); setLink(); };
    setLink();
    const hint = el('div', { class: 'hint' });
    PB.reg(() => {
      const it = App.primary(); if (!it) return;
      const p = Model.effPadding(it, App.proj), u = App.units();
      const same = p.t === p.r && p.r === p.b && p.b === p.l;
      hint.innerHTML = same
        ? `Gap between images = 2× this value (${escHtml(Units.fmtL(p.t * 2, u))} when both use it). The gap is the sum of the two facing paddings. Padding never applies against page margins.`
        : 'The gap between two images is the sum of their facing paddings (e.g. this image\'s right + the neighbour\'s left). Padding never applies against page margins.';
    });
    return PB.sec('pad', 'Padding',
      PB.check({ label: 'Use global padding', key: 'pad-use', tip: 'Use the global padding from the Auto Layout tab. Editing a value below gives this image its own padding.',
        labelFn: () => { const g = App.proj.settings.padding; const same = g.t === g.r && g.r === g.b && g.b === g.l; return 'Use global padding (' + (same ? Units.fmtL(g.t, App.units()) : 'per side') + ')'; },
        get: it => !it.padding, set: (it, v) => { it.padding = v ? null : deepClone(App.proj.settings.padding); } }),
      el('div', { class: 'row', style: { alignItems: 'flex-end' } }, el('div', { class: 'grid4 grow' }, ...cells), link),
      el('div', { class: 'row wrap' },
        PB.btn('Reset to global', 'Use the global padding again', () => { for (const it of App.selItems()) it.padding = null; History.seal(); History.commit('pad-reset'); History.seal(); }),
        PB.check({ label: 'Show padding on all images', key: 'showPadding', targets: () => [App.proj.settings], tip: 'Draw the dashed padding outline around every image (it is always shown on the selection)',
          get: s => s.showPadding, set: (s, v) => { s.showPadding = v; } })),
      hint);
  },

  secCaption() {
    const C = () => App.selItems().filter(it => it.caption);
    const capOn = PB.check({ label: 'Show caption', key: 'cap-on', tip: 'Add a caption (an editable text box in Word)',
      get: it => !!(it.caption && it.caption.on), set: (it, v) => { ItemOps.ensureCaption(it).on = v; },
      after: v => { if (v) this.focusCaption(); } });
    const ta = el('textarea', { rows: 2, placeholder: 'Caption text…', 'data-tip': 'Caption text (Enter for a new line)', style: { width: '100%', resize: 'vertical', fontSize: '13px' } });
    ta.addEventListener('input', () => { for (const it of C()) it.caption.text = ta.value; History.commit('cap-text'); });
    ta.addEventListener('change', () => History.seal());
    ta.addEventListener('keydown', e => e.stopPropagation());
    PB.reg(() => {
      if (PB.focused(ta)) return;
      const cs = C(); const vals = cs.map(it => it.caption.text);
      ta.value = vals.length && PB.sameAll(vals) ? vals[0] : '';
      ta.placeholder = vals.length > 1 && !PB.sameAll(vals) ? '(different texts — typing replaces all)' : 'Caption text…';
    });
    const fontSel = PB.select({ cls: 'fontsel grow', key: 'cap-font', targets: C, tip: 'Font (only fonts installed on this computer that Word also uses are listed)', styleFromValue: true,
      options: () => {
        const inst = FontDetect.installed();
        const cur = (App.primary() && App.primary().caption && App.primary().caption.font) || App.proj.settings.captionStyle.font;
        const list = inst.map(f => [f, f, `font-family:"${f}"`]);
        if (!inst.includes(cur)) list.unshift([cur, cur + ' (not installed)', `font-family:"${cur}"`]);
        return list;
      },
      get: it => it.caption.font, set: (it, v) => { it.caption.font = v; } });
    const size = PB.num({ kind: 'pt', key: 'cap-size', targets: C, min: 4, max: 144, step: 0.5, tip: 'Font size (pt)', width: '58px', get: it => it.caption.size, set: (it, v) => { it.caption.size = v; } });
    const T = (k, html, tip) => PB.toggleBtn({ label: html, icon: true, key: 'cap-' + k, targets: C, tip, get: it => it.caption[k], set: (it, v) => { it.caption[k] = v; } });
    const width = PB.num({ kind: 'len', key: 'cap-w', targets: C, min: 18, tip: 'Caption box width', width: '70px',
      get: it => it.caption.w === 'auto' ? it.w : +it.caption.w, set: (it, v) => { it.caption.w = v; } });
    PB.reg(() => { const it = C()[0]; width.disabled = !it || it.caption.w === 'auto'; });
    const bgBody = el('div', { class: 'col', style: { gap: '7px' } },
      PB.color({ label: 'Box colour', key: 'cap-bgc', targets: C, tip: 'Background box colour', get: it => it.caption.bg.color, set: (it, v) => { it.caption.bg.color = v; } }),
      PB.slider({ label: 'Box opacity', min: 0, max: 1, step: 0.01, def: 0.85, key: 'cap-bgo', targets: C, tip: 'Background box opacity', fmt: v => Math.round(v * 100) + '%',
        get: it => it.caption.bg.opacity, set: (it, v) => { it.caption.bg.opacity = v; } }));
    PB.vis(bgBody, () => { const it = C()[0]; return it && it.caption.bg.on; });
    const body = el('div', { class: 'col', style: { gap: '7px' } },
      ta,
      el('div', { class: 'row' }, fontSel, size, el('span', { class: 'small muted' }, 'pt')),
      el('div', { class: 'row wrap' },
        T('bold', '<b>B</b>', 'Bold'), T('italic', '<i>I</i>', 'Italic'), T('underline', '<u>U</u>', 'Underline'),
        PB.seg({ key: 'cap-align', targets: C, get: it => it.caption.align, set: (it, v) => { it.caption.align = v; },
          options: [['left', '⇤', 'Align left'], ['center', '↔', 'Centre'], ['right', '⇥', 'Align right']] })),
      PB.color({ label: 'Colour', key: 'cap-color', targets: C, tip: 'Text colour', get: it => it.caption.color, set: (it, v) => { it.caption.color = v; } }),
      PB.select({ label: 'Position', key: 'cap-pos', targets: C, tip: 'Where the caption sits; you can also drag it on the page',
        options: [['below', 'Below'], ['above', 'Above'], ['overlay-bottom', 'Overlay bottom'], ['overlay-top', 'Overlay top'], ['left', 'Left'], ['right', 'Right']],
        get: it => it.caption.position, set: (it, v) => { it.caption.position = v; it.caption.dx = 0; it.caption.dy = 0; } }),
      el('div', { class: 'field' }, el('label', null, 'Width'),
        PB.seg({ key: 'cap-wm', targets: C, get: it => it.caption.w === 'auto' ? 'auto' : 'custom',
          set: (it, v) => { it.caption.w = v === 'auto' ? 'auto' : Math.max(36, it.w); },
          options: [['auto', 'Auto', 'Same width as the image'], ['custom', 'Custom', 'Set your own width']] }), width),
      el('div', { class: 'row wrap' },
        PB.check({ label: 'Background box', key: 'cap-bg', targets: C, tip: 'Put the text on a coloured box', get: it => it.caption.bg.on, set: (it, v) => { it.caption.bg.on = v; } }),
        PB.check({ label: 'Outline', key: 'cap-ol', targets: C, tip: 'Thin contrasting outline around the letters', get: it => it.caption.outline, set: (it, v) => { it.caption.outline = v; } }),
        PB.check({ label: 'Shadow', key: 'cap-sh', targets: C, tip: 'Soft text shadow', get: it => it.caption.shadow, set: (it, v) => { it.caption.shadow = v; } })),
      bgBody,
      el('div', { class: 'row wrap' },
        PB.btn('Reset position', 'Put the caption back in its default place (drag it on the page to move it)', () => { for (const it of C()) { it.caption.dx = 0; it.caption.dy = 0; } History.seal(); History.commit('cap-pos0'); History.seal(); }),
        PB.btn('Apply style to all captions', 'Copy this caption style (font, size, colour, box, position…) to every caption and make it the default', () => this.applyCaptionStyleAll())),
      el('div', { class: 'small muted' }, 'Captions outside the image count toward its footprint in Auto Layout. In Word they become editable text boxes.'));
    PB.vis(body, () => C().some(it => it.caption.on));
    return PB.sec('cap', 'Caption', capOn, body);
  },
  applyCaptionStyleAll() {
    const src = App.selItems().find(it => it.caption);
    if (!src) return;
    const style = {};
    for (const k of CAPTION_STYLE_KEYS) style[k] = deepClone(src.caption[k]);
    let n = 0;
    for (const it of App.proj.items) if (it.caption && it !== src) { Object.assign(it.caption, deepClone(style)); n++; }
    Object.assign(App.proj.settings.captionStyle, deepClone(style));
    History.seal(); History.commit('cap-all'); History.seal();
    toast(`Caption style applied to ${n} other caption${n === 1 ? '' : 's'} and saved as the default.`);
  },

  secArrange() {
    const z = (op, l, tip) => PB.btn(l, tip, () => Editor.zorder(op));
    return PB.sec('arr', 'Arrange',
      el('div', { class: 'row wrap' },
        z('front', '⤒ Front', 'Bring to front (Ctrl+Shift+])'), z('forward', '↑ Forward', 'Bring forward (Ctrl+])'),
        z('backward', '↓ Backward', 'Send backward (Ctrl+[)'), z('back', '⤓ Back', 'Send to back (Ctrl+Shift+[)')),
      el('div', { class: 'row wrap' },
        PB.btn('Replace photo…', 'Tip: Alt+drop a library photo onto this image to replace it while keeping the frame', () => toast('Hold Alt and drop a library photo onto this image to replace it (the frame, crop shape and effects are kept).', '', 5000)),
        PB.btn('🗑 Remove', 'Remove from the page (Delete). The photo goes back to "Not added yet".', () => Editor.removeItems(App.sel.slice()), 'btn sm danger')));
  },

  /* =====================================================================
     PAGE TAB
     ===================================================================== */
  buildPage() {
    const root = $('#tab-page');
    PB.into('page');
    root.innerHTML = '';
    const P = () => [App.proj.page], S = () => [App.proj.settings];
    const preset = PB.select({ label: 'Size', key: 'page-preset', targets: P, tip: 'Paper size',
      options: Object.entries(PAGE_PRESETS).map(([k, v]) => [k, v.label]),
      get: p => p.preset, set: (p, v) => this.setPreset(p, v) });
    const orient = PB.seg({ label: 'Orientation', key: 'page-orient', targets: P, get: p => p.orientation,
      set: (p, v) => { if (p.orientation !== v) { p.orientation = v; [p.w, p.h] = [p.h, p.w]; } },
      options: [['portrait', '▯ Portrait', 'Portrait (tall)'], ['landscape', '▭ Landscape', 'Landscape (wide)']] });
    const dim = (k, lbl) => PB.cell(lbl, { kind: 'len', key: 'page-' + k, targets: P, min: 72, max: 22 * 72, tip: `Page ${lbl.toLowerCase()} (editing switches to Custom)`,
      get: p => p[k], set: (p, v) => { p[k] = v; p.preset = 'custom'; p.orientation = p.w > p.h ? 'landscape' : 'portrait'; } });
    UIPrefs.marginLinked = UIPrefs.marginLinked !== false;
    const mside = [['t', 'Top'], ['r', 'Right'], ['b', 'Bottom'], ['l', 'Left']];
    const margins = mside.map(([k, lbl]) => PB.cell(lbl, { kind: 'len', key: 'margin', targets: P, min: 0, tip: `${lbl} margin`,
      get: p => p.margins[k], set: (p, v) => { if (UIPrefs.marginLinked) for (const [s] of mside) p.margins[s] = v; else p.margins[k] = v; } }));
    const mlink = el('button', { class: 'btn sm icon', 'data-tip': 'Link: editing one margin changes all four' });
    const setML = () => { mlink.textContent = UIPrefs.marginLinked ? '🔗' : '⛓'; mlink.classList.toggle('on', UIPrefs.marginLinked); };
    mlink.onclick = () => { UIPrefs.marginLinked = !UIPrefs.marginLinked; UIPrefs.save(); setML(); };
    setML();
    const outInfo = el('div');
    PB.reg(() => {
      const n = App.proj.items.filter(it => Model.outsideMargins(it, App.proj.page)).length;
      outInfo.className = n ? 'warnbox' : '';
      outInfo.textContent = n ? `${n} image${n === 1 ? ' is' : 's are'} partly outside the margins (orange tint). That is allowed, but your printer may cut it off.` : '';
    });
    root.append(
      PB.sec('page', 'Paper', preset, orient, el('div', { class: 'grid2' }, dim('w', 'Width'), dim('h', 'Height')),
        PB.color({ label: 'Background', key: 'page-bg', targets: P, tip: 'Page background colour (exported as a full-page shape on this page only)', get: p => p.bg, set: (p, v) => { p.bg = v; } })),
      PB.sec('margins', 'Margins', el('div', { class: 'row', style: { alignItems: 'flex-end' } }, el('div', { class: 'grid4 grow' }, ...margins), mlink),
        el('div', { class: 'small muted' }, 'Content may go outside the margins; it is tinted orange as a warning. Padding never applies against margins.'), outInfo),
      PB.sec('view', 'View & snapping',
        PB.seg({ label: 'Units', key: 'units', targets: S, get: s => s.units, set: (s, v) => { s.units = v; },
          options: [['in', 'Inches', 'Show measurements in inches'], ['cm', 'cm', 'Show measurements in centimetres']] }),
        PB.check({ label: 'Snap to margins, centre and other images', key: 'snap', targets: S, tip: 'Smart snapping while dragging (hold Alt to disable temporarily)', get: s => s.snap, set: (s, v) => { s.snap = v; } }),
        PB.check({ label: 'Show grid', key: 'grid', targets: S, tip: 'Show a grid (images also snap to it when snapping is on)', get: s => s.grid, set: (s, v) => { s.grid = v; } }),
        PB.num({ label: 'Grid size', kind: 'len', key: 'gridSize', targets: S, min: 4.5, max: 288, tip: 'Grid spacing', get: s => s.gridSize, set: (s, v) => { s.gridSize = v; } }),
        PB.check({ label: 'Show padding on all images', key: 'showPadding', targets: S, tip: 'Dashed padding outline on every image', get: s => s.showPadding, set: (s, v) => { s.showPadding = v; } })),
      el('div', { class: 'row' }, PB.btn('⚙ More settings…', 'Units, snapping, nudge step, export resolution, caption defaults, storage', () => Settings.open(), 'btn')),
    );
  },
  setPreset(p, v) {
    p.preset = v;
    if (v === 'custom') return;
    const pr = PAGE_PRESETS[v];
    const land = p.orientation === 'landscape';
    p.w = land ? pr.h : pr.w; p.h = land ? pr.w : pr.h;
  },
};

/* ---------- Settings dialog ---------- */
const Settings = {
  open() {
    PB.into('modal');
    const S = () => [App.proj.settings];
    const s = App.proj.settings;
    const CS = () => [App.proj.settings.captionStyle];
    const storage = el('div', { class: 'small' }, 'Checking storage…');
    Store.describe().then(t => { storage.innerHTML = t; });
    const body = el('div', { class: 'col settings', style: { gap: '10px' } },
      el('h3', null, 'View'),
      PB.seg({ label: 'Units', key: 'units', targets: S, get: st => st.units, set: (st, v) => { st.units = v; }, options: [['in', 'Inches'], ['cm', 'cm']] }),
      el('div', { class: 'row wrap' },
        PB.check({ label: 'Snapping', key: 'snap', targets: S, tip: 'Snap while dragging (Alt disables)', get: st => st.snap, set: (st, v) => { st.snap = v; } }),
        PB.check({ label: 'Grid', key: 'grid', targets: S, tip: 'Show the grid', get: st => st.grid, set: (st, v) => { st.grid = v; } }),
        PB.check({ label: 'Show padding on all', key: 'showPadding', targets: S, tip: 'Dashed padding outlines on all images', get: st => st.showPadding, set: (st, v) => { st.showPadding = v; } })),
      PB.num({ label: 'Grid size', kind: 'len', key: 'gridSize', targets: S, min: 4.5, tip: 'Grid spacing', get: st => st.gridSize, set: (st, v) => { st.gridSize = v; } }),
      PB.num({ label: 'Nudge step', kind: 'len', key: 'nudge', targets: S, min: 0.25, tip: 'Arrow-key / D-pad step (Shift = 10×)', get: st => st.nudge, set: (st, v) => { st.nudge = v; } }),
      el('h3', null, 'Export'),
      PB.select({ label: 'Resolution', key: 'exportDpi', targets: S, tip: 'Pixels per inch of the pictures written to Word. 300 is print quality.',
        options: [['150', '150 DPI (small file)'], ['300', '300 DPI (print quality)'], ['600', '600 DPI (maximum)']], get: st => st.exportDpi, set: (st, v) => { st.exportDpi = +v; } }),
      PB.check({ label: 'Keep document headers/footers on the photo page', key: 'keepHeaders', targets: S,
        tip: 'When appending to a document: off = the photo page gets empty headers and footers; on = it continues the document\'s own', get: st => st.keepHeaders, set: (st, v) => { st.keepHeaders = v; } }),
      el('h3', null, 'Default caption style'),
      el('div', { class: 'row' },
        PB.select({ cls: 'fontsel grow', key: 'dcap-font', targets: CS, styleFromValue: true, tip: 'Default caption font',
          options: () => { const inst = FontDetect.installed(); const cur = App.proj.settings.captionStyle.font; const l = inst.map(f => [f, f, `font-family:"${f}"`]); if (!inst.includes(cur)) l.unshift([cur, cur + ' (not installed)']); return l; },
          get: c => c.font, set: (c, v) => { c.font = v; } }),
        PB.num({ kind: 'pt', key: 'dcap-size', targets: CS, min: 4, max: 144, step: 0.5, width: '58px', tip: 'Default caption size (pt)', get: c => c.size, set: (c, v) => { c.size = v; } }),
        PB.toggleBtn({ label: '<b>B</b>', icon: true, key: 'dcap-b', targets: CS, tip: 'Bold', get: c => c.bold, set: (c, v) => { c.bold = v; } }),
        PB.toggleBtn({ label: '<i>I</i>', icon: true, key: 'dcap-i', targets: CS, tip: 'Italic', get: c => c.italic, set: (c, v) => { c.italic = v; } })),
      PB.color({ label: 'Colour', key: 'dcap-color', targets: CS, tip: 'Default caption colour', get: c => c.color, set: (c, v) => { c.color = v; } }),
      PB.select({ label: 'Position', key: 'dcap-pos', targets: CS, tip: 'Default caption position',
        options: [['below', 'Below'], ['above', 'Above'], ['overlay-bottom', 'Overlay bottom'], ['overlay-top', 'Overlay top'], ['left', 'Left'], ['right', 'Right']], get: c => c.position, set: (c, v) => { c.position = v; } }),
      el('div', { class: 'small muted' }, 'New captions use this style. "Apply style to all captions" in the Selected tab also updates it.'),
      el('h3', null, 'Storage'),
      storage,
    );
    Modal.open({ title: '⚙ Settings', body, width: 460, buttons: [{ label: 'Close', cls: 'primary', value: true }], onClose: () => { PB.groups.modal = []; PB.into('selected'); PB.groups.selected = []; Panels.buildSelected(); } });
    PB.cur = 'selected';
  },
};

/* ---------- storage description (shared by settings + project menu) ---------- */
const Store = {
  async describe() {
    let used = '?', quota = '?', persisted = false;
    try { const e = await navigator.storage.estimate(); used = fmtBytes(e.usage || 0); quota = fmtBytes(e.quota || 0); } catch (e) { /* ignore */ }
    try { persisted = await navigator.storage.persisted(); } catch (e) { /* ignore */ }
    return `Using <b>${used}</b> of about ${quota} available to this page. ` + (persisted
      ? '<span style="color:#1d7d3c">Storage is persistent</span> — the browser will not clear it automatically.'
      : '<span style="color:#b3261e">Storage is not marked persistent</span> — the browser may clear it if the disk gets full.') +
      '<br>Clearing this browser\'s site data deletes your projects: use <b>Projects ▾ → Export backup</b> to keep a copy.';
  },
};
