// Phase 5/6 smoke test: Word export. New-document mode, append mode against several base documents,
// re-export (replaces the tool's own page), Export button download, reference pane, layout reload.
// Writes .docx files plus expected.json (positions in pt) for dev/tests/check-docx.py.
// usage: NODE_PATH=<tools/node_modules> node dev/tests/smoke4.cjs <colorImgDir> <photoDir> <baseDir> <outDir>
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const [colDir, photoDir, baseDir, outDir] = process.argv.slice(2);
const INDEX = 'file://' + path.resolve(__dirname, '../../index.html');
fs.mkdirSync(outDir, { recursive: true });
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const expected = {};

// colour → layout [name, x, y, w] (h from aspect). c1 has a caption with a unique background colour.
const LAYOUT = [['c1.jpg', 40, 40, 200], ['c2.jpg', 300, 40, 120], ['c3.jpg', 450, 60, 130], ['c4.jpg', 40, 260, 260],
  ['c5.jpg', 330, 250, 150], ['c6.jpg', 12, 470, 180], ['c7.jpg', 230, 470, 140], ['c8.jpg', 400, 500, 180], ['c9.png', 420, 660, 120]];
const COLORS = { 'c1.jpg': [230, 30, 30], 'c2.jpg': [30, 170, 60], 'c3.jpg': [30, 60, 220], 'c4.jpg': [240, 210, 20], 'c5.jpg': [200, 30, 200],
  'c6.jpg': [20, 200, 210], 'c7.jpg': [250, 130, 10], 'c8.jpg': [110, 40, 170], 'c9.png': [0, 120, 90] };
const CAPBG = [0, 255, 128];

async function freshPage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.errs = [];
  page.on('console', m => { if (m.type() === 'error') page.errs.push(m.text()); });
  page.on('pageerror', e => page.errs.push(String(e)));
  await page.goto(INDEX);
  await page.waitForSelector('body.ready');
  return page;
}
async function addFiles(page, dir, re) {
  const files = fs.readdirSync(dir).filter(f => re.test(f)).sort().map(f => path.join(dir, f));
  const before = await page.evaluate(() => CLS.App.proj.photos.length);
  await page.setInputFiles('#fileInput', files);
  await page.waitForFunction(n => CLS.App.proj.photos.length >= n, before + files.length, { timeout: 60000 });
  return files;
}
async function buildToFile(page, file, opts = { dpi: 150 }) {
  const r = await page.evaluate(async (opts) => {
    const res = await CLS.Docx.build(opts);
    const buf = new Uint8Array(await res.blob.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return { b64: btoa(s), name: res.name, missing: res.missing.length };
  }, opts);
  fs.writeFileSync(path.join(outDir, file), Buffer.from(r.b64, 'base64'));
  return r;
}
async function placeColors(page) {
  return page.evaluate(([LAYOUT, CAPBG]) => {
    const P = CLS.App.proj;
    P.page.bg = '#f6f1e4';
    for (const [name, x, y, w] of LAYOUT) {
      const ph = P.photos.find(p => p.name === name);
      const it = CLS.Editor.addPhotoAt(ph.id, null, null, { noCommit: true });
      Object.assign(it, { x, y, w, h: Math.round(w * ph.h / ph.w * 100) / 100 });
      if (name === 'c1.jpg') {
        it.caption = Object.assign({}, P.settings.captionStyle, { on: true, text: 'Merry Christmas\nfrom all of us', dx: 0, dy: 0,
          bg: { on: true, color: '#' + CAPBG.map(v => v.toString(16).padStart(2, '0')).join(''), opacity: 1 }, color: '#000000', position: 'below' });
      }
    }
    CLS.History.commit('test'); CLS.Bus.emit('changed');
    const out = {};
    for (const it of P.items) {
      const ph = CLS.App.photo(it.photoId);
      let r = { x: it.x, y: it.y, w: it.w, h: it.h };
      if (ph.name === 'c9.png') r = { x: it.x + it.w / 4, y: it.y + it.h / 4, w: it.w / 2, h: it.h / 2 };
      out[ph.name] = r;
      if (CLS.Model.captionOn(it)) { const c = CLS.Model.captionBox(it); out['caption'] = { x: c.x, y: c.y, w: c.w, h: c.h }; }
    }
    return { boxes: out, page: { w: P.page.w, h: P.page.h } };
  }, [LAYOUT, CAPBG]);
}

(async () => {
  const browser = await chromium.launch();

  /* ---------- A. new document, colour blocks (positions) ---------- */
  let page = await freshPage(browser);
  await addFiles(page, colDir, /\.(jpe?g|png)$/i);
  const geo = await placeColors(page);
  let r = await buildToFile(page, 'new-colors.docx');
  ok(r.missing === 0, 'new-colors: no missing photos');
  ok(/\d{4}-\d\d-\d\d\.docx$/.test(r.name), 'new-colors: default name "<project> <date>.docx" → ' + r.name);
  expected['new-colors.docx'] = { page: 'last', pages: 1, ...geo };

  /* ---------- B. Export button → download event ---------- */
  await page.click('#btnExport');
  await page.waitForSelector('.modal');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }),
    page.locator('.modal footer button', { hasText: 'Export' }).click()]);
  const dlPath = path.join(outDir, 'download-' + dl.suggestedFilename());
  await dl.saveAs(dlPath);
  ok(fs.statSync(dlPath).size > 10000 && /\.docx$/.test(dl.suggestedFilename()), 'Export button downloads ' + dl.suggestedFilename());

  /* ---------- C. append mode against each base document ---------- */
  const bases = fs.readdirSync(baseDir).filter(f => /^base-.*\.docx$/.test(f)).sort();
  for (const b of bases) {
    await page.setInputFiles('#docxInput', path.join(baseDir, b));
    await page.waitForFunction(n => CLS.App.proj.base && CLS.App.proj.base.name === n, b, { timeout: 20000 });
    const chip = await page.evaluate(() => !document.querySelector('#baseDocChip').hidden && document.querySelector('#baseDocName').textContent);
    ok(chip === b, `append ${b}: base chip shows name`);
    await page.waitForFunction(() => document.querySelector('#refContent').children.length > 0, null, { timeout: 20000 });
    const rendered = await page.evaluate(() => document.querySelectorAll('#refContent section, #refContent .docx').length);
    ok(rendered > 0, `append ${b}: reference pane rendered (${rendered} page elements)`);
    const out = 'append-' + b.replace(/^base-/, '');
    r = await buildToFile(page, out);
    ok(/ - with photos\.docx$/.test(r.name), `append ${b}: output name → ${r.name}`);
    expected[out] = { page: 'last', base: b, ...geo };
  }
  // keepHeaders variant on the complex base
  await page.setInputFiles('#docxInput', path.join(baseDir, 'base-complex.docx'));
  await page.waitForFunction(() => CLS.App.proj.base && CLS.App.proj.base.name === 'base-complex.docx');
  await buildToFile(page, 'append-complex-keephf.docx', { dpi: 150, keepHeaders: true });
  expected['append-complex-keephf.docx'] = { page: 'last', base: 'base-complex.docx', keepHeaders: true, ...geo };

  /* ---------- D. re-export: open our own output; offer modal; replace page ---------- */
  await page.setInputFiles('#docxInput', path.join(outDir, 'append-complex.docx'));
  await page.waitForSelector('.modal', { timeout: 20000 });
  const offer = await page.evaluate(() => document.querySelector('.modal').textContent);
  ok(/already has a photo page/.test(offer), 'opening our own output offers to load the layout');
  await page.locator('.modal footer button', { hasText: 'Not now' }).click();
  // move one block so the re-export is visibly different
  await page.evaluate(() => { const it = CLS.App.proj.items.find(i => CLS.App.photo(i.photoId).name === 'c3.jpg'); it.x = 440; it.y = 80; CLS.Bus.emit('changed'); });
  const geo2 = await page.evaluate(() => {
    const o = {}; for (const it of CLS.App.proj.items) { const n = CLS.App.photo(it.photoId).name; if (n === 'c3.jpg') o[n] = { x: it.x, y: it.y, w: it.w, h: it.h }; } return o;
  });
  r = await buildToFile(page, 'reexport-complex.docx');
  expected['reexport-complex.docx'] = { page: 'last', base: 'base-complex.docx', reexportOf: 'append-complex.docx', boxes: geo2, page2: geo.page };
  // and a second round of re-export to be sure it is idempotent
  await page.setInputFiles('#docxInput', path.join(outDir, 'reexport-complex.docx'));
  await page.waitForSelector('.modal', { timeout: 20000 });
  await page.locator('.modal footer button', { hasText: 'Not now' }).click();
  r = await buildToFile(page, 'reexport2-complex.docx');
  expected['reexport2-complex.docx'] = { page: 'last', base: 'base-complex.docx', reexportOf: 'append-complex.docx', boxes: geo2 };

  /* ---------- E. load layout from a Word file as a new project ---------- */
  await page.setInputFiles('#docxInput', path.join(outDir, 'new-colors.docx'));
  await page.waitForSelector('.modal', { timeout: 20000 });
  const nItems = await page.evaluate(() => CLS.App.proj.items.length);
  await page.locator('.modal footer button', { hasText: 'Load layout' }).click();
  await page.waitForFunction(() => / \(from Word\)$/.test(CLS.App.proj.name), null, { timeout: 20000 });
  const loaded = await page.evaluate(() => ({ n: CLS.App.proj.items.length, base: CLS.App.proj.base && CLS.App.proj.base.name,
    missing: CLS.App.proj.items.filter(i => !CLS.App.photo(i.photoId)).length }));
  ok(loaded.n === nItems && loaded.missing === 0, `layout loaded from Word: ${loaded.n} items, ${loaded.missing} without photo`);
  ok(page.errs.length === 0, 'no console errors (colour run)' + (page.errs.length ? ': ' + page.errs.join(' | ') : ''));
  await page.context().close();

  /* ---------- F. effects: real photos, rotation, shapes, borders, shadows, adjustments, captions ---------- */
  page = await freshPage(browser);
  await addFiles(page, photoDir, /\.(jpe?g|png)$/i);
  await page.evaluate(() => CLS.Editor.addAllToPage());
  await page.evaluate(() => {
    const P = CLS.App.proj, S = ['rect', 'rounded', 'circle', 'ellipse', 'heart', 'star', 'tree', 'ornament', 'hexagon', 'arch', 'stamp'];
    P.page.bg = '#0f5132';
    P.items.forEach((it, k) => {
      it.shape = { type: S[k % S.length], radius: 18 };
      if (k % 3 === 0) it.shadow = { on: true, dx: 4, dy: 4, blur: 8, color: '#000000', opacity: 0.5 };
      if (k % 4 === 1) it.border = { width: 4, color: '#ffd700' };
      if (k === 2) it.rot = 12;
      if (k === 3) it.adj.sepia = 1;
      if (k === 4) { it.adj.saturation = -100; it.straighten = 8; }
      const pos = ['below', 'above', 'overlay-top', 'overlay-bottom', 'left', 'right'][k % 6];
      if (k < 6) it.caption = Object.assign({}, P.settings.captionStyle, { on: true, text: 'Caption ' + pos + (k === 0 ? ' — “quotes” & <tags>' : ''), dx: 0, dy: 0,
        position: pos, color: '#ffffff', outline: k === 1, shadow: k === 2, bold: k === 3, underline: k === 4, align: ['left', 'center', 'right'][k % 3],
        bg: { on: k % 2 === 0, color: '#8b0000', opacity: 0.6 }, w: k === 5 ? 90 : 'auto' });
    });
    CLS.History.commit('fx'); CLS.Bus.emit('changed');
  });
  r = await buildToFile(page, 'new-effects.docx', { dpi: 150 });
  expected['new-effects.docx'] = { page: 'last', pages: 1, visual: true };
  await page.setInputFiles('#docxInput', path.join(baseDir, 'base-complex.docx'));
  await page.waitForFunction(() => CLS.App.proj.base && CLS.App.proj.base.name === 'base-complex.docx');
  r = await buildToFile(page, 'append-effects-complex.docx', { dpi: 150 });
  expected['append-effects-complex.docx'] = { page: 'last', base: 'base-complex.docx', visual: true };
  ok(page.errs.length === 0, 'no console errors (effects run)' + (page.errs.length ? ': ' + page.errs.join(' | ') : ''));

  fs.writeFileSync(path.join(outDir, 'expected.json'), JSON.stringify({ colors: COLORS, capbg: CAPBG, files: expected }, null, 1));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
