/* ==========================================================================
   SECTION 07b — CROP MODE (works like Word's crop tool)
   Non-destructive: item.crop (normalized rect in rotated/flipped content space) plus the frame's
   x / y / w / h change; the photo itself stays where it is on the page.
   - Black crop handles on the 4 corners and 4 sides move that edge of the frame (free aspect;
     Shift on a corner keeps the frame's shape). The photo does not move or zoom.
   - Drag inside the frame (or on the faded part) = move the photo under the frame.
   - White handles on the faded photo's corners = resize the photo (it always covers the frame).
   Enter / Esc / C / click outside = done.
   ========================================================================== */
const CropUI = {
  root: null, img: null, rect: null, photoBox: null, cvKey: '', busy: false,

  init() {
    Bus.on('crop:exit', () => this.exit(true));
    Bus.on('changed', () => { if (App.mode === 'crop') this.layout(); });
    Bus.on('live', () => { if (App.mode === 'crop') this.layout(); });
  },

  enter(id) {
    const it = App.itemById(id);
    if (!it) return;
    if (!App.photo(it.photoId)) { toast('This image has no photo to crop.', 'warn'); return; }
    if (App.mode === 'crop') this.exit();
    App.mode = 'crop'; App.cropItemId = id;
    App.sel = [id];
    History.seal();
    this.build();
    Bus.emit('selection');
    Bus.emit('crop:mode', true);
    toast('Crop: drag the black handles to crop, drag the photo to move it. Enter or Esc when done.', 'info', 3500);
  },

  exit(silent) {
    if (App.mode !== 'crop') return;
    App.mode = 'normal'; App.cropItemId = null;
    if (this.root) this.root.remove();
    this.root = this.img = this.rect = this.photoBox = null; this.cvKey = '';
    History.seal();
    Bus.emit('selection');
    Bus.emit('crop:mode', false);
    if (!silent) Canvas.request(true);
  },

  item() { return App.mode === 'crop' ? App.itemById(App.cropItemId) : null; },

  build() {
    if (this.root) this.root.remove();
    this.root = el('div', { class: 'crop-ui' });
    this.img = el('canvas', {});
    this.photoBox = el('div', { class: 'crop-photo', title: 'Drag to move the photo' });
    this.photoBox.append(this.img);
    for (const k of ['nw', 'ne', 'sw', 'se']) this.photoBox.append(el('div', { class: 'handle ' + k, 'data-photo': k, title: 'Drag to resize the photo' }));
    this.rect = el('div', { class: 'crop-rect', title: 'Drag to move the photo inside the frame' });
    for (const k of ['v1', 'v2', 'h1', 'h2']) this.rect.append(el('div', { class: 'third ' + k }));
    for (const k of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) this.rect.append(el('div', { class: 'ch ' + k, 'data-crop': k, title: 'Drag to crop' }));
    this.root.append(this.photoBox, this.rect);
    $('#overlayLayer').append(this.root);
    this.layout();
  },

  /** content canvas: the whole photo with rot90 + flips + adjustments, no crop */
  async paintContent(it) {
    const key = [it.photoId, it.rot90, it.flipH, it.flipV, JSON.stringify(it.adj)].join('|');
    if (key === this.cvKey || this.busy) return;
    this.busy = true;
    try {
      const bmp = await Bitmaps.get(it.photoId);
      if (!bmp || !this.img) return;
      const r90 = (((it.rot90 || 0) % 4) + 4) % 4;
      const cw = r90 % 2 ? bmp.height : bmp.width, ch = r90 % 2 ? bmp.width : bmp.height;
      const f = Math.min(1, 1400 / Math.max(cw, ch));
      const tmp = { shape: { type: 'rect' }, rot90: it.rot90, flipH: it.flipH, flipV: it.flipV,
        crop: { x: 0, y: 0, w: 1, h: 1 }, straighten: 0, adj: it.adj, border: null };
      const cv = Render.renderFrame(bmp, tmp, cw * f, ch * f, 1);
      this.img.width = cv.width; this.img.height = cv.height;
      this.img.getContext('2d').drawImage(cv, 0, 0);
      this.cvKey = key;
    } finally { this.busy = false; }
    if (App.mode === 'crop') this.layout();
  },

  /** frame-local geometry: k = points per content px; left/top/W/H = the whole photo, in pt, frame-local */
  geom(it) {
    const ph = App.photo(it.photoId), cs = Model.contentSize(it, ph);
    const cr = it.crop;
    const k = Math.max(it.w / (cs.w * cr.w), it.h / (cs.h * cr.h));
    const ccx = cs.w * (cr.x + cr.w / 2), ccy = cs.h * (cr.y + cr.h / 2);
    return { cs, k, left: it.w / 2 - ccx * k, top: it.h / 2 - ccy * k, W: cs.w * k, H: cs.h * k };
  },

  layout() {
    const it = this.item();
    if (!it) { this.exit(true); return; }
    if (!this.root || !this.root.isConnected) { this.build(); return; }
    const S = Canvas.S, g = this.geom(it);
    Object.assign(this.root.style, {
      left: it.x * S + 'px', top: it.y * S + 'px', width: it.w * S + 'px', height: it.h * S + 'px',
      transform: it.rot ? `rotate(${it.rot}deg)` : '', transformOrigin: '50% 50%',
    });
    Object.assign(this.photoBox.style, { left: g.left * S + 'px', top: g.top * S + 'px', width: g.W * S + 'px', height: g.H * S + 'px' });
    Object.assign(this.rect.style, { left: 0, top: 0, width: it.w * S + 'px', height: it.h * S + 'px' });
    const th = this.rect.querySelectorAll('.third');
    const w = it.w * S, h = it.h * S;
    Object.assign(th[0].style, { left: w / 3 + 'px', top: 0, height: h + 'px', borderLeftWidth: '1px' });
    Object.assign(th[1].style, { left: 2 * w / 3 + 'px', top: 0, height: h + 'px', borderLeftWidth: '1px' });
    Object.assign(th[2].style, { top: h / 3 + 'px', left: 0, width: w + 'px', borderTopWidth: '1px' });
    Object.assign(th[3].style, { top: 2 * h / 3 + 'px', left: 0, width: w + 'px', borderTopWidth: '1px' });
    // resize cursors follow the frame's rotation
    const CUR = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'];
    const DIR = { n: 0, ne: 1, e: 2, se: 3, s: 0, sw: 1, w: 2, nw: 3 };
    const step = Math.round((it.rot || 0) / 45);
    for (const hd of this.root.querySelectorAll('[data-crop],[data-photo]')) {
      const k = hd.dataset.crop || hd.dataset.photo;
      hd.style.cursor = CUR[(((DIR[k] + step) % 4) + 4) % 4];
    }
    this.paintContent(it);
  },

  /** screen delta → frame-local delta in pt (undo item rotation) */
  localDelta(dx, dy, it) {
    const a = -(it.rot || 0) * Math.PI / 180, S = Canvas.S;
    return { x: (dx * Math.cos(a) - dy * Math.sin(a)) / S, y: (dx * Math.sin(a) + dy * Math.cos(a)) / S };
  },

  /** set the frame to local rect [L,T,R,B] (pt, relative to the start frame) while the photo stays put */
  applyFrame(it, f0, g0, L, T, R, B) {
    const nw = R - L, nh = B - T;
    // the new frame centre, rotated back onto the page
    const dx = (L + R) / 2 - f0.w / 2, dy = (T + B) / 2 - f0.h / 2;
    const a = (it.rot || 0) * Math.PI / 180;
    const cx = f0.x + f0.w / 2 + dx * Math.cos(a) - dy * Math.sin(a);
    const cy = f0.y + f0.h / 2 + dx * Math.sin(a) + dy * Math.cos(a);
    it.x = cx - nw / 2; it.y = cy - nh / 2; it.w = nw; it.h = nh;
    const pw = g0.k * g0.cs.w, ph = g0.k * g0.cs.h;
    it.crop = { x: (L - g0.left) / pw, y: (T - g0.top) / ph, w: nw / pw, h: nh / ph };
  },

  onDown(e) {
    const it = this.item();
    if (!it || !this.root) return false;
    const inUI = this.root.contains(e.target);
    if (!inUI) { this.exit(); return false; }       // click outside: finish, let the click select normally
    e.preventDefault(); e.stopPropagation();
    const ds = e.target.dataset || {};
    const edge = ds.crop, corner = ds.photo;
    const x0 = e.clientX, y0 = e.clientY, c0 = { ...it.crop };
    const f0 = { x: it.x, y: it.y, w: it.w, h: it.h };
    const g0 = this.geom(it);
    const MIN = 6; // pt
    Canvas.capture(e, ev => {
      const l = this.localDelta(ev.clientX - x0, ev.clientY - y0, it);
      if (edge) {
        // move the dragged edges; the photo stays where it is, so clamp the frame to the photo
        const pL = g0.left, pT = g0.top, pR = g0.left + g0.W, pB = g0.top + g0.H;
        let L = 0, T = 0, R = f0.w, B = f0.h;
        if (edge.includes('w')) L = clamp(l.x, pL, R - MIN);
        if (edge.includes('e')) R = clamp(f0.w + l.x, L + MIN, pR);
        if (edge.includes('n')) T = clamp(l.y, pT, B - MIN);
        if (edge.includes('s')) B = clamp(f0.h + l.y, T + MIN, pB);
        if (ev.shiftKey && edge.length === 2) {
          // keep the frame's shape: shrink the side that moved less, about the fixed corner
          const a = f0.w / f0.h;
          let w = R - L, h = B - T;
          if (w / h > a) w = h * a; else h = w / a;
          if (edge.includes('w')) L = R - w; else R = L + w;
          if (edge.includes('n')) T = B - h; else B = T + h;
        }
        this.applyFrame(it, f0, g0, L, T, R, B);
      } else if (corner) {
        // resize the photo about its opposite corner; it must still cover the frame
        const sx = corner.includes('e') ? 1 : -1, sy = corner.includes('s') ? 1 : -1;
        const ax = sx > 0 ? g0.left : g0.left + g0.W, ay = sy > 0 ? g0.top : g0.top + g0.H;
        const px = (sx > 0 ? g0.left + g0.W : g0.left) + l.x, py = (sy > 0 ? g0.top + g0.H : g0.top) + l.y;
        let s = (sx * (px - ax) * g0.W + sy * (py - ay) * g0.H) / (g0.W * g0.W + g0.H * g0.H);
        const need = Math.max(sx > 0 ? (f0.w - ax) / g0.W : ax / g0.W, sy > 0 ? (f0.h - ay) / g0.H : ay / g0.H);
        s = Math.max(need, Math.min(s, f0.w / (0.02 * g0.W), f0.h / (0.02 * g0.H)));  // up to 50× zoom
        const W = g0.W * s, H = g0.H * s;
        const left = sx > 0 ? ax : ax - W, top = sy > 0 ? ay : ay - H;
        it.crop = { x: -left / W, y: -top / H, w: f0.w / W, h: f0.h / H };
      } else {
        // moving the photo right = crop window moves left
        const nx = c0.x - l.x / g0.k / g0.cs.w, ny = c0.y - l.y / g0.k / g0.cs.h;
        it.crop = { ...c0, x: clamp(nx, 0, 1 - c0.w), y: clamp(ny, 0, 1 - c0.h) };
      }
      Canvas.drawAll(false);
      this.layout();
      Bus.emit('live');
    }, () => { History.commit('crop'); History.seal(); });
    return true;
  },

  /** keyboard while cropping: arrows pan by 1% , +/- zoom */
  onKey(e) {
    const it = this.item();
    if (!it) return false;
    if (e.key === 'Enter' || e.key === 'Escape' || e.key.toLowerCase() === 'c') { this.exit(); return true; }
    const st = e.shiftKey ? 0.05 : 0.01;
    const mv = { ArrowLeft: [st, 0], ArrowRight: [-st, 0], ArrowUp: [0, st], ArrowDown: [0, -st] }[e.key];
    if (mv) {
      const c = it.crop;
      it.crop = { ...c, x: clamp(c.x + mv[0] * c.w, 0, 1 - c.w), y: clamp(c.y + mv[1] * c.h, 0, 1 - c.h) };
      History.commit('cropkey'); return true;
    }
    if (e.key === '+' || e.key === '=' || e.key === '-') {
      ItemOps.setCropZoom(it, clamp(ItemOps.cropZoom(it) * (e.key === '-' ? 1 / 1.1 : 1.1), 1, 20));
      History.commit('cropkey'); return true;
    }
    return false;
  },
};
