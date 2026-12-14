/* ==========================================================================
   SECTION 09 — WORD (.docx): export (new document or appended to a base document),
   opening a base document, the read-only reference pane, importing its pictures.

   Export layout facts (all coordinates are points; 1 pt = 12700 EMU = 20 twips):
   • the photo page is ONE paragraph holding floating pictures (wp:anchor, relative to the
     page, wrapNone, in front of text), caption text boxes (wps in mc:AlternateContent with a
     VML fallback) and, if the page colour is not white, a full-page rectangle behind text;
   • it ends with its own w:sectPr (page size + margins from the project);
   • in append mode the base document's body sectPr moves into the last original paragraph,
     so the original keeps every section, header and footer exactly as before;
   • the project JSON goes into a custom XML part; the paragraph carries the bookmark
     "CLS_PhotoPage" so a re-export can find and replace its own page.
   ========================================================================== */
const Docx = (() => {
  const NS = {
    w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
    a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
    pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
    wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
    mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
    v: 'urn:schemas-microsoft-com:vml',
    o: 'urn:schemas-microsoft-com:office:office',
    w10: 'urn:schemas-microsoft-com:office:word',
    w14: 'http://schemas.microsoft.com/office/word/2010/wordml',
  };
  const XMLNS = 'http://www.w3.org/2000/xmlns/';
  const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const REL = {
    image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
    header: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
    footer: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
    customXml: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml',
    customXmlProps: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps',
    officeDocument: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
    styles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
    settings: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings',
    core: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
    app: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties',
  };
  const CT = {
    main: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    styles: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml',
    settings: 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml',
    header: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
    footer: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
    itemProps: 'application/vnd.openxmlformats-officedocument.customXmlProperties+xml',
    core: 'application/vnd.openxmlformats-package.core-properties+xml',
    app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
    rels: 'application/vnd.openxmlformats-package.relationships+xml',
  };
  const PROJECT_URN = 'urn:card-layout-studio:project';
  const BM_PAGE = 'CLS_PhotoPage', BM_HOLDER = 'CLS_SectHolder';
  const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
  const EMU = 12700;
  const REL_H0 = 251659264;          // relativeHeight base used by Word for floating objects

  const st = { zoom: 0.6, baseZip: null, rendering: null };

  /* ---------------- small XML helpers ---------------- */
  const x = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    // strip characters that are illegal in XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
  const emu = pt => Math.round(pt * EMU);
  const tw = pt => Math.round(pt * 20);
  const parse = s => {
    const d = new DOMParser().parseFromString(s, 'application/xml');
    const err = d.getElementsByTagName('parsererror')[0];
    if (err) throw new Error('Could not read XML inside the document: ' + err.textContent.slice(0, 160));
    return d;
  };
  const serialize = d => XML_DECL + new XMLSerializer().serializeToString(d).replace(/^<\?xml[^>]*\?>\s*/, '');
  const kids = (n, ns, local) => Array.from(n.childNodes).filter(c => c.nodeType === 1 && (!local || (c.localName === local && c.namespaceURI === ns)));
  const guid = () => '{' + crypto.randomUUID().toUpperCase() + '}';
  const zipPath = (base, target) => {           // resolve a relationship target against its source folder
    if (target.startsWith('/')) return target.slice(1);
    const parts = base.split('/'); parts.pop();
    for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); }
    return parts.join('/');
  };

  /* ---------------- output name ---------------- */
  function outputName() {
    const p = App.proj;
    if (p.base) return safeFileName(p.base.name.replace(/\.docx$/i, '')) + ' - with photos.docx';
    return safeFileName(p.name) + ' ' + todayStr() + '.docx';
  }

  /* ---------------- photo page XML ---------------- */
  /** Rendered pieces → XML of the single photo-page paragraph. */
  function photoParagraph(pieces, ctx) {
    const P = App.proj.page;
    let runs = '';
    if (P.bg && hex6(P.bg) !== 'FFFFFF') runs += bgRun(P, ctx);
    for (const pc of pieces) {
      if (pc.kind === 'pic') runs += picRun(pc, ctx);
      else runs += captionRun(pc, ctx);
    }
    const bm = ctx.bookmarkId;
    return `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr>`
      + `<w:bookmarkStart w:id="${bm}" w:name="${BM_PAGE}"/><w:bookmarkEnd w:id="${bm}"/>${runs}</w:p>`;
  }

  function anchorOpen(o) {
    return `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${o.z}" behindDoc="${o.behind ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1">`
      + `<wp:simplePos x="0" y="0"/>`
      + `<wp:positionH relativeFrom="page"><wp:posOffset>${emu(o.x)}</wp:posOffset></wp:positionH>`
      + `<wp:positionV relativeFrom="page"><wp:posOffset>${emu(o.y)}</wp:posOffset></wp:positionV>`
      + `<wp:extent cx="${emu(o.w)}" cy="${emu(o.h)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>`
      + `<wp:docPr id="${o.id}" name="${x(o.name)}"${o.descr ? ` descr="${x(o.descr)}"` : ''}/>`;
  }

  function picRun(pc, ctx) {
    const id = ctx.nextDocPr++;
    return `<w:r><w:rPr><w:noProof/></w:rPr><w:drawing>`
      + anchorOpen({ z: pc.z, x: pc.x, y: pc.y, w: pc.w, h: pc.h, id, name: 'Photo ' + id, descr: pc.descr })
      + `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>`
      + `<pic:nvPicPr><pic:cNvPr id="0" name="${x(pc.file)}"/><pic:cNvPicPr/></pic:nvPicPr>`
      + `<pic:blipFill><a:blip r:embed="${pc.rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
      + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(pc.w)}" cy="${emu(pc.h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
      + `</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
  }

  function vmlStyle(o) {
    return `position:absolute;margin-left:${+o.x.toFixed(2)}pt;margin-top:${+o.y.toFixed(2)}pt;width:${+o.w.toFixed(2)}pt;height:${+o.h.toFixed(2)}pt;`
      + `z-index:${o.behind ? -1 : o.zi};mso-position-horizontal-relative:page;mso-position-vertical-relative:page`;
  }

  function bgRun(P, ctx) {
    const id = ctx.nextDocPr++, col = hex6(P.bg);
    const o = { z: REL_H0 - 1024, behind: true, x: 0, y: 0, w: P.w, h: P.h, id, name: 'Page background' };
    return `<w:r><w:rPr><w:noProof/></w:rPr><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing>`
      + anchorOpen(o) + `<wp:cNvGraphicFramePr/>`
      + `<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr/>`
      + `<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(P.w)}" cy="${emu(P.h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`
      + `<a:solidFill><a:srgbClr val="${col}"/></a:solidFill><a:ln><a:noFill/></a:ln></wps:spPr>`
      + `<wps:bodyPr rot="0" vert="horz" wrap="square" anchor="ctr"><a:noAutofit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>`
      + `<mc:Fallback><w:pict><v:rect style="${vmlStyle(o)}" fillcolor="#${col}" stroked="f"/></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  }

  /** caption text → <w:p> per wrapped line, so Word breaks lines exactly where the screen does */
  function captionParas(pc) {
    const c = pc.cap, sz = Math.max(2, Math.round(c.size * 2));
    const jc = c.align === 'right' ? 'right' : c.align === 'center' ? 'center' : 'left';
    const f = x(c.font);
    let rpr = `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${f}" w:cs="${f}"/>`
      + (c.bold ? '<w:b/><w:bCs/>' : '<w:b w:val="0"/><w:bCs w:val="0"/>')
      + (c.italic ? '<w:i/><w:iCs/>' : '<w:i w:val="0"/><w:iCs w:val="0"/>')
      + `<w:color w:val="${hex6(c.color)}"/><w:spacing w:val="0"/><w:kern w:val="0"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`
      + (c.underline ? '<w:u w:val="single"/>' : '');
    if (c.shadow) {
      const dist = emu(c.size * 0.1), blur = emu(c.size * 0.12);
      rpr += `<w14:shadow w14:blurRad="${blur}" w14:dist="${dist}" w14:dir="3188000" w14:sx="100000" w14:sy="100000" w14:kx="0" w14:ky="0" w14:algn="tl">`
        + `<w14:srgbClr w14:val="000000"><w14:alpha w14:val="45000"/></w14:srgbClr></w14:shadow>`;
    }
    if (c.outline) {
      const wv = emu(Math.max(0.6, c.size * 0.06) * 1.5), oc = hex6(Captions.contrast(c.color));
      rpr += `<w14:textOutline w14:w="${wv}" w14:cap="rnd" w14:cmpd="sng" w14:algn="ctr"><w14:solidFill><w14:srgbClr w14:val="${oc}"/></w14:solidFill>`
        + `<w14:prstDash w14:val="solid"/><w14:round/></w14:textOutline>`;
    }
    const ppr = `<w:pPr><w:spacing w:before="0" w:after="0" w:line="${tw(pc.lineH)}" w:lineRule="exact"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:jc w:val="${jc}"/>`
      + `<w:rPr>${rpr}</w:rPr></w:pPr>`;
    return pc.lines.map(l => `<w:p>${ppr}${l ? `<w:r><w:rPr>${rpr}</w:rPr><w:t xml:space="preserve">${x(l)}</w:t></w:r>` : ''}</w:p>`).join('');
  }

  function captionRun(pc, ctx) {
    const id = ctx.nextDocPr++, c = pc.cap, ins = emu(pc.inset);
    const fill = c.bg && c.bg.on
      ? `<a:solidFill><a:srgbClr val="${hex6(c.bg.color)}">${c.bg.opacity < 1 ? `<a:alpha val="${Math.round(clamp(c.bg.opacity, 0, 1) * 100000)}"/>` : ''}</a:srgbClr></a:solidFill>`
      : '<a:noFill/>';
    const content = `<w:txbxContent>${captionParas(pc)}</w:txbxContent>`;
    const o = { z: pc.z, x: pc.x, y: pc.y, w: pc.w, h: pc.h, id, name: 'Caption ' + id, zi: pc.zi };
    const vfill = c.bg && c.bg.on ? `filled="t" fillcolor="#${hex6(c.bg.color)}"` : 'filled="f"';
    const vop = c.bg && c.bg.on && c.bg.opacity < 1 ? `<v:fill opacity="${(+c.bg.opacity).toFixed(3)}"/>` : '';
    const vin = (+pc.inset.toFixed(2)) + 'pt';
    return `<w:r><w:rPr><w:noProof/></w:rPr><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing>`
      + anchorOpen(o) + `<wp:cNvGraphicFramePr/>`
      + `<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/>`
      + `<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(pc.w)}" cy="${emu(pc.h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}<a:ln><a:noFill/></a:ln></wps:spPr>`
      + `<wps:txbx>${content}</wps:txbx>`
      + `<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="${ins}" tIns="${ins}" rIns="${ins}" bIns="${ins}" anchor="t" anchorCtr="0"><a:noAutofit/></wps:bodyPr>`
      + `</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>`
      + `<mc:Fallback><w:pict><v:rect style="${vmlStyle(o)}" ${vfill} stroked="f">${vop}<v:textbox inset="${vin},${vin},${vin},${vin}">${content}</v:textbox></v:rect></w:pict></mc:Fallback>`
      + `</mc:AlternateContent></w:r>`;
  }

  function sectPrXml(hf) {
    const P = App.proj.page, m = P.margins;
    const refs = hf ? `<w:headerReference w:type="default" r:id="${hf.hd}"/><w:headerReference w:type="even" r:id="${hf.he}"/>`
      + `<w:footerReference w:type="default" r:id="${hf.fd}"/><w:footerReference w:type="even" r:id="${hf.fe}"/>` : '';
    return `<w:sectPr>${refs}<w:pgSz w:w="${tw(P.w)}" w:h="${tw(P.h)}"${P.w > P.h ? ' w:orient="landscape"' : ''}/>`
      + `<w:pgMar w:top="${tw(m.t)}" w:right="${tw(m.r)}" w:bottom="${tw(m.b)}" w:left="${tw(m.l)}" w:header="360" w:footer="360" w:gutter="0"/>`
      + `<w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr>`;
  }

  const EMPTY_HF = (tag) => XML_DECL + `<w:${tag} xmlns:w="${NS.w}" xmlns:r="${NS.r}"><w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p></w:${tag}>`;

  function customXmlItem() {
    const p = deepClone(App.proj);
    delete p.base;
    return XML_DECL + `<clsProject xmlns="${PROJECT_URN}" version="1">${x(JSON.stringify(p))}</clsProject>`;
  }
  const itemPropsXml = () => `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\r\n<ds:datastoreItem ds:itemID="${guid()}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml">`
    + `<ds:schemaRefs><ds:schemaRef ds:uri="${PROJECT_URN}"/></ds:schemaRefs></ds:datastoreItem>`;

  /* ---------------- rendering the photos ---------------- */
  /** Render every item's picture at the export DPI (effects baked in) → pieces in z-order. */
  async function renderPieces(dpi, prog) {
    const P = App.proj;
    const items = P.items.slice();
    const out = [], missing = [];
    let done = 0;
    const jobs = items.map(async (it, idx) => {
      const ph = App.photo(it.photoId);
      const blob = (await DB.get('blobs', 'orig:' + it.photoId)) || (await DB.get('blobs', 'work:' + it.photoId));
      if (!blob) { missing.push(ph ? ph.name : it.photoId); return; }
      if (prog && prog.cancelled) return;
      const r = await Work.run({ type: 'export', blob, item: deepClone(it), dpi, alpha: !!(ph && ph.alpha) });
      done++;
      if (prog) prog.set(0.05 + 0.8 * done / items.length, `Rendering photo ${done} of ${items.length}…`);
      out[idx] = { it, ph, r };
    });
    await Promise.all(jobs);
    const pieces = [];
    let k = 0;
    items.forEach((it, idx) => {
      const o = out[idx];
      if (o) {
        const ext = o.r.type === 'image/png' ? 'png' : 'jpg';
        pieces.push({ kind: 'pic', it, blob: o.r.blob, ext, x: it.x + o.r.ox, y: it.y + o.r.oy, w: o.r.w, h: o.r.h,
          z: REL_H0 + k * 16, zi: k * 2 + 2, descr: o.ph ? o.ph.name : '' });
      }
      if (Model.captionOn(it)) {
        const b = Model.captionBox(it);
        pieces.push({ kind: 'cap', it, cap: it.caption, x: b.x, y: b.y, w: b.w, h: b.h, lines: b.lines, lineH: b.lineH, inset: b.inset,
          // captions sit on their own layer above every photo, as on screen
          z: REL_H0 + (items.length + k) * 16 + 8, zi: (items.length + k) * 2 + 3 });
      }
      k++;
    });
    pieces.sort((a, b) => (a.kind === 'cap') - (b.kind === 'cap'));   // stable: photos first, captions after
    return { pieces, missing };
  }

  /* ---------------- package: new document ---------------- */
  async function buildNew(pieces) {
    const zip = new JSZip();
    const add = (p, data) => zip.file(p, data, { createFolders: false });
    const rels = [], media = [];
    let n = 0;
    for (const pc of pieces) if (pc.kind === 'pic') {
      n++; pc.rid = 'rIdCLS' + n; pc.file = `cls_img_${n}.${pc.ext}`;
      rels.push(`<Relationship Id="${pc.rid}" Type="${REL.image}" Target="media/${pc.file}"/>`);
      media.push(pc);
    }
    const ctx = { nextDocPr: 1, bookmarkId: 0 };
    const doc = XML_DECL + `<w:document ${rootNs()} mc:Ignorable="w14"><w:body>${photoParagraph(pieces, ctx)}${sectPrXml(null)}</w:body></w:document>`;
    add('[Content_Types].xml', XML_DECL + `<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="${CT.rels}"/><Default Extension="xml" ContentType="application/xml"/>`
      + `<Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/>`
      + `<Override PartName="/word/document.xml" ContentType="${CT.main}"/><Override PartName="/word/styles.xml" ContentType="${CT.styles}"/>`
      + `<Override PartName="/word/settings.xml" ContentType="${CT.settings}"/><Override PartName="/customXml/itemProps1.xml" ContentType="${CT.itemProps}"/>`
      + `<Override PartName="/docProps/core.xml" ContentType="${CT.core}"/><Override PartName="/docProps/app.xml" ContentType="${CT.app}"/></Types>`);
    add('_rels/.rels', XML_DECL + `<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL.officeDocument}" Target="word/document.xml"/>`
      + `<Relationship Id="rId2" Type="${REL.core}" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL.app}" Target="docProps/app.xml"/></Relationships>`);
    add('word/document.xml', doc);
    add('word/_rels/document.xml.rels', XML_DECL + `<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL.styles}" Target="styles.xml"/>`
      + `<Relationship Id="rId2" Type="${REL.settings}" Target="settings.xml"/><Relationship Id="rId3" Type="${REL.customXml}" Target="../customXml/item1.xml"/>${rels.join('')}</Relationships>`);
    add('word/styles.xml', XML_DECL + `<w:styles xmlns:w="${NS.w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>`
      + `<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>`
      + `<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
      + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>`
      + `<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style></w:styles>`);
    add('word/settings.xml', XML_DECL + `<w:settings xmlns:w="${NS.w}"><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/>`
      + `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    add('docProps/core.xml', XML_DECL + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" `
      + `xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
      + `<dc:title>${x(App.proj.name)}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`);
    add('docProps/app.xml', XML_DECL + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">`
      + `<Application>Card Layout Studio</Application><Pages>1</Pages></Properties>`);
    add('customXml/item1.xml', customXmlItem());
    add('customXml/itemProps1.xml', itemPropsXml());
    add('customXml/_rels/item1.xml.rels', XML_DECL + `<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL.customXmlProps}" Target="itemProps1.xml"/></Relationships>`);
    for (const pc of media) add('word/media/' + pc.file, pc.blob);
    return zip;
  }
  const ROOT_PREFIXES = ['w', 'r', 'wp', 'a', 'pic', 'wps', 'mc', 'v', 'o', 'w10', 'w14'];
  const rootNs = () => ROOT_PREFIXES.map(p => `xmlns:${p}="${NS[p]}"`).join(' ');

  /* ---------------- package: append to a base document ---------------- */
  async function mainPartPath(zip) {
    const rels = zip.file('_rels/.rels');
    if (rels) {
      const d = parse(await rels.async('string'));
      for (const r of d.getElementsByTagNameNS(PKG_REL, 'Relationship'))
        if (r.getAttribute('Type') === REL.officeDocument) return zipPath('', r.getAttribute('Target'));
    }
    return 'word/document.xml';
  }
  const relsPathFor = part => { const i = part.lastIndexOf('/'); return part.slice(0, i + 1) + '_rels/' + part.slice(i + 1) + '.rels'; };

  async function findProjectItem(zip) {
    for (const p of Object.keys(zip.files)) {
      if (!/^customXml\/item\d+\.xml$/i.test(p)) continue;
      const s = await zip.file(p).async('string');
      if (s.includes(PROJECT_URN)) return { path: p, text: s };
    }
    return null;
  }

  function ensureNamespaces(root) {
    const Wpre = root.lookupNamespaceURI('w');
    if (root.namespaceURI !== NS.w) throw new Error('This document uses “Strict Open XML”. Open it in Word and save it as a normal Word Document (.docx), then try again.');
    for (const p of ROOT_PREFIXES) {
      const cur = root.getAttribute('xmlns:' + p);
      if (cur == null) root.setAttributeNS(XMLNS, 'xmlns:' + p, NS[p]);
      else if (cur !== NS[p]) throw new Error(`The document uses the XML prefix “${p}:” for something else; Card Layout Studio cannot append to it safely.`);
    }
    void Wpre;
    const ign = (root.getAttributeNS(NS.mc, 'Ignorable') || '').split(/\s+/).filter(Boolean);
    if (!ign.includes('w14')) ign.push('w14');
    root.setAttributeNS(NS.mc, 'mc:Ignorable', ign.join(' '));
  }

  const BLOCK = new Set(['p', 'tbl', 'sdt', 'customXml', 'altChunk']);
  function lastBlock(body) {
    const ch = kids(body);
    for (let i = ch.length - 1; i >= 0; i--) {
      const c = ch[i];
      if (c.namespaceURI === NS.w && BLOCK.has(c.localName)) return c;
    }
    return null;
  }
  function pPrOf(p, create) {
    let ppr = kids(p, NS.w, 'pPr')[0];
    if (!ppr && create) { ppr = p.ownerDocument.createElementNS(NS.w, 'w:pPr'); p.insertBefore(ppr, p.firstChild); }
    return ppr;
  }
  function bookmarkIn(node, name) {
    for (const b of node.getElementsByTagNameNS(NS.w, 'bookmarkStart')) if (b.getAttributeNS(NS.w, 'name') === name) return b;
    return null;
  }

  /** Remove a previous photo page of ours (re-export). Returns the set of relationship ids it used. */
  function removeOldPage(d, body) {
    const bm = bookmarkIn(body, BM_PAGE);
    if (!bm) return null;
    let top = bm;
    while (top.parentNode !== body) top = top.parentNode;
    const removed = [];
    for (let n = top; n;) { const nx = n.nextSibling; removed.push(n); body.removeChild(n); n = nx; }
    const rids = new Set();
    for (const n of removed) if (n.nodeType === 1) collectRids(n, rids);
    // the base document's own last section properties sit in its last paragraph: move them back to the body
    const lb = lastBlock(body);
    if (lb && lb.localName === 'p') {
      const ppr = pPrOf(lb, false), sp = ppr && kids(ppr, NS.w, 'sectPr')[0];
      if (sp) {
        ppr.removeChild(sp);
        if (bookmarkIn(lb, BM_HOLDER)) body.removeChild(lb);
        body.appendChild(sp);
      }
    }
    return rids;
  }
  function collectRids(n, set) {
    const walk = e => {
      for (const a of Array.from(e.attributes || [])) if (a.namespaceURI === NS.r) set.add(a.value);
      for (const c of e.children) walk(c);
    };
    walk(n);
  }

  /** Move the body sectPr into the last original paragraph so the photo page can be a new section. */
  function moveBodySectPr(d, body) {
    let sp = kids(body, NS.w, 'sectPr').pop();
    if (sp) body.removeChild(sp);
    else {        // no section properties at all = application defaults; make them explicit (US Letter, 1 in margins)
      sp = parse(`<w:sectPr xmlns:w="${NS.w}"><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/></w:sectPr>`).documentElement;
      sp = d.importNode(sp, true);
    }
    const lb = lastBlock(body);
    let target = null;
    if (lb && lb.localName === 'p') {
      const ppr = pPrOf(lb, false);
      if (!ppr || !kids(ppr, NS.w, 'sectPr').length) target = lb;
    }
    if (!target) {
      target = parse(`<w:p xmlns:w="${NS.w}"><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr>`
        + `<w:bookmarkStart w:id="0" w:name="${BM_HOLDER}"/><w:bookmarkEnd w:id="0"/></w:p>`).documentElement;
      target = d.importNode(target, true);
      const nid = String(maxWid(d) + 1);
      for (const b of target.querySelectorAll('*')) if (b.localName === 'bookmarkStart' || b.localName === 'bookmarkEnd') b.setAttributeNS(NS.w, 'w:id', nid);
      body.appendChild(target);
    }
    const ppr = pPrOf(target, true);
    const change = kids(ppr, NS.w, 'pPrChange')[0];
    ppr.insertBefore(sp, change || null);
  }
  function maxWid(d) {
    let m = 0;
    for (const e of d.getElementsByTagName('*')) {
      const v = e.getAttributeNS(NS.w, 'id');
      if (v && /^-?\d+$/.test(v)) m = Math.max(m, +v);
    }
    return m;
  }

  async function buildAppend(baseBlob, pieces, opts) {
    const zip = await JSZip.loadAsync(baseBlob);
    for (const p of Object.keys(zip.files)) if (zip.files[p].dir) delete zip.files[p];
    const add = (p, data) => zip.file(p, data, { createFolders: false });
    const main = await mainPartPath(zip);
    if (!zip.file(main)) throw new Error('This file has no Word document body (word/document.xml).');
    const mainDir = main.slice(0, main.lastIndexOf('/') + 1);
    const relsPath = relsPathFor(main);
    const d = parse(await zip.file(main).async('string'));
    const root = d.documentElement;
    ensureNamespaces(root);
    const body = kids(root, NS.w, 'body')[0];
    if (!body) throw new Error('The document has no body.');

    // relationships + content types
    const relsDoc = zip.file(relsPath) ? parse(await zip.file(relsPath).async('string')) : parse(`<Relationships xmlns="${PKG_REL}"/>`);
    const relsRoot = relsDoc.documentElement;
    const ctDoc = parse(await zip.file('[Content_Types].xml').async('string'));
    const ctRoot = ctDoc.documentElement;
    const relEls = () => Array.from(relsRoot.getElementsByTagNameNS(PKG_REL, 'Relationship'));

    // 1. a previous photo page of ours? remove it, and the parts only it used
    const oldRids = removeOldPage(d, body);
    if (oldRids) {
      const still = new Set(); collectRids(body, still);
      for (const r of relEls()) {
        const id = r.getAttribute('Id');
        if (!oldRids.has(id) || still.has(id) || r.getAttribute('TargetMode') === 'External') continue;
        const target = zipPath(main, r.getAttribute('Target'));
        relsRoot.removeChild(r);
        const type = r.getAttribute('Type');
        if (type === REL.image || type === REL.header || type === REL.footer) {
          const usedElsewhere = relEls().some(o => zipPath(main, o.getAttribute('Target')) === target);
          if (!usedElsewhere) {
            zip.remove(target); zip.remove(relsPathFor(target));
            for (const o of Array.from(ctRoot.getElementsByTagNameNS(CT_NS, 'Override')))
              if (o.getAttribute('PartName').toLowerCase() === '/' + target.toLowerCase()) ctRoot.removeChild(o);
          }
        }
      }
    }
    const emptyBase = !lastBlock(body);

    // 2. the original last section's properties move into its last paragraph
    if (!emptyBase) moveBodySectPr(d, body);
    else for (const s of kids(body, NS.w, 'sectPr')) body.removeChild(s);

    // 3. unique ids
    const usedIds = new Set(relEls().map(r => r.getAttribute('Id')));
    let ridN = 0;
    const newRid = () => { let id; do id = 'rIdCLS' + (++ridN); while (usedIds.has(id)); usedIds.add(id); return id; };
    // relative target, as Word writes it (e.g. "../customXml/item1.xml" from word/document.xml)
    const relTarget = p => {
      const from = mainDir.split('/').filter(Boolean), to = p.split('/');
      let i = 0; while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
      return '../'.repeat(from.length - i) + to.slice(i).join('/');
    };
    const addRel = (type, part) => {
      const id = newRid();
      const r = relsDoc.createElementNS(PKG_REL, 'Relationship');
      r.setAttribute('Id', id); r.setAttribute('Type', type); r.setAttribute('Target', relTarget(part));
      relsRoot.appendChild(r);
      return id;
    };
    const freePath = (stem, ext) => { let i = 1; while (zip.file(`${stem}${i}.${ext}`)) i++; return `${stem}${i}.${ext}`; };

    // 4. media
    for (const pc of pieces) if (pc.kind === 'pic') {
      const part = freePath(mainDir + 'media/cls_img_', pc.ext);
      add(part, pc.blob);
      pc.file = part.split('/').pop();
      pc.rid = addRel(REL.image, part);
    }
    // content-type defaults for our image extensions
    const defaults = Array.from(ctRoot.getElementsByTagNameNS(CT_NS, 'Default'));
    const hasDefault = ext => defaults.some(dd => (dd.getAttribute('Extension') || '').toLowerCase() === ext);
    const addDefault = (ext, type) => { const e = ctDoc.createElementNS(CT_NS, 'Default'); e.setAttribute('Extension', ext); e.setAttribute('ContentType', type); ctRoot.insertBefore(e, ctRoot.firstChild); };
    if (!hasDefault('jpg')) addDefault('jpg', 'image/jpeg');
    if (!hasDefault('png')) addDefault('png', 'image/png');
    if (!hasDefault('xml')) addDefault('xml', 'application/xml');
    const addOverride = (part, type) => { const e = ctDoc.createElementNS(CT_NS, 'Override'); e.setAttribute('PartName', '/' + part); e.setAttribute('ContentType', type); ctRoot.appendChild(e); };

    // 5. empty header/footer parts so the photo page does not inherit the document's
    let hf = null;
    if (!opts.keepHeaders && !emptyBase) {
      hf = {};
      for (const [k, tag, type, ct] of [['hd', 'hdr', REL.header, CT.header], ['he', 'hdr', REL.header, CT.header], ['fd', 'ftr', REL.footer, CT.footer], ['fe', 'ftr', REL.footer, CT.footer]]) {
        const part = freePath(mainDir + (tag === 'hdr' ? 'cls_header' : 'cls_footer'), 'xml');
        add(part, EMPTY_HF(tag));
        addOverride(part, ct);
        hf[k] = addRel(type, part);
      }
    }

    // 6. docPr ids must be unique across the body, headers and footers
    let maxDocPr = 0;
    const scanDocPr = s => { for (const m of s.matchAll(/docPr\b[^>]*?\bid="(\d+)"/g)) maxDocPr = Math.max(maxDocPr, +m[1]); };
    scanDocPr(new XMLSerializer().serializeToString(d));
    for (const p of Object.keys(zip.files)) if (/^word\/(header|footer)\d*\.xml$/i.test(p) || /^word\/cls_(header|footer)\d+\.xml$/.test(p)) scanDocPr(await zip.file(p).async('string'));
    const ctx = { nextDocPr: maxDocPr + 1, bookmarkId: maxWid(d) + 1 };

    // 7. custom XML part with the project
    const prev = await findProjectItem(zip);
    if (prev) add(prev.path, customXmlItem());
    else {
      let n = 1; while (zip.file(`customXml/item${n}.xml`)) n++;
      add(`customXml/item${n}.xml`, customXmlItem());
      add(`customXml/itemProps${n}.xml`, itemPropsXml());
      add(`customXml/_rels/item${n}.xml.rels`, XML_DECL + `<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL.customXmlProps}" Target="itemProps${n}.xml"/></Relationships>`);
      addOverride(`customXml/itemProps${n}.xml`, CT.itemProps);
      addRel(REL.customXml, `customXml/item${n}.xml`);
    }

    // 8. write document.xml: serialized DOM + our paragraph and section at the end of the body
    let xml = serialize(d);
    const bodyTag = body.prefix ? body.prefix + ':body' : 'body';
    const end = xml.lastIndexOf('</' + bodyTag + '>');
    let insert = photoParagraph(pieces, ctx) + sectPrXml(hf);
    if (end < 0) {        // <w:body/> (self-closed) — only possible for an empty base
      xml = xml.replace(new RegExp('<' + bodyTag + '(\\s[^>]*)?/>'), m => m.slice(0, -2) + '>' + insert + '</' + bodyTag + '>');
    } else xml = xml.slice(0, end) + insert + xml.slice(end);
    add(main, xml);
    add(relsPath, serialize(relsDoc));
    add('[Content_Types].xml', serialize(ctDoc));
    return zip;
  }

  /* ---------------- export ---------------- */
  /** Build the .docx. opts: {dpi, keepHeaders, progress}. Returns {blob, name, missing}. */
  async function build(opts = {}) {
    const P = App.proj;
    const dpi = +opts.dpi || P.settings.exportDpi || 300;
    const prog = opts.progress;
    prog && prog.set(0.02, 'Preparing…');
    const { pieces, missing } = await renderPieces(dpi, prog);
    if (prog && prog.cancelled) return null;
    prog && prog.set(0.88, 'Writing the Word document…');
    let zip;
    if (P.base) {
      const baseBlob = await DB.get('blobs', 'docx:' + P.id);
      if (!baseBlob) throw new Error('The base document is missing from storage. Choose it again with ▾ → “Choose base docx”.');
      zip = await buildAppend(baseBlob, pieces, { keepHeaders: opts.keepHeaders != null ? opts.keepHeaders : P.settings.keepHeaders });
    } else zip = await buildNew(pieces);
    const blob = await zip.generateAsync({ type: 'blob', mimeType: DOCX_MIME, compression: 'DEFLATE', compressionOptions: { level: 6 } },
      m => prog && prog.set(0.88 + 0.12 * m.percent / 100));
    return { blob, name: opts.name || outputName(), missing };
  }

  function estimate(dpi) {
    let bytes = 0;
    for (const it of App.proj.items) {
      const s = Render.exportScale(it, dpi), pad = Render.shadowPad(it);
      const px = (it.w + pad.l + pad.r) * (it.h + pad.t + pad.b) * s * s;
      const ph = App.photo(it.photoId);
      bytes += px * (Render.needsAlpha(it) || (ph && ph.alpha) ? 1.6 : 0.3);
    }
    return bytes + 20000;
  }

  function exportDialog() {
    const P = App.proj;
    if (!P.items.length) { toast('The page is empty — add some photos first.', 'warn'); return; }
    if (window.AutoLayout && AutoLayout.dirty && AutoLayout.dirty()) AutoLayout.keep(true); // export what's on the page
    const S = P.settings;
    const nameIn = el('input', { type: 'text', value: outputName(), style: 'width:100%', 'data-tip': 'File name of the new Word document' });
    const dpiSel = el('select', { 'data-tip': 'Picture resolution inside the Word file. 300 is print quality; 150 makes a smaller file.' },
      ...[150, 300, 600].map(v => el('option', { value: v, text: v + ' dpi' + (v === 300 ? ' (print)' : v === 150 ? ' (smaller file)' : ' (largest)') })));
    dpiSel.value = String(S.exportDpi || 300);
    const est = el('span', { class: 'muted' });
    const upd = () => { est.textContent = 'Estimated size: ≈ ' + fmtBytes(estimate(+dpiSel.value)); };
    dpiSel.onchange = upd; upd();
    const keep = el('input', { type: 'checkbox' }); keep.checked = !!S.keepHeaders;
    const lowDpi = P.items.filter(it => { return Model.effDpi(it, App.photo(it.photoId)) < 150; });
    const outside = P.items.filter(it => { const b = Model.bbox(it); return b.x + b.w < 0 || b.y + b.h < 0 || b.x > P.page.w || b.y > P.page.h; });
    const warn = [];
    if (lowDpi.length) warn.push(`${lowDpi.length} photo${lowDpi.length > 1 ? 's are' : ' is'} below 150 dpi at its printed size and may look soft.`);
    if (outside.length) warn.push(`${outside.length} image${outside.length > 1 ? 's are' : ' is'} entirely off the page and will not be visible.`);
    const mode = P.base
      ? el('p', { html: `Your photo page will be <b>added after the last page</b> of <b>${escHtml(P.base.name)}</b>, as a new section. A <u>new file</u> is written — the original stays unchanged.` })
      : el('p', { html: 'A <b>new Word document</b> with your photo page will be created. (To add the page to an existing document, use <i>▾ → Choose base docx</i> first.)' });
    const body = el('div', { class: 'col' }, mode,
      el('label', { class: 'col' }, el('span', { class: 'small' }, 'File name'), nameIn),
      el('div', { class: 'row' }, el('label', { class: 'row' }, el('span', { class: 'small' }, 'Picture quality'), dpiSel), est),
      P.base ? el('label', { class: 'row', 'data-tip': 'Normally the photo page has no header or footer. Tick to let it show the document’s headers and footers.' }, keep, el('span', {}, 'Keep the document’s headers/footers on the photo page')) : '',
      warn.length ? el('div', { class: 'warnbox' }, ...warn.map(t => el('div', {}, '⚠ ' + t))) : '',
      el('p', { class: 'small muted', text: 'Captions become editable text boxes in Word. Picture effects (crop, colour, shape, border, shadow) are baked into the pictures.' }));
    Modal.open({ title: '⬇ Export to Word', body, width: 520, buttons: [
      { label: 'Cancel', value: null },
      { label: 'Export', cls: 'primary', value: 'go', tip: 'Create the .docx file and download it', onClick: () => {
        const dpi = +dpiSel.value;
        if (dpi !== S.exportDpi || keep.checked !== !!S.keepHeaders) { S.exportDpi = dpi; S.keepHeaders = keep.checked; Bus.emit('changed', { history: false }); }
        let name = nameIn.value.trim() || outputName();
        if (!/\.docx$/i.test(name)) name += '.docx';
        setTimeout(() => run({ dpi, keepHeaders: keep.checked, name }), 0);
      } },
    ] });
  }

  async function run(opts) {
    const prog = Progress.open('Exporting to Word…');
    try {
      await Autosave.flush();
      const res = await build(Object.assign({ progress: prog }, opts));
      prog.close();
      if (!res) { toast('Export cancelled.', 'warn'); return null; }
      downloadBlob(res.blob, safeFileName(res.name));
      st.lastExport = res;
      toast(`Exported “${res.name}” (${fmtBytes(res.blob.size)}).` + (res.missing.length ? ` ${res.missing.length} photo(s) were missing and left out.` : ''), res.missing.length ? 'warn' : 'ok', 6000);
      return res;
    } catch (e) {
      prog.close();
      console.error(e);
      Modal.open({ title: 'Export failed', body: el('p', { text: e.message || String(e) }), buttons: [{ label: 'OK', cls: 'primary', value: 1 }] });
      return null;
    }
  }

  /* ---------------- base document: open / render / remove ---------------- */
  async function openFile(file) {
    if (!file) return;
    if (!/\.docx$/i.test(file.name)) { toast('Please choose a Word .docx file (old .doc files: open in Word and “Save As” .docx).', 'warn', 6000); return; }
    let zip;
    try {
      zip = await JSZip.loadAsync(file);
      const main = await mainPartPath(zip);
      if (!zip.file(main)) throw new Error('no document body');
    } catch (e) { toast('That file could not be read as a Word document.', 'err', 6000); return; }
    const item = await findProjectItem(zip);
    const blob = new Blob([await file.arrayBuffer()], { type: DOCX_MIME });
    const P = App.proj;
    await DB.put('blobs', 'docx:' + P.id, blob);
    P.base = { name: file.name, size: file.size, hasToolPage: !!item, added: Date.now() };
    Bus.emit('changed', { history: false });
    updateChip();
    await render(blob, true);
    toast(`“${file.name}” is now the base document. Export will add your photo page after its last page.`, 'ok', 5000);
    if (item) offerLoad(item.text);
  }

  async function offerLoad(text) {
    const v = await Modal.choice('This document already has a photo page',
      'It was made with Card Layout Studio. Do you want to load that layout as a project, so you can change it and export again?<br><span class="small muted">Photos re-connect when you add the same photo files (Choose Folder or drop them in).</span>',
      [{ label: 'Not now', value: null }, { label: 'Load layout as new project', cls: 'primary', value: 'load' }]);
    if (v === 'load') await loadLayout(text);
  }

  async function loadLayout(text) {
    try {
      const m = /<clsProject[^>]*>([\s\S]*)<\/clsProject>/.exec(text);
      if (!m) throw new Error('no project data');
      const raw = new DOMParser().parseFromString('<x>' + m[1] + '</x>', 'application/xml').documentElement.textContent;
      const p = migrateProject(JSON.parse(raw));
      const base = App.proj.base, blob = base && await DB.get('blobs', 'docx:' + App.proj.id);
      p.id = uid('prj'); p.created = p.modified = Date.now();
      p.name = (p.name || 'Layout') + ' (from Word)';
      p.base = base ? Object.assign({}, base) : null;
      if (blob) await DB.put('blobs', 'docx:' + p.id, blob);
      await DB.put('projects', p.id, p);
      await Projects.load(p);
      const have = new Set(await DB.keys('blobs'));
      const missing = p.photos.filter(ph => !have.has('orig:' + ph.id) && !have.has('work:' + ph.id)).length;
      toast(`Loaded “${p.name}”.` + (missing ? ` ${missing} photo(s) are not on this computer yet: add the same photo files (Choose Folder) to reconnect them.` : ''), missing ? 'warn' : 'ok', 7000);
    } catch (e) { console.error(e); toast('Could not read the layout stored in this document.', 'err'); }
  }

  async function render(blob, open) {
    const host = $('#refContent');
    const token = {}; st.rendering = token;
    host.innerHTML = '';
    $('#refEmpty').hidden = true;
    $('#refTitle').textContent = App.proj.base ? App.proj.base.name : 'Document';
    if (open) Panels.toggleRef(true);
    try {
      const tmp = el('div');
      await docx.renderAsync(blob, tmp, tmp, { inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true, renderHeaders: true, renderFooters: true,
        renderFootnotes: true, renderEndnotes: true, renderComments: false, useBase64URL: true, experimental: true });
      if (st.rendering !== token) return;
      host.append(...tmp.childNodes);
    } catch (e) {
      console.warn('docx-preview', e);
      if (st.rendering === token) host.append(el('p', { class: 'muted', style: 'padding:16px', text: 'This document could not be previewed here, but it can still be used for export.' }));
    }
    applyZoom();
  }

  function clearPane() {
    st.rendering = null;
    $('#refContent').innerHTML = '';
    $('#refEmpty').hidden = false;
    $('#refTitle').textContent = 'Word document';
  }

  async function removeBase() {
    const P = App.proj;
    if (!P.base) return;
    const ok = await Modal.confirm('Remove base document?', `Export will then create a <b>new</b> document instead of adding to “${escHtml(P.base.name)}”. The file on your computer is not touched.`, 'Remove', true);
    if (!ok) return;
    await DB.del('blobs', 'docx:' + P.id);
    P.base = null;
    Bus.emit('changed', { history: false });
    updateChip(); clearPane();
  }

  function updateChip() {
    const b = App.proj && App.proj.base;
    $('#baseDocChip').hidden = !b;
    if (b) { $('#baseDocName').textContent = b.name; $('#baseDocChip').dataset.tip = `Base document: ${b.name} (${fmtBytes(b.size)}). Export adds your photo page after its last page, in a new file.`; }
  }

  function applyZoom() {
    $('#refContent').style.zoom = st.zoom;
    $('#refZoomLbl').textContent = Math.round(st.zoom * 100) + '%';
  }
  function setZoom(z) { st.zoom = clamp(Math.round(z * 100) / 100, 0.25, 2); applyZoom(); UIPrefs.refZoom = st.zoom; UIPrefs.save(); }

  /** word/media/* from the base document → photo library */
  async function importMedia() {
    const P = App.proj;
    const blob = P.base && await DB.get('blobs', 'docx:' + P.id);
    if (!blob) { toast('Open a Word document first.', 'warn'); return; }
    const zip = await JSZip.loadAsync(blob);
    const files = [];
    const stem = P.base.name.replace(/\.docx$/i, '');
    for (const p of Object.keys(zip.files)) {
      const m = /^word\/media\/(.+)\.(jpe?g|png|gif|webp)$/i.exec(p);
      if (!m || /^cls_img_/i.test(m[1])) continue;
      const ext = m[2].toLowerCase();
      const type = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      const data = await zip.file(p).async('arraybuffer');
      if (data.byteLength < 2048) continue;          // skip bullets / tiny icons
      files.push(new File([data], `${stem} - ${m[1]}.${ext}`, { type, lastModified: blob.lastModified || 0 }));
    }
    if (!files.length) { toast('No photos found inside this document.', 'warn'); return; }
    const added = await Library.addFiles(files);
    toast(`Imported ${added ? added.length : files.length} picture(s) from the document.`, 'ok');
    Panels.show('images');
  }

  async function refMenu(anchor) {
    const P = App.proj, r = anchor.getBoundingClientRect();
    let item = null;
    if (P.base) { const b = await DB.get('blobs', 'docx:' + P.id); if (b) item = await findProjectItem(await JSZip.loadAsync(b)); }
    Menu.open(r.left, r.bottom + 4, [
      { label: 'Open a Word document…', tip: 'Choose a .docx to show here and add your photo page to', action: () => $('#docxInput').click() },
      { label: 'Import images from this document', disabled: !P.base, tip: 'Add the pictures inside the document to your photo library', action: importMedia },
      { label: 'Load the photo layout stored in it', disabled: !item, tip: 'This document contains a page made with Card Layout Studio', action: () => item && loadLayout(item.text) },
      '-',
      { label: 'Remove base document', cls: 'danger', disabled: !P.base, action: removeBase },
    ]);
  }

  function init() {
    st.zoom = UIPrefs.refZoom || 0.6;
    $('#docxInput').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await openFile(f); };
    $('#btnExport').onclick = () => exportDialog();
    $('#btnRemoveBase').onclick = () => removeBase();
    $('#refZoomIn').onclick = () => setZoom(st.zoom * 1.2);
    $('#refZoomOut').onclick = () => setZoom(st.zoom / 1.2);
    $('#refZoomLbl').onclick = () => setZoom(0.6);
    $('#refMenu').onclick = e => refMenu(e.currentTarget);
    $('#refScroll').addEventListener('wheel', e => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault(); setZoom(st.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    }, { passive: false });
    $('#refEmpty').addEventListener('click', () => $('#docxInput').click());
    Bus.on('project:loaded', async p => {
      updateChip();
      if (p.base) {
        const b = await DB.get('blobs', 'docx:' + p.id);
        if (b && App.proj === p) render(b, false); else if (!b) { p.base = null; updateChip(); clearPane(); }
      } else clearPane();
    });
    applyZoom();
    updateChip();
  }

  return { init, exportDialog, run, build, openFile, render, removeBase, importMedia, loadLayout, outputName, estimate,
    _test: { buildNew, buildAppend, renderPieces, findProjectItem } };
})();
