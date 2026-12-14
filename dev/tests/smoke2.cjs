// Phase 2+3 smoke test: Selected panel fields, padding/gap snapping, captions, swap, undo depth,
// crop, rotate/flip, adjustments, shapes, border/shadow.
// usage: NODE_PATH=<tools/node_modules> node dev/tests/smoke2.cjs <imgDir> <outDir>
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

  // place 3 photos side by side (centers)
  const ids = await page.evaluate(() => {
    const ps = CLS.App.proj.photos.slice(0, 3);
    const out = ps.map((p, i) => CLS.Editor.addPhotoAt(p.id, 150 + i * 160, 200, { noCommit: true }).id);
    CLS.History.commit('test'); CLS.History.seal();
    return out;
  });
  ok(ids.length === 3, 'placed 3 items');
  const it = id => page.evaluate(id => JSON.parse(JSON.stringify(CLS.App.itemById(id))), id);

  // --- select first, set W via panel
  await page.evaluate(id => { CLS.Editor.setSel([id]); CLS.Panels.show('selected'); }, ids[0]);
  const a0 = await it(ids[0]);
  const wIn = page.locator('#tab-selected input[data-key="pw"]');
  await wIn.fill('2'); await wIn.press('Enter');
  const a1 = await it(ids[0]);
  ok(Math.abs(a1.w - 144) < 0.2, `W field → 2 in (w=${a1.w.toFixed(2)}pt)`);
  ok(Math.abs(a1.w / a1.h - a0.w / a0.h) < 0.01, 'W field kept aspect (lock aspect on)');

  // --- per-image padding & gap math
  await page.locator('#tab-selected details[data-sec="pad"]').evaluate(d => d.open = true);
  const padUse = page.locator('#tab-selected input[data-key="pad-use"]');
  await padUse.uncheck();
  const pr = await it(ids[0]);
  ok(pr.padding && typeof pr.padding.r === 'number', 'own padding created on uncheck');
  const gapInfo = await page.evaluate(ids => {
    const A = CLS.App.itemById(ids[0]), B = CLS.App.itemById(ids[1]);
    A.padding = { t: 9, r: 9, b: 9, l: 9 }; B.padding = null;
    const g = CLS.App.proj.settings.padding;
    return { need: CLS.Model.requiredGap(A, B, CLS.App.proj, 'x'), expect: 9 + g.l };
  }, ids);
  ok(Math.abs(gapInfo.need - gapInfo.expect) < 1e-6, `gap = sum of facing paddings (${gapInfo.need}pt)`);
  // snap: place B just right of A within threshold, then snap
  const snap = await page.evaluate(ids => {
    const A = CLS.App.itemById(ids[0]), B = CLS.App.itemById(ids[1]);
    const need = CLS.Model.requiredGap(A, B, CLS.App.proj, 'x');
    const G = { x: A.x + A.w + need + 0.6, y: A.y, w: B.w, h: B.h };
    const s = CLS.Canvas.snapBox(G, new Set([B.id]), CLS.Model.effPadding(B, CLS.App.proj));
    return { landed: G.x + s.dx, want: A.x + A.w + need };
  }, ids);
  ok(Math.abs(snap.landed - snap.want) < 0.01, `snapping respects padding (lands at ${snap.landed.toFixed(2)}, want ${snap.want.toFixed(2)})`);
  const marg = await page.evaluate(ids => {
    const A = CLS.App.itemById(ids[0]); const m = CLS.App.proj.page.margins;
    const G = { x: m.l + 2, y: A.y, w: A.w, h: A.h };
    const s = CLS.Canvas.snapBox(G, new Set(CLS.App.proj.items.map(i => i.id)), CLS.Model.effPadding(A, CLS.App.proj));
    return { landed: G.x + s.dx, m: m.l };
  }, ids);
  ok(Math.abs(marg.landed - marg.m) < 0.01, 'padding never applies against margins (snaps flush to margin)');

  // --- caption
  await page.evaluate(id => CLS.Editor.setSel([id]), ids[0]);
  await page.locator('#tab-selected details[data-sec="cap"]').evaluate(d => d.open = true);
  await page.locator('#tab-selected input[data-key="cap-on"]').check();
  await page.locator('#tab-selected details[data-sec="cap"] textarea').fill('Merry Christmas\nfrom us');
  await page.waitForTimeout(150);
  const capTxt = await page.locator(`.caption[data-id="${ids[0]}"]`).innerText();
  ok(/Merry Christmas/.test(capTxt) && /from us/.test(capTxt), 'caption rendered on page (multiline)');
  const capBox = await page.locator(`.caption[data-id="${ids[0]}"]`).boundingBox();
  const itBox = await page.locator(`.item[data-id="${ids[0]}"]`).boundingBox();
  ok(capBox.y >= itBox.y + itBox.height - 2, 'caption sits below the image by default');
  const fp = await page.evaluate(id => { const A = CLS.App.itemById(id); return { f: CLS.Model.footprint(A), a: { y: A.y, h: A.h } }; }, ids[0]);
  ok(fp.f.h > fp.a.h + 5, 'outside caption counts in footprint');
  // drag caption
  await page.mouse.move(capBox.x + capBox.width / 2, capBox.y + capBox.height / 2);
  await page.mouse.down(); await page.mouse.move(capBox.x + capBox.width / 2 + 30, capBox.y + capBox.height / 2 + 20, { steps: 5 }); await page.mouse.up();
  const cap = (await it(ids[0])).caption;
  ok(Math.abs(cap.dx) > 5 || Math.abs(cap.dy) > 5, `caption drag stored as offset (${(cap.dx || 0).toFixed(1)},${(cap.dy || 0).toFixed(1)})`);
  // position select
  await page.locator('#tab-selected select[data-key="cap-pos"]').selectOption('overlay-bottom');
  ok((await it(ids[0])).caption.position === 'overlay-bottom', 'caption position select');
  // apply style to all
  const applyAll = page.locator('#tab-selected details[data-sec="cap"] button', { hasText: /apply/i }).first();
  if (await applyAll.count()) {
    await page.locator('#tab-selected details[data-sec="cap"] input[data-key="cap-size"]').fill('20');
    await page.locator('#tab-selected details[data-sec="cap"] input[data-key="cap-size"]').press('Enter');
    await applyAll.click();
    const sizes = await page.evaluate(() => CLS.App.proj.items.filter(i => i.caption).map(i => i.caption.size));
    const def = await page.evaluate(() => CLS.App.proj.settings.captionStyle.size);
    ok(def === 20 || sizes.every(s => s === 20), 'apply caption style to all');
  } else ok(false, 'apply-to-all caption button present');

  // --- swap
  const s0 = await it(ids[1]), s1 = await it(ids[2]);
  await page.evaluate(ids => CLS.Editor.setSel([ids[1], ids[2]]), ids);
  await page.locator('#desk').focus();
  await page.keyboard.press('Control+d');
  const t0 = await it(ids[1]), t1 = await it(ids[2]);
  ok(Math.abs((t0.x + t0.w / 2) - (s1.x + s1.w / 2)) < 0.5 && Math.abs((t1.x + t1.w / 2) - (s0.x + s0.w / 2)) < 0.5, 'Ctrl+D swaps positions');

  // --- multi align
  await page.evaluate(ids => CLS.Editor.setSel(ids), ids);
  await page.evaluate(() => CLS.Editor.align('top'));
  const tops = await page.evaluate(ids => ids.map(id => CLS.App.itemById(id).y), ids);
  ok(tops.every(y => Math.abs(y - tops[0]) < 0.01), 'align top');

  // --- phase 3: crop / rotate / adjust / shapes / effects on item 1
  await page.evaluate(id => { CLS.Editor.setSel([id]); }, ids[1]);
  const secOpen = s => page.locator(`#tab-selected details[data-sec="${s}"]`).evaluate(d => d.open = true);
  for (const s of ['crop', 'xf', 'adj', 'shape', 'fx']) await secOpen(s);
  const setRange = async (key, v) => page.locator(`#tab-selected input[data-key="${key}"]`).evaluate((r, v) => { r.value = v; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); }, v);
  await setRange('cropzoom', 2);
  const cz = (await it(ids[1])).crop;
  ok(cz.w < 0.6 && cz.h < 0.6, `crop zoom 2× (crop ${cz.w.toFixed(2)}×${cz.h.toFixed(2)})`);
  await page.keyboard.press('Enter'); // enter crop mode
  ok(await page.evaluate(() => CLS.App.mode === 'crop'), 'Enter → crop mode');
  await page.keyboard.press('Escape');
  ok(await page.evaluate(() => CLS.App.mode !== 'crop'), 'Esc leaves crop mode');
  const w90 = await it(ids[1]);
  await page.locator('#tab-selected details[data-sec="xf"] button', { hasText: '⟳ 90°' }).click();
  const r90 = await it(ids[1]);
  ok(((r90.rot90 || 0) % 4 + 4) % 4 === 1 || r90.photoRot === 90, 'rotate photo 90° right');
  ok(Math.abs(r90.w - w90.h) < 0.5 && Math.abs(r90.h - w90.w) < 0.5, 'frame swapped for 90° rotation');
  await setRange('straighten', 7);
  ok((await it(ids[1])).straighten === 7, 'straighten slider');
  await setRange('adj-brightness', 30);
  await setRange('adj-warmth', -20);
  const adj = (await it(ids[1])).adj;
  ok(adj.brightness === 30 && adj.warmth === -20, 'adjust sliders write item.adj');
  await page.locator('#tab-selected details[data-sec="adj"] button', { hasText: /^Sepia$/ }).click();
  ok((await it(ids[1])).adj.sepia > 0 || (await it(ids[1])).adj.saturation < 0, 'sepia preset');
  const shapes = await page.locator('#tab-selected .shape-grid button').count();
  ok(shapes >= 11, `${shapes} shape buttons`);
  for (let i = 0; i < shapes; i++) { await page.locator('#tab-selected .shape-grid button').nth(i).click(); }
  await page.locator('#tab-selected .shape-grid button[data-tip="Heart"]').click();
  ok((await it(ids[1])).shape.type === 'heart', 'heart shape');
  await setRange('bw', 4);
  await page.locator('#tab-selected input[data-key="sh-on"]').check();
  const fx = await it(ids[1]);
  ok(fx.border.width === 4 && fx.shadow.on, 'border + shadow');
  await page.waitForTimeout(600);
  // rendered pixels exist (non-blank canvas for the item)
  const painted = await page.evaluate(id => {
    const cv = document.querySelector(`.item[data-id="${id}"] canvas`);
    if (!cv) return 'nocanvas';
    const t = document.createElement('canvas'); t.width = cv.width; t.height = cv.height;
    const c = t.getContext('2d'); c.drawImage(cv, 0, 0); const d = c.getImageData(0, 0, cv.width, cv.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n / (d.length / 4);
  }, ids[1]);
  ok(typeof painted === 'number' && painted > 0.2 && painted < 0.95, `heart rendered (coverage ${typeof painted === 'number' ? painted.toFixed(2) : painted})`);
  await page.screenshot({ path: path.join(outDir, 'smoke2-a.png') });

  // --- undo all the way back, then redo all
  const depth = await page.evaluate(() => CLS.History.stack ? CLS.History.stack.length : (CLS.History.undoStack || []).length);
  for (let i = 0; i < 80; i++) await page.evaluate(() => CLS.History.undo());
  const after = await page.evaluate(() => CLS.App.proj.items.length);
  ok(after === 0, `undo back to empty page (history depth ${depth})`);
  for (let i = 0; i < 80; i++) await page.evaluate(() => CLS.History.redo());
  const re = await it(ids[1]);
  ok(re.shape.type === 'heart' && re.shadow.on && re.border.width === 4, 'redo restores all edits');

  // --- delete returns to library
  await page.evaluate(id => CLS.Editor.setSel([id]), ids[2]);
  await page.locator('#desk').focus();
  await page.keyboard.press('Delete');
  const lib = await page.evaluate(pid => CLS.Library.isAdded(pid), (await page.evaluate(() => CLS.App.proj.photos[2].id)));
  ok(!lib, 'Delete returns photo to library');

  console.log(errs.length ? 'console errors:\n' + errs.join('\n') : 'no console errors');
  if (errs.length) fails++;
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
