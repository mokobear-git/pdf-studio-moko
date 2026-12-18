/* PDF工房 — conversion: Office / image / HTML → PDF and PDF → Office / image / HTML / text */
'use strict';
const A4 = [595.28, 841.89];

/* ---------- → PDF ---------- */
async function convertToPdf(file) {
  const n = file.name.toLowerCase();
  if (/\.(docx)$/.test(n)) return docxToPdf(await readFile(file));
  if (/\.(xlsx|xls|csv)$/.test(n)) return xlsxToPdf(await readFile(file), n.endsWith('.csv'));
  if (/\.(pptx)$/.test(n)) return pptxToPdf(await readFile(file));
  if (/\.(html?|htm)$/.test(n)) return htmlToPdf(await readFile(file, 'text'));
  if (file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/.test(n)) return imagesToPdf([file]);
  if (/\.(doc|xls|ppt)$/.test(n)) throw new Error('古い形式(.doc/.xls/.ppt)は未対応です。Officeで .docx/.xlsx/.pptx に保存し直してください');
  throw new Error('この形式は開けません');
}

async function imagesToPdf(files) {
  const doc = await PDFLib.PDFDocument.create();
  for (const f of files) {
    let url = await readFile(f, 'url');
    const im = await loadImg(url);
    let emb;
    if (/^data:image\/jpe?g/.test(url)) emb = await doc.embedJpg(url);
    else if (/^data:image\/png/.test(url)) emb = await doc.embedPng(url);
    else { const c = document.createElement('canvas'); c.width = im.naturalWidth || 1200; c.height = im.naturalHeight || 1600; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height); emb = await doc.embedPng(c.toDataURL('image/png')); }
    const land = emb.width > emb.height; const [pw, ph] = land ? [A4[1], A4[0]] : A4; const m = 24;
    const k = Math.min((pw - 2 * m) / emb.width, (ph - 2 * m) / emb.height);
    const page = doc.addPage([pw, ph]); page.drawImage(emb, { x: (pw - emb.width * k) / 2, y: (ph - emb.height * k) / 2, width: emb.width * k, height: emb.height * k });
  }
  return await doc.save();
}

// Render HTML in an isolated same-origin frame, rasterize, and slice into pages.
async function renderHtmlCanvas(html, { width = 794, css = '', fit = false } = {}) {
  await need('h2c', 'purify');
  const clean = DOMPurify.sanitize(html, { WHOLE_DOCUMENT: true, FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'link', 'meta', 'base'], ADD_TAGS: ['style'] });
  const fr = document.createElement('iframe');
  fr.style.cssText = `position:fixed;left:-30000px;top:0;width:${width}px;height:20px;border:0;visibility:hidden`;
  document.body.appendChild(fr);
  try {
    const d = fr.contentDocument; d.open();
    d.write('<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff;color:#111}body{font:15px/1.6 "Noto Sans JP","Hanken Grotesk","Yu Gothic",Meiryo,sans-serif}img{max-width:100%}' + css + '</style></head><body></body></html>');
    d.close();
    const parsed = new DOMParser().parseFromString(clean, 'text/html');
    parsed.head.querySelectorAll('style').forEach(s => d.head.appendChild(d.importNode(s, true)));
    [...parsed.body.childNodes].forEach(n => d.body.appendChild(d.importNode(n, true)));
    await Promise.all([...d.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
    try { await d.fonts.ready; } catch (e) { }
    let w = width;
    if (fit) { w = Math.max(width, Math.ceil(d.documentElement.scrollWidth)); fr.style.width = w + 'px'; }
    const hgt = Math.ceil(d.body.getBoundingClientRect().height);
    fr.style.height = hgt + 'px';
    await sleep(50);
    const canvas = await html2canvas(d.body, { scale: 2, backgroundColor: '#ffffff', width: w, windowWidth: w, height: hgt, windowHeight: hgt, logging: false, useCORS: false });
    return { canvas, w };
  } finally { fr.remove(); }
}
function findCut(ctx, W, y, minY) {
  // look upward from y for a near-white row so text lines aren't cut in half
  const span = Math.min(y - minY, Math.round((y - minY) * 0.18));
  if (span <= 0) return y;
  const data = ctx.getImageData(0, y - span, W, span).data;
  for (let r = span - 1; r >= 0; r--) {
    let ok = true; for (let x = 0; x < W; x += 3) { const i = (r * W + x) * 4; if (data[i] < 235 || data[i + 1] < 235 || data[i + 2] < 235) { ok = false; break; } }
    if (ok) return y - span + r;
  }
  return y;
}
async function canvasToPages(canvas, doc, { pageW = A4[0], ratio = A4[1] / A4[0], margin = 0 } = {}) {
  const ctx = canvas.getContext('2d'); const W = canvas.width; const sliceH = Math.round(W * ratio);
  let y = 0;
  while (y < canvas.height - 4) {
    let end = Math.min(canvas.height, y + sliceH);
    if (end < canvas.height) end = findCut(ctx, W, end, y);
    const c = document.createElement('canvas'); c.width = W; c.height = sliceH; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W, sliceH);
    x.drawImage(canvas, 0, y, W, end - y, 0, 0, W, end - y);
    const jpg = await doc.embedJpg(c.toDataURL('image/jpeg', 0.9));
    const ph = pageW * ratio; const page = doc.addPage([pageW, ph]);
    page.drawImage(jpg, { x: margin, y: margin, width: pageW - 2 * margin, height: ph - 2 * margin });
    y = end;
  }
}
async function htmlToPdf(html, opts = {}) {
  const css = opts.css ?? 'body{padding:56px 64px}table{border-collapse:collapse}td,th{border:1px solid #999;padding:4px 6px}';
  const { canvas, w } = await renderHtmlCanvas(html, { width: opts.width || 794, css, fit: opts.fit });
  const doc = await PDFLib.PDFDocument.create();
  const land = w > 900;
  await canvasToPages(canvas, doc, land ? { pageW: A4[1], ratio: A4[0] / A4[1] } : {});
  return await doc.save();
}
async function docxToPdf(buf) {
  await need('mammoth');
  const r = await mammoth.convertToHtml({ arrayBuffer: buf });
  const css = 'body{padding:72px 76px;font-size:14.5px;line-height:1.75}h1{font-size:26px}h2{font-size:21px}h3{font-size:17px}p{margin:0 0 .7em}table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #888;padding:4px 7px;vertical-align:top}img{max-width:100%;height:auto}';
  return htmlToPdf(r.value || '<p>(本文がありません)</p>', { css });
}
async function xlsxToPdf(buf, isCsv) {
  await need('xlsx');
  const wb = isCsv ? XLSX.read(new TextDecoder().decode(buf), { type: 'string' }) : XLSX.read(buf, { type: 'array' });
  const out = await PDFLib.PDFDocument.create();
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name]; if (!ws['!ref']) continue;
    const t = XLSX.utils.sheet_to_html(ws, { header: '', footer: '' });
    const html = `<h2 style="font-size:16px;margin:0 0 10px">${esc(name)}</h2>${t}`;
    const css = 'body{padding:40px 44px;font-size:12.5px;width:max-content;min-width:706px}table{border-collapse:collapse}td{border:1px solid #b8b8b8;padding:3px 7px;white-space:nowrap}tr:first-child td{background:#f1f1ef;font-weight:700}';
    const { canvas, w } = await renderHtmlCanvas(html, { width: 794, css, fit: true });
    await canvasToPages(canvas, out, w > 900 ? { pageW: A4[1], ratio: A4[0] / A4[1] } : {});
  }
  if (!out.getPageCount()) out.addPage(A4);
  return await out.save();
}

// PowerPoint: positioned text boxes, shapes with fills, and pictures (layout placeholders resolved)
async function pptxToPdf(buf) {
  const zip = await JSZip.loadAsync(buf);
  const P = s => new DOMParser().parseFromString(s, 'application/xml');
  const read = async p => { const f = zip.file(p); return f ? P(await f.async('string')) : null; };
  const NS = { p: 'http://schemas.openxmlformats.org/presentationml/2006/main', a: 'http://schemas.openxmlformats.org/drawingml/2006/main', r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships' };
  const q = (el, ns, tag) => el ? [...el.getElementsByTagNameNS(NS[ns], tag)] : [];
  const q1 = (el, ns, tag) => q(el, ns, tag)[0];
  const pres = await read('ppt/presentation.xml');
  const sz = q1(pres, 'p', 'sldSz'); const cx = +sz.getAttribute('cx'), cy = +sz.getAttribute('cy');
  const rels = await read('ppt/_rels/presentation.xml.rels');
  const relMap = (doc) => Object.fromEntries([...(doc ? doc.getElementsByTagName('Relationship') : [])].map(r => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const pr = relMap(rels);
  const slides = q(pres, 'p', 'sldId').map(s => 'ppt/' + pr[s.getAttributeNS(NS.r, 'id')].replace(/^\/?ppt\//, ''));
  const resolve = (base, t) => { if (t.startsWith('/')) return t.slice(1); const parts = base.split('/').slice(0, -1); for (const s of t.split('/')) { if (s === '..') parts.pop(); else if (s !== '.') parts.push(s); } return parts.join('/'); };
  const relsOf = async path => relMap(await read(path.replace(/([^/]+)$/, '_rels/$1.rels')));
  const PX = 960 / cx; const ptPx = 960 / (cx / 12700);
  const out = await PDFLib.PDFDocument.create();
  const xfrmOf = sp => { const x = q1(sp, 'a', 'xfrm'); if (!x) return null; const o = q1(x, 'a', 'off'), e = q1(x, 'a', 'ext'); return o && e ? { x: +o.getAttribute('x'), y: +o.getAttribute('y'), w: +e.getAttribute('cx'), h: +e.getAttribute('cy') } : null; };
  const phOf = sp => { const ph = q1(sp, 'p', 'ph'); return ph ? { type: ph.getAttribute('type') || 'body', idx: ph.getAttribute('idx') } : null; };
  const findPh = (doc, ph) => { if (!doc) return null; for (const sp of q(doc, 'p', 'sp')) { const o = phOf(sp); if (o && ((ph.idx && o.idx === ph.idx) || o.type === ph.type || (ph.type === 'ctrTitle' && o.type === 'title') || (ph.type === 'subTitle' && o.type === 'body'))) { const x = xfrmOf(sp); if (x) return x; } } return null; };
  const color = el => { const c = el && q1(el, 'a', 'srgbClr'); return c ? '#' + c.getAttribute('val') : null; };
  for (let si = 0; si < slides.length; si++) {
    busy(`PowerPointを変換中 ${si + 1}/${slides.length}`, si / slides.length);
    const path = slides[si]; const sd = await read(path); if (!sd) continue;
    const sr = await relsOf(path);
    const layoutPath = Object.values(sr).find(t => /slideLayout/.test(t)); const lp = layoutPath ? resolve(path, layoutPath) : null;
    const ld = lp ? await read(lp) : null; const lr = lp ? await relsOf(lp) : {};
    const mpT = Object.values(lr).find(t => /slideMaster/.test(t)); const md = mpT ? await read(resolve(lp, mpT)) : null;
    const host = document.createElement('div');
    const bg = color(q1(q1(sd, 'p', 'bg'), 'a', 'solidFill')) || color(q1(q1(ld, 'p', 'bg'), 'a', 'solidFill')) || color(q1(q1(md, 'p', 'bg'), 'a', 'solidFill')) || '#ffffff';
    let html = '';
    const tree = q1(sd, 'p', 'spTree');
    for (const el of tree ? [...tree.getElementsByTagNameNS(NS.p, '*')].filter(e => e.localName === 'sp' || e.localName === 'pic') : []) {
      const ph = phOf(el);
      const xf = xfrmOf(el) || (ph && (findPh(ld, ph) || findPh(md, ph))) || (ph && (ph.type.includes('itle') ? { x: cx * .06, y: cy * .05, w: cx * .88, h: cy * .17 } : { x: cx * .06, y: cy * .26, w: cx * .88, h: cy * .66 }));
      if (!xf) continue;
      const box = `left:${xf.x * PX}px;top:${xf.y * PX}px;width:${xf.w * PX}px;height:${xf.h * PX}px;`;
      if (el.localName === 'pic') {
        const emb = q1(el, 'a', 'blip')?.getAttributeNS(NS.r, 'embed'); const t = emb && sr[emb]; if (!t) continue;
        const f = zip.file(resolve(path, t)); if (!f) continue;
        const ext = t.split('.').pop().toLowerCase(); const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml' }[ext]; if (!mime) continue;
        html += `<img style="position:absolute;${box}object-fit:fill" src="data:${mime};base64,${await f.async('base64')}">`;
        continue;
      }
      const spPr = q1(el, 'p', 'spPr'); const fill = spPr && [...spPr.children].find(c => c.localName === 'solidFill');
      const ln = spPr && q1(spPr, 'a', 'ln'); const lnc = ln && color(q1(ln, 'a', 'solidFill'));
      const geom = q1(spPr, 'a', 'prstGeom')?.getAttribute('prst');
      const isTitle = ph && /itle/i.test(ph.type);
      const body = q1(el, 'p', 'txBody');
      const anchor = q1(body, 'a', 'bodyPr')?.getAttribute('anchor');
      let paras = '';
      for (const pEl of q(body, 'a', 'p')) {
        const algn = q1(pEl, 'a', 'pPr')?.getAttribute('algn'); const ta = { ctr: 'center', r: 'right', just: 'justify' }[algn] || 'left';
        const lvl = +(q1(pEl, 'a', 'pPr')?.getAttribute('lvl') || 0);
        const bullet = !isTitle && ph && ph.type === 'body';
        let runs = '';
        for (const r of [...pEl.children].filter(c => c.localName === 'r' || c.localName === 'br' || c.localName === 'fld')) {
          if (r.localName === 'br') { runs += '<br>'; continue; }
          const rp = q1(r, 'a', 'rPr'); const szv = rp?.getAttribute('sz'); const fs = (szv ? +szv / 100 : isTitle ? 36 : 18) * ptPx;
          const c = color(rp && [...rp.children].find(x => x.localName === 'solidFill'));
          runs += `<span style="font-size:${fs}px;${rp?.getAttribute('b') === '1' || isTitle ? 'font-weight:700;' : ''}${rp?.getAttribute('i') === '1' ? 'font-style:italic;' : ''}${c ? 'color:' + c + ';' : ''}">${esc(q1(r, 'a', 't')?.textContent || '')}</span>`;
        }
        const endSz = q1(pEl, 'a', 'endParaRPr')?.getAttribute('sz');
        paras += `<p style="margin:0 0 ${4 * ptPx}px ${lvl * 24 * ptPx}px;text-align:${ta};line-height:1.2;font-size:${(endSz ? +endSz / 100 : 18) * ptPx}px">${runs ? (bullet ? '• ' : '') + runs : '&nbsp;'}</p>`;
      }
      const just = anchor === 'ctr' ? 'center' : anchor === 'b' ? 'flex-end' : 'flex-start';
      html += `<div style="position:absolute;${box}display:flex;flex-direction:column;justify-content:${isTitle && !anchor ? 'center' : just};padding:${4 * ptPx}px ${8 * ptPx}px;box-sizing:border-box;overflow:hidden;${fill ? 'background:' + (color(fill) || '#ddd') + ';' : ''}${lnc ? 'border:2px solid ' + lnc + ';' : ''}${geom === 'ellipse' ? 'border-radius:50%;' : geom === 'roundRect' ? 'border-radius:12px;' : ''}">${paras}</div>`;
    }
    const { canvas } = await renderHtmlCanvas(`<div style="position:relative;width:960px;height:${cy * PX}px;background:${bg};overflow:hidden">${html}</div>`, { width: 960, css: 'body{padding:0}' });
    const jpg = await out.embedJpg(canvas.toDataURL('image/jpeg', 0.92));
    const pw = cx / 12700, ph = cy / 12700; const page = out.addPage([pw, ph]);
    page.drawImage(jpg, { x: 0, y: 0, width: pw, height: ph });
  }
  if (!out.getPageCount()) throw new Error('スライドが見つかりませんでした');
  return await out.save();
}

/* ---------- PDF → ---------- */
async function pageLines(p, { ocr = true } = {}) {
  // text hidden under a 'corrected text' cover is replaced by the corrected text
  const covers = p.objs.filter(o => o.t === 'text' && o.cw);
  const hidden = t => covers.some(o => { const cx = t.x + t.w / 2, cy = t.y + t.h / 2; return cx > o.x && cx < o.x + o.cw && cy > o.y && cy < o.y + o.ch; });
  const added = p.objs.filter(o => o.t === 'text' && o.text).flatMap(o => o.text.split('\n').map((s, k) => ({ s, x: o.x, y: o.y + k * o.fs * 1.25, w: s.length * o.fs * 0.55 * p.h / p.w, h: o.fs })));
  const real = (await getPageText(p)).filter(t => !hidden(t));
  const overlaps = l => real.some(t => { const cx = t.x + t.w / 2, cy = t.y + t.h / 2; return cx > l.x && cx < l.x + l.w && cy > l.y && cy < l.y + l.h; });
  const ocrL = ocr && p.ocr ? p.ocr.filter(l => !overlaps(l)) : [];
  return groupLines([...real.map(t => ({ ...t })), ...ocrL, ...added]);
}
function groupLines(items) {
  items = items.filter(t => t.s && t.s.trim());
  items.sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const cyy = it.y + it.h / 2; const L = lines.find(l => Math.abs(l.cy - cyy) < Math.max(l.h, it.h) * 0.5);
    if (L) { L.items.push(it); L.h = Math.max(L.h, it.h); } else lines.push({ cy: cyy, h: it.h, items: [it] });
  }
  lines.sort((a, b) => a.cy - b.cy);
  for (const L of lines) {
    L.items.sort((a, b) => a.x - b.x);
    let s = '', prev = null; L.cells = [[]];
    for (const it of L.items) {
      if (prev) {
        const gap = it.x - (prev.x + prev.w);
        if (gap > 0.025) L.cells.push([]);
        if (gap > L.h * 0.25 && !(/[　-鿿＀-￯]$/.test(s) && /^[　-鿿＀-￯]/.test(it.s))) s += ' ';
      }
      s += it.s; L.cells[L.cells.length - 1].push(it.s); prev = it;
    }
    L.text = s.replace(/\s+$/, ''); L.cells = L.cells.map(c => c.join(' ').trim());
  }
  return lines;
}
const xmlEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');

async function exportDocx(mode) {
  const zip = new JSZip(); const rels = []; const body = []; let n = 0;
  for (let i = 0; i < S.pages.length; i++) {
    const p = S.pages[i]; busy(`Wordに変換中 ${i + 1}/${S.pages.length}`, i / S.pages.length);
    if (i) body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    if (mode === 'image') {
      const c = await renderPageImage(p, 2, { notes: false }); n++;
      zip.file(`word/media/p${n}.png`, c.toDataURL('image/png').split(',')[1], { base64: true });
      rels.push(`<Relationship Id="rId${n + 10}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/p${n}.png"/>`);
      const maxW = 7.17 * 914400, maxH = 10.5 * 914400; let w = maxW, h = w * c.height / c.width; if (h > maxH) { h = maxH; w = h * c.width / c.height; }
      body.push(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${Math.round(w)}" cy="${Math.round(h)}"/><wp:docPr id="${n}" name="Page ${n}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="p${n}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${n + 10}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(w)}" cy="${Math.round(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
    } else {
      const allL = await pageLines(p);
      if (!allL.length) body.push('<w:p><w:r><w:t>(このページには文字がありません。OCRを実行すると文字を取り出せます)</w:t></w:r></w:p>');
      for (const L of allL) {
        const pt = Math.max(8, Math.min(28, Math.round(L.h * p.h)));
        body.push(`<w:p><w:pPr><w:spacing w:after="60"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Yu Gothic" w:hAnsi="Yu Gothic" w:eastAsia="Yu Gothic"/><w:sz w:val="${pt * 2}"/></w:rPr><w:t xml:space="preserve">${xmlEsc(L.text)}</w:t></w:r></w:p>`);
      }
    }
  }
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
async function exportXlsx() {
  await need('xlsx');
  const wb = XLSX.utils.book_new();
  for (let i = 0; i < S.pages.length; i++) {
    busy(`Excelに変換中 ${i + 1}/${S.pages.length}`, i / S.pages.length);
    const lines = await pageLines(S.pages[i]);
    const ws = XLSX.utils.aoa_to_sheet(lines.length ? lines.map(L => L.cells) : [['(文字がありません)']]);
    const maxC = Math.max(1, ...lines.map(L => L.cells.length));
    ws['!cols'] = Array.from({ length: maxC }, () => ({ wch: 22 }));
    XLSX.utils.book_append_sheet(wb, ws, `p${i + 1}`);
  }
  return new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
async function exportPptx() {
  await need('pptx');
  const pptx = new PptxGenJS(); const [w0, h0] = dispDims(S.pages[0]);
  pptx.defineLayout({ name: 'PDF', width: w0 / 72, height: h0 / 72 }); pptx.layout = 'PDF';
  for (let i = 0; i < S.pages.length; i++) {
    const p = S.pages[i]; busy(`PowerPointに変換中 ${i + 1}/${S.pages.length}`, i / S.pages.length);
    const c = await renderPageImage(p, 2, { notes: false }); const [w, h] = dispDims(p);
    const k = Math.min(w0 / w, h0 / h); const sw = w * k / 72, sh = h * k / 72;
    const s = pptx.addSlide(); s.addImage({ data: c.toDataURL('image/jpeg', 0.9), x: (w0 / 72 - sw) / 2, y: (h0 / 72 - sh) / 2, w: sw, h: sh });
    const txt = (await pageLines(p)).map(L => L.text).join('\n'); if (txt) s.addNotes(txt);
  }
  return await pptx.write({ outputType: 'blob' });
}
async function exportImages(fmt) {
  const zip = new JSZip(); const mime = fmt === 'jpg' ? 'image/jpeg' : 'image/png'; let single = null;
  for (let i = 0; i < S.pages.length; i++) {
    busy(`画像に変換中 ${i + 1}/${S.pages.length}`, i / S.pages.length);
    const c = await renderPageImage(S.pages[i], 2, { notes: false });
    const blob = await new Promise(r => c.toBlob(r, mime, 0.92));
    if (S.pages.length === 1) single = blob; else zip.file(`${baseName(S.name)}_p${String(i + 1).padStart(3, '0')}.${fmt}`, blob);
  }
  return single ? [single, `${baseName(S.name)}.${fmt}`] : [await zip.generateAsync({ type: 'blob' }), `${baseName(S.name)}_画像.zip`];
}
async function exportHtml() {
  let secs = '';
  for (let i = 0; i < S.pages.length; i++) {
    busy(`HTMLに変換中 ${i + 1}/${S.pages.length}`, i / S.pages.length);
    const p = S.pages[i]; const c = await renderPageImage(p, 1.6, { notes: false });
    const txt = (await pageLines(p)).map(L => L.text).join('\n');
    secs += `<section><h2>${i + 1}ページ</h2><img alt="${i + 1}ページ" src="${c.toDataURL('image/jpeg', 0.85)}">${txt ? `<details><summary>テキスト</summary><pre>${esc(txt)}</pre></details>` : ''}</section>`;
  }
  const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(baseName(S.name))}</title><style>body{margin:0;background:#e4e4e0;font:15px/1.6 system-ui,sans-serif;color:#111}main{max-width:900px;margin:auto;padding:24px 16px}section{background:#fff;margin:0 0 24px;padding:16px;border-radius:6px}h2{font-size:14px;color:#666;margin:0 0 8px}img{width:100%;display:block}pre{white-space:pre-wrap}</style></head><body><main><h1>${esc(baseName(S.name))}</h1>${secs}</main></body></html>`;
  return new Blob([html], { type: 'text/html' });
}
async function exportText() {
  let s = '';
  for (let i = 0; i < S.pages.length; i++) s += `${i ? '\n\n' : ''}--- ${i + 1} ---\n` + (await pageLines(S.pages[i])).map(L => L.text).join('\n');
  return new Blob(['﻿' + s], { type: 'text/plain;charset=utf-8' });
}

/* ---------- convert hub UI ---------- */
const CREATE = [
  { k: 'docx', t: 'Word から', d: '見出し・表・画像を保ったままPDFにします。', acc: '.docx' },
  { k: 'xlsx', t: 'Excel から', d: 'シートごとに表をページへ。横長の表は横向きページに。', acc: '.xlsx,.xls,.csv' },
  { k: 'pptx', t: 'PowerPoint から', d: '1スライド1ページ。テキスト・図形・写真を配置します。', acc: '.pptx' },
  { k: 'img', t: '画像から', d: '複数の画像を選ぶと1冊のPDFにまとめます。', acc: 'image/*', multi: true },
  { k: 'html', t: 'HTML から', d: 'HTMLファイル、または下の欄に貼り付けたHTMLをPDFに。', acc: '.html,.htm' },
  { k: 'scan', t: 'スキャンPDF から', d: '文字を認識して、検索・コピーできるPDFにします。', acc: '.pdf' }
];
const EXPORT = [
  { k: 'docx-text', f: 'DOCX', t: 'Word（編集用）', d: '文字を段落として取り出します。書き換えたい時に。' },
  { k: 'docx-image', f: 'DOCX', t: 'Word（見た目重視）', d: '各ページを画像として貼った文書にします。' },
  { k: 'xlsx', f: 'XLSX', t: 'Excel', d: 'ページごとのシートに、行と列を推定して並べます。' },
  { k: 'pptx', f: 'PPTX', t: 'PowerPoint', d: '1ページ1スライド。本文はノートに入ります。' },
  { k: 'png', f: 'PNG', t: '画像（PNG）', d: '高解像度。複数ページはZIPにまとめます。' },
  { k: 'jpg', f: 'JPG', t: '画像（JPG）', d: '軽いファイルサイズ。複数ページはZIPに。' },
  { k: 'html', f: 'HTML', t: 'Webページ', d: 'ページ画像と本文テキストを1つのHTMLに。' },
  { k: 'txt', f: 'TXT', t: 'テキスト', d: '本文とOCR結果をプレーンテキストで。' },
  { k: 'pdf', f: 'PDF', t: '編集を反映したPDF', d: '注釈・スタンプ・フォーム・OCR文字層ごと保存。' }
];
function renderConv() {
  $('#conv').innerHTML = `<h2>変換</h2><p class="lead">Office文書・画像・HTMLからPDFを作り、PDFを各形式に書き出します。変換はすべてこのブラウザの中で行い、ファイルを外部に送りません。</p>
  <h3>PDFを作成</h3><div class="cards">${CREATE.map(c => `<button class="card" data-c="${c.k}"><b>${c.t}</b><span>${c.d}</span></button>`).join('')}</div>
  <div class="opt"><label><input type="checkbox" id="cvAppend"> 作ったPDFを今の文書の末尾に結合する</label></div>
  <details style="margin-top:12px"><summary>HTMLを貼り付けてPDFにする</summary><textarea id="cvHtml" placeholder="&lt;h1&gt;見出し&lt;/h1&gt;&lt;p&gt;本文…&lt;/p&gt;"></textarea><button id="cvHtmlGo" class="wide" style="max-width:280px">貼り付けたHTMLをPDFにする</button></details>
  <h3>PDFを書き出す <span class="hint" style="font-weight:400">（今開いている「${esc(S.name)}」・${S.pages.length}ページ・編集内容を反映）</span></h3>
  <div class="cards">${EXPORT.map(c => `<button class="card" data-x="${c.k}"><span class="fmt">${c.f}</span><b>${c.t}</b><span>${c.d}</span></button>`).join('')}</div>
  <input type="file" id="cvFile" hidden>`;
}
$('#conv').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'cvHtmlGo') {
    const h = $('#cvHtml').value.trim(); if (!h) return toast('HTMLを入力してください');
    busy('HTMLをPDFに変換中…'); try { const bytes = await htmlToPdf(h); await afterCreate(bytes, 'HTML.pdf'); } catch (er) { toast('失敗: ' + er.message, 6000); } done(); return;
  }
  if (b.dataset.c) {
    const c = CREATE.find(x => x.k === b.dataset.c); const f = $('#cvFile'); f.accept = c.acc; f.multiple = !!c.multi;
    f.onchange = async () => {
      const files = [...f.files]; f.value = ''; if (!files.length) return;
      try {
        busy('変換中…');
        if (c.k === 'scan') { await loadAsNew(new Uint8Array(await readFile(files[0])), files[0].name); done(); setMode('edit'); showPanel('ocr'); $('#ocrScope').value = 'all'; await runOcr(); if (S.pages.some(p => p.ocr)) toast('OCRが完了しました。「PDFを保存」で検索できるPDFとして保存できます。', 6000); return; }
        const bytes = c.k === 'img' ? await imagesToPdf(files) : await convertToPdf(files[0]);
        await afterCreate(bytes, baseName(files[0].name) + '.pdf');
      } catch (er) { console.error(er); toast('変換できませんでした: ' + er.message, 7000); }
      done();
    };
    f.click(); return;
  }
  if (b.dataset.x) {
    if (!S.pages.length) return toast('先にPDFを開いてください');
    const k = b.dataset.x, bn = baseName(S.name);
    try {
      busy('書き出し中…');
      if (k === 'pdf') { done(); return savePdf(); }
      if (k.startsWith('docx')) await saveFile(await exportDocx(k === 'docx-image' ? 'image' : 'text'), bn + '.docx');
      if (k === 'xlsx') await saveFile(await exportXlsx(), bn + '.xlsx');
      if (k === 'pptx') await saveFile(await exportPptx(), bn + '.pptx');
      if (k === 'png' || k === 'jpg') { const [bl, nm] = await exportImages(k); await saveFile(bl, nm); }
      if (k === 'html') await saveFile(await exportHtml(), bn + '.html');
      if (k === 'txt') await saveFile(await exportText(), bn + '.txt');
    } catch (er) { console.error(er); toast('書き出しに失敗しました: ' + er.message, 7000); }
    done();
  }
});
async function afterCreate(bytes, name) {
  if ($('#cvAppend')?.checked && S.pages.length) { await appendBytes(bytes, name); toast('今の文書に結合しました'); }
  else { await loadAsNew(bytes, name); toast(name + ' を作成しました。「PDFを保存」で保存できます。', 5000); }
  setMode('edit');
}
