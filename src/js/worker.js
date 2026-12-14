/* ==========================================================================
   SECTION W — WEB WORKER: decoding (thumbnails/working copies) and export rendering
   (prefixed at build time with SECTION 04 render pipeline)
   ========================================================================== */
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'ping') { self.postMessage({ id: m.id, ok: true, result: 'pong' }); return; }
    if (m.type === 'ingest') {
      const r = await Render.ingest(m.blob);
      self.postMessage({ id: m.id, ok: true, result: r });
    } else if (m.type === 'export') {
      const r = await Render.exportItem(m.blob, m.item, m.dpi, m.alpha);
      self.postMessage({ id: m.id, ok: true, result: r });
    } else if (m.type === 'renderPrint') {
      const bmp = await createImageBitmap(m.blob, { imageOrientation: 'from-image' });
      const r = Render.renderItem(bmp, m.item, m.s, { bakeRotation: false });
      bmp.close && bmp.close();
      const blob = await r.canvas.convertToBlob({ type: 'image/png' });
      self.postMessage({ id: m.id, ok: true, result: { blob, ox: r.ox, oy: r.oy, w: r.w, h: r.h } });
    }
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, error: String(err && err.message || err) });
  }
};
