// Phase 7 smoke test: ?test self-test, print page, backup zip round trip.
// usage: NODE_PATH=<tools/node_modules> node dev/tests/smoke5.cjs <photoDir> <baseDir> <outDir>
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const [photoDir, baseDir, outDir] = process.argv.slice(2);
const INDEX = 'file://' + path.resolve(__dirname, '../../index.html');
fs.mkdirSync(outDir, { recursive: true });
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };

async function open(browser, q = '') {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.errs = [];
  page.on('console', m => { if (m.type() === 'error') page.errs.push(m.text()); });
  page.on('pageerror', e => page.errs.push(String(e)));
  await page.goto(INDEX + q);
  await page.waitForSelector('body.ready');
  return page;
}

(async () => {
  const browser = await chromium.launch();

  /* ---------- self-test ---------- */
  {
    const page = await open(browser, '?test');
    await page.waitForFunction(() => window.__selftest, null, { timeout: 120000 });
    const r = await page.evaluate(() => window.__selftest);
    for (const t of r.results) if (!t.pass) console.log('     ✗ ' + t.name + ' — ' + t.detail);
    ok(r.fail === 0 && r.pass >= 30, `self-test: ${r.pass} passed, ${r.fail} failed`);
    ok(await page.locator('table.tests tr').count() === r.results.length, 'self-test results table shown');
    const st = await page.evaluate(() => ({ items: CLS.App.proj.items.length, photos: CLS.App.proj.photos.length, auto: CLS.Autosave.enabled, undo: CLS.History.undoStack.length }));
    ok(st.items === 0 && st.photos === 0 && st.auto && st.undo === 0, 'self-test restores the project it found ' + JSON.stringify(st));
    await page.screenshot({ path: path.join(outDir, 'selftest.png') });
    ok(!page.errs.length, 'no console errors (self-test) ' + page.errs.join(' | '));
    await page.context().close();
  }

  /* ---------- print ---------- */
  const page = await open(browser);
  const files = fs.readdirSync(photoDir).filter(f => /\.(jpe?g|png)$/i.test(f)).sort().slice(0, 6).map(f => path.join(photoDir, f));
  await page.setInputFiles('#fileInput', files);
  await page.waitForFunction(n => CLS.App.proj.photos.length >= n, files.length, { timeout: 60000 });
  await page.evaluate(async () => {
    CLS.Editor.addAllToPage();
    await new Promise(r => setTimeout(r, 300));
    const it = CLS.App.proj.items[0];
    it.caption = Object.assign(JSON.parse(JSON.stringify(CLS.App.proj.settings.captionStyle)), { on: true, text: 'Print caption', position: 'below', dx: 0, dy: 0 });
    CLS.App.proj.page.bg = '#fff4e0';
    CLS.History.commit('t');
  });
  const pr = await page.evaluate(async () => {
    await CLS.Print.build();
    const pg = document.querySelector('#printRoot .ppage');
    const P = CLS.App.proj, S = 96 / 72;
    const imgs = [...pg.querySelectorAll('img')];
    const rule = document.getElementById('printPageRule');
    let worst = 0;
    // each image's left/top must equal item position + export offset (the print uses the export renderer)
    imgs.forEach((im, i) => {
      const it = P.items[i];
      const l = parseFloat(im.style.left) / S, t = parseFloat(im.style.top) / S;
      worst = Math.max(worst, Math.abs(l - it.x) > 40 ? 999 : 0, Math.abs(t - it.y) > 40 ? 999 : 0);
    });
    return {
      w: pg.style.width, h: pg.style.height, bg: getComputedStyle(pg).backgroundColor, imgs: imgs.length, loaded: imgs.every(i => i.complete && i.naturalWidth > 0),
      caps: pg.querySelectorAll('.caption').length, capText: pg.querySelector('.caption') && pg.querySelector('.caption').textContent,
      rule: rule && rule.textContent, items: P.items.length, worst,
    };
  });
  ok(pr.w === '816px' && pr.h === '1056px', `print page is Letter at 96 px/in (${pr.w} × ${pr.h})`);
  ok(pr.bg === 'rgb(255, 244, 224)', 'print page background ' + pr.bg);
  ok(pr.imgs === pr.items && pr.loaded, `print has ${pr.imgs}/${pr.items} images, all decoded`);
  ok(pr.caps === 1 && pr.capText === 'Print caption', 'print caption present');
  ok(/@page\s*\{\s*size:\s*612pt 792pt;\s*margin:\s*0/.test(pr.rule || ''), '@page rule ' + pr.rule);
  ok(pr.worst === 0, 'print images placed at item positions');
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: 816, height: 1056 });
  await page.screenshot({ path: path.join(outDir, 'print-media.png') });
  const vis = await page.evaluate(() => ({ app: getComputedStyle(document.querySelector('#app') || document.body.firstElementChild).display, root: getComputedStyle(document.getElementById('printRoot')).display }));
  ok(vis.root !== 'none', 'print root visible in print media ' + JSON.stringify(vis));
  await page.pdf({ path: path.join(outDir, 'print.pdf'), preferCSSPageSize: true, printBackground: true });
  await page.emulateMedia({ media: 'screen' });
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.evaluate(() => CLS.Print.cleanup());
  ok(await page.evaluate(() => !document.querySelector('#printRoot').children.length && !document.getElementById('printPageRule')), 'print cleanup empties the print root');

  /* ---------- backup round trip ---------- */
  // attach a base document so the backup carries it too
  const base = path.join(baseDir, 'base-simple.docx');
  if (fs.existsSync(base)) {
    await page.setInputFiles('#docxInput', base).catch(() => {});
    await page.waitForFunction(() => CLS.App.proj.base, null, { timeout: 30000 }).catch(() => {});
  }
  const before = await page.evaluate(() => { const p = CLS.App.proj; return { id: p.id, name: p.name, items: JSON.stringify(p.items), photos: p.photos.map(x => x.id).sort(), base: !!p.base }; });
  const dl = page.waitForEvent('download');
  await page.evaluate(() => CLS.Backup.exportZip());
  const d = await dl;
  const zipPath = path.join(outDir, d.suggestedFilename());
  await d.saveAs(zipPath);
  ok(/ backup \d{4}-\d\d-\d\d\.zip$/.test(d.suggestedFilename()), 'backup file name ' + d.suggestedFilename());
  const JSZip = require('jszip');
  const z = await JSZip.loadAsync(fs.readFileSync(zipPath));
  const names = Object.keys(z.files);
  ok(names.includes('project.json') && before.photos.every(id => names.includes('photos/' + id)), `zip holds project.json and ${before.photos.length} photos`);
  ok(!before.base || names.includes('base.docx'), 'zip holds base.docx ' + before.base);
  await page.context().close();

  // fresh browser profile: import
  const p2 = await open(browser);
  await p2.setInputFiles('#zipInput', zipPath);
  await p2.waitForFunction(id => CLS.App.proj.id === id, before.id, { timeout: 60000 });
  await p2.waitForTimeout(800);
  const after = await p2.evaluate(async () => {
    const p = CLS.App.proj;
    const blobs = await Promise.all(p.photos.map(async x => !!(await CLS.DB.get('blobs', 'orig:' + x.id)) && !!(await CLS.DB.get('blobs', 'thumb:' + x.id))));
    const docx = await CLS.DB.get('blobs', 'docx:' + p.id);
    return { id: p.id, name: p.name, items: JSON.stringify(p.items), photos: p.photos.map(x => x.id).sort(), base: !!p.base, blobs: blobs.every(Boolean), docx: !!docx,
      imgs: document.querySelectorAll('#pageLayer .item').length };
  });
  ok(after.name === before.name && after.items === before.items, 'imported project matches (name and every item)');
  ok(JSON.stringify(after.photos) === JSON.stringify(before.photos) && after.blobs, 'imported photos have originals and thumbnails');
  ok(after.base === before.base && after.docx === before.base, 'imported base document ' + after.docx);
  // import again → ID clash asks copy/replace
  await p2.setInputFiles('#zipInput', zipPath);
  await p2.waitForSelector('.modal button:has-text("Import as a copy")', { timeout: 10000 });
  await p2.click('.modal button:has-text("Import as a copy")');
  await p2.waitForFunction(id => CLS.App.proj.id !== id && / \(imported\)$/.test(CLS.App.proj.name), before.id, { timeout: 60000 });
  ok(true, 'second import offers a copy and loads it');
  ok(!p2.errs.length, 'no console errors (backup) ' + p2.errs.join(' | '));

  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
