#!/usr/bin/env python3
"""Checks the .docx files written by smoke4.cjs.

For every file listed in expected.json:
  * no ZIP directory entries; schema validation (docx skill validate.py, --original <base> in append mode)
  * structure: exactly one CLS_PhotoPage bookmark, unique docPr ids, every r:id in document.xml resolves,
    the custom XML project part is present, media not duplicated by re-export
  * LibreOffice → PDF: page count (base pages + 1), photo-page size
  * colour blocks on the photo page rendered at 288 dpi land within 1 pt of the layout

usage: python3 check-docx.py <outDir> <baseDir> <docxSkillDir>
"""
import json, os, re, subprocess, sys, zipfile, shutil
from PIL import Image, ImageChops, ImageFilter

out_dir, base_dir, skill = sys.argv[1:4]
TOL = 1.0     # pt
DPI = 288     # 0.25 pt per pixel
exp = json.load(open(os.path.join(out_dir, 'expected.json')))
pdf_dir = os.path.join(out_dir, 'pdf'); os.makedirs(pdf_dir, exist_ok=True)
fails = 0


def ok(c, m):
    global fails
    print(('ok   ' if c else 'FAIL ') + m)
    if not c: fails += 1


def to_pdf(path):
    pdf = os.path.join(pdf_dir, os.path.splitext(os.path.basename(path))[0] + '.pdf')
    if not os.path.exists(pdf) or os.path.getmtime(pdf) < os.path.getmtime(path):
        subprocess.run(['python3', os.path.join(skill, 'scripts/office/soffice.py'), '--headless', '--convert-to', 'pdf',
                        '--outdir', pdf_dir, path], check=True, capture_output=True)
    return pdf


def pdf_info(pdf, page=None):
    args = ['pdfinfo'] + (['-f', str(page), '-l', str(page)] if page else []) + [pdf]
    t = subprocess.run(args, capture_output=True, text=True).stdout
    pages = int(re.search(r'Pages:\s+(\d+)', t).group(1))
    m = re.findall(r'Page\s+\d+ size:\s+([\d.]+) x ([\d.]+)', t) or re.findall(r'Page size:\s+([\d.]+) x ([\d.]+)', t)
    return pages, [(float(a), float(b)) for a, b in m]


def render(pdf, page):
    stem = os.path.join(pdf_dir, os.path.basename(pdf)[:-4] + f'-p{page}')
    subprocess.run(['pdftoppm', '-png', '-r', str(DPI), '-f', str(page), '-l', str(page), '-singlefile', pdf, stem], check=True)
    return Image.open(stem + '.png').convert('RGB')


def color_box(img, rgb, t=28):
    bands = img.split()
    mask = None
    for b, c in zip(bands, rgb):
        m = b.point(lambda v, c=c: 255 if abs(v - c) <= t else 0)
        mask = m if mask is None else ImageChops.multiply(mask, m)
    # opening (erode then dilate) drops anti-aliased seams where two other colours meet
    mask = mask.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(5))
    bb = mask.getbbox()
    if not bb: return None
    s = 72 / DPI
    return {'x': bb[0] * s, 'y': bb[1] * s, 'w': (bb[2] - bb[0]) * s, 'h': (bb[3] - bb[1]) * s}


def structure(path, spec):
    z = zipfile.ZipFile(path)
    names = z.namelist()
    ok(not any(n.endswith('/') for n in names), f'{os.path.basename(path)}: no ZIP directory entries')
    doc = z.read('word/document.xml').decode('utf8')
    rels = z.read('word/_rels/document.xml.rels').decode('utf8')
    ok(len(re.findall(r'w:name="CLS_PhotoPage"', doc)) == 1, 'one CLS_PhotoPage bookmark')
    ids = re.findall(r'<wp:docPr id="(\d+)"', doc)
    for n in names:
        if re.match(r'word/(header|footer)\d*\.xml$', n): ids += re.findall(r'<wp:docPr id="(\d+)"', z.read(n).decode('utf8'))
    ok(len(ids) == len(set(ids)), f'unique docPr ids ({len(ids)})')
    rid = set(re.findall(r'Id="([^"]+)"', rels))
    used = set(re.findall(r'r:(?:id|embed|link)="([^"]+)"', doc))
    ok(used <= rid, 'every r:id in document.xml resolves' + ('' if used <= rid else f' missing {used - rid}'))
    targets = re.findall(r'Target="([^"]+)"', rels)
    missing = [t for t in targets if not t.startswith('http') and
               (t[1:] if t.startswith('/') else os.path.normpath('word/' + t).replace('\\', '/')) not in names]
    ok(not missing, 'every relationship target exists' + ('' if not missing else f' {missing}'))
    cx = [n for n in names if re.match(r'customXml/item\d+\.xml$', n) and b'urn:card-layout-studio:project' in z.read(n)]
    ok(len(cx) == 1, 'one project custom XML part')
    ct = z.read('[Content_Types].xml').decode('utf8')
    for n in names:
        if n.endswith('.xml') or n.endswith('.rels') or n == '[Content_Types].xml': continue
        ext = n.rsplit('.', 1)[-1].lower()
        if f'Extension="{ext}"' not in ct and f'PartName="/{n}"' not in ct: ok(False, f'content type for {n}')
    media = [n for n in names if n.startswith('word/media/cls_img_')]
    return media


results = {}
for f, spec in exp['files'].items():
    path = os.path.join(out_dir, f)
    print(f'\n== {f}')
    shutil.copy(path, path + '.tmp')
    subprocess.run(['zip', '-qd', path + '.tmp', '*/'], capture_output=True)
    args = ['python3', os.path.join(skill, 'scripts/office/validate.py'), path]
    if spec.get('base'): args += ['--original', os.path.join(base_dir, spec['base'])]
    v = subprocess.run(args, capture_output=True, text=True, env=dict(os.environ))
    ok('PASSED' in v.stdout + v.stderr, 'validate.py' + ('' if 'PASSED' in v.stdout + v.stderr else ':\n' + (v.stdout + v.stderr)[-1500:]))
    os.remove(path + '.tmp')
    media = structure(path, spec)
    results[f] = media
    if spec.get('reexportOf'):
        prev = results.get(spec['reexportOf'])
        ok(prev is not None and len(media) == len(prev), f're-export keeps {len(media)} photo media parts (was {len(prev) if prev else "?"})')
        b = zipfile.ZipFile(os.path.join(base_dir, spec['base'])).namelist()
        ok(len(zipfile.ZipFile(path).namelist()) == len(zipfile.ZipFile(os.path.join(out_dir, spec['reexportOf'])).namelist()),
           're-export has the same part count as the first export')

    pdf = to_pdf(path)
    pages, _ = pdf_info(pdf)
    want = spec.get('pages')
    if spec.get('base'):
        bp, _ = pdf_info(to_pdf(os.path.join(base_dir, spec['base'])))
        want = bp + 1 if spec['base'] != 'base-empty.docx' else None
        if want is None: ok(pages in (1, 2), f'pages {pages} (empty base → 1 or 2)')
    if want: ok(pages == want, f'pages {pages} == {want}')
    _, sz = pdf_info(pdf, pages)
    ok(abs(sz[0][0] - 612) < 0.6 and abs(sz[0][1] - 792) < 0.6, f'photo page size {sz[0]}')
    if spec.get('visual'):
        render(pdf, pages).resize((612, 792)).save(os.path.join(pdf_dir, f[:-5] + '-preview.png'))
        continue
    img = render(pdf, pages)
    worst = 0
    for name, box in spec['boxes'].items():
        rgb = exp['capbg'] if name == 'caption' else exp['colors'][name]
        got = color_box(img, rgb)
        if not got: ok(False, f'{name}: colour not found on photo page'); continue
        d = max(abs(got[k] - box[k]) for k in 'xywh')
        if name == 'caption':  # caption box: LibreOffice may grow it to fit text; check x/y/w only
            d = max(abs(got[k] - box[k]) for k in 'xyw')
        worst = max(worst, d)
        ok(d <= TOL, f'{name}: Δ {d:.2f} pt  (want {box["x"]:.1f},{box["y"]:.1f} {box["w"]:.1f}×{box["h"]:.1f}; '
                     f'got {got["x"]:.1f},{got["y"]:.1f} {got["w"]:.1f}×{got["h"]:.1f})')
    print(f'   worst position error {worst:.2f} pt')

print(f'\n{fails} FAILED' if fails else '\nall passed')
sys.exit(1 if fails else 0)
