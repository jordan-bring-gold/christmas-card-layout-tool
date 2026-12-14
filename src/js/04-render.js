/* ==========================================================================
   SECTION 04 — RENDER PIPELINE (shared by screen preview, print and .docx export;
   runs unchanged on the main thread and inside the Web Worker — no DOM access here)
   ========================================================================== */
const Render = (() => {
  const RAD = Math.PI / 180;
  const SHAPE_D = {
    heart: 'M50 96 C 22 74 0 56 0 31 C 0 12 13 2 28 2 C 39 2 46 8 50 17 C 54 8 61 2 72 2 C 87 2 100 12 100 31 C 100 56 78 74 50 96 Z',
    tree: 'M50 0 L68 24 L60 24 L80 50 L70 50 L94 80 L57 80 L57 100 L43 100 L43 80 L6 80 L30 50 L20 50 L40 24 L32 24 Z',
    ornament: 'M40 2 H60 V14.5 A42.5 42.5 0 1 1 40 14.5 Z',
    hexagon: 'M25 0 H75 L100 50 L75 100 H25 L0 50 Z',
  };
  const mk = (w, h) => new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));

  /** Shape outline as a Path2D in a W×H px box. s = px per pt (for radius). */
  function shapePath(shape, W, H, s) {
    const t = (shape && shape.type) || 'rect';
    const p = new Path2D();
    let rule = 'nonzero';
    switch (t) {
      case 'rounded': {
        const r = Math.min((shape.radius || 0) * s, W / 2, H / 2);
        p.roundRect(0, 0, W, H, r); break;
      }
      case 'circle': case 'ellipse': p.ellipse(W / 2, H / 2, W / 2, H / 2, 0, 0, Math.PI * 2); break;
      case 'heart': case 'tree': case 'ornament': case 'hexagon':
        p.addPath(new Path2D(SHAPE_D[t]), new DOMMatrix().scale(W / 100, H / 100)); break;
      case 'star': {
        const pts = [];
        for (let i = 0; i < 10; i++) {
          const r = i % 2 ? 0.45 : 1, a = (-90 + i * 36) * RAD;
          pts.push([Math.cos(a) * r, Math.sin(a) * r]);
        }
        const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        pts.forEach((q, i) => {
          const x = (q[0] - x0) / (x1 - x0) * W, y = (q[1] - y0) / (y1 - y0) * H;
          i ? p.lineTo(x, y) : p.moveTo(x, y);
        });
        p.closePath(); break;
      }
      case 'arch': {
        const ry = Math.min(W / 2, H * 0.6);
        p.moveTo(0, H); p.lineTo(0, ry);
        p.ellipse(W / 2, ry, W / 2, ry, 0, Math.PI, Math.PI * 2);
        p.lineTo(W, H); p.closePath(); break;
      }
      case 'stamp': {
        rule = 'evenodd';
        p.rect(0, 0, W, H);
        const r = Math.max(1.5, Math.min(W, H) * 0.03);
        const nx = Math.max(2, Math.round(W / (r * 3))), ny = Math.max(2, Math.round(H / (r * 3)));
        for (let i = 0; i < nx; i++) {
          const x = W * (i + 0.5) / nx;
          p.moveTo(x + r, 0); p.arc(x, 0, r, 0, Math.PI * 2);
          p.moveTo(x + r, H); p.arc(x, H, r, 0, Math.PI * 2);
        }
        for (let j = 0; j < ny; j++) {
          const y = H * (j + 0.5) / ny;
          p.moveTo(r, y); p.arc(0, y, r, 0, Math.PI * 2);
          p.moveTo(W + r, y); p.arc(W, y, r, 0, Math.PI * 2);
        }
        break;
      }
      default: p.rect(0, 0, W, H);
    }
    return { path: p, rule };
  }

  /** True if the rendered frame needs transparency (non-rect shape, rotation, or shadow). */
  function needsAlpha(item) {
    return (item.shape && item.shape.type !== 'rect') || !!(item.shadow && item.shadow.on) || ((item.rot || 0) % 360 !== 0);
  }

  function isNeutral(adj) {
    if (!adj) return true;
    for (const k in adj) if (adj[k]) return false;
    return true;
  }

  /** Pixel adjustments, applied in place. Alpha is preserved. */
  function applyAdjust(ctx, W, H, adj) {
    if (isNeutral(adj)) return;
    const img = ctx.getImageData(0, 0, W, H), d = img.data;
    const ex = Math.pow(2, (adj.exposure || 0) / 50);
    const br = (adj.brightness || 0) * 1.28;
    const c = (adj.contrast || 0) * 2.55;
    const cf = (259 * (c + 255)) / (255 * (259 - c));
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = cf * (v * ex + br - 128) + 128;
    const warm = (adj.warmth || 0) * 0.35;
    const sat = 1 + (adj.saturation || 0) / 100;
    const sep = (adj.sepia || 0) / 100;
    const vig = (adj.vignette || 0) / 100;
    const cx = W / 2, cy = H / 2;
    for (let y = 0, i = 0; y < H; y++) {
      const dy = (y + 0.5 - cy) / cy;
      for (let x = 0; x < W; x++, i += 4) {
        if (!d[i + 3]) continue;
        let r = lut[d[i]], g = lut[d[i + 1]], b = lut[d[i + 2]];
        if (warm) { r += warm; b -= warm; }
        if (sat !== 1) {
          const gr = 0.299 * r + 0.587 * g + 0.114 * b;
          r = gr + (r - gr) * sat; g = gr + (g - gr) * sat; b = gr + (b - gr) * sat;
        }
        if (sep) {
          const sr = 0.393 * r + 0.769 * g + 0.189 * b, sg = 0.349 * r + 0.686 * g + 0.168 * b, sb = 0.272 * r + 0.534 * g + 0.131 * b;
          r += (sr - r) * sep; g += (sg - g) * sep; b += (sb - b) * sep;
        }
        if (vig) {
          const dx = (x + 0.5 - cx) / cx;
          const dd = Math.sqrt(dx * dx + dy * dy);
          let t = (dd - 0.45) / (1.414 - 0.45); t = t < 0 ? 0 : t > 1 ? 1 : t;
          const k = t * t * (3 - 2 * t) * Math.abs(vig) * 0.85;
          if (vig > 0) { r *= 1 - k; g *= 1 - k; b *= 1 - k; } else { r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k; }
        }
        d[i] = r; d[i + 1] = g; d[i + 2] = b;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  /** Draw the cropped / rotated / flipped / straightened photo into a W×H frame, clipped to its shape,
      adjusted, with an inside border. src: ImageBitmap/canvas (EXIF orientation already applied). */
  function renderFrame(src, item, W, H, s, opts = {}) {
    W = Math.max(1, Math.round(W)); H = Math.max(1, Math.round(H));
    const cv = mk(W, H), ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    if (opts.opaqueBg) { ctx.fillStyle = opts.opaqueBg; ctx.fillRect(0, 0, W, H); }
    const sp = shapePath(item.shape, W, H, s);
    ctx.save();
    ctx.clip(sp.path, sp.rule);
    if (src) {
      const iw = src.width, ih = src.height;
      const r90 = (((item.rot90 || 0) % 4) + 4) % 4;
      const cw = r90 % 2 ? ih : iw, ch = r90 % 2 ? iw : ih;
      const cr = item.crop || { x: 0, y: 0, w: 1, h: 1 };
      const cropW = cw * cr.w, cropH = ch * cr.h;
      const ccx = cw * (cr.x + cr.w / 2), ccy = ch * (cr.y + cr.h / 2);
      const th = (item.straighten || 0) * RAD;
      const k = Math.max(W / cropW, H / cropH);
      const cs = Math.abs(Math.cos(th)), sn = Math.abs(Math.sin(th));
      const st = th ? Math.max((W * cs + H * sn) / W, (W * sn + H * cs) / H) : 1;
      ctx.translate(W / 2, H / 2);
      if (th) ctx.rotate(th);
      ctx.scale(k * st, k * st);
      ctx.translate(-ccx, -ccy);
      if (item.flipH) { ctx.translate(cw, 0); ctx.scale(-1, 1); }
      if (item.flipV) { ctx.translate(0, ch); ctx.scale(1, -1); }
      if (r90 === 1) { ctx.translate(ih, 0); ctx.rotate(90 * RAD); }
      else if (r90 === 2) { ctx.translate(iw, ih); ctx.rotate(180 * RAD); }
      else if (r90 === 3) { ctx.translate(0, iw); ctx.rotate(270 * RAD); }
      ctx.drawImage(src, 0, 0, iw, ih);
    } else {
      ctx.fillStyle = '#cfd5d1'; ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
    applyAdjust(ctx, W, H, item.adj);
    const bw = item.border && item.border.width ? item.border.width * s : 0;
    if (bw > 0) {
      ctx.save();
      ctx.clip(sp.path, sp.rule);
      ctx.lineWidth = bw * 2;
      ctx.strokeStyle = item.border.color || '#ffffff';
      ctx.lineJoin = 'round';
      ctx.stroke(sp.path);
      ctx.restore();
    }
    return cv;
  }

  /** Shadow extents in pt on each side of the frame. */
  function shadowPad(item) {
    const sh = item.shadow;
    if (!sh || !sh.on) return { l: 0, t: 0, r: 0, b: 0 };
    const e = (sh.blur || 0) * 1.6 + 1;
    return { l: Math.max(0, e - sh.dx), t: Math.max(0, e - sh.dy), r: Math.max(0, e + sh.dx), b: Math.max(0, e + sh.dy) };
  }

  /** Full item raster: frame + drop shadow (+ rotation baked when bakeRotation).
      Returns {canvas, ox, oy, w, h} where ox/oy/w/h are in pt relative to item.x/item.y. */
  function renderItem(src, item, s, opts = {}) {
    const W = Math.max(1, Math.round(item.w * s)), H = Math.max(1, Math.round(item.h * s));
    const frame = renderFrame(src, item, W, H, s, opts);
    let cv = frame, ox = 0, oy = 0;
    const sh = item.shadow;
    if (sh && sh.on) {
      const p = shadowPad(item);
      const L = Math.ceil(p.l * s), T = Math.ceil(p.t * s), R = Math.ceil(p.r * s), B = Math.ceil(p.b * s);
      const c2 = mk(W + L + R, H + T + B), x2 = c2.getContext('2d');
      x2.shadowColor = rgbaStr(sh.color, sh.opacity);
      x2.shadowBlur = sh.blur * s;
      x2.shadowOffsetX = sh.dx * s; x2.shadowOffsetY = sh.dy * s;
      x2.drawImage(frame, L, T);
      cv = c2; ox = -L / s; oy = -T / s;
    }
    const rot = ((item.rot || 0) % 360 + 360) % 360;
    if (opts.bakeRotation && rot) {
      const a = rot * RAD;
      // item center in current canvas px
      const cx = -ox * s + W / 2, cy = -oy * s + H / 2;
      const corners = [[0, 0], [cv.width, 0], [0, cv.height], [cv.width, cv.height]].map(([x, y]) => {
        const dx = x - cx, dy = y - cy;
        return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
      });
      const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
      const x0 = Math.floor(Math.min(...xs)), y0 = Math.floor(Math.min(...ys));
      const x1 = Math.ceil(Math.max(...xs)), y1 = Math.ceil(Math.max(...ys));
      const c3 = mk(x1 - x0, y1 - y0), x3 = c3.getContext('2d');
      x3.imageSmoothingQuality = 'high';
      x3.translate(cx - x0, cy - y0); x3.rotate(a); x3.translate(-cx, -cy);
      x3.drawImage(cv, 0, 0);
      // new origin: canvas px (x0,y0) relative to the old canvas origin
      ox = ox + x0 / s; oy = oy + y0 / s;
      cv = c3;
    }
    return { canvas: cv, ox, oy, w: cv.width / s, h: cv.height / s };
  }

  function rgbaStr(hex, a) {
    let h = String(hex || '#000').replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const n = parseInt(h, 16) || 0;
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a == null ? 1 : a})`;
  }

  /** Pixel scale for export, honoring caps (long side ≤ 6000 px, ≤ 30 MP). */
  function exportScale(item, dpi) {
    let s = dpi / 72;
    const p = shadowPad(item);
    let w = item.w + p.l + p.r, h = item.h + p.t + p.b;
    if (item.rot) { const a = item.rot * RAD; const c = Math.abs(Math.cos(a)), n = Math.abs(Math.sin(a)); [w, h] = [w * c + h * n, w * n + h * c]; }
    const longPx = Math.max(w, h) * s;
    if (longPx > 6000) s *= 6000 / longPx;
    const mp = w * h * s * s;
    if (mp > 30e6) s *= Math.sqrt(30e6 / mp);
    return s;
  }

  /** Read EXIF DateTimeOriginal from a JPEG ArrayBuffer → ms timestamp or 0. */
  function exifDate(buf) {
    try {
      const v = new DataView(buf);
      if (v.getUint16(0) !== 0xFFD8) return 0;
      let off = 2;
      while (off + 4 < v.byteLength) {
        const marker = v.getUint16(off);
        const len = v.getUint16(off + 2);
        if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) {
          const t = off + 10;
          const le = v.getUint16(t) === 0x4949;
          const u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
          const readStr = (o, n) => { let s = ''; for (let i = 0; i < n; i++) { const c = v.getUint8(t + o + i); if (!c) break; s += String.fromCharCode(c); } return s; };
          const findTag = (ifd, tag) => {
            const n = u16(ifd);
            for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (u16(e) === tag) return e; }
            return -1;
          };
          const ifd0 = u32(4);
          let dt = '';
          const exifPtr = findTag(ifd0, 0x8769);
          if (exifPtr >= 0) {
            const sub = u32(exifPtr + 8);
            const e = findTag(sub, 0x9003);
            if (e >= 0) dt = readStr(u32(e + 8), 19);
          }
          if (!dt) { const e = findTag(ifd0, 0x0132); if (e >= 0) dt = readStr(u32(e + 8), 19); }
          const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(dt);
          if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
          return 0;
        }
        if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA) break;
        off += 2 + len;
      }
    } catch (e) { /* ignore malformed */ }
    return 0;
  }

  /** Decode a blob (EXIF orientation applied) and produce thumbnail + working copy. */
  async function ingest(blob, thumbPx = 320, workPx = 1600) {
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const w = bmp.width, h = bmp.height;
    const scaled = async (maxPx, q) => {
      const k = Math.min(1, maxPx / Math.max(w, h));
      const cv = mk(w * k, h * k), cx = cv.getContext('2d');
      cx.imageSmoothingQuality = 'high';
      cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, cv.width, cv.height);
      cx.drawImage(bmp, 0, 0, cv.width, cv.height);
      return cv.convertToBlob({ type: 'image/jpeg', quality: q });
    };
    // Images with transparency keep a PNG working copy so shapes/backgrounds look right.
    const hasAlpha = /png|gif|webp/.test(blob.type) && probeAlpha(bmp);
    let work, thumb;
    if (hasAlpha) {
      const k = Math.min(1, workPx / Math.max(w, h));
      const cv = mk(w * k, h * k); cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      work = await cv.convertToBlob({ type: 'image/png' });
      const k2 = Math.min(1, thumbPx / Math.max(w, h));
      const c2 = mk(w * k2, h * k2); c2.getContext('2d').drawImage(bmp, 0, 0, c2.width, c2.height);
      thumb = await c2.convertToBlob({ type: 'image/png' });
    } else {
      thumb = await scaled(thumbPx, 0.82);
      work = Math.max(w, h) <= workPx && blob.type === 'image/jpeg' ? blob : await scaled(workPx, 0.9);
    }
    bmp.close && bmp.close();
    let date = 0;
    if (blob.type === 'image/jpeg') date = exifDate(await blob.slice(0, 256 * 1024).arrayBuffer());
    return { w, h, thumb, work, date, alpha: hasAlpha };
  }

  function probeAlpha(bmp) {
    const k = Math.min(1, 64 / Math.max(bmp.width, bmp.height));
    const cv = mk(bmp.width * k, bmp.height * k), cx = cv.getContext('2d');
    cx.drawImage(bmp, 0, 0, cv.width, cv.height);
    const d = cx.getImageData(0, 0, cv.width, cv.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
    return false;
  }

  /** Export one item: decode original, render at dpi, encode. */
  async function exportItem(blob, item, dpi, alphaSrc) {
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const s = exportScale(item, dpi);
    const alpha = needsAlpha(item) || !!alphaSrc;
    const r = renderItem(bmp, item, s, { bakeRotation: true, opaqueBg: alpha ? null : '#ffffff' });
    bmp.close && bmp.close();
    const type = alpha ? 'image/png' : 'image/jpeg';
    const out = await r.canvas.convertToBlob(type === 'image/jpeg' ? { type, quality: 0.92 } : { type });
    return { blob: out, type, ox: r.ox, oy: r.oy, w: r.w, h: r.h, pxW: r.canvas.width, pxH: r.canvas.height };
  }

  return { shapePath, renderFrame, renderItem, applyAdjust, needsAlpha, shadowPad, exportScale, exifDate, ingest, exportItem, isNeutral };
})();
