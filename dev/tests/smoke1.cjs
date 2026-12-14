// Phase 1 smoke test: load, ingest, drag to page, move, resize, autosave + reload restore.
// NODE_PATH=<dir with playwright> node dev/tests/smoke1.cjs <imgdir> <outdir>
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const ROOT = path.join(__dirname, '..', '..');
const IMG = process.argv[2], OUT = process.argv[3] || '/tmp';
const ok = (c, m) => { if (!c) { console.log('FAIL:', m); process.exitCode = 1; } else console.log('ok  ', m); };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.type() + ': ' + m.text()); });
  await page.goto('file://' + path.join(ROOT, 'index.html'));
  await page.waitForSelector('body.ready', { timeout: 15000 });
  ok(true, 'app ready');
  const files = fs.readdirSync(IMG).filter(f => /\.(jpe?g|png)$/i.test(f)).map(f => path.join(IMG, f));
  await page.setInputFiles('#fileInput', files);
  await page.waitForFunction(n => CLS.App.proj.photos.length === n && !CLS.Library.busy, files.length, { timeout: 30000 });
  ok(true, `ingested ${files.length} photos`);
  const ex = await page.evaluate(() => CLS.App.proj.photos.find(p => p.name === 'exif6.jpg'));
  ok(ex && ex.w < ex.h, `EXIF orientation respected (exif6 is ${ex && ex.w}x${ex && ex.h})`);
  const cnt = await page.textContent('#cntNotAdded');
  ok(+cnt === files.length, 'not-added count ' + cnt);

  // drag the first library photo onto the page
  const src = page.locator('#listNotAdded .photo').first();
  await src.dragTo(page.locator('#page'), { targetPosition: { x: 200, y: 200 } });
  await page.waitForTimeout(300);
  let items = await page.evaluate(() => CLS.App.proj.items.length);
  ok(items === 1, 'drag-drop placed one item');
  await page.click('#tabs [data-tab="images"]');
  // dbl-click another
  await page.locator('#listNotAdded .photo').first().dblclick();
  await page.waitForTimeout(200);
  items = await page.evaluate(() => CLS.App.proj.items.length);
  ok(items === 2, 'double-click placed a second item');
  ok(+(await page.textContent('#cntAdded')) === 2, 'added count 2');

  // move first item by mouse
  const it0 = await page.evaluate(() => ({ ...CLS.App.proj.items[0] }));
  const box = await page.locator(`.item[data-id="${it0.id}"]`).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 8 });
  await page.mouse.up();
  const it0b = await page.evaluate(id => ({ ...CLS.App.itemById(id) }), it0.id);
  ok(Math.abs(it0b.x - it0.x) > 10 && Math.abs(it0b.y - it0.y) > 5, `moved item (${it0.x.toFixed(1)},${it0.y.toFixed(1)}) → (${it0b.x.toFixed(1)},${it0b.y.toFixed(1)})`);
  // resize via se handle
  const h = page.locator('.handle[data-handle="se"]');
  const hb = await h.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + 70, hb.y + 70, { steps: 8 });
  await page.mouse.up();
  const it0c = await page.evaluate(id => ({ ...CLS.App.itemById(id) }), it0.id);
  ok(it0c.w > it0b.w + 10, `resized w ${it0b.w.toFixed(1)} → ${it0c.w.toFixed(1)}`);
  ok(Math.abs(it0c.w / it0c.h - it0b.w / it0b.h) < 0.01, 'aspect kept on corner resize');
  // undo / redo
  await page.keyboard.press('Control+z');
  const u = await page.evaluate(id => CLS.App.itemById(id).w, it0.id);
  ok(Math.abs(u - it0b.w) < 0.01, 'undo restored size');
  await page.keyboard.press('Control+y');
  const r = await page.evaluate(id => CLS.App.itemById(id).w, it0.id);
  ok(Math.abs(r - it0c.w) < 0.01, 'redo re-applied size');
  // nudge
  await page.keyboard.press('ArrowRight');
  const n = await page.evaluate(id => CLS.App.itemById(id).x, it0.id);
  ok(Math.abs(n - it0c.x - 4.5) < 0.01, 'arrow nudge 1/16 in');

  // autosave
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#saveIndicator').textContent), null, { timeout: 5000 });
  ok(true, 'autosave indicator: ' + await page.textContent('#saveIndicator'));
  await page.screenshot({ path: path.join(OUT, 'smoke1-a.png') });
  await page.reload();
  await page.waitForSelector('body.ready');
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => ({ photos: CLS.App.proj.photos.length, items: CLS.App.proj.items.length }));
  ok(after.photos === files.length && after.items === 2, `restored after reload: ${JSON.stringify(after)}`);
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT, 'smoke1-b.png') });
  console.log(errs.length ? 'CONSOLE:\n' + errs.join('\n') : 'no console errors');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
