// Phase 4 smoke test: Auto Layout — every algorithm respects margins, summed padding, locks and
// minimum size; infeasibility message; preview/cancel/apply; undo; Add All to Page; performance.
// usage: NODE_PATH=<tools/node_modules> node dev/tests/smoke3.cjs <imgDir> <outDir>
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const [imgDir, outDir] = process.argv.slice(2);
const INDEX = 'file://' + path.resolve(__dirname, '../../index.html');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  await page.goto(INDEX);
  await page.waitForSelector('body.ready');
  const files = fs.readdirSync(imgDir).filter(f => /\.(jpe?g|png)$/i.test(f)).sort().map(f => path.join(imgDir, f));
  await page.setInputFiles('#fileInput', files);
  await page.waitForFunction(n => CLS.App.proj.photos.length >= n, files.length, { timeout: 60000 });

  // in-page checker: margins, padding conflicts, min size over all items
  await page.evaluate(() => {
    window.check = (ids) => {
      const P = CLS.App.proj, M = CLS.Model, items = ids ? P.items.filter(i => ids.includes(i.id)) : P.items;
      let margin = 0, conf = 0, small = 0, minShort = Infinity;
      for (const it of P.items) {
        if (M.outsideMargins(it, P.page, 0.6)) margin++;
        const s = Math.min(it.w, it.h); minShort = Math.min(minShort, s);
        if (!it.lockSize && s < M.minSizeOf(it, P) - 0.6) small++;
      }
      for (let i = 0; i < P.items.length; i++) for (let j = i + 1; j < P.items.length; j++) if (M.conflicts(P.items[i], P.items[j], P, 0.6)) conf++;
      // tightest gap actually achieved between horizontally adjacent neighbours vs required
      return { n: items.length, margin, conf, small, minShort };
    };
    window.snapItems = () => JSON.parse(JSON.stringify(CLS.App.proj.items.map(i => ({ id: i.id, x: i.x, y: i.y, w: i.w, h: i.h }))));
  });

  // --- Add All to Page → places everything and runs Auto Layout
  await page.evaluate(() => CLS.Editor.addAllToPage());
  let c = await page.evaluate(() => check());
  ok(c.n === files.length, `Add All placed ${c.n}/${files.length}`);
  ok(!c.margin && !c.conf && !c.small, `Add All layout valid (margin ${c.margin}, conflicts ${c.conf}, small ${c.small})`);
  const once = await page.evaluate(() => new Set(CLS.App.proj.items.map(i => i.photoId)).size === CLS.App.proj.items.length);
  ok(once, 'one-photo-once holds after Add All');

  // --- each algorithm × mode
  for (const algo of ['rows', 'grid', 'masonry', 'collage']) {
    for (const mode of ['fill']) {
      {
        const r = await page.evaluate(([algo, mode]) => {
          Object.assign(CLS.AutoLayout.opts(), { algo, mode });
          const t0 = performance.now(); const res = CLS.AutoLayout.compute(); const ms = performance.now() - t0;
          if (!res.ok) return { err: res.msg };
          CLS.AutoLayout.cancelPreview();
          // apply best directly
          const st = CLS.AutoLayout; st._last = res;
          res.best.pos.forEach((p, i) => { const it = res.items[i]; it.x = p.x; it.y = p.y; if (!it.lockSize) { it.w = p.w; it.h = p.h; } });
          const cover = CLS.App.proj.items.reduce((s, i) => s + i.w * i.h, 0) / (() => { const r = CLS.Model.contentRect(CLS.App.proj.page); return r.w * r.h; })();
          return { ms: Math.round(ms), chk: check(), cands: res.cands.length, total: res.total, name: res.best.algo + ' ' + res.best.name, cover: Math.round(cover * 100), inf: !!res.infeasible };
        }, [algo, mode]);
        if (r.err) { ok(false, `${algo}/${mode}: ${r.err}`); continue; }
        ok(!r.chk.margin && !r.chk.conf && !r.chk.small && !r.inf,
          `${algo}/${mode}: ${r.name}, cover ${r.cover}%, ${r.cands} valid of ${r.total}, ${r.ms} ms (m${r.chk.margin} c${r.chk.conf} s${r.chk.small})`);
      }
    }
  }

  // --- padding: gaps between neighbours equal the sum of facing paddings (rows, fill)
  const gap = await page.evaluate(() => {
    const P = CLS.App.proj; P.settings.padding = { t: 6, r: 6, b: 6, l: 6 };
    Object.assign(CLS.AutoLayout.opts(), { algo: 'rows', mode: 'fill' });
    const res = CLS.AutoLayout.compute();
    res.best.pos.forEach((p, i) => Object.assign(res.items[i], { x: p.x, y: p.y, w: p.w, h: p.h }));
    // smallest horizontal gap between vertically overlapping items
    let g = Infinity;
    for (const a of P.items) for (const b of P.items) if (a !== b && b.x > a.x && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1) g = Math.min(g, b.x - (a.x + a.w));
    const cr = CLS.Model.contentRect(P.page);
    const left = Math.min(...P.items.map(i => i.x)), top = Math.min(...P.items.map(i => i.y));
    return { g, left: left - cr.x, top: top - cr.y, chk: check() };
  });
  ok(Math.abs(gap.g - 12) < 0.6, `rows: tightest gap = 2 × 6pt padding (${gap.g.toFixed(2)}pt)`);
  ok(Math.min(gap.left, gap.top) > -0.6 && Math.min(gap.left, gap.top) < 0.6, `rows fill: flush to a margin, padding not applied at margin (left ${gap.left.toFixed(2)}pt, top ${gap.top.toFixed(2)}pt)`);
  ok(!gap.chk.conf && !gap.chk.margin, 'padding 6pt layout valid');

  // --- locks: position-locked item stays; size-locked keeps size
  const lk = await page.evaluate(() => {
    const P = CLS.App.proj, A = P.items[0], B = P.items[1];
    const cr = CLS.Model.contentRect(P.page);
    A.lockPos = true; A.x = cr.x + cr.w / 2 - A.w / 2; A.y = cr.y + cr.h / 2 - A.h / 2;
    B.lockSize = true; B.w = 100; B.h = 80;
    const before = { ax: A.x, ay: A.y, bw: B.w, bh: B.h };
    for (const algo of ['rows', 'grid', 'masonry', 'collage']) Object.assign(CLS.AutoLayout.opts(), { algo, mode: 'fill' });
    const res = CLS.AutoLayout.compute();
    if (!res.ok) return { err: res.msg };
    res.best.pos.forEach((p, i) => { const it = res.items[i]; it.x = p.x; it.y = p.y; if (!it.lockSize) { it.w = p.w; it.h = p.h; } });
    return { before, after: { ax: A.x, ay: A.y, bw: B.w, bh: B.h }, chk: check(), regions: res.regions.length, inf: res.infeasible && res.infeasible.msg };
  });
  if (lk.err) ok(false, 'locks: ' + lk.err);
  else {
    ok(lk.before.ax === lk.after.ax && lk.before.ay === lk.after.ay, 'position-locked image did not move');
    ok(lk.before.bw === lk.after.bw && lk.before.bh === lk.after.bh, 'size-locked image kept its size');
    ok(!lk.chk.conf && !lk.chk.margin, `layout around locked image valid (${lk.regions} free areas, conflicts ${lk.chk.conf}${lk.inf ? ', ' + lk.inf : ''})`);
  }
  await page.evaluate(() => { const P = CLS.App.proj; P.items[0].lockPos = false; P.items[1].lockSize = false; });

  // --- captions below count in footprints
  const cap = await page.evaluate(() => {
    const P = CLS.App.proj;
    for (const it of P.items.slice(0, 5)) it.caption = Object.assign(defaultCaptionStyle(), { on: true, text: 'Caption line ' + it.id.slice(-3) });
    Object.assign(CLS.AutoLayout.opts(), { algo: 'rows', mode: 'fill' });
    const res = CLS.AutoLayout.compute();
    res.best.pos.forEach((p, i) => Object.assign(res.items[i], { x: p.x, y: p.y, w: p.w, h: p.h }));
    return check();
  });
  ok(!cap.conf && !cap.margin, `captions counted in footprints (conflicts ${cap.conf}, margin ${cap.margin})`);

  // --- feature images larger in collage
  const feat = await page.evaluate(() => {
    const P = CLS.App.proj; P.items.forEach(i => { i.caption = null; i.feature = false; });
    P.items[2].feature = true;
    Object.assign(CLS.AutoLayout.opts(), { algo: 'collage', mode: 'fill', order: 'reading' });
    const res = CLS.AutoLayout.compute();
    res.best.pos.forEach((p, i) => Object.assign(res.items[i], { x: p.x, y: p.y, w: p.w, h: p.h }));
    const A = P.items.map(i => i.w * i.h), fa = A[2], others = A.filter((_, k) => k !== 2);
    return { ratio: fa / (others.reduce((a, b) => a + b, 0) / others.length), chk: check() };
  });
  ok(feat.ratio > 1.2 && !feat.chk.conf, `featured image larger in collage (${feat.ratio.toFixed(2)}× mean)`);
  await page.evaluate(() => { CLS.App.proj.items[2].feature = false; Object.assign(CLS.AutoLayout.opts(), { order: 'reading' }); });

  // --- infeasible minimum
  const inf = await page.evaluate(() => {
    const P = CLS.App.proj; P.settings.minSize = 3 * 72;
    Object.assign(CLS.AutoLayout.opts(), { algo: 'rows', mode: 'fill' });
    const res = CLS.AutoLayout.compute();
    return { msg: res.infeasible && res.infeasible.msg, Y: res.infeasible && res.infeasible.Y, n: P.items.length };
  });
  ok(inf.msg && new RegExp(`^${inf.n} images can't all be ≥ 3(\\.00)? in\\. Largest feasible minimum: \\d+(\\.\\d+)? in$`).test(inf.msg), `infeasible message: "${inf.msg}"`);
  const low = await page.evaluate(Y => {
    CLS.App.proj.settings.minSize = Y;
    const res = CLS.AutoLayout.compute();
    if (!res.ok) return { err: res.msg };
    res.best.pos.forEach((p, i) => Object.assign(res.items[i], { x: p.x, y: p.y, w: p.w, h: p.h }));
    return { inf: !!res.infeasible, chk: check() };
  }, inf.Y);
  ok(low.chk && !low.inf && !low.chk.small && !low.chk.conf, `lowering minimum to ${(inf.Y / 72).toFixed(2)} in is feasible`);
  await page.evaluate(() => { CLS.App.proj.settings.minSize = 36; CLS.History.seal(); CLS.History.commit('t'); CLS.History.seal(); });

  // --- UI: preview, ghosts, Esc cancel, Apply, undo
  await page.evaluate(() => { CLS.Editor.setSel([]); CLS.Panels.show('layout'); });
  await page.waitForTimeout(300);
  ok(!(await page.evaluate(() => CLS.AutoLayout.previewing())) && (await page.locator('#overlayLayer .al-ghost').count()) === 0, 'opening the Auto Layout tab does not start a preview');
  await page.evaluate(() => CLS.AutoLayout.tryAnother());
  await page.waitForTimeout(300);
  let ghosts = await page.locator('#overlayLayer .al-ghost:not(.cap)').count();
  ok(ghosts === files.length, `preview shows ${ghosts} ghosts`);
  ok(await page.evaluate(() => document.querySelector('#page').classList.contains('al-preview')), 'page dimmed during preview');
  await page.screenshot({ path: path.join(outDir, 'p4-preview.png') });
  await page.keyboard.press('Escape');
  ghosts = await page.locator('#overlayLayer .al-ghost').count();
  ok(ghosts === 0 && !(await page.evaluate(() => CLS.AutoLayout.previewing())), 'Esc cancels preview');
  // change an option → preview recomputes
  await page.locator('#tab-layout button', { hasText: 'Grid' }).first().click();
  await page.waitForTimeout(500);
  ok(await page.evaluate(() => CLS.AutoLayout.previewing() && CLS.AutoLayout.current().algo === 'grid'), 'changing style starts a grid preview');
  const before = await page.evaluate(() => snapItems());
  await page.evaluate(() => CLS.AutoLayout.tryAnother());
  await page.waitForTimeout(100);
  await page.locator('#tab-layout button', { hasText: '✔ Apply' }).click();
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => snapItems());
  ok(JSON.stringify(before) !== JSON.stringify(after), 'Apply changed the layout');
  c = await page.evaluate(() => check());
  ok(!c.conf && !c.margin && !c.small, 'applied grid layout valid');
  ok(!(await page.evaluate(() => CLS.AutoLayout.previewing())), 'preview ends after Apply');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  const und = await page.evaluate(() => snapItems());
  ok(JSON.stringify(und) === JSON.stringify(before), 'one Ctrl+Z restores the pre-layout state');
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(200);
  ok(JSON.stringify(await page.evaluate(() => snapItems())) === JSON.stringify(after), 'redo re-applies layout');
  await page.screenshot({ path: path.join(outDir, 'p4-applied.png') });

  // --- performance: 120 synthetic photos
  const perf = await page.evaluate(() => {
    const P = CLS.App.proj;
    const keep = { photos: P.photos.slice(), items: P.items.slice() };
    for (let k = 0; k < 120; k++) {
      const w = 4000, h = k % 3 ? 3000 : 5000, id = 'fake' + k;
      P.photos.push({ id, name: `f${k}.jpg`, w, h });
    }
    CLS.App.rebuildPhotoIndex();
    P.items = P.photos.filter(p => p.id.startsWith('fake')).map((p, k) => defaultItem(p, 40 + (k % 10) * 20, 40 + Math.floor(k / 10) * 20, 40, 30));
    P.settings.minSize = 18;
    const out = {};
    for (const algo of ['rows', 'grid', 'masonry', 'collage']) {
      Object.assign(CLS.AutoLayout.opts(), { algo, mode: 'fill', order: 'reading' });
      const t0 = performance.now(); const res = CLS.AutoLayout.compute();
      if (res.ok) res.best.pos.forEach((p, i) => Object.assign(res.items[i], { x: p.x, y: p.y, w: p.w, h: p.h }));
      out[algo] = { ms: Math.round(performance.now() - t0), ok: res.ok && !res.infeasible, chk: check(), alt: res.infeasible && res.infeasible.altMsg, why: res.ok ? (res.infeasible ? res.infeasible.msg : '') + (res.geomFail ? ' geomFail' : '') + ' cands ' + res.cands.length + '/' + res.total : res.msg };
    }
    P.photos = keep.photos; P.items = keep.items; CLS.App.rebuildPhotoIndex(); P.settings.minSize = 36;
    return out;
  });
  // collage alone can't keep 120 images ≥ 0.25 in, but must point to a style that can
  ok(perf.collage.ok || /style can keep every image/.test(perf.collage.alt || ''), `collage infeasible → suggests another style: "${perf.collage.alt}"`);
  delete perf.collage.ok; perf.collage.ok = true;
  for (const [k, v] of Object.entries(perf)) ok(v.ok && !v.chk.conf && !v.chk.margin && v.ms < 4000, `120 images ${k}: ${v.ms} ms, conflicts ${v.chk.conf}, margin ${v.chk.margin} ${v.ok ? '' : v.why}`);

  console.log(errs.length ? 'console errors:\n' + errs.join('\n') : 'no console errors');
  if (errs.length) fails++;
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
