// Builds the base .docx files used by smoke4 (append mode).
// usage: NODE_PATH=<tools/node_modules> node dev/tests/make-bases.cjs <imgDir> <outDir>
const fs = require('fs'), path = require('path');
const D = require('docx');
const [imgDir, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const img = fs.readFileSync(path.join(imgDir, 'photo01.jpg'));
const P = (t, o = {}) => new D.Paragraph({ children: [new D.TextRun(t)], ...o });
const hdr = t => new D.Header({ children: [P(t)] });
const ftr = t => new D.Footer({ children: [new D.Paragraph({ children: [new D.TextRun(t + ' — page '), new D.TextRun({ children: [D.PageNumber.CURRENT] })] })] });
const lorem = n => Array.from({ length: n }, (_, i) => P(`Paragraph ${i + 1}. The quick brown fox jumps over the lazy dog; holiday letter text goes here.`));

async function write(name, doc) { fs.writeFileSync(path.join(outDir, name), await D.Packer.toBuffer(doc)); console.log('wrote', name); }

(async () => {
  // 1. simple: one section, letter, header/footer
  await write('base-simple.docx', new D.Document({ sections: [{
    properties: { page: { size: { width: 12240, height: 15840 } } },
    headers: { default: hdr('Simple header') }, footers: { default: ftr('Simple footer') },
    children: [new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, children: [new D.TextRun('Our Year')] }), ...lorem(6)] }] }));

  // 2. complex: 3 sections, landscape A4 middle, first-page + even headers, inline image, table, last block is a table
  await write('base-complex.docx', new D.Document({ evenAndOddHeaderAndFooters: true, sections: [
    { properties: { titlePage: true, page: { size: { width: 12240, height: 15840 } } },
      headers: { default: hdr('S1 default header'), first: hdr('S1 FIRST header'), even: hdr('S1 even header') },
      footers: { default: ftr('S1 footer'), first: ftr('S1 first footer'), even: ftr('S1 even footer') },
      children: [P('Section one title page'), new D.Paragraph({ children: [new D.ImageRun({ type: 'jpg', data: img, transformation: { width: 240, height: 180 } })] }), ...lorem(40)] },
    { properties: { page: { size: { width: 11906, height: 16838, orientation: D.PageOrientation.LANDSCAPE } } },
      headers: { default: hdr('S2 landscape header') },
      children: [P('Section two is landscape A4'), ...lorem(5)] },
    { properties: { page: { size: { width: 8391, height: 11906 }, margin: { top: 720, bottom: 720, left: 720, right: 720 } } },
      headers: { default: hdr('S3 A5 header') },
      children: [P('Section three is A5 and ends with a table'), new D.Table({ columnWidths: [3000, 3000], rows: [0, 1, 2].map(r => new D.TableRow({ children: [0, 1].map(c => new D.TableCell({ width: { size: 3000, type: D.WidthType.DXA }, children: [P(`r${r}c${c}`)] })) })) })] },
  ] }));

  // 3. floating image + bookmark + ends with paragraph that has its own run props; no header
  await write('base-float.docx', new D.Document({ sections: [{ properties: { page: { size: { width: 11906, height: 16838 } } }, children: [
    P('A4 doc with a floating picture'),
    new D.Paragraph({ children: [new D.ImageRun({ type: 'jpg', data: img, transformation: { width: 200, height: 150 },
      floating: { horizontalPosition: { relative: D.HorizontalPositionRelativeFrom.PAGE, offset: 3000000 }, verticalPosition: { relative: D.VerticalPositionRelativeFrom.PAGE, offset: 2000000 }, wrap: { type: D.TextWrappingType.SQUARE } } })] }),
    ...lorem(3)] }] }));
})();
