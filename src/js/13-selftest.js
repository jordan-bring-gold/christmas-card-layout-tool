/* ==========================================================================
   SELF-TEST — open index.html?test
   Runs in a scratch project (the ?test page uses its own browser database),
   then shows a pass/fail table and leaves the result in window.__selftest.
   ========================================================================== */
const SelfTest = {
  async run() {
    const results = [];
    const ok = (cond, name, detail = '') => results.push({ pass: !!cond, name, detail: String(detail) });
    const near = (a, b, t = 1e-6) => Math.abs(a - b) <= t;
    const saved = { proj: App.proj, sel: App.sel, undo: History.undoStack, redo: History.redoStack, cur: History.cur, auto: Autosave.enabled };
    Autosave.enabled = false; toast.muted = true;
    History.undoStack = []; History.redoStack = [];
    const prog = Progress.open('Running self-test…');
    try {
      /* ---------- units ---------- */
      ok(near(Units.inToPt(1), 72), '1 in = 72 pt');
      ok(near(Units.fromUnit(2.54, 'cm'), 72, 1e-9), '2.54 cm = 72 pt');
      ok(near(Units.toUnit(36, 'in'), 0.5), '36 pt = 0.5 in');
      ok(near(Units.toUnit(Units.fromUnit(3.7, 'cm'), 'cm'), 3.7, 1e-9), 'cm round trip');
      ok(Units.ptToTwips(1) === 20 && Units.ptToTwips(612) === 12240, 'pt → twips (Letter width 12240)');
      ok(Units.ptToEmu(1) === 12700 && Units.ptToEmu(72) === 914400, 'pt → EMU (1 in = 914400)');
      ok(Units.fmtL(108, 'in') === '1.5 in', 'format 108 pt as "1.5 in"', Units.fmtL(108, 'in'));

      /* ---------- padding / gap math ---------- */
      const proj = defaultProject('Self-test');
      proj.settings.padding = { t: 6, r: 6, b: 6, l: 6 };
      const ph = { id: 'st', w: 1000, h: 1000 };
      const A = defaultItem(ph, 100, 100, 100, 100), B = defaultItem(ph, 0, 100, 100, 100);
      ok(Model.requiredGap(A, B, proj, 'x') === 12, 'gap between images = 2 × padding (6 + 6 = 12 pt)');
      B.x = 212; ok(!Model.conflicts(A, B, proj), 'gap of exactly 12 pt is allowed');
      B.x = 211; ok(Model.conflicts(A, B, proj), 'gap of 11 pt violates 6 + 6 padding');
      A.padding = { t: 6, r: 2, b: 6, l: 6 }; B.padding = { t: 6, r: 6, b: 6, l: 10 };
      ok(Model.requiredGap(A, B, proj, 'x') === 12, 'facing paddings add (2 + 10)');
      A.padding = { t: -4, r: -4, b: -4, l: -4 }; B.padding = { t: -4, r: -4, b: -4, l: -4 }; B.x = 192;
      ok(!Model.conflicts(A, B, proj), 'negative padding (−4 each) allows 8 pt overlap');
      B.x = 190; ok(Model.conflicts(A, B, proj), '…but not 10 pt');
      const edge = defaultItem(ph, 36, 36, 100, 100); edge.padding = { t: 20, r: 20, b: 20, l: 20 };
      ok(!Model.outsideMargins(edge, proj.page), 'padding never applies against margins (flush to margin is inside)');
      edge.x = 35; ok(Model.outsideMargins(edge, proj.page), '1 pt past the margin is flagged');

      /* ---------- a scratch project with real photos ---------- */
      prog.set(0.1, 'Making test photos…');
      const scratch = defaultProject('Self-test scratch');
      App.proj = scratch; App.sel = []; App.rebuildPhotoIndex(); History.reset();
      Bus.emit('project:loaded', scratch); Bus.emit('changed', { full: true, noSave: true });
      const sizes = [[600, 400], [400, 600], [500, 500], [800, 450], [450, 600], [600, 300], [500, 700], [640, 480], [300, 450], [700, 500], [480, 640], [520, 390]];
      const files = [];
      for (let i = 0; i < sizes.length; i++) {
        const [w, h] = sizes[i], c = new OffscreenCanvas(w, h), g = c.getContext('2d');
        g.fillStyle = `hsl(${i * 30},60%,50%)`; g.fillRect(0, 0, w, h);
        g.fillStyle = '#fff'; g.font = `${Math.round(h / 4)}px sans-serif`; g.fillText(String(i + 1), w / 3, h / 1.6);
        const b = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
        files.push(new File([b], `selftest-${String(i + 1).padStart(2, '0')}.jpg`, { type: 'image/jpeg', lastModified: 1700000000000 + i }));
      }
      await Library.addFiles(files, { quiet: true });
      ok(App.proj.photos.length === sizes.length, `${sizes.length} test photos in the library`, App.proj.photos.length);

      /* ---------- one photo, once ---------- */
      const p0 = App.proj.photos[0].id;
      const first = Editor.addPhotoAt(p0, 200, 200), second = Editor.addPhotoAt(p0, 400, 400);
      ok(first && !second, 'a photo can be placed only once');
      ok(App.proj.items.filter(i => i.photoId === p0).length === 1, 'exactly one item for that photo');
      Editor.removeItems([first.id]);
      ok(!Library.isAdded(p0), 'removing the image returns the photo to "Not added yet"');
      Editor.addAllToPage();
      const ids = App.proj.items.map(i => i.photoId);
      ok(ids.length === sizes.length && new Set(ids).size === ids.length, 'Add All places every photo once', ids.length);
      const [i0, i1] = App.proj.items;
      const before = [i0.photoId, i1.photoId];
      Editor.replacePhoto(i0.id, i1.photoId);
      ok(i0.photoId === before[1] && i1.photoId === before[0], 'replacing with an already-placed photo swaps them');
      ok(new Set(App.proj.items.map(i => i.photoId)).size === App.proj.items.length, 'still one item per photo after swap');

      /* ---------- swap: centre swap, then fit to the padded edges around the new spot ---------- */
      {
        const keep = App.proj.items, pad = App.proj.settings.padding;
        App.proj.settings.padding = { t: 4.5, r: 4.5, b: 4.5, l: 4.5 };
        const phs = App.proj.photos, geo = it => JSON.stringify([it.x, it.y, it.w, it.h]);
        const noConf = () => !App.proj.items.some((p, i) => App.proj.items.some((q, j) => j > i && Model.conflicts(p, q, App.proj)));
        // A | B on top, C across the bottom, all 9 pt apart (4.5 + 4.5)
        let A = defaultItem(phs[0], 36, 36, 300, 200), B = defaultItem(phs[1], 345, 36, 100, 200), C = defaultItem(phs[2], 36, 245, 409, 100);
        App.proj.items = [A, B, C];
        App.sel = [A.id, B.id]; Editor.swap();
        // B (1:2) is boxed by A's old spot and C: 100 x 200 centred there; A (3:2) then fits between B and the
        // old right edge, 9 pt from B and from C
        ok(near(B.x, 136, 0.01) && near(B.y, 36, 0.01) && near(B.w, 100, 0.01) && near(B.h, 200, 0.01),
          'swap: the image fits the box formed by the padded edges around its new spot', geo(B));
        ok(near(A.x, 245, 0.01) && near(A.w, 200, 0.01) && near(A.h, 200 / 1.5, 0.01) && near(A.y + A.h / 2, 136, 0.01),
          'swap: the other image fills the room left, 9 pt (padding + padding) from its neighbours', geo(A));
        ok(near(A.w / A.h, 1.5, 0.001) && near(B.w / B.h, 0.5, 0.001), 'swap keeps each image\'s shape');
        ok(noConf(), 'swap breaks no padding');
        // with no neighbour on a side, the previous image's edge is the limit
        A = defaultItem(phs[0], 36, 36, 100, 100); B = defaultItem(phs[1], 300, 300, 200, 100);
        App.proj.items = [A, B];
        App.sel = [A.id, B.id]; Editor.swap();
        ok(near(A.x, 350, 0.01) && near(A.y, 300, 0.01) && near(A.w, 100, 0.01) && near(A.h, 100, 0.01) &&
          near(B.x, 36, 0.01) && near(B.y, 61, 0.01) && near(B.w, 100, 0.01) && near(B.h, 50, 0.01),
          'swap with no neighbours: each fits the size of the image that was there', geo(A) + ' ' + geo(B));
        App.proj.items = keep; App.proj.settings.padding = pad; App.sel = []; History.reset();
      }

      /* ---------- Auto Layout constraints ---------- */
      prog.set(0.4, 'Checking Auto Layout…');
      const P = App.proj, cr = Model.contentRect(P.page);
      const audit = () => {
        let margin = 0, conf = 0, small = 0, aspect = 0;
        for (const it of P.items) {
          if (Model.outsideMargins(it, P.page, 0.6)) margin++;
          if (!it.lockSize && Math.min(it.w, it.h) < Model.minSizeOf(it, P) - 0.6) small++;
          const a = Model.cropAspect(it, App.photo(it.photoId));
          if (Math.abs(it.w / it.h - a) / a > 0.01) aspect++;
        }
        for (let i = 0; i < P.items.length; i++) for (let j = i + 1; j < P.items.length; j++) if (Model.conflicts(P.items[i], P.items[j], P, 0.6)) conf++;
        return { margin, conf, small, aspect };
      };
      const applyBest = res => AutoLayout.applyCand(res, res.best);
      for (const algo of ['rows', 'grid', 'masonry', 'collage']) {
        Object.assign(AutoLayout.opts(), { algo });
        const res = AutoLayout.compute();
        if (!res.ok) { ok(false, `${algo}: produces a layout`, res.msg); continue; }
        applyBest(res);
        const a = audit();
        ok(!a.margin && !a.conf && !a.small && !a.aspect && !res.infeasible,
          `${algo}: inside margins, padding kept, ≥ minimum, aspect kept`, `margin ${a.margin}, conflicts ${a.conf}, small ${a.small}, aspect ${a.aspect}`);
      }
      // locks
      const L = P.items[0], S2 = P.items[1];
      L.lockPos = true; L.x = cr.x + cr.w / 2 - L.w / 2; L.y = cr.y + cr.h / 2 - L.h / 2;
      S2.lockSize = true; S2.w = 100; S2.h = 100 / Model.cropAspect(S2, App.photo(S2.photoId));
      const keep = { x: L.x, y: L.y, w: S2.w, h: S2.h };
      Object.assign(AutoLayout.opts(), { algo: 'rows' });
      let res = AutoLayout.compute();
      if (res.ok) applyBest(res);
      const la = audit();
      ok(res.ok && L.x === keep.x && L.y === keep.y, 'position-locked image is a fixed obstacle');
      ok(S2.w === keep.w && S2.h === keep.h, 'size-locked image is never resized');
      ok(!la.conf && !la.margin, 'layout around locked images is valid', `conflicts ${la.conf}, margin ${la.margin}`);
      L.lockPos = false; S2.lockSize = false;
      // infeasible minimum
      P.settings.minSize = 4 * 72;
      res = AutoLayout.compute();
      const msg = res.infeasible && res.infeasible.msg;
      ok(msg && /images can't all be ≥ 4(\.00)? in\. Largest feasible minimum: [\d.]+ in$/.test(msg), 'explains an impossible minimum size', msg || 'no message');
      if (res.infeasible) {
        P.settings.minSize = res.infeasible.Y;
        res = AutoLayout.compute();
        if (res.ok) applyBest(res);
        const fa = audit();
        ok(res.ok && !res.infeasible && !fa.small && !fa.conf, 'the suggested lower minimum works', `${Units.fmtL(res.infeasible ? res.infeasible.Y : P.settings.minSize, 'in')}`);
      }
      P.settings.minSize = 72;

      /* ---------- undo / redo ---------- */
      prog.set(0.8, 'Checking undo…');
      History.reset();
      const it = P.items[2], x0 = it.x;
      it.x = x0 + 10; History.seal(); History.commit('move'); History.seal();
      History.undo();
      ok(near(App.proj.items[2].x, x0), 'undo restores the previous position');
      History.redo();
      ok(near(App.proj.items[2].x, x0 + 10), 'redo re-applies it');
      History.reset();
      const n0 = History.undoStack.length;
      for (let k = 1; k <= 5; k++) { App.proj.items[2].x = x0 + k; History.commit('drag:' + App.proj.items[2].id); }
      History.seal();
      ok(History.undoStack.length === n0 + 1, 'a drag merges into one undo step', History.undoStack.length - n0);
      History.undo();
      ok(near(App.proj.items[2].x, x0 + 10), '…and undoes as one step');
      History.reset();
      for (let k = 0; k < 230; k++) { App.proj.items[3].y += 0.25; History.seal(); History.commit('n'); }
      ok(History.undoStack.length >= 200, 'undo depth ≥ 200', History.undoStack.length);
      History.undo(); History.undo();
      ok(History.redoStack.length === 2, 'redo stack fills on undo');
      App.proj.items[3].y += 1; History.commit('new');
      ok(History.redoStack.length === 0, 'a new change clears redo');
    } catch (e) {
      console.error(e);
      ok(false, 'self-test crashed', e && e.message);
    } finally {
      prog.close();
      // drop the scratch photos' blobs and put the user's project back exactly as it was
      try { for (const ph of (App.proj && App.proj.photos) || []) for (const k of ['orig:', 'work:', 'thumb:']) await DB.del('blobs', k + ph.id); } catch (e) { /* */ }
      App.proj = saved.proj; App.sel = saved.sel; App.rebuildPhotoIndex();
      History.undoStack = saved.undo; History.redoStack = saved.redo; History.cur = saved.cur; History.lastKey = null; History.updateButtons();
      Autosave.enabled = saved.auto; toast.muted = false;
      if (Autosave.enabled && Autosave.dirty) Autosave.schedule(); else Autosave.ind('Saved ✓', 'ok');
      Bus.emit('project:loaded', App.proj);
      Bus.emit('changed', { full: true, history: true, noSave: true });
      Bus.emit('selection');
      LibraryUI.render();
    }
    const pass = results.filter(r => r.pass).length, fail = results.length - pass;
    window.__selftest = { pass, fail, results };
    this.show(results, pass, fail);
    return window.__selftest;
  },

  show(results, pass, fail) {
    const rows = results.map(r => el('tr', {},
      el('td', { class: r.pass ? 'pass' : 'fail', text: r.pass ? '✓' : '✗' }),
      el('td', { text: r.name }),
      el('td', { class: 'small muted', text: r.detail })));
    const body = el('div', { class: 'col' },
      el('div', { html: `<b>${pass}</b> passed, <b>${fail}</b> failed.` }),
      el('div', { style: { maxHeight: '60vh', overflow: 'auto' } }, el('table', { class: 'tests' }, ...rows)));
    Modal.open({ title: fail ? 'Self-test: problems found' : 'Self-test passed 🎄', body, width: 640, buttons: [{ label: 'Close', value: 'ok', cls: 'green' }] });
  },
};
window.SelfTest = SelfTest;
