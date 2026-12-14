/* ==========================================================================
   SECTION 06 — PAGE CANVAS: rendering, rulers, grid, zoom, selection,
   move / resize / rotate, smart snapping, marquee, drops, context menu
   ========================================================================== */
const Canvas = {
  S: 1,                    // CSS px per pt  (= zoom * 96/72)
  nodes: new Map(),        // item id -> {el, raster, sig, rendering}
  capNodes: new Map(),
  drag: null,
  dragPhotoId: null,
  rafPending: false,
  renderQueue: new Set(),
  renderActive: 0,

  init() {
    const desk = $('#desk');
    desk.addEventListener('pointerdown', e => this.onDown(e));
    desk.addEventListener('dblclick', e => this.onDbl(e));
    desk.addEventListener('contextmenu', e => this.onContext(e));
    // nothing on the page is natively draggable (library drops use dragover/drop below)
    desk.addEventListener('dragstart', e => e.preventDefault());
    desk.addEventListener('wheel', e => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const f = Math.exp(-e.deltaY * 0.0022);
      this.setZoom(App.zoom * f, { x: e.clientX, y: e.clientY });
    }, { passive: false });
    desk.addEventListener('scroll', () => this.drawRulers());
    new ResizeObserver(() => { if (App.zoomMode === 'fit') this.fit(); else this.drawRulers(); }).observe($('#deskWrap'));

    // library → page drops
    desk.addEventListener('dragover', e => this.onDragOver(e));
    desk.addEventListener('dragleave', e => { if (!desk.contains(e.relatedTarget)) this.clearDropHint(); });
    desk.addEventListener('drop', e => this.onDrop(e));

    // zoom controls
    $('#zoomSelect').onchange = e => { const v = e.target.value; if (v === 'fit') { App.zoomMode = 'fit'; this.fit(); } else if (v !== 'custom') this.setZoom(+v); };
    $('#btnZoomIn').onclick = () => this.stepZoom(1);
    $('#btnZoomOut').onclick = () => this.stepZoom(-1);

    Bus.on('changed', o => this.request(o && o.full));
    Bus.on('selection', () => this.drawOverlay());
  },

  /* ---------------- coordinates & zoom ---------------- */
  toPt(clientX, clientY) {
    const r = $('#page').getBoundingClientRect();
    return { x: (clientX - r.left) / this.S, y: (clientY - r.top) / this.S };
  },
  fit() {
    const d = $('#desk');
    const p = App.proj.page;
    const aw = d.clientWidth - 70, ah = d.clientHeight - 70;
    const z = clamp(Math.min(aw / (p.w * PX_PER_PT), ah / (p.h * PX_PER_PT)), 0.1, 4);
    App.zoomMode = 'fit';
    this.applyZoom(z);
  },
  setZoom(z, at) {
    z = clamp(z, 0.1, 4);
    const d = $('#desk');
    let anchor = null;
    if (at) { const pt = this.toPt(at.x, at.y); anchor = { pt, cx: at.x, cy: at.y }; }
    App.zoomMode = 'manual';
    this.applyZoom(z);
    if (anchor) {
      const r = $('#page').getBoundingClientRect();
      d.scrollLeft += (r.left + anchor.pt.x * this.S) - anchor.cx;
      d.scrollTop += (r.top + anchor.pt.y * this.S) - anchor.cy;
    }
  },
  stepZoom(dir) {
    const steps = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4];
    const z = App.zoom;
    const next = dir > 0 ? steps.find(s => s > z + 0.001) : [...steps].reverse().find(s => s < z - 0.001);
    this.setZoom(next || z);
  },
  applyZoom(z) {
    App.zoom = z;
    this.S = z * PX_PER_PT;
    const sel = $('#zoomSelect');
    const opt = Array.from(sel.options).find(o => o.value !== 'fit' && o.value !== 'custom' && Math.abs(+o.value - z) < 0.001);
    if (App.zoomMode === 'fit') sel.value = 'fit';
    else if (opt) sel.value = opt.value;
    else { const c = sel.querySelector('option[value=custom]'); c.textContent = Math.round(z * 100) + '%'; c.hidden = false; sel.value = 'custom'; }
    if (App.zoomMode === 'fit') { const c = sel.querySelector('option[value=custom]'); c.hidden = true; }
    sel.querySelector('option[value=fit]').textContent = App.zoomMode === 'fit' ? `Fit (${Math.round(z * 100)}%)` : 'Fit';
    this.drawAll(true);
  },

  /* ---------------- drawing ---------------- */
  request(full) {
    if (full) this._full = true;
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => { this.rafPending = false; const f = this._full; this._full = false; this.drawAll(f); });
  },
  drawAll(full) {
    if (!App.proj) return;
    const p = App.proj.page, S = this.S;
    const page = $('#page');
    page.style.width = p.w * S + 'px'; page.style.height = p.h * S + 'px';
    page.style.background = p.bg || '#fff';
    $('#pageHolder').style.width = p.w * S + 'px';
    const mg = $('#marginGuides'), m = p.margins;
    Object.assign(mg.style, { left: m.l * S + 'px', top: m.t * S + 'px', width: Math.max(0, p.w - m.l - m.r) * S + 'px', height: Math.max(0, p.h - m.t - m.b) * S + 'px' });
    this.drawGrid();
    this.drawItems(full);
    this.drawCaptions();
    this.drawTint();
    this.drawOverlay();
    this.drawRulers();
  },
  drawGrid() {
    const cv = $('#gridLayer'), st = App.proj.settings, p = App.proj.page, S = this.S;
    if (!st.grid) { cv.hidden = true; return; }
    cv.hidden = false;
    const dpr = devicePixelRatio || 1;
    cv.width = Math.round(p.w * S * dpr); cv.height = Math.round(p.h * S * dpr);
    const c = cv.getContext('2d');
    c.scale(dpr, dpr);
    const g = Math.max(4, st.gridSize);
    c.strokeStyle = 'rgba(26,115,232,.16)'; c.lineWidth = 1;
    c.beginPath();
    for (let x = g; x < p.w; x += g) { const X = Math.round(x * S) + 0.5; c.moveTo(X, 0); c.lineTo(X, p.h * S); }
    for (let y = g; y < p.h; y += g) { const Y = Math.round(y * S) + 0.5; c.moveTo(0, Y); c.lineTo(p.w * S, Y); }
    c.stroke();
  },
  itemSig(it) {
    const scale = this.rasterScale(it);
    return JSON.stringify([it.photoId, round(it.w, 2), round(it.h, 2), it.crop, it.rot90, it.flipH, it.flipV, it.straighten, it.adj, it.shape, it.border, it.shadow, round(scale, 3)]);
  },
  rasterScale(it) {
    const dpr = devicePixelRatio || 1;
    let s = this.S * dpr;
    const long = Math.max(it.w, it.h) * s;
    if (long > 2000) s *= 2000 / long;
    return s;
  },
  drawItems() {
    const layer = $('#itemsLayer'), S = this.S, proj = App.proj;
    const seen = new Set();
    const ordered = [];
    for (const it of proj.items) {
      seen.add(it.id);
      let n = this.nodes.get(it.id);
      if (!n) {
        const e = el('div', { class: 'item', 'data-id': it.id });
        n = { el: e, raster: null, sig: null };
        this.nodes.set(it.id, n);
      }
      const e = n.el;
      e.style.left = it.x * S + 'px'; e.style.top = it.y * S + 'px';
      e.style.width = it.w * S + 'px'; e.style.height = it.h * S + 'px';
      e.style.transform = it.rot ? `rotate(${it.rot}deg)` : '';
      const photo = App.photo(it.photoId);
      const dpi = Model.effDpi(it, photo);
      let badge = e.querySelector('.badge');
      if (dpi < 150) {
        if (!badge) { badge = el('span', { class: 'badge' }); e.append(badge); }
        badge.textContent = Math.round(dpi) + ' dpi';
        badge.title = `Low resolution: ${Math.round(dpi)} DPI at this size (150+ recommended)`;
      } else if (badge) badge.remove();
      let star = e.querySelector('.star');
      if (it.feature && !star) e.append(el('span', { class: 'star', text: '★' }));
      else if (!it.feature && star) star.remove();
      const out = Model.outsideMargins(it, proj.page);
      e.classList.toggle('is-out', out);
      // raster
      const sig = this.itemSig(it);
      if (n.raster) {
        // keep stretched preview while re-rendering
        const r = n.raster;
        r.style.left = r._ox * S + 'px'; r.style.top = r._oy * S + 'px';
        r.style.width = (r._w * it.w / r._iw) * S + 'px'; r.style.height = (r._h * it.h / r._ih) * S + 'px';
        r.style.left = (r._ox * it.w / r._iw) * S + 'px'; r.style.top = (r._oy * it.h / r._ih) * S + 'px';
      } else e.classList.add('placeholder');
      if (n.sig !== sig) { n.sig = sig; this.queueRender(it.id); }
      ordered.push(e);
    }
    for (const [id, n] of this.nodes) if (!seen.has(id)) { n.el.remove(); this.nodes.delete(id); }
    // z-order = DOM order
    let prev = null;
    for (const e of ordered) {
      if ((prev ? prev.nextSibling : layer.firstChild) !== e) {
        if (prev) prev.after(e); else layer.prepend(e);
      }
      prev = e;
    }
  },
  queueRender(id) {
    this.renderQueue.add(id);
    this.pumpRender();
  },
  pumpRender() {
    while (this.renderActive < 3 && this.renderQueue.size) {
      const id = this.renderQueue.values().next().value;
      this.renderQueue.delete(id);
      this.renderActive++;
      this.renderOne(id).catch(e => console.warn('render', e)).finally(() => { this.renderActive--; this.pumpRender(); });
    }
  },
  async renderOne(id) {
    const it = App.itemById(id), n = this.nodes.get(id);
    if (!it || !n) return;
    const sig = n.sig;
    const bmp = await Bitmaps.get(it.photoId);
    const it2 = App.itemById(id);
    if (!it2 || n.sig !== sig) return; // changed meanwhile; a newer render is queued
    const s = this.rasterScale(it2);
    const r = Render.renderItem(bmp, it2, s, {});
    let cv = n.raster;
    if (!cv) { cv = el('canvas', { class: 'raster' }); n.el.prepend(cv); n.raster = cv; n.el.classList.remove('placeholder'); }
    cv.width = r.canvas.width; cv.height = r.canvas.height;
    cv.getContext('bitmaprenderer').transferFromImageBitmap(r.canvas.transferToImageBitmap());
    cv._ox = r.ox; cv._oy = r.oy; cv._w = r.w; cv._h = r.h; cv._iw = it2.w; cv._ih = it2.h;
    const S = this.S;
    Object.assign(cv.style, { left: r.ox * S + 'px', top: r.oy * S + 'px', width: r.w * S + 'px', height: r.h * S + 'px' });
  },
  /** re-render now (await) — used by tests */
  async settle() {
    for (let i = 0; i < 200 && (this.renderQueue.size || this.renderActive || this.rafPending); i++) await sleep(30);
  },

  drawCaptions() {
    const layer = $('#captionsLayer'), S = this.S;
    const seen = new Set();
    for (const it of App.proj.items) {
      if (!Model.captionOn(it)) continue;
      seen.add(it.id);
      let n = this.capNodes.get(it.id);
      if (!n) { n = el('div', { class: 'caption', 'data-id': it.id }); this.capNodes.set(it.id, n); layer.append(n); }
      Captions.apply(n, it, S);
    }
    for (const [id, n] of this.capNodes) if (!seen.has(id)) { n.remove(); this.capNodes.delete(id); }
    this.placeCaptionEditor();
  },

  /* ---------------- inline caption editing (double-click a caption) ---------------- */
  capEdit: null,   // {id, ta, orig} while a caption is being typed into on the page
  editCaption(id) {
    const it = App.itemById(id);
    if (!it || !Model.captionOn(it)) return;
    if (window.AutoLayout && AutoLayout.previewing && AutoLayout.previewing()) {
      toast('Apply or cancel the Auto Layout preview before editing a caption.', 'warn');
      return;
    }
    if (this.capEdit) this.endCaptionEdit();
    if (App.sel.length !== 1 || App.sel[0] !== id) Editor.setSel([id]);
    // show the caption settings alongside, without taking focus from the page editor
    if (window.Panels) { Panels.show('selected'); Panels.focusCaption(false); }
    const ta = el('textarea', { class: 'cap-editor', spellcheck: 'true', 'aria-label': 'Caption text', 'data-id': id });
    ta.value = it.caption.text;
    this.capEdit = { id, ta, orig: it.caption.text };
    $('#captionsLayer').append(ta);
    ta.addEventListener('input', () => {
      const cur = App.itemById(id);
      if (!cur || !cur.caption) { this.endCaptionEdit(); return; }
      cur.caption.text = ta.value;
      this.drawAll(false);
      Bus.emit('live');
    });
    // Enter = new line (like the panel). Esc or Ctrl+Enter finishes; so does clicking anywhere else.
    ta.addEventListener('keydown', e => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault(); e.stopPropagation();
        $('#desk').focus({ preventScroll: true });   // blur → endCaptionEdit
        this.endCaptionEdit();
      }
    });
    ta.addEventListener('blur', () => this.endCaptionEdit());
    this.placeCaptionEditor();
    ta.focus({ preventScroll: true });
    ta.select();
  },
  /** keep the editor exactly over its caption (called on every redraw) */
  placeCaptionEditor() {
    const ed = this.capEdit;
    if (!ed) return;
    const it = App.itemById(ed.id);
    if (!it || !it.caption) { this.endCaptionEdit(); return; }
    const S = this.S, b = Captions.style(ed.ta, it, S);
    // TextMeasure.wrap breaks at 97% of the width: match it so lines wrap where they will on the page
    ed.ta.style.paddingRight = (b.inset + (b.w - b.inset * 2) * 0.03) * S + 'px';
    const n = this.capNodes.get(ed.id);
    if (n) n.style.visibility = 'hidden';
  },
  endCaptionEdit() {
    const ed = this.capEdit;
    if (!ed) return;
    this.capEdit = null;
    ed.ta.remove();
    const n = this.capNodes.get(ed.id);
    if (n) n.style.visibility = '';
    const it = App.itemById(ed.id);
    if (it && it.caption) {
      // erasing all the text removes the caption (its old text is kept for when it's turned back on)
      if (!String(it.caption.text || '').trim().length) { it.caption.text = ed.orig; it.caption.on = false; }
      History.seal(); History.commit('cap-text'); History.seal();
    }
    this.drawAll(false);
  },
  drawTint() {
    const layer = $('#tintLayer'), p = App.proj.page, m = p.margins, S = this.S;
    layer.replaceChildren();
    const bands = [
      { x: 0, y: 0, w: p.w, h: m.t }, { x: 0, y: p.h - m.b, w: p.w, h: m.b },
      { x: 0, y: m.t, w: m.l, h: p.h - m.t - m.b }, { x: p.w - m.r, y: m.t, w: m.r, h: p.h - m.t - m.b },
    ];
    for (const it of App.proj.items) {
      if (!Model.outsideMargins(it, p)) continue;
      const f = Model.footprint(it);
      for (const b of bands) {
        const x0 = Math.max(b.x, f.x), y0 = Math.max(b.y, f.y), x1 = Math.min(b.x + b.w, f.x + f.w), y1 = Math.min(b.y + b.h, f.y + f.h);
        // also tint parts beyond the page edge
        if (x1 > x0 && y1 > y0) layer.append(el('div', { class: 'outside-tint', style: { left: x0 * S + 'px', top: y0 * S + 'px', width: (x1 - x0) * S + 'px', height: (y1 - y0) * S + 'px' } }));
      }
    }
  },
  drawOverlay() {
    // Build the new overlay off-DOM and only swap it in when it differs, so the
    // handles under the pointer stay the same nodes across no-op redraws
    // (hover state, a grab that lands mid-redraw, tooltips).
    const host = $('#overlayLayer'), out = [];
    this._buildOverlay(out);
    const old = $$(':scope > .ov', host);
    if (old.length === out.length && old.every((c, i) => c.outerHTML === out[i].outerHTML)) return;
    // keep transient children (guides, marquee, hints, crop UI)
    for (const c of old) c.remove();
    host.append(...out);
  },
  _buildOverlay(out) {
    const ov = { append: (...n) => out.push(...n) }, S = this.S, proj = App.proj;
    if (!proj) return;
    const sel = App.selItems();
    const showAll = proj.settings.showPadding;
    const padFor = showAll ? proj.items : sel;
    for (const it of padFor) {
      const f = Model.footprint(it), pd = Model.effPadding(it, proj);
      ov.append(el('div', { class: 'ov pad-box' + (sel.includes(it) ? '' : ' global'), style: {
        left: (f.x - pd.l) * S + 'px', top: (f.y - pd.t) * S + 'px',
        width: Math.max(0, f.w + pd.l + pd.r) * S + 'px', height: Math.max(0, f.h + pd.t + pd.b) * S + 'px' } }));
    }
    // overlap warnings
    const bad = this.conflictSet();
    for (const it of proj.items) {
      const n = this.nodes.get(it.id);
      if (n) n.el.classList.toggle('overlap', bad.has(it.id));
    }
    if (App.mode === 'crop') return;
    for (const it of sel) {
      // every selected image gets the same box and handles as a single selection; a handle acts on its own image
      const box = el('div', { class: 'ov sel-box', 'data-id': it.id, style: {
        left: it.x * S + 'px', top: it.y * S + 'px', width: it.w * S + 'px', height: it.h * S + 'px',
        transform: it.rot ? `rotate(${it.rot}deg)` : '' } });
      if (!it.lockSize) for (const h of ['nw', 'ne', 'sw', 'se']) {
        const hx = h[1] === 'w' ? 0 : 100, hy = h[0] === 'n' ? 0 : 100;
        box.append(el('div', { class: 'handle ' + h, 'data-handle': h, style: { left: hx + '%', top: hy + '%' }, 'data-tip': 'Drag to resize (Shift: free aspect, Alt: no snapping)' }));
      }
      box.append(el('div', { class: 'rot-stem', style: { top: '-22px', height: '22px' } }));
      box.append(el('div', { class: 'handle rot', 'data-handle': 'rot', style: { left: '50%', top: '-24px' }, 'data-tip': 'Drag to rotate (Shift: 15° steps)' }));
      ov.append(box);
      if (Model.captionOn(it)) {
        const b = Model.captionBox(it);
        ov.append(el('div', { class: 'ov cap-box', style: { left: b.x * S + 'px', top: b.y * S + 'px', width: b.w * S + 'px', height: b.h * S + 'px' } }));
      }
    }
  },
  conflictSet() {
    const items = App.proj.items, out = new Set();
    if (items.length > 400) return out;
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      if (Model.conflicts(items[i], items[j], App.proj)) { out.add(items[i].id); out.add(items[j].id); }
    }
    return out;
  },
  drawRulers() {
    if (!App.proj) return;
    const top = $('#rulerTop'), left = $('#rulerLeft'), dpr = devicePixelRatio || 1;
    const u = App.units(), per = Units.ptPer(u), S = this.S;
    const pr = $('#page').getBoundingClientRect();
    $('#rulerCorner').textContent = Units.label(u);
    const draw = (cv, horiz) => {
      const r = cv.getBoundingClientRect();
      const L = horiz ? r.width : r.height, T = horiz ? r.height : r.width;
      cv.width = Math.round(L * dpr * (horiz ? 1 : 0) + T * dpr * (horiz ? 0 : 1));
      cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
      const c = cv.getContext('2d');
      c.scale(dpr, dpr);
      c.fillStyle = '#f4f4f1'; c.fillRect(0, 0, r.width, r.height);
      const origin = horiz ? pr.left - r.left : pr.top - r.top;
      const pageLen = (horiz ? App.proj.page.w : App.proj.page.h) * S;
      c.fillStyle = '#fff'; horiz ? c.fillRect(origin, 0, pageLen, T) : c.fillRect(0, origin, T, pageLen);
      // margins shading
      const m = App.proj.page.margins;
      c.fillStyle = 'rgba(26,115,232,.10)';
      if (horiz) { c.fillRect(origin, 0, m.l * S, T); c.fillRect(origin + pageLen - m.r * S, 0, m.r * S, T); }
      else { c.fillRect(0, origin, T, m.t * S); c.fillRect(0, origin + pageLen - m.b * S, T, m.b * S); }
      const unitPx = per * S;
      let sub = u === 'cm' ? 10 : 16;
      while (unitPx / sub < 5 && sub > 1) sub /= 2;
      let labelEvery = 1;
      while (unitPx * labelEvery < 34) labelEvery *= 2;
      c.strokeStyle = '#8b918d'; c.fillStyle = '#4b524e'; c.lineWidth = 1;
      c.font = '9px sans-serif';
      c.beginPath();
      const start = Math.floor(-origin / unitPx) - 1, end = Math.ceil((L - origin) / unitPx) + 1;
      for (let i = start; i <= end; i++) {
        for (let k = 0; k < sub; k++) {
          const pos = origin + (i + k / sub) * unitPx;
          if (pos < 0 || pos > L) continue;
          const len = k === 0 ? T * 0.6 : (k % (sub / 2) === 0 ? T * 0.4 : (k % (sub / 4) === 0 ? T * 0.28 : T * 0.16));
          const P = Math.round(pos) + 0.5;
          if (horiz) { c.moveTo(P, T); c.lineTo(P, T - len); } else { c.moveTo(T, P); c.lineTo(T - len, P); }
        }
        const pos = origin + i * unitPx;
        if (i % labelEvery === 0 && pos >= 0 && pos <= L) {
          if (horiz) c.fillText(String(i), pos + 2, 9);
          else { c.save(); c.translate(9, pos + 2); c.rotate(-Math.PI / 2); c.textAlign = 'right'; c.fillText(String(i), 0, 0); c.restore(); }
        }
      }
      c.stroke();
      // selection extents
      const sel = App.selItems();
      if (sel.length) {
        const b = this.groupBox(sel);
        c.fillStyle = 'rgba(26,115,232,.28)';
        if (horiz) c.fillRect(origin + b.x * S, T - 4, b.w * S, 4); else c.fillRect(T - 4, origin + b.y * S, 4, b.h * S);
      }
    };
    draw(top, true); draw(left, false);
  },
  groupBox(items, useFootprint) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of items) {
      const b = useFootprint ? Model.footprint(it) : Model.bbox(it);
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  },
  flash(id) {
    const n = this.nodes.get(id);
    if (!n) return;
    n.el.classList.remove('flash'); void n.el.offsetWidth; n.el.classList.add('flash');
    n.el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  },

  /* ---------------- guides ---------------- */
  showGuides(guides) {
    const ov = $('#overlayLayer'), S = this.S, p = App.proj.page;
    for (const g of $$(':scope > .guide', ov)) g.remove();
    for (const g of guides || []) {
      if (g.axis === 'x') ov.append(el('div', { class: 'guide v', style: { left: g.v * S + 'px', top: 0, height: p.h * S + 'px' } }));
      else ov.append(el('div', { class: 'guide h', style: { top: g.v * S + 'px', left: 0, width: p.w * S + 'px' } }));
    }
  },

  /* ---------------- snapping ----------------
     Moving box G (footprint) snaps its edges/center to: margins, page center, grid,
     other footprints' edges/centers, and to "gap" positions that respect padding (sum of facing paddings). */
  snapTargets(excludeIds, pad) {
    const proj = App.proj, p = proj.page, m = p.margins;
    const X = [], Y = [];
    X.push({ v: m.l, any: true }, { v: p.w - m.r, any: true }, { v: p.w / 2, any: true });
    Y.push({ v: m.t, any: true }, { v: p.h - m.b, any: true }, { v: p.h / 2, any: true });
    for (const it of proj.items) {
      if (excludeIds.has(it.id)) continue;
      const f = Model.footprint(it), pb = Model.effPadding(it, proj);
      X.push({ v: f.x, any: true }, { v: f.x + f.w, any: true }, { v: f.x + f.w / 2, any: true });
      Y.push({ v: f.y, any: true }, { v: f.y + f.h, any: true }, { v: f.y + f.h / 2, any: true });
      X.push({ v: f.x - (pad.r + pb.l), edge: 'x1', span: [f.y, f.y + f.h] }, { v: f.x + f.w + (pad.l + pb.r), edge: 'x0', span: [f.y, f.y + f.h] });
      Y.push({ v: f.y - (pad.b + pb.t), edge: 'y1', span: [f.x, f.x + f.w] }, { v: f.y + f.h + (pad.t + pb.b), edge: 'y0', span: [f.x, f.x + f.w] });
    }
    return { X, Y };
  },
  snapAxis(lines /* {x0,xc,x1} */, targets, T, cross /* [a,b] range on the other axis */) {
    let best = null;
    for (const t of targets) {
      if (t.span && cross && (cross[1] < t.span[0] - 40 || cross[0] > t.span[1] + 40)) continue;
      for (const k of ['0', 'c', '1']) {
        if (t.edge && t.edge.slice(1) !== k) continue;
        const d = t.v - lines[k];
        if (Math.abs(d) <= T && (!best || Math.abs(d) < Math.abs(best.d) - 1e-6)) best = { d, v: t.v };
      }
    }
    return best;
  },
  snapBox(G, excludeIds, pad, opts = {}) {
    const st = App.proj.settings;
    const T = 6 / this.S;
    const tg = this.snapTargets(excludeIds, pad);
    if (st.grid) {
      const g = st.gridSize;
      for (let v = 0; v <= App.proj.page.w; v += g) tg.X.push({ v, any: true });
      for (let v = 0; v <= App.proj.page.h; v += g) tg.Y.push({ v, any: true });
    }
    const out = { dx: 0, dy: 0, guides: [] };
    const lx = { 0: G.x, c: G.x + G.w / 2, 1: G.x + G.w };
    const ly = { 0: G.y, c: G.y + G.h / 2, 1: G.y + G.h };
    if (opts.only) { for (const k of ['0', 'c', '1']) { if (!opts.only.x.includes(k)) lx[k] = NaN; if (!opts.only.y.includes(k)) ly[k] = NaN; } }
    const bx = opts.noX ? null : this.snapAxis(lx, tg.X, T, [G.y, G.y + G.h]);
    const by = opts.noY ? null : this.snapAxis(ly, tg.Y, T, [G.x, G.x + G.w]);
    if (bx) { out.dx = bx.d; out.guides.push({ axis: 'x', v: bx.v }); }
    if (by) { out.dy = by.d; out.guides.push({ axis: 'y', v: by.v }); }
    return out;
  },

  /* ---------------- pointer interaction ---------------- */
  hit(e) {
    const t = e.target;
    const h = t.closest('.handle[data-handle]');
    if (h) { const b = h.closest('.sel-box[data-id]'); return { kind: 'handle', handle: h.dataset.handle, id: b ? b.dataset.id : null }; }
    const c = t.closest('.caption');
    if (c) return { kind: 'caption', id: c.dataset.id };
    const it = t.closest('.item');
    if (it) return { kind: 'item', id: it.dataset.id };
    return { kind: 'empty' };
  },
  onDown(e) {
    if (e.target.closest('.cap-editor')) return;   // clicks inside the inline caption editor place the caret
    if (e.button !== 0) return;
    if (App.mode === 'crop' && window.CropUI && CropUI.onDown(e)) return;
    const desk = $('#desk');
    // Block the browser's own mousedown handling (text selection / native drag of an
    // existing selection). Some Chromium builds (e.g. Brave) start a native drag when the
    // press lands inside a selection, which fires pointercancel and ends our move after ~1px.
    // Clicks on the desk's own scrollbars keep their default behaviour.
    const onScrollbar = e.target === desk && (e.offsetX >= desk.clientWidth || e.offsetY >= desk.clientHeight);
    if (!onScrollbar) { e.preventDefault(); const s = getSelection(); if (s && s.rangeCount) s.removeAllRanges(); }
    desk.focus({ preventScroll: true });
    const h = this.hit(e);
    const pt = this.toPt(e.clientX, e.clientY);
    if (h.kind === 'handle') {
      const it = (h.id && App.itemById(h.id)) || App.primary();
      if (!it) return;
      if (h.handle === 'rot') this.startRotate(e, it, pt);
      else this.startResize(e, it, h.handle, pt);
      return;
    }
    if (h.kind === 'caption') {
      const it = App.itemById(h.id);
      if (!App.sel.includes(h.id)) Editor.setSel([h.id]);
      this.startCaptionDrag(e, it, pt);
      return;
    }
    if (h.kind === 'item') {
      const id = h.id;
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (App.sel.includes(id)) { Editor.setSel(App.sel.filter(x => x !== id)); return; }
        Editor.setSel([...App.sel, id]);
      } else if (!App.sel.includes(id)) Editor.setSel([id]);
      else if (App.sel[0] !== id) Editor.setSel([id, ...App.sel.filter(x => x !== id)]);
      this.startMove(e, pt);
      return;
    }
    // empty → marquee
    if (!(e.shiftKey || e.ctrlKey || e.metaKey)) Editor.setSel([]);
    this.startMarquee(e, pt);
  },
  capture(e, move, up) {
    // Capture on the stable desk element: handles/items are re-rendered during drags,
    // and a detached element silently loses pointer capture.
    const tgt = $('#desk'), pid = e.pointerId;
    try { tgt.setPointerCapture(pid); } catch (_) { /* */ }
    const mv = ev => { if (ev.pointerId === pid) move(ev); };
    const fin = ev => {
      if (ev && ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', fin); window.removeEventListener('pointercancel', fin);
      try { tgt.releasePointerCapture(pid); } catch (_) { /* */ }
      this.drag = null;
      this.showGuides([]);
      up(ev);
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', fin); window.addEventListener('pointercancel', fin);
    this.drag = { fin };
  },
  startMove(e, pt0) {
    const items = App.selItems();
    const movable = items.filter(i => !i.lockPos);
    if (!movable.length) {
      if (items.length) toast('Position is locked for this image (unlock it in the Selected panel).');
      return;
    }
    const orig = new Map(movable.map(i => [i.id, { x: i.x, y: i.y }]));
    const G0 = this.groupBox(movable, true);
    const ex = new Set(movable.map(i => i.id));
    const pad = Model.effPadding(App.primary() && !App.primary().lockPos ? App.primary() : movable[0], App.proj);
    let moved = false;
    this.capture(e, ev => {
      const pt = this.toPt(ev.clientX, ev.clientY);
      let dx = pt.x - pt0.x, dy = pt.y - pt0.y;
      if (!moved && Math.hypot(dx, dy) * this.S < 3) return;
      moved = true;
      let guides = [];
      if (App.proj.settings.snap && !ev.altKey) {
        const s = this.snapBox({ x: G0.x + dx, y: G0.y + dy, w: G0.w, h: G0.h }, ex, pad);
        dx += s.dx; dy += s.dy; guides = s.guides;
      }
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      for (const it of movable) { const o = orig.get(it.id); it.x = o.x + dx; it.y = o.y + dy; }
      this.showGuides(guides);
      this.drawAll(false);
      Bus.emit('live');
    }, () => {
      if (moved) { History.seal(); History.commit('move'); History.seal(); }
    });
  },
  startResize(e, it, handle, pt0) {
    if (it.lockSize) return;
    const o = { x: it.x, y: it.y, w: it.w, h: it.h, crop: { ...it.crop } };
    const a = deg2rad(it.rot || 0), cos = Math.cos(a), sin = Math.sin(a);
    const sx = handle[1] === 'e' ? 1 : -1, sy = handle[0] === 's' ? 1 : -1;
    // anchor = opposite corner, in page coords
    const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
    const ax = cx + (-sx * o.w / 2) * cos - (-sy * o.h / 2) * sin;
    const ay = cy + (-sx * o.w / 2) * sin + (-sy * o.h / 2) * cos;
    const photo = App.photo(it.photoId);
    const minS = Math.max(9, Model.minSizeOf(it, App.proj));
    const aspect = o.w / o.h;
    let warned = false;
    this.capture(e, ev => {
      const pt = this.toPt(ev.clientX, ev.clientY);
      // vector from anchor to pointer in local axes
      const vx = pt.x - ax, vy = pt.y - ay;
      let lw = (vx * cos + vy * sin) * sx, lh = (-vx * sin + vy * cos) * sy;
      const free = ev.shiftKey || !it.lockAspect;
      let guides = [];
      if (!free) {
        // project onto the diagonal for a smooth aspect-locked resize
        const k = (lw * aspect + lh) / (aspect * aspect + 1);
        lh = k; lw = k * aspect;
      }
      // snapping (unrotated only): snap moving edges
      if (!it.rot && App.proj.settings.snap && !ev.altKey) {
        const x0 = sx > 0 ? ax : ax - lw, y0 = sy > 0 ? ay : ay - lh;
        const s = this.snapBox({ x: x0, y: y0, w: lw, h: lh }, new Set([it.id]), Model.effPadding(it, App.proj),
          { only: { x: [sx > 0 ? '1' : '0'], y: [sy > 0 ? '1' : '0'] } });
        if (free) { lw += s.dx * sx; lh += s.dy * sy; guides = s.guides; }
        else if (s.guides.length) {
          // pick the closer snap, keep aspect
          const useX = s.guides.some(g => g.axis === 'x') && (!s.guides.some(g => g.axis === 'y') || Math.abs(s.dx) <= Math.abs(s.dy));
          if (useX) { lw += s.dx * sx; lh = lw / aspect; guides = s.guides.filter(g => g.axis === 'x'); }
          else { lh += s.dy * sy; lw = lh * aspect; guides = s.guides.filter(g => g.axis === 'y'); }
        }
      }
      // minimum size (shorter side)
      if (Math.min(lw, lh) < minS) {
        if (!warned && Math.min(lw, lh) < minS - 1) { warned = true; toast(`Minimum image size is ${Units.fmtL(minS, App.units())} (change it in Settings or the Selected panel).`); }
        if (free) { lw = Math.max(lw, minS); lh = Math.max(lh, minS); }
        else { const f = minS / Math.min(lw, lh); lw *= f; lh *= f; }
      }
      it.w = lw; it.h = lh;
      const ncx = ax + (sx * lw / 2) * cos - (sy * lh / 2) * sin;
      const ncy = ay + (sx * lw / 2) * sin + (sy * lh / 2) * cos;
      it.x = ncx - lw / 2; it.y = ncy - lh / 2;
      if (free && photo) it.crop = Model.fitCrop({ ...it, crop: o.crop }, photo, lw / lh, o.crop);
      this.showGuides(guides);
      this.drawAll(false);
      Bus.emit('live');
    }, () => { History.seal(); History.commit('resize'); History.seal(); });
  },
  startRotate(e, it, pt0) {
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    const a0 = Math.atan2(pt0.y - cy, pt0.x - cx) * 180 / Math.PI;
    const r0 = it.rot || 0;
    this.capture(e, ev => {
      const pt = this.toPt(ev.clientX, ev.clientY);
      let r = r0 + Math.atan2(pt.y - cy, pt.x - cx) * 180 / Math.PI - a0;
      r = ((r + 180) % 360 + 360) % 360 - 180;
      if (ev.shiftKey) r = Math.round(r / 15) * 15;
      else for (const s of [-180, -90, 0, 90, 180]) if (Math.abs(r - s) < 3) r = s;
      if (r === -180) r = 180;
      it.rot = round(r, 2);
      this.drawAll(false);
      Bus.emit('live');
    }, () => { History.seal(); History.commit('rotate'); History.seal(); });
  },
  startCaptionDrag(e, it, pt0) {
    const c = it.caption;
    const o = { dx: c.dx || 0, dy: c.dy || 0 };
    let moved = false;
    this.capture(e, ev => {
      const pt = this.toPt(ev.clientX, ev.clientY);
      const dx = pt.x - pt0.x, dy = pt.y - pt0.y;
      if (!moved && Math.hypot(dx, dy) * this.S < 3) return;
      moved = true;
      c.dx = round(o.dx + dx, 2); c.dy = round(o.dy + dy, 2);
      // snap back to the preset anchor when close
      if (Math.hypot(c.dx, c.dy) < 4 / this.S * 1.5) { c.dx = 0; c.dy = 0; }
      this.drawAll(false);
      Bus.emit('live');
    }, () => { if (moved) { History.seal(); History.commit('caption-move'); History.seal(); } });
  },
  startMarquee(e, pt0) {
    const ov = $('#overlayLayer'), S = this.S;
    const mq = el('div', { class: 'marquee' });
    const base = [...App.sel];
    let shown = false;
    this.capture(e, ev => {
      const pt = this.toPt(ev.clientX, ev.clientY);
      const x0 = Math.min(pt.x, pt0.x), y0 = Math.min(pt.y, pt0.y), x1 = Math.max(pt.x, pt0.x), y1 = Math.max(pt.y, pt0.y);
      if (!shown) { if (Math.hypot(pt.x - pt0.x, pt.y - pt0.y) * S < 4) return; ov.append(mq); shown = true; }
      Object.assign(mq.style, { left: x0 * S + 'px', top: y0 * S + 'px', width: (x1 - x0) * S + 'px', height: (y1 - y0) * S + 'px' });
      const hits = App.proj.items.filter(it => { const b = Model.bbox(it); return b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0; }).map(i => i.id);
      Editor.setSel([...new Set([...base, ...hits])]);
    }, () => { mq.remove(); });
  },
  onDbl(e) {
    // Presses capture the pointer on #desk, so dblclick is targeted at the desk itself:
    // hit-test what is actually under the cursor.
    const t = document.elementFromPoint(e.clientX, e.clientY) || e.target;
    if (t.closest('.cap-editor')) return;
    const h = this.hit({ target: t });
    if (h.kind === 'item' && window.CropUI) CropUI.enter(h.id);
    if (h.kind === 'caption') this.editCaption(h.id);
  },
  onContext(e) {
    if (e.target.closest('.cap-editor')) return;   // native menu (cut / copy / paste / spelling)
    e.preventDefault();
    const h = this.hit(e);
    if (h.kind === 'item' || h.kind === 'caption') { if (!App.sel.includes(h.id)) Editor.setSel([h.id]); }
    const sel = App.selItems(), n = sel.length, it = sel[0];
    const pt = this.toPt(e.clientX, e.clientY);
    const entries = n ? [
      { label: 'Crop…', key: 'C / dbl-click', action: () => CropUI.enter(it.id), disabled: n !== 1 },
      { label: 'Rotate 90° right', key: ']', action: () => Editor.rot90(1) },
      { label: 'Rotate 90° left', key: '[', action: () => Editor.rot90(-1) },
      { label: it.caption && it.caption.on ? 'Edit caption' : 'Add caption', action: () => Editor.captionFor(it) , disabled: n !== 1 },
      { label: it.feature ? 'Unfeature' : '★ Feature (larger in collage)', action: () => Editor.toggle('feature') },
      '-',
      { label: 'Bring to front', key: 'Ctrl+Shift+]', action: () => Editor.zorder('front') },
      { label: 'Bring forward', key: 'Ctrl+]', action: () => Editor.zorder('forward') },
      { label: 'Send backward', key: 'Ctrl+[', action: () => Editor.zorder('backward') },
      { label: 'Send to back', key: 'Ctrl+Shift+[', action: () => Editor.zorder('back') },
      '-',
      { label: 'Swap the two images', key: 'W', action: () => Editor.swap(), disabled: n !== 2 },
      { label: 'Center on page horizontally', action: () => Editor.centerOnPage('h') },
      { label: 'Center on page vertically', action: () => Editor.centerOnPage('v') },
      { label: (it.lockPos ? 'Unlock' : 'Lock') + ' position', action: () => Editor.toggle('lockPos') },
      { label: (it.lockSize ? 'Unlock' : 'Lock') + ' size', action: () => Editor.toggle('lockSize') },
      '-',
      { label: n > 1 ? `Auto Layout these ${n}` : 'Auto Layout…', action: () => { Panels.show('layout'); } },
      { label: n > 1 ? `Remove ${n} images from page` : 'Remove from page', key: 'Del', action: () => Editor.removeItems(App.sel.slice()) },
    ] : [
      { label: 'Select all', key: 'Ctrl+A', action: () => Editor.setSel(App.proj.items.map(i => i.id)), disabled: !App.proj.items.length },
      { label: 'Add next photo here', action: () => { const p = App.proj.photos.find(p => !Library.isAdded(p.id)); if (p) Editor.addPhotoAt(p.id, pt.x, pt.y); }, disabled: !App.proj.photos.some(p => !Library.isAdded(p.id)) },
      { label: 'Auto Layout…', action: () => Panels.show('layout') },
      { label: 'Page setup…', action: () => Panels.show('page') },
      { label: (App.proj.settings.grid ? 'Hide' : 'Show') + ' grid', key: "Ctrl+'", action: () => Editor.setSetting('grid', !App.proj.settings.grid) },
    ];
    Menu.open(e.clientX, e.clientY, entries);
  },

  /* ---------------- drag & drop from library ---------------- */
  onDragOver(e) {
    const types = e.dataTransfer.types;
    if (!types.includes('application/x-cls-photo')) return;
    e.preventDefault();
    e.stopPropagation();
    const pid = this.dragPhotoId;
    const pt = this.toPt(e.clientX, e.clientY);
    const S = this.S, ov = $('#overlayLayer');
    let hint = $('.drop-hint', ov);
    for (const n of $$('.item.replace-target')) n.classList.remove('replace-target');
    const overItem = this.itemAt(pt);
    if (e.altKey && overItem) {
      e.dataTransfer.dropEffect = 'copy';
      this.nodes.get(overItem.id).el.classList.add('replace-target');
      if (hint) hint.remove();
      return;
    }
    e.dataTransfer.dropEffect = 'copy';
    if (!pid || Library.isAdded(pid)) { if (hint) hint.remove(); return; }
    const sz = Editor.defaultSize(App.photo(pid));
    if (!hint) { hint = el('div', { class: 'drop-hint' }); ov.append(hint); }
    Object.assign(hint.style, { left: (pt.x - sz.w / 2) * S + 'px', top: (pt.y - sz.h / 2) * S + 'px', width: sz.w * S + 'px', height: sz.h * S + 'px' });
  },
  clearDropHint() {
    const h = $('#overlayLayer .drop-hint'); if (h) h.remove();
    for (const n of $$('.item.replace-target')) n.classList.remove('replace-target');
  },
  itemAt(pt) {
    const items = App.proj.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      // inverse-rotate point into item frame
      const cx = it.x + it.w / 2, cy = it.y + it.h / 2, a = -deg2rad(it.rot || 0);
      const dx = pt.x - cx, dy = pt.y - cy;
      const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
      if (Math.abs(lx) <= it.w / 2 && Math.abs(ly) <= it.h / 2) return it;
    }
    return null;
  },
  onDrop(e) {
    const pid = e.dataTransfer.getData('application/x-cls-photo');
    if (!pid) return;
    e.preventDefault();
    e.stopPropagation();
    this.clearDropHint();
    const pt = this.toPt(e.clientX, e.clientY);
    const over = this.itemAt(pt);
    if (e.altKey && over) { Editor.replacePhoto(over.id, pid); return; }
    if (Library.isAdded(pid)) { Editor.selectPhoto(pid); return; }
    Editor.addPhotoAt(pid, pt.x, pt.y);
  },
};

/* ---------------- caption helpers (shared screen/print) ---------------- */
const Captions = {
  cssShadow(c, S) {
    const parts = [];
    if (c.outline) {
      const w = Math.max(0.6, c.size * 0.06) * S, col = Captions.contrast(c.color);
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) parts.push(`${x * w}px ${y * w}px 0 ${col}`);
    }
    if (c.shadow) parts.push(`${c.size * 0.06 * S}px ${c.size * 0.08 * S}px ${c.size * 0.12 * S}px rgba(0,0,0,.55)`);
    return parts.join(',') || 'none';
  },
  /** Style a caption node for item `it` at S px per pt (shared by the canvas and print). */
  apply(n, it, S) {
    const b = Captions.style(n, it, S);
    const html = b.lines.map(l => `<span class="ctext">${escHtml(l) || '&#8203;'}</span>`).join('');
    if (n._html !== html) { n.innerHTML = html; n._html = html; }
    return n;
  },
  /** position, size and text styling only; returns the caption box */
  style(n, it, S) {
    const c = it.caption, b = Model.captionBox(it);
    Object.assign(n.style, {
      left: b.x * S + 'px', top: b.y * S + 'px', width: b.w * S + 'px', height: b.h * S + 'px',
      padding: b.inset * S + 'px',
      font: TextMeasure.font(c, c.size * S),
      lineHeight: b.lineH * S + 'px',
      color: c.color, textAlign: c.align,
      textDecoration: c.underline ? 'underline' : 'none',
      background: c.bg && c.bg.on ? rgba(c.bg.color, c.bg.opacity) : 'transparent',
      textShadow: Captions.cssShadow(c, S),
      boxSizing: 'border-box',
    });
    return b;
  },
  contrast(hex) {
    const c = hexToRgb(hex);
    return (c.r * 0.299 + c.g * 0.587 + c.b * 0.114) > 140 ? '#000000' : '#ffffff';
  },
};

/* ==========================================================================
   EDITOR ACTIONS — every user-level change, all undoable
   ========================================================================== */
const Editor = {
  setSel(ids) {
    const same = ids.length === App.sel.length && ids.every((v, i) => v === App.sel[i]);
    App.sel = ids.filter(id => App.itemById(id));
    if (same) return;
    Bus.emit('selection');
    if (App.sel.length && window.Panels) Panels.autoSwitch();
  },
  selectPhoto(pid) {
    const it = Library.itemFor(pid);
    if (!it) return;
    this.setSel([it.id]);
    Canvas.flash(it.id);
  },
  defaultSize(photo) {
    const proj = App.proj, cr = Model.contentRect(proj.page);
    const a = photo && photo.w ? photo.w / photo.h : 1.5;
    const long = Math.max(Math.min(cr.w, cr.h) * 0.42, 36);
    let w = a >= 1 ? long : long * a, h = a >= 1 ? long / a : long;
    const minS = proj.settings.minSize;
    if (Math.min(w, h) < minS) { const f = minS / Math.min(w, h); w *= f; h *= f; }
    return { w, h };
  },
  /** find a free spot (no padding conflicts) for a w×h item inside the margins */
  freeSpot(w, h, near) {
    const proj = App.proj, cr = Model.contentRect(proj.page);
    const probe = { ...defaultItem({ id: '_' }, 0, 0, w, h) };
    const step = Math.max(9, Math.min(w, h) / 4);
    let best = null;
    for (let y = cr.y; y + h <= cr.y + cr.h + 0.01; y += step) {
      for (let x = cr.x; x + w <= cr.x + cr.w + 0.01; x += step) {
        probe.x = x; probe.y = y;
        if (proj.items.some(o => Model.conflicts(probe, o, proj))) continue;
        const d = near ? Math.hypot(x + w / 2 - near.x, y + h / 2 - near.y) : (y * 10000 + x);
        if (!best || d < best.d) best = { x, y, d };
        if (!near) return best;
      }
    }
    return best;
  },
  addPhotoAt(pid, x, y, opts = {}) {
    const photo = App.photo(pid);
    if (!photo) return null;
    if (Library.isAdded(pid)) { this.selectPhoto(pid); toast('That photo is already on the page — each photo can be placed once.'); return null; }
    const sz = this.defaultSize(photo);
    let px, py;
    if (x == null) {
      const spot = this.freeSpot(sz.w, sz.h);
      const cr = Model.contentRect(App.proj.page);
      if (spot) { px = spot.x; py = spot.y; } else { px = cr.x + (cr.w - sz.w) / 2 + (Math.random() - 0.5) * 36; py = cr.y + (cr.h - sz.h) / 2 + (Math.random() - 0.5) * 36; }
    } else { px = x - sz.w / 2; py = y - sz.h / 2; }
    const it = defaultItem(photo, round(px, 2), round(py, 2), round(sz.w, 2), round(sz.h, 2));
    it.crop = { x: 0, y: 0, w: 1, h: 1 };
    App.proj.items.push(it);
    if (!opts.noCommit) {
      History.seal();
      History.commit('add');
      this.setSel([it.id]);
    }
    return it;
  },
  addAllToPage() {
    const todo = App.proj.photos.filter(p => !Library.isAdded(p.id));
    if (!todo.length) { toast('Every photo in the library is already on the page.'); return; }
    const sorted = LibraryUI.sorted(todo);
    const ids = [];
    for (const p of sorted) { const it = this.addPhotoAt(p.id, null, null, { noCommit: true }); if (it) ids.push(it.id); }
    if (window.AutoLayout) {
      const res = AutoLayout.quickApply({ newIds: ids });
      History.seal(); History.commit('add-all'); History.seal();
      toast(`Placed ${ids.length} photo${ids.length > 1 ? 's' : ''} and arranged the page with Auto Layout${res && res.note ? ' — ' + res.note : ''}. Fine-tune in the Auto Layout tab.`, 'ok', 5000);
    } else { History.seal(); History.commit('add-all'); }
    this.setSel([]);
  },
  removeItems(ids) {
    if (!ids.length) return;
    const set = new Set(ids);
    const locked = App.proj.items.filter(i => set.has(i.id));
    if (!locked.length) return;
    App.proj.items = App.proj.items.filter(i => !set.has(i.id));
    App.sel = App.sel.filter(id => !set.has(id));
    History.seal(); History.commit('remove'); History.seal();
    Bus.emit('selection');
    toast(`${locked.length} image${locked.length > 1 ? 's' : ''} returned to "Not added yet".`);
  },
  replacePhoto(itemId, pid) {
    const it = App.itemById(itemId);
    const photo = App.photo(pid);
    if (!it || !photo) return;
    if (it.photoId === pid) return;
    const other = Library.itemFor(pid);
    if (other) {
      // the new photo is already placed elsewhere: swap the two photos between the frames
      other.photoId = it.photoId;
      other.crop = Model.fitCrop({ ...other, crop: { x: 0, y: 0, w: 1, h: 1 } }, App.photo(other.photoId), other.w / other.h);
    }
    const oldName = (App.photo(it.photoId) || {}).name;
    it.photoId = pid;
    it.crop = Model.fitCrop({ ...it, crop: { x: 0, y: 0, w: 1, h: 1 } }, photo, it.w / it.h);
    History.seal(); History.commit('replace'); History.seal();
    this.setSel([it.id]);
    Canvas.flash(it.id);
    toast(other ? `Swapped photos between two frames.` : `Replaced ${oldName || 'photo'} with ${photo.name}; the old photo is back in "Not added yet".`);
  },
  swap() {
    const s = App.selItems();
    if (s.length !== 2) { toast('Select exactly two images to swap them.'); return; }
    const [a, b] = s;
    if (a.lockPos || b.lockPos) { toast('One of the images has its position locked.'); return; }
    // a swap takes effect at once, even in the Auto Layout tab: keep any layout waiting for Apply,
    // make the swap its own undo step, then restart the tab's session so nothing is left to Apply
    AutoLayout.keep(true);
    this.swapFit(a, b);
    History.seal(); History.commit('swap'); History.seal();
    AutoLayout.rebase();
  },
  /** Swap two images by their centres, then size each one to its new spot:
      from the spot's centre, look out on all four sides for the nearest neighbour edge (one padding +
      the neighbour's padding away); those limits form a box, and the image is scaled (keeping its shape)
      to the largest size that fits in it, centred in the box. A side with no neighbour uses that edge
      of the image that was in the spot before. Rotated or size-locked images are only moved. */
  swapFit(a, b) {
    const P = App.proj, tol = 0.25, cr = Model.contentRect(P.page);
    const box = it => ({ x: it.x, y: it.y, w: it.w, h: it.h });
    const ba = box(a), bb = box(b);
    const fa = Model.footprint(a), fb = Model.footprint(b);
    // swap by centre locations, each keeping its own size for now
    const centre = (it, T) => { it.x = round(T.x + T.w / 2 - it.w / 2, 3); it.y = round(T.y + T.h / 2 - it.h / 2, 3); };
    centre(a, bb); centre(b, ba);
    // the spot each image moves into: its centre, and the previous occupant's footprint (fallback limits)
    const slot = new Map([[a, { c: { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 }, F: fb }], [b, { c: { x: ba.x + ba.w / 2, y: ba.y + ba.h / 2 }, F: fa }]]);
    const done = new Set();
    const fit = it => {
      if (it.rot || it.lockSize || !(it.w > 0 && it.h > 0)) return;
      const { c, F: S } = slot.get(it), other = it === a ? b : a;
      const pi = Model.effPadding(it, P), asp = it.w / it.h;
      // caption space outside the image box keeps its size
      const f0 = Model.footprint(it);
      const ins = { l: it.x - f0.x, t: it.y - f0.y, r: f0.x + f0.w - (it.x + it.w), b: f0.y + f0.h - (it.y + it.h) };
      const obs = P.items.filter(o => o !== it && o !== other).map(o => ({ F: Model.footprint(o), p: Model.effPadding(o, P) }));
      // until the partner is placed, it stands in this image's old spot
      obs.push({ F: done.has(other) ? Model.footprint(other) : (it === a ? fa : fb), p: Model.effPadding(other, P) });
      let lim = { x0: -Infinity, x1: Infinity, y0: -Infinity, y1: Infinity }, R = { x0: f0.x, y0: f0.y, x1: f0.x + f0.w, y1: f0.y + f0.h };
      for (let pass = 0; pass < 8; pass++) {
        // nearest padded edge on each side, among neighbours level with the image's current extent
        let L = null, Rt = null, T = null, B = null;
        for (const { F, p } of obs) {
          const vert = F.y < R.y1 + pi.b + p.t - tol && F.y + F.h > R.y0 - p.b - pi.t + tol;
          const horz = F.x < R.x1 + pi.r + p.l - tol && F.x + F.w > R.x0 - p.r - pi.l + tol;
          if (vert && F.x + F.w <= c.x) L = Math.max(L ?? -Infinity, F.x + F.w + p.r + pi.l);
          if (vert && F.x >= c.x) Rt = Math.min(Rt ?? Infinity, F.x - p.l - pi.r);
          if (horz && F.y + F.h <= c.y) T = Math.max(T ?? -Infinity, F.y + F.h + p.b + pi.t);
          if (horz && F.y >= c.y) B = Math.min(B ?? Infinity, F.y - p.t - pi.b);
        }
        // no neighbour on a side: use the previous image's edge there; never past the page margins
        lim = {
          x0: Math.max(lim.x0, L ?? S.x, cr.x), x1: Math.min(lim.x1, Rt ?? S.x + S.w, cr.x + cr.w),
          y0: Math.max(lim.y0, T ?? S.y, cr.y), y1: Math.min(lim.y1, B ?? S.y + S.h, cr.y + cr.h),
        };
        const iw = lim.x1 - lim.x0 - ins.l - ins.r, ih = lim.y1 - lim.y0 - ins.t - ins.b;
        if (iw <= 1 || ih <= 1) return; // no room: leave it centred in the spot
        const w = Math.min(iw, ih * asp), h = w / asp;
        const x = lim.x0 + ins.l + (iw - w) / 2, y = lim.y0 + ins.t + (ih - h) / 2;
        const N = { x0: x - ins.l, y0: y - ins.t, x1: x + w + ins.r, y1: y + h + ins.b };
        const same = Math.abs(N.x0 - R.x0) + Math.abs(N.x1 - R.x1) + Math.abs(N.y0 - R.y0) + Math.abs(N.y1 - R.y1) < 0.01;
        R = N;
        it.x = round(x, 3); it.y = round(y, 3); it.w = round(w, 3); it.h = round(h, 3);
        if (same && pass) break;
      }
    };
    // place a, then b around it, then let a use any room b left
    fit(a); done.add(a); fit(b); done.add(b); fit(a);
  },
  zorder(op) {
    const items = App.proj.items, sel = new Set(App.sel);
    if (!sel.size) return;
    if (op === 'front') App.proj.items = [...items.filter(i => !sel.has(i.id)), ...items.filter(i => sel.has(i.id))];
    else if (op === 'back') App.proj.items = [...items.filter(i => sel.has(i.id)), ...items.filter(i => !sel.has(i.id))];
    else if (op === 'forward') {
      for (let i = items.length - 2; i >= 0; i--) if (sel.has(items[i].id) && !sel.has(items[i + 1].id)) [items[i], items[i + 1]] = [items[i + 1], items[i]];
    } else if (op === 'backward') {
      for (let i = 1; i < items.length; i++) if (sel.has(items[i].id) && !sel.has(items[i - 1].id)) [items[i], items[i - 1]] = [items[i - 1], items[i]];
    }
    History.seal(); History.commit('z'); History.seal();
  },
  nudge(dx, dy) {
    const items = App.selItems().filter(i => !i.lockPos);
    if (!items.length) return;
    for (const it of items) { it.x = round(it.x + dx, 3); it.y = round(it.y + dy, 3); }
    History.commit('nudge');
  },
  centerOnPage(axis) {
    const items = App.selItems().filter(i => !i.lockPos);
    if (!items.length) return;
    const p = App.proj.page, g = Canvas.groupBox(items);
    const dx = axis === 'h' ? p.w / 2 - (g.x + g.w / 2) : 0, dy = axis === 'v' ? p.h / 2 - (g.y + g.h / 2) : 0;
    for (const it of items) { it.x += dx; it.y += dy; }
    History.seal(); History.commit('center'); History.seal();
  },
  align(op) {
    const items = App.selItems();
    if (!items.length) return;
    const ref = items.length > 1 ? Canvas.groupBox(items) : Model.contentRect(App.proj.page);
    for (const it of items) {
      if (it.lockPos) continue;
      const b = Model.bbox(it);
      let dx = 0, dy = 0;
      if (op === 'left') dx = ref.x - b.x;
      if (op === 'right') dx = ref.x + ref.w - (b.x + b.w);
      if (op === 'hcenter') dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
      if (op === 'top') dy = ref.y - b.y;
      if (op === 'bottom') dy = ref.y + ref.h - (b.y + b.h);
      if (op === 'vcenter') dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
      it.x += dx; it.y += dy;
    }
    History.seal(); History.commit('align'); History.seal();
  },
  distribute(axis) {
    const items = App.selItems().filter(i => !i.lockPos);
    if (items.length < 3) { toast('Select at least three images to distribute.'); return; }
    const k = axis === 'h' ? 'x' : 'y', d = axis === 'h' ? 'w' : 'h';
    const boxes = items.map(it => ({ it, b: Model.bbox(it) })).sort((a, b) => a.b[k] - b.b[k]);
    const first = boxes[0].b, last = boxes[boxes.length - 1].b;
    const span = last[k] + last[d] - first[k];
    const total = boxes.reduce((s, x) => s + x.b[d], 0);
    const gap = (span - total) / (boxes.length - 1);
    let pos = first[k];
    for (const x of boxes) { x.it[k] += pos - x.b[k]; pos += x.b[d] + gap; }
    History.seal(); History.commit('distribute'); History.seal();
  },
  match(dim) {
    const items = App.selItems(), p = items[0];
    if (items.length < 2) { toast('Select two or more images; the first selected is the reference.'); return; }
    for (const it of items.slice(1)) {
      if (it.lockSize) continue;
      const cx = it.x + it.w / 2, cy = it.y + it.h / 2, a = it.w / it.h;
      if (dim === 'w') { it.w = p.w; if (it.lockAspect) it.h = it.w / a; }
      else { it.h = p.h; if (it.lockAspect) it.w = it.h * a; }
      if (!it.lockAspect) { const ph = App.photo(it.photoId); if (ph) it.crop = Model.fitCrop(it, ph, it.w / it.h, it.crop); }
      it.x = cx - it.w / 2; it.y = cy - it.h / 2;
    }
    History.seal(); History.commit('match'); History.seal();
  },
  rot90(dir) {
    for (const it of App.selItems()) {
      const ph = App.photo(it.photoId);
      it.rot90 = (((it.rot90 || 0) + dir) % 4 + 4) % 4;
      // rotate the frame too, keeping the centre
      const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
      if (!it.lockSize) { [it.w, it.h] = [it.h, it.w]; it.x = cx - it.w / 2; it.y = cy - it.h / 2; }
      // rotate crop rect into the new content space
      const c = it.crop;
      it.crop = dir > 0 ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w };
      if (ph) it.crop = Model.fitCrop(it, ph, it.w / it.h, it.crop);
    }
    History.seal(); History.commit('rot90'); History.seal();
  },
  toggle(key) {
    const items = App.selItems();
    if (!items.length) return;
    const v = !items[0][key];
    for (const it of items) it[key] = v;
    History.seal(); History.commit('toggle-' + key); History.seal();
  },
  setSetting(key, v) {
    App.proj.settings[key] = v;
    History.seal(); History.commit('setting-' + key); History.seal();
  },
  captionFor(it) {
    if (!it.caption) it.caption = Object.assign(deepClone(App.proj.settings.captionStyle), { on: true, text: (App.photo(it.photoId) || {}).name ? App.photo(it.photoId).name.replace(/\.[^.]+$/, '') : 'Caption', dx: 0, dy: 0 });
    it.caption.on = true;
    History.seal(); History.commit('caption-on'); History.seal();
    Panels.show('selected');
    Panels.focusCaption && Panels.focusCaption();
  },
};
