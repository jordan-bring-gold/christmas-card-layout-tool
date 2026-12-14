/* ==========================================================================
   SECTION 02 — MODEL: project defaults, page presets, items, padding & caption geometry
   ========================================================================== */
const PAGE_PRESETS = {
  letter: { label: 'Letter (8.5 × 11 in)', w: 612, h: 792 },
  legal: { label: 'Legal (8.5 × 14 in)', w: 612, h: 1008 },
  a4: { label: 'A4 (210 × 297 mm)', w: 595.28, h: 841.89 },
  a5: { label: 'A5 (148 × 210 mm)', w: 419.53, h: 595.28 },
  '5x7': { label: '5 × 7 in', w: 360, h: 504 },
  '4x6': { label: '4 × 6 in', w: 288, h: 432 },
  custom: { label: 'Custom…', w: 612, h: 792 },
};

const WORD_FONTS = ['Calibri', 'Cambria', 'Candara', 'Constantia', 'Corbel', 'Arial', 'Times New Roman', 'Georgia', 'Garamond',
  'Book Antiqua', 'Century Gothic', 'Franklin Gothic', 'Segoe UI', 'Segoe Print', 'Segoe Script', 'Verdana', 'Trebuchet MS',
  'Tahoma', 'Comic Sans MS', 'Lucida Handwriting', 'Brush Script MT', 'Monotype Corsiva', 'Bradley Hand ITC',
  'Edwardian Script ITC', 'Old English Text MT', 'Algerian'];

const SHAPES = [
  ['rect', 'Rectangle'], ['rounded', 'Rounded rectangle'], ['circle', 'Circle'], ['ellipse', 'Ellipse'], ['heart', 'Heart'],
  ['star', 'Star'], ['tree', 'Christmas tree'], ['ornament', 'Ornament'], ['hexagon', 'Hexagon'], ['arch', 'Arch'], ['stamp', 'Scalloped stamp'],
];

const CAPTION_GAP = 4; // pt between image and an outside caption

function defaultCaptionStyle() {
  return {
    font: 'Georgia', size: 12, bold: false, italic: true, underline: false, color: '#1f2a24', align: 'center',
    bg: { on: false, color: '#ffffff', opacity: 0.85 }, outline: false, shadow: false,
    position: 'below', w: 'auto',
  };
}

function defaultProject(name) {
  return {
    v: 1,
    id: uid('prj'),
    name: name || 'Christmas Card',
    created: Date.now(), modified: Date.now(),
    page: { preset: 'letter', w: 612, h: 792, orientation: 'portrait', margins: { t: 36, r: 36, b: 36, l: 36 }, bg: '#ffffff' },
    settings: {
      padding: { t: 4.5, r: 4.5, b: 4.5, l: 4.5 }, padLinked: true,
      minSize: 72, nudge: 4.5, snap: true, grid: false, gridSize: 36, units: 'in',
      captionStyle: defaultCaptionStyle(), showPadding: false, exportDpi: 300, keepHeaders: false,
      recentColors: [],
    },
    photos: [],   // library: {id,name,w,h,date,size,type,lastModified}
    items: [],    // placed images, array order = z-order (last on top)
    base: null,   // {name,size,hasToolPage}
    folders: [], // [{ id, name }] folders added via Upload › Folder…
  };
}

function defaultItem(photo, x, y, w, h) {
  return {
    id: uid('it'), photoId: photo.id, x, y, w, h, rot: 0,
    lockSize: false, lockPos: false, lockAspect: true, minSize: null, feature: false,
    crop: { x: 0, y: 0, w: 1, h: 1 }, rot90: 0, flipH: false, flipV: false, straighten: 0,
    adj: { brightness: 0, contrast: 0, saturation: 0, warmth: 0, exposure: 0, vignette: 0, sepia: 0 },
    shape: { type: 'rect', radius: 12 },
    border: { width: 0, color: '#ffffff' },
    shadow: { on: false, dx: 3, dy: 3, blur: 6, color: '#000000', opacity: 0.35 },
    padding: null,
    caption: null, // created on first enable: {on,text,...style, dx,dy}
  };
}

const Model = {
  /* ----- photo geometry (post rot90) ----- */
  contentSize(item, photo) {
    const r = ((item.rot90 % 4) + 4) % 4;
    return r % 2 ? { w: photo.h, h: photo.w } : { w: photo.w, h: photo.h };
  },
  /** aspect ratio (w/h) of the cropped content */
  cropAspect(item, photo) {
    const cs = this.contentSize(item, photo);
    return (cs.w * item.crop.w) / (cs.h * item.crop.h);
  },
  /** crop rect (normalized) with given frame aspect, centered on the existing crop center, maximal size */
  fitCrop(item, photo, frameAspect, around) {
    const cs = this.contentSize(item, photo);
    const c = around || item.crop;
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    const imgA = cs.w / cs.h;
    let w = 1, h = 1;
    if (frameAspect > imgA) { w = 1; h = imgA / frameAspect; } else { h = 1; w = frameAspect / imgA; }
    // if previous crop was smaller (zoomed in), keep zoom level comparable
    const zoom = Math.min(1, Math.max(c.w / w, c.h / h));
    if (around && zoom < 1) { w *= zoom; h *= zoom; }
    const x = clamp(cx - w / 2, 0, 1 - w), y = clamp(cy - h / 2, 0, 1 - h);
    return { x, y, w, h };
  },
  effPadding(item, proj) {
    return item.padding ? item.padding : proj.settings.padding;
  },
  minSizeOf(item, proj) {
    return item.minSize != null ? item.minSize : proj.settings.minSize;
  },
  /** axis aligned bounding box of item (rotation considered) */
  bbox(item) {
    if (!item.rot) return { x: item.x, y: item.y, w: item.w, h: item.h };
    const a = deg2rad(item.rot), c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
    const bw = item.w * c + item.h * s, bh = item.w * s + item.h * c;
    const cx = item.x + item.w / 2, cy = item.y + item.h / 2;
    return { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh };
  },
  /** effective DPI of placed image using its working-frame size */
  effDpi(item, photo) {
    if (!photo || !photo.w) return 999;
    const cs = this.contentSize(item, photo);
    const pxW = cs.w * item.crop.w, pxH = cs.h * item.crop.h;
    return Math.min(pxW / (item.w / 72), pxH / (item.h / 72));
  },

  /* ----- captions ----- */
  captionOn(item) { return !!(item.caption && item.caption.on && String(item.caption.text || '').length); },
  capInset(cap) { return cap.bg && cap.bg.on ? 3 : 0; },
  /** caption geometry relative to page: {x,y,w,h,lines,lineH,inset} */
  captionBox(item) {
    const cap = item.caption;
    const w = cap.w === 'auto' || cap.w == null ? Math.max(18, item.w) : Math.max(18, +cap.w);
    const inset = this.capInset(cap);
    const lines = TextMeasure.wrap(cap.text, cap, w - inset * 2);
    const lineH = cap.size * 1.2;
    const h = lines.length * lineH + inset * 2;
    const o = this.captionAnchor(cap.position, item.w, item.h, w, h);
    return { x: item.x + o.x + (cap.dx || 0), y: item.y + o.y + (cap.dy || 0), w, h, lines, lineH, inset };
  },
  captionAnchor(pos, iw, ih, cw, ch) {
    const g = CAPTION_GAP;
    switch (pos) {
      case 'above': return { x: (iw - cw) / 2, y: -ch - g };
      case 'overlay-top': return { x: (iw - cw) / 2, y: g };
      case 'overlay-bottom': return { x: (iw - cw) / 2, y: ih - ch - g };
      case 'left': return { x: -cw - g, y: (ih - ch) / 2 };
      case 'right': return { x: iw + g, y: (ih - ch) / 2 };
      default: return { x: (iw - cw) / 2, y: ih + g };
    }
  },
  /** item footprint including outside captions (unrotated) */
  footprint(item) {
    let r = { x: item.x, y: item.y, w: item.w, h: item.h };
    if (this.captionOn(item) && !String(item.caption.position).startsWith('overlay')) {
      const c = this.captionBox(item);
      const x0 = Math.min(r.x, c.x), y0 = Math.min(r.y, c.y);
      const x1 = Math.max(r.x + r.w, c.x + c.w), y1 = Math.max(r.y + r.h, c.y + c.h);
      r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    if (item.rot) {
      const b = this.bbox(item);
      const x0 = Math.min(r.x, b.x), y0 = Math.min(r.y, b.y);
      r = { x: x0, y: y0, w: Math.max(r.x + r.w, b.x + b.w) - x0, h: Math.max(r.y + r.h, b.y + b.h) - y0 };
    }
    return r;
  },

  /* ----- padding / overlap rules -----
     Padding is clear space outside the image's footprint. The required gap between two neighbours is the
     sum of the facing paddings (negative values allow overlap). Padding never applies against page margins. */
  requiredGap(a, b, proj, axis /* 'x' with a left of b, or 'y' with a above b */) {
    const pa = this.effPadding(a, proj), pb = this.effPadding(b, proj);
    return axis === 'x' ? pa.r + pb.l : pa.b + pb.t;
  },
  /** true if two items violate their padding (overlap beyond what negative padding allows) */
  conflicts(a, b, proj, tol = 0.25) {
    const A = this.footprint(a), B = this.footprint(b);
    const pa = this.effPadding(a, proj), pb = this.effPadding(b, proj);
    // separated horizontally?
    const gapAB_x = B.x - (A.x + A.w), gapBA_x = A.x - (B.x + B.w);
    const gapAB_y = B.y - (A.y + A.h), gapBA_y = A.y - (B.y + B.h);
    if (gapAB_x >= pa.r + pb.l - tol) return false;
    if (gapBA_x >= pb.r + pa.l - tol) return false;
    if (gapAB_y >= pa.b + pb.t - tol) return false;
    if (gapBA_y >= pb.b + pa.t - tol) return false;
    return true;
  },
  /** item outside page margins (padding never applies to margins) */
  outsideMargins(item, page, tol = 0.25) {
    const f = this.footprint(item), m = page.margins;
    return f.x < m.l - tol || f.y < m.t - tol || f.x + f.w > page.w - m.r + tol || f.y + f.h > page.h - m.b + tol;
  },
  contentRect(page) {
    const m = page.margins;
    return { x: m.l, y: m.t, w: page.w - m.l - m.r, h: page.h - m.t - m.b };
  },
};
