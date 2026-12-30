/* PDF工房 — core: state, viewer, editing tools, page organizing, saving */
'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const IN_CLAUDE = !!(window.claude && window.claude.use);
const PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/';
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const LIB = {
  fontkit: 'https://cdn.jsdelivr.net/npm/@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js',
  mammoth: 'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js',
  xlsx: 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  h2c: 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
  purify: 'https://cdn.jsdelivr.net/npm/dompurify@3.5.0/dist/purify.min.js',
  diff: 'https://cdnjs.cloudflare.com/ajax/libs/jsdiff/5.2.0/diff.min.js',
  pptx: 'https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js',
  tess: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.0/dist/tesseract.min.js'
};
const _ls = {};
function loadScript(src) {
  return _ls[src] ||= new Promise((ok, ng) => {
    const s = document.createElement('script'); s.src = src; s.onload = ok;
    s.onerror = () => { delete _ls[src]; ng(new Error('ライブラリを読み込めませんでした: ' + src.split('/').slice(-1)[0])); };
    document.head.appendChild(s);
  });
}
async function need(...names) { for (const n of names) await loadScript(LIB[n]); }

/* ---------- state ---------- */
const S = {
  name: '', srcs: [], pages: [], sel: new Set(), cur: 0, tool: 'select', zoom: 1, fit: true,
  imgs: new Map(), forms: {}, osel: null, mode: 'edit', review: null
};
const hist = { u: [], r: [] };
function snap() { return JSON.stringify({ pages: S.pages, forms: S.forms }); }
function mark() { hist.u.push(snap()); if (hist.u.length > 60) hist.u.shift(); hist.r.length = 0; updUndo(); }
function restore(js) { const o = JSON.parse(js); S.pages = o.pages; S.forms = o.forms; S.osel = null; renderAll(); }
function undo() { if (!hist.u.length) return; hist.r.push(snap()); restore(hist.u.pop()); updUndo(); }
function redo() { if (!hist.r.length) return; hist.u.push(snap()); restore(hist.r.pop()); updUndo(); }
function updUndo() { $('#bUndo').disabled = !hist.u.length; $('#bRedo').disabled = !hist.r.length; }

/* ---------- ui helpers ---------- */
let _tt;
function toast(msg, ms = 3200) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(_tt); _tt = setTimeout(() => t.classList.remove('on'), ms); }
let busyAbort = null;
function busy(msg, frac) {
  $('#busy').hidden = false; if (msg != null) $('#busyMsg').textContent = msg;
  $('#busyBar').style.width = frac == null ? '30%' : Math.round(frac * 100) + '%';
}
function done() { $('#busy').hidden = true; $('#busyStop').hidden = true; busyAbort = null; }
$('#busyStop').onclick = () => { busyAbort && busyAbort(); };
function dialog(title, bodyHTML, { ok = 'OK', cancel = 'キャンセル', onOpen } = {}) {
  return new Promise(res => {
    const d = $('#dlg'); $('#dlgT').textContent = title; $('#dlgB').innerHTML = bodyHTML;
    $('#dlgOk').textContent = ok; $('#dlgNo').textContent = cancel; $('#dlgNo').hidden = !cancel;
    d.onclose = () => res(d.returnValue === 'ok' ? $('#dlgB') : null);
    d.returnValue = ''; d.showModal(); onOpen && onOpen($('#dlgB'));
  });
}
function readFile(f, as = 'buf') {
  return new Promise((ok, ng) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ng; as === 'url' ? r.readAsDataURL(f) : as === 'text' ? r.readAsText(f) : r.readAsArrayBuffer(f); });
}
function loadImg(src) { return new Promise((ok, ng) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ng; i.src = src; }); }
const isAnsi = s => /^[\x20-\x7e\n\r\t]*$/.test(s);
function hexRgb(h) { h = (h || '#000').replace('#', ''); if (h.length === 3) h = h.replace(/./g, c => c + c); const n = parseInt(h, 16); return PDFLib.rgb((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255); }
function baseName(n) { return (n || 'document').replace(/\.[^.]+$/, ''); }

/* ---------- saving files ---------- */
async function saveFile(blob, filename) {
  if (IN_CLAUDE) {
    let dl = null; try { dl = await window.claude.use('downloads'); } catch (e) { }
    if (!dl) { toast('この表示ではダウンロードできません。ローカル版（index.html）か、共有元のページでお試しください。', 6000); return false; }
    try { await dl.save({ filename, data: blob }); toast('保存しました: ' + filename); return true; }
    catch (e) { toast('保存がキャンセルされました'); return false; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('保存しました: ' + filename); return true;
}

/* ---------- loading documents ---------- */
async function openPdfBytes(bytes, name) {
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: PDFJS_CDN + 'cmaps/', cMapPacked: true, standardFontDataUrl: PDFJS_CDN + 'standard_fonts/' }).promise;
  return doc;
}
async function addSource(bytes, name, openedPdf) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const pdf = openedPdf || await openPdfBytes(bytes, name);
  const src = { id: S.srcs.length, bytes, pdf, name, txt: [] };
  S.srcs.push(src);
  // pages are read in parallel batches (sequential awaits made big files slow to open)
  const pages = new Array(pdf.numPages);
  const BATCH = 12;
  for (let b = 0; b < pdf.numPages; b += BATCH) {
    const n = Math.min(BATCH, pdf.numPages - b);
    await Promise.all(Array.from({ length: n }, (_, k) => readPage(b + k)));
  }
  return pages;
  async function readPage(i) {
    const pg = await pdf.getPage(i + 1);
    const vp = pg.getViewport({ scale: 1 });
    const p = { id: uid(), src: src.id, idx: i, rot: 0, w: vp.width, h: vp.height, r0: pg.rotate || 0, view: pg.view.slice(), objs: [], ocr: null, fields: [] };
    try {
      const an = await pg.getAnnotations();
      p.fields = an.filter(a => a.subtype === 'Widget' && a.fieldName && !a.pushButton).map(a => {
        const r = vp.convertToViewportRectangle(a.rect);
        const f = {
          name: a.fieldName, type: a.fieldType, cb: !!a.checkBox, radio: !!a.radioButton, bv: a.exportValue || a.buttonValue || 'Yes',
          opts: (a.options || []).map(o => o.exportValue ?? o.displayValue), ml: !!a.multiLine, ro: !!a.readOnly,
          x: Math.min(r[0], r[2]) / vp.width, y: Math.min(r[1], r[3]) / vp.height, w: Math.abs(r[2] - r[0]) / vp.width, h: Math.abs(r[3] - r[1]) / vp.height
        };
        const key = src.id + '|' + f.name;
        if (!(key in S.forms)) {
          if (f.type === 'Btn' && f.cb) S.forms[key] = !!a.fieldValue && a.fieldValue !== 'Off';
          else if (f.type === 'Btn' && f.radio) S.forms[key] = a.fieldValue && a.fieldValue !== 'Off' ? a.fieldValue : '';
          else S.forms[key] = Array.isArray(a.fieldValue) ? (a.fieldValue[0] || '') : (a.fieldValue || '');
        }
        return f;
      });
    } catch (e) { console.warn(e); }
    pages[i] = p;
  }
}
function resetDoc() {
  S.srcs.forEach(s => s.pdf.destroy && s.pdf.destroy());
  S.srcs = []; S.pages = []; S.sel.clear(); S.forms = {}; S.osel = null; S.cur = 0; hist.u = []; hist.r = []; updUndo();
  S.review = null; renderShare && renderShare();
}
async function loadAsNew(bytes, name) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const pdf = await openPdfBytes(bytes); // open once; a failure here leaves the current document untouched
  resetDoc(); S.name = name;
  S.pages = await addSource(bytes, name, pdf);
  S.fit = true; $('#docName').textContent = name; renderAll(); scrollToPage(0, true);
  indexText();
}
async function appendBytes(bytes, name, at, opened, keep) {
  mark();
  let pages = await addSource(bytes, name, opened);
  if (keep) pages = keep.map(i => pages[i]);
  if (at == null) S.pages.push(...pages); else S.pages.splice(at, 0, ...pages);
  renderAll(); indexText();
  return pages;
}
// When a multi-page file is being merged, let the user pick which pages go in (none are selected to start with).
// Returns the chosen page indexes, or null if cancelled.
async function pickPages(pdf, name) {
  const n = pdf.numPages; let obs = null, chain = Promise.resolve(), open = true;
  const cells = Array.from({ length: n }, (_, i) => `<button type="button" class="pp" data-i="${i}" aria-pressed="false"><canvas></canvas><span>${i + 1}</span></button>`).join('');
  const body = `<p class="hint">${esc(name)}（全${n}ページ）から入れるページをクリックで選びます（もう一度クリックで解除）。全部入れるときは「全選択」を押してください。</p>
    <div class="ppbar"><button type="button" data-all="1">全選択</button><button type="button" data-all="0">全解除</button><span id="ppN"></span></div><div class="ppick">${cells}</div>`;
  const res = await dialog('入れるページを選ぶ', body, {
    ok: '追加', onOpen: d => {
      const all = [...d.querySelectorAll('.pp')];
      const set = (b, v) => { b.classList.toggle('on', v); b.setAttribute('aria-pressed', v); };
      const count = () => { const c = all.filter(b => b.classList.contains('on')).length; d.querySelector('#ppN').textContent = `${c}ページ選択中`; $('#dlgOk').disabled = !c; };
      d.querySelector('.ppbar').onclick = e => { const b = e.target.closest('[data-all]'); if (!b) return; all.forEach(x => set(x, b.dataset.all === '1')); count(); };
      d.querySelector('.ppick').onclick = e => { const b = e.target.closest('.pp'); if (!b) return; set(b, !b.classList.contains('on')); count(); };
      count();
      obs = new IntersectionObserver(es => es.forEach(e => {
        if (!e.isIntersecting) return; obs.unobserve(e.target);
        chain = chain.then(async () => {
          if (!open) return;
          const pg = await pdf.getPage(+e.target.dataset.i + 1), v1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: 720 / Math.max(v1.width, v1.height) });
          const cv = e.target.querySelector('canvas'); cv.width = vp.width; cv.height = vp.height;
          await pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
        }).catch(err => console.warn(err));
      }), { root: d.querySelector('.ppick'), rootMargin: '200px 0px' });
      all.forEach(b => obs.observe(b));
    }
  });
  open = false; obs && obs.disconnect(); $('#dlgOk').disabled = false;
  await chain;
  return res ? [...res.querySelectorAll('.pp.on')].map(b => +b.dataset.i) : null;
}
// Turn any supported file into PDF bytes (via convert.js)
async function fileToPdf(file) {
  const n = file.name.toLowerCase();
  if (n.endsWith('.pdf') || file.type === 'application/pdf') return new Uint8Array(await readFile(file));
  return await convertToPdf(file);
}
async function openFiles(files, append, at) {
  files = [...files]; if (!files.length) return;
  let added_ = 0;
  try {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      busy(`読み込み中: ${f.name}`, i / files.length);
      const bytes = await fileToPdf(f);
      const nm = baseName(f.name) + '.pdf';
      if (!append && i === 0) await loadAsNew(bytes, nm);
      else {
        const pdf = await openPdfBytes(bytes); let keep = null;
        if (pdf.numPages > 1) {
          done(); keep = await pickPages(pdf, f.name);
          if (!keep) { pdf.destroy(); continue; }
          busy(`読み込み中: ${f.name}`, i / files.length);
        }
        const added = await appendBytes(bytes, f.name, at, pdf, keep); if (at != null) at += added.length;
      }
      added_++;
    }
    if (added_) toast(append ? `${added_}件を結合しました` : `${files[0].name} を開きました`);
  } catch (e) { console.error(e); toast('開けませんでした: ' + (e.message || e), 6000); }
  done();
}

/* ---------- viewer ---------- */
const view = $('#view'), pagesEl = $('#pages');
const rendered = new Map(); // page id -> scale rendered
function dispDims(p) { const odd = p.rot % 180 !== 0; return odd ? [p.h, p.w] : [p.w, p.h]; }
function fitZoom() {
  const max = Math.max(...S.pages.map(p => dispDims(p)[0]), 300);
  const avail = view.clientWidth - 56;
  return Math.max(0.25, Math.min(2.5, avail / max));
}
function renderAll() {
  if (S.fit) S.zoom = fitZoom();
  $('#zVal').textContent = Math.round(S.zoom * 100) + '%';
  if (S.cur >= S.pages.length) S.cur = Math.max(0, S.pages.length - 1);
  rendered.clear(); visible.clear();
  io.disconnect();
  pagesEl.innerHTML = S.pages.map((p, i) => {
    const [dw, dh] = dispDims(p);
    return `<div class="pg" data-id="${p.id}" style="width:${dw * S.zoom}px;height:${dh * S.zoom}px"><span class="pnum">${i + 1}</span>
      <div class="pi" style="width:${p.w * S.zoom}px;height:${p.h * S.zoom}px;transform:translate(-50%,-50%) rotate(${p.rot}deg)">
      <canvas></canvas><div class="tl"></div><div class="hl"></div><div class="fm"></div><div class="ov"></div></div></div>`;
  }).join('') || `<div class="empty"><svg viewBox="0 0 24 24" width="44" height="44" aria-hidden="true"><path d="M5 2h10l5 5v15H5z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M15 2v5h5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
      <p><b>ファイルを開いてください</b></p><p class="hint">PDF・Word・Excel・PowerPoint・画像・HTMLに対応しています。<br>ここにファイルをドラッグ＆ドロップしても開けます。</p>
      <button type="button" class="primary" data-empty="open">ファイルを開く</button><button type="button" class="linkish" data-empty="sample">サンプルで試す</button></div>`;
  $$('.pg').forEach(el => io.observe(el));
  S.pages.forEach(p => { drawOv(p); drawForm(p); });
  renderThumbs(); renderNotes(); renderFormPanel(); updPgInfo();
  if (S.mode === 'org') renderGrid();
  hiliteSearch && hiliteSearch();
}
pagesEl.addEventListener('click', async e => {
  const a = e.target.closest('[data-empty]')?.dataset.empty; if (!a) return;
  if (a === 'open') $('#fOpen').click();
  else { busy('サンプルを作成中…'); try { await loadSample(); } catch (er) { console.error(er); toast('サンプルを作れませんでした: ' + er.message, 6000); } done(); }
});
// Page renders go through a small queue: the page nearest the middle of the view is drawn first,
// so the page you are looking at appears before the ones merely near the edge (a heavy scanned page no longer delays it).
const visible = new Set(); let renderingN = 0;
const io = new IntersectionObserver(es => { es.forEach(e => { const id = e.target.dataset.id; if (e.isIntersecting) visible.add(id); else visible.delete(id); }); pumpRender(); }, { root: view, rootMargin: '600px 0px' });
const thumbQ = [];
const renderIdle = () => renderingN === 0 && !thumbQ.length && ![...visible].some(id => !rendered.has(id));
function pumpRender() {
  while (renderingN < 1) { // one worker: parallel jobs only delay the page you are looking at
    const mid = view.getBoundingClientRect().top + view.clientHeight / 2;
    let best = null, bd = Infinity;
    for (const id of visible) {
      const el = elById(id); if (!el || rendered.has(id)) continue;
      const r = el.getBoundingClientRect(), d = r.top <= mid && r.bottom >= mid ? -1 : Math.min(Math.abs(r.top - mid), Math.abs(r.bottom - mid));
      if (d < bd) { bd = d; best = id; }
    }
    let job;
    if (best != null) job = renderPage(best);
    else { // page view is up to date: spend idle time on sidebar thumbnails
      let el; while ((el = thumbQ.shift()) && !el.isConnected);
      if (!el) return; job = drawThumb(el);
    }
    renderingN++;
    job.catch(e => console.warn(e)).finally(() => { renderingN--; pumpRender(); });
  }
}
const pgById = id => S.pages.find(p => p.id === id);
const elById = id => pagesEl.querySelector(`.pg[data-id="${id}"]`);
async function renderPage(id) {
  const p = pgById(id), el = elById(id); if (!p || !el) return;
  // Supersample: at least 2x the CSS size (and the screen's pixel ratio), so text stays sharp
  // even at dpr 1 and after browser downscaling; capped so huge zooms don't exhaust memory.
  const dpr = window.devicePixelRatio || 1, MAXPX = 20e6, MAXSIDE = 12000;
  let q = Math.max(2, Math.min(3, dpr));
  const cssW = p.w * S.zoom, cssH = p.h * S.zoom;
  q = Math.min(q, Math.sqrt(MAXPX / (cssW * cssH)), MAXSIDE / Math.max(cssW, cssH));
  q = Math.max(q, Math.min(dpr, 1.5), 1);
  const scale = S.zoom * q;
  if (rendered.get(id) === scale) return; rendered.set(id, scale);
  const pg = await S.srcs[p.src].pdf.getPage(p.idx + 1);
  const vp = pg.getViewport({ scale });
  const cv = el.querySelector('canvas'); if (!cv) return;
  const tmp = document.createElement('canvas'); tmp.width = vp.width; tmp.height = vp.height;
  try {
    await pg.render({ canvasContext: tmp.getContext('2d'), viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS }).promise;
  } catch (e) { if (!String(e).includes('Rendering cancelled')) console.warn(e); return; }
  cv.width = tmp.width; cv.height = tmp.height; cv.getContext('2d').drawImage(tmp, 0, 0);
  buildTextLayer(p, el);
}
async function getPageText(p) {
  const src = S.srcs[p.src];
  if (src.txt[p.idx]) return src.txt[p.idx];
  const pg = await src.pdf.getPage(p.idx + 1);
  const vp = pg.getViewport({ scale: 1 });
  const tc = await pg.getTextContent();
  const items = [];
  for (const it of tc.items) {
    if (!it.str) { if (it.hasEOL && items.length) items[items.length - 1].eol = true; continue; }
    const tx = pdfjsLib.Util.transform(vp.transform, it.transform);
    const fh = Math.hypot(tx[2], tx[3]);
    const w = it.width * vp.scale;
    items.push({ s: it.str, x: tx[4] / vp.width, y: (tx[5] - fh) / vp.height, w: w / vp.width, h: fh / vp.height, eol: it.hasEOL });
  }
  return src.txt[p.idx] = items;
}
async function buildTextLayer(p, el) {
  const items = await getPageText(p);
  const tl = el.querySelector('.tl'); if (!tl) return;
  const H = p.h * S.zoom;
  tl.innerHTML = items.map((t, i) => `<span data-i="${i}" style="left:${t.x * 100}%;top:${t.y * 100}%;width:${t.w * 100}%;height:${t.h * 100}%;font-size:${t.h * H}px"></span>`).join('');
}
function updPgInfo() { $('#pgInfo').textContent = S.pages.length ? `${S.cur + 1} / ${S.pages.length}` : ''; }
view.addEventListener('scroll', () => {
  if (S.mode !== 'edit') return;
  const mid = view.getBoundingClientRect().top + view.clientHeight * 0.35;
  let best = 0, bd = 1e9;
  $$('.pg').forEach((el, i) => { const r = el.getBoundingClientRect(); const d = r.top <= mid && r.bottom >= mid ? 0 : Math.min(Math.abs(r.top - mid), Math.abs(r.bottom - mid)); if (d < bd) { bd = d; best = i; } });
  if (best !== S.cur) { S.cur = best; updPgInfo(); $$('#tlist .th').forEach((t, i) => t.classList.toggle('cur', i === best)); }
}, { passive: true });
function scrollToPage(i, instant) {
  const el = $$('.pg')[i]; if (!el) return;
  S.cur = i; updPgInfo();
  view.scrollTo({ top: el.offsetTop - 12, behavior: instant ? 'auto' : 'smooth' });
}
function setZoom(z) { S.fit = false; S.zoom = Math.max(0.25, Math.min(4, z)); const c = S.cur; renderAll(); scrollToPage(c, true); }
$('#zIn').onclick = () => setZoom(S.zoom * 1.2);
$('#zOut').onclick = () => setZoom(S.zoom / 1.2);
$('#zFit').onclick = () => { S.fit = true; const c = S.cur; renderAll(); scrollToPage(c, true); };
let _rz; const ro = new ResizeObserver(() => { clearTimeout(_rz); _rz = setTimeout(() => { if (S.fit && S.mode === 'edit' && S.pages.length) { const z = fitZoom(); if (Math.abs(z - S.zoom) > 0.02) { const c = S.cur; renderAll(); scrollToPage(c, true); } } }, 150); });
ro.observe(view);

/* ---------- overlay objects ---------- */
function ovHTML(p, i, o) {
  const H = p.h * S.zoom, W = p.w * S.zoom, sel = isSel(p, i) ? ' sel' : '';
  const hd = sel && o.t !== 'note' && !(S.msel && S.msel.size > 1) ? '<span class="hd"></span>' : '';
  const pos = `left:${o.x * 100}%;top:${o.y * 100}%;`;
  switch (o.t) {
    case 'text': return `<div class="o t${o.cw ? ' cv' : ''}${sel}" data-i="${i}" style="${pos}font-size:${o.fs * H}px;color:${esc(o.color)};font-weight:${o.b ? 700 : 400};${o.cw ? `min-width:${o.cw * 100}%;min-height:${o.ch * 100}%;` : ''}">${esc(o.text) || '&#8203;'}${hd}</div>`;
    case 'rect': return `<div class="o r${sel}" data-i="${i}" style="${pos}width:${o.w * 100}%;height:${o.h * 100}%;${o.stroke ? `border:${Math.max(1.5, 0.002 * H)}px solid ${esc(o.stroke)}` : `background:${esc(o.fill)};opacity:${o.op ?? 1}`};${o.fill === '#ffffff' ? 'mix-blend-mode:normal;' : o.op < 1 ? 'mix-blend-mode:multiply;' : ''}">${hd}</div>`;
    case 'img': return `<div class="o im${sel}" data-i="${i}" style="${pos}width:${o.w * 100}%;height:${o.h * 100}%"><img alt="" src="${S.imgs.get(o.id) || ''}">${hd}</div>`;
    case 'stamp': return `<div class="o st${sel}" data-i="${i}" style="${pos}width:${o.w * 100}%;height:${o.h * 100}%;color:${esc(o.color)};border-color:${esc(o.color)};font-size:${o.h * H * 0.5}px">${esc(o.label)}${hd}</div>`;
    case 'note': return `<div class="o nt${o.rv ? ' rv' : ''}${sel}" data-i="${i}" style="${pos}" title="${esc(o.text)}">${p.objs.slice(0, i).filter(x => x.t === 'note').length + 1}</div>`;
    case 'ink': {
      const d = o.pts.map((q, k) => (k ? 'L' : 'M') + (q[0] * W).toFixed(1) + ' ' + (q[1] * H).toFixed(1)).join('');
      return `<svg class="ink"><path class="${sel ? 'sel' : ''}" data-i="${i}" d="${d}" stroke="${esc(o.color)}" stroke-width="${o.lw * H}" stroke-opacity="${o.op ?? 1}"/></svg>`;
    }
  }
  return '';
}
function drawOv(p) {
  const el = elById(p.id); if (!el) return;
  const pi = S.pages.indexOf(p);
  const rv = S.review ? S.review.notes.filter(n => n.page === pi).map(n => `<div class="o nt rv" data-rv="${esc(n.id)}" style="left:${(+n.x || 0) * 100}%;top:${(+n.y || 0) * 100}%" title="${esc(n.author)}: ${esc(n.text)}">R</div>`).join('') : '';
  el.querySelector('.ov').innerHTML = p.objs.map((o, i) => ovHTML(p, i, o)).join('') + rv;
}
function changed(p) { drawOv(p); renderNotes(); refreshThumb(p); }

/* ---------- form widgets on page ---------- */
function drawForm(p) {
  const el = elById(p.id); if (!el || !p.fields.length) return;
  const H = p.h * S.zoom;
  const fm = el.querySelector('.fm');
  fm.innerHTML = p.fields.map((f, k) => {
    const st = `left:${f.x * 100}%;top:${f.y * 100}%;width:${f.w * 100}%;height:${f.h * 100}%;font-size:${Math.max(9, Math.min(f.h * H * 0.7, 16 * S.zoom))}px`;
    const key = esc(p.src + '|' + f.name), v = S.forms[p.src + '|' + f.name];
    const ro = f.ro ? ' disabled' : '';
    if (f.type === 'Btn' && f.cb) return `<input type="checkbox" data-k="${key}" data-f="${k}" style="${st}"${v ? ' checked' : ''}${ro} aria-label="${esc(f.name)}">`;
    if (f.type === 'Btn' && f.radio) return `<input type="radio" name="r_${key}" data-k="${key}" data-f="${k}" value="${esc(f.bv)}" style="${st}"${v === f.bv ? ' checked' : ''}${ro} aria-label="${esc(f.name)}">`;
    if (f.type === 'Ch') return `<select data-k="${key}" data-f="${k}" style="${st}"${ro} aria-label="${esc(f.name)}"><option value=""></option>${f.opts.map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    if (f.ml) return `<textarea data-k="${key}" data-f="${k}" style="${st}"${ro} aria-label="${esc(f.name)}">${esc(v)}</textarea>`;
    return `<input type="text" data-k="${key}" data-f="${k}" value="${esc(v)}" style="${st}"${ro} aria-label="${esc(f.name)}">`;
  }).join('');
}
pagesEl.addEventListener('change', e => { const k = e.target.dataset?.k; if (k != null) setField(k, e.target); });
pagesEl.addEventListener('input', e => { const k = e.target.dataset?.k; if (k != null && /text|textarea/.test(e.target.type)) setField(k, e.target, true); });
function setField(k, el, soft) {
  const v = el.type === 'checkbox' ? el.checked : el.type === 'radio' ? (el.checked ? el.value : S.forms[k]) : el.value;
  if (!soft) mark();
  S.forms[k] = v;
  $$(`[data-k="${CSS.escape(k)}"]`).forEach(o => { if (o === el) return; if (o.type === 'checkbox') o.checked = !!v; else if (o.type === 'radio') o.checked = o.value === v; else o.value = v; });
}

/* ---------- tools & pointer interaction ---------- */
function setTool(t) {
  if (t === 'image') { $('#fImg').click(); return; }
  S.tool = t;
  document.body.className = document.body.className.replace(/\bt-\S+/g, '').trim() + ' t-' + t;
  $$('#tools button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  $('#oHl').hidden = t !== 'highlight';
  $('#oErase').hidden = t !== 'eraser';
  $('#oPen').hidden = !['ink', 'text', 'box'].includes(t);
  $('#oWo').hidden = t !== 'whiteout';
  syncPenPal();
  $('#oColorL').hidden = t === 'highlight' || t === 'eraser' || t === 'whiteout';
  if (t !== 'eraser') $$('.ecur').forEach(c => c.remove());
  if (t !== 'select') selectObj(null);
  hideRangeBar();
}
$('#tools').onclick = e => { const b = e.target.closest('button'); if (b) setTool(b.dataset.t); };
/* highlight colour palette */
let hlColor = '#ffe600';
try { hlColor = localStorage.getItem('pdfk-hl') || hlColor; } catch (e) { }
const isHl = o => o && o.t === 'rect' && !o.stroke && o.fill !== '#ffffff' && (o.op ?? 1) < 1;
const isWo = o => !!o && o.t === 'rect' && !o.stroke && (o.op ?? 1) >= 1; // 白塗り (any opaque fill colour)
/* white-out colour palette */
let woColor = '#ffffff';
try { woColor = localStorage.getItem('pdfk-wo') || woColor; } catch (e) { }
function setWoColor(c) {
  woColor = c; try { localStorage.setItem('pdfk-wo', c); } catch (e) { }
  $$('#oWo button').forEach(b => b.classList.toggle('on', b.dataset.c === c));
}
setWoColor(woColor);
$('#oWo').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  setWoColor(b.dataset.c);
  const p = selPage(); const idx = selIdx().filter(i => isWo(p?.objs[i]));
  if (p && idx.length) { mark(); idx.forEach(i => p.objs[i].fill = woColor); changed(p); }
};
function setHlColor(c) {
  hlColor = c; try { localStorage.setItem('pdfk-hl', c); } catch (e) { }
  $$('#oHl button').forEach(b => b.classList.toggle('on', b.dataset.c === c));
}
setHlColor(hlColor);
$('#oHl').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  setHlColor(b.dataset.c);
  // recolour selected highlights, if any
  const p = selPage(); const idx = selIdx().filter(i => isHl(p?.objs[i]));
  if (p && idx.length) { mark(); idx.forEach(i => p.objs[i].fill = hlColor); changed(p); }
};
/* pen colour palette: sets the colour picker (and recolours a selected stroke) */
const syncPenPal = () => { const c = $('#oColor').value.toLowerCase(); $$('#oPen button').forEach(b => b.classList.toggle('on', b.dataset.c === c)); };
$('#oPen').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  $('#oColor').value = b.dataset.c; $('#oColor').dispatchEvent(new Event('input'));
};
$('#oColor').addEventListener('input', syncPenPal);
/* eraser: removes ink near the pointer (partially, or whole strokes) */
const eraseR = p => (+$('#oSize').value * 0.5) / p.h; // radius as a fraction of page height
function eraseAt(p, u, v) {
  const r = eraseR(p), rw = r * p.h / p.w; // radius in normalized x / y
  const near = q => ((q[0] - u) / rw) ** 2 + ((q[1] - v) / r) ** 2 <= 1;
  const whole = $('#oErase').value === 'stroke';
  let hit = false; const out = [];
  for (const o of p.objs) {
    if (o.t !== 'ink') { out.push(o); continue; }
    const b = objBox(p, o);
    if (u + rw < b.x || u - rw > b.x + b.w || v + r < b.y || v - r > b.y + b.h) { out.push(o); continue; }
    // densify so long straight segments can be cut too
    const pts = [];
    o.pts.forEach((q, k) => {
      if (k) { const a = o.pts[k - 1], n = Math.ceil(Math.hypot((q[0] - a[0]) / rw, (q[1] - a[1]) / r) * 3); for (let s = 1; s < n; s++) pts.push([a[0] + (q[0] - a[0]) * s / n, a[1] + (q[1] - a[1]) * s / n]); }
      pts.push(q);
    });
    if (!pts.some(near)) { out.push(o); continue; }
    hit = true; if (whole) continue;
    let seg = [];
    const flush = () => { if (seg.length > 1) out.push({ ...o, pts: simplify(seg) }); seg = []; };
    for (const q of pts) { if (near(q)) flush(); else seg.push(q); }
    flush();
  }
  if (hit) p.objs = out;
  return hit;
}
function eraserCursor(pgEl, p, e) {
  let c = pgEl.querySelector('.ecur');
  if (!c) { $$('.ecur').forEach(x => x.remove()); c = document.createElement('div'); c.className = 'ecur'; pgEl.appendChild(c); }
  const rc = pgEl.getBoundingClientRect(), d = eraseR(p) * p.h * S.zoom * 2;
  Object.assign(c.style, { left: e.clientX - rc.left + 'px', top: e.clientY - rc.top + 'px', width: d + 'px', height: d + 'px' });
}
pagesEl.addEventListener('pointermove', e => {
  if (S.tool !== 'eraser') return;
  const pgEl = e.target.closest('.pg'); if (!pgEl) { $$('.ecur').forEach(x => x.remove()); return; }
  eraserCursor(pgEl, pgById(pgEl.dataset.id), e);
});
pagesEl.addEventListener('pointerleave', () => $$('.ecur').forEach(x => x.remove()));
$('#oSize').oninput = () => { $('#oSizeV').textContent = $('#oSize').value; const o = selObj(); if (o) { if (o.t === 'text') { mark(); o.fs = +$('#oSize').value / selPage().h; changed(selPage()); } else if (o.t === 'ink') { mark(); o.lw = +$('#oSize').value / 6 / selPage().h; changed(selPage()); } } };
$('#oColor').oninput = () => { const o = selObj(); if (o && ['text', 'ink', 'stamp'].includes(o.t)) { mark(); o.color = $('#oColor').value; changed(selPage()); } else if (o && o.t === 'rect' && o.stroke) { mark(); o.stroke = $('#oColor').value; changed(selPage()); } };
$('#oDel').onclick = () => delSel();
const selPage = () => S.osel && pgById(S.osel.pid);
const selObj = () => { const p = selPage(); return p && p.objs[S.osel.i]; };
const isSel = (p, i) => !!S.osel && S.osel.pid === p.id && (S.msel ? S.msel.has(i) : S.osel.i === i);
const selIdx = () => !S.osel ? [] : S.msel ? [...S.msel] : [S.osel.i];
function selectMany(pid, arr) {
  if (arr.length <= 1) { selectObj(arr.length ? pid : null, arr[0]); return; }
  const prev = selPage(); S.osel = { pid, i: arr[0] }; S.msel = new Set(arr);
  if (prev && prev.id !== pid) drawOv(prev); drawOv(selPage());
}
function selectObj(pid, i) {
  const prev = selPage();
  S.osel = pid ? { pid, i } : null; S.msel = null;
  if (prev) drawOv(prev);
  const p = selPage(); if (p && p !== prev) drawOv(p); else if (p) drawOv(p);
  const o = selObj();
  if (isHl(o)) setHlColor(o.fill);
  const coloured = o && (o.t === 'ink' || o.t === 'text' || (o.t === 'rect' && o.stroke));
  if (isWo(o)) setWoColor(o.fill);
  if (S.tool === 'select') { $('#oHl').hidden = !isHl(o); $('#oPen').hidden = !coloured; $('#oWo').hidden = !isWo(o); }
  if (coloured) { $('#oColor').value = o.t === 'rect' ? o.stroke : o.color; syncPenPal(); }
  if (o && o.t === 'text') { $('#oSize').value = Math.round(o.fs * p.h); $('#oSizeV').textContent = $('#oSize').value; $('#oColor').value = o.color; }
}
function delSel() {
  const p = selPage(); if (!p) return; mark();
  selIdx().sort((a, b) => b - a).forEach(i => p.objs.splice(i, 1));
  S.osel = null; S.msel = null; hideRangeBar(); changed(p);
}
// Normalized bounding box of an overlay object (base orientation)
const _mc = document.createElement('canvas').getContext('2d');
function objBox(p, o) {
  if (o.t === 'ink') { const xs = o.pts.map(q => q[0]), ys = o.pts.map(q => q[1]); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }
  if (o.t === 'note') return { x: o.x, y: o.y, w: 0.02, h: 0.02 * p.w / p.h };
  if (o.t === 'text') {
    const lines = (o.text || ' ').split('\n'); _mc.font = `${o.b ? 700 : 400} 100px "Noto Sans JP",sans-serif`;
    const tw = Math.max(...lines.map(l => _mc.measureText(l).width)) / 100 * o.fs * p.h / p.w;
    return { x: o.x, y: o.y, w: Math.max(tw, o.cw || 0), h: Math.max(lines.length * o.fs * 1.25, o.ch || 0) };
  }
  return { x: o.x, y: o.y, w: o.w, h: o.h };
}
const hits = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
async function textInRect(p, r) {
  const inR = t => { const cx = t.x + t.w / 2, cy = t.y + t.h / 2; return cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h; };
  return (await pageLines(p)).map(L => ({ ...L, items: L.items.filter(inR) })).filter(L => L.items.length)
    .map(L => groupLines(L.items)[0]?.text || '').filter(Boolean).join('\n');
}
// Floating bar for a range selection (kept outside the rotated page so it stays upright)
function hideRangeBar() { $$('.rbar').forEach(b => b.remove()); }
function showRangeBar(p, pgEl, r, text, idxs) {
  hideRangeBar();
  const cs = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].map(([u, v]) => { switch (p.rot) { case 90: return [1 - v, u]; case 180: return [1 - u, 1 - v]; case 270: return [v, 1 - u]; default: return [u, v]; } });
  const left = Math.min(...cs.map(c => c[0])), bottom = Math.max(...cs.map(c => c[1]));
  const bar = document.createElement('div'); bar.className = 'rbar';
  bar.style.left = Math.min(left * 100, 70) + '%'; bar.style.top = `calc(${bottom * 100}% + 6px)`;
  const n = [...text].length;
  bar.innerHTML = `${n ? `<button data-a="copy">文字をコピー（${n}字）</button>` : ''}<button data-a="hl">ハイライト</button><button data-a="wo">白塗り</button>${idxs.length ? `<button data-a="del">選択した注釈を削除（${idxs.length}）</button>` : ''}<button data-a="x" title="閉じる">✕</button>`;
  bar.addEventListener('pointerdown', e => e.stopPropagation());
  bar.onclick = async e => {
    const a = e.target.closest('button')?.dataset.a; if (!a) return;
    if (a === 'copy') { try { await navigator.clipboard.writeText(text); toast('コピーしました'); } catch (er) { toast('コピーできませんでした'); } return; }
    if (a === 'hl' || a === 'wo') { mark(); p.objs.push(a === 'hl' ? { t: 'rect', ...r, fill: hlColor, op: 0.4 } : { t: 'rect', ...r, fill: woColor, op: 1 }); S.osel = null; S.msel = null; changed(p); }
    if (a === 'del') { delSel(); }
    hideRangeBar();
  };
  pgEl.appendChild(bar);
}

function pointerBase(e, p, el) {
  const r = el.getBoundingClientRect();
  let x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  switch (p.rot) { case 90: return [y, 1 - x]; case 180: return [1 - x, 1 - y]; case 270: return [1 - y, x]; default: return [x, y]; }
}
let drag = null;
pagesEl.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  if (e.target.closest('.fm input,.fm select,.fm textarea,.edit-ta')) return;
  const pgEl = e.target.closest('.pg'); if (!pgEl) return;
  const p = pgById(pgEl.dataset.id); const [u, v] = pointerBase(e, p, pgEl);
  const t = S.tool;
  const rvEl = e.target.closest('[data-rv]');
  if (rvEl) { showPanel('notes'); setTimeout(() => $(`#noteList li[data-rv="${CSS.escape(rvEl.dataset.rv)}"]`)?.scrollIntoView({ block: 'nearest' }), 30); return; }
  if (t === 'note' && S.review) { addReviewNote(S.pages.indexOf(p), u, v); return; }
  const oEl = e.target.closest('[data-i]');
  hideRangeBar();
  if (t === 'select' || (t === 'note' && oEl && oEl.classList.contains('nt'))) {
    if (oEl && oEl.closest('.ov')) {
      const i = +oEl.dataset.i; const o = p.objs[i];
      if (e.shiftKey && t === 'select') { // add to / remove from the selection
        const cur = S.osel && S.osel.pid === p.id ? selIdx() : [];
        selectMany(p.id, cur.includes(i) ? cur.filter(x => x !== i) : [...cur, i]); return;
      }
      const group = isSel(p, i) && S.msel && S.msel.size > 1;
      if (!group) selectObj(p.id, i);
      if (o.t === 'note' && !group) { openNote(p.id, i); return; }
      const resize = !group && e.target.classList.contains('hd');
      const items = (group ? selIdx() : [i]).map(k => ({ o: p.objs[k], orig: JSON.parse(JSON.stringify(p.objs[k])) }));
      drag = { kind: resize ? 'resize' : 'move', p, pgEl, o, items, u0: u, v0: v, orig: items[0].orig, moved: false, before: snap() };
      pgEl.setPointerCapture(e.pointerId); e.preventDefault();
    } else if (t === 'select') { // empty spot: drag a range
      if (!e.shiftKey) selectObj(null);
      const d = document.createElement('div'); d.className = 'draft marq'; pgEl.querySelector('.pi').appendChild(d);
      drag = { kind: 'marquee', p, pgEl, u0: u, v0: v, d, add: e.shiftKey }; pgEl.setPointerCapture(e.pointerId); e.preventDefault();
    } else selectObj(null);
    return;
  }
  if (t === 'edittext') {
    const sp = e.target.closest('.tl span'); if (!sp) return;
    const it = S.srcs[p.src].txt[p.idx][+sp.dataset.i];
    mark();
    const o = { t: 'text', x: it.x - 0.002, y: it.y - it.h * 0.08, fs: it.h * 0.86, color: '#111111', text: it.s, cw: it.w + 0.004, ch: it.h * 1.2 };
    p.objs.push(o); changed(p); editText(p, p.objs.length - 1);
    return;
  }
  if (t === 'text') {
    mark();
    const o = { t: 'text', x: u, y: v - (+$('#oSize').value / p.h) * 0.6, fs: +$('#oSize').value / p.h, color: $('#oColor').value, text: '' };
    p.objs.push(o); changed(p); editText(p, p.objs.length - 1, true); e.preventDefault();
    return;
  }
  if (t === 'note') {
    mark(); p.objs.push({ t: 'note', x: u, y: v, text: '', author: reviewerName(), time: Date.now() }); changed(p);
    openNote(p.id, p.objs.length - 1, true); return;
  }
  if (['highlight', 'whiteout', 'box'].includes(t)) {
    const d = document.createElement('div'); d.className = 'draft'; pgEl.querySelector('.pi').appendChild(d);
    drag = { kind: 'rect', p, pgEl, u0: u, v0: v, d }; pgEl.setPointerCapture(e.pointerId); e.preventDefault(); return;
  }
  if (t === 'eraser') {
    drag = { kind: 'erase', p, pgEl, before: snap(), hit: false };
    if (eraseAt(p, u, v)) { drag.hit = true; drawOv(p); }
    pgEl.setPointerCapture(e.pointerId); e.preventDefault(); return;
  }
  if (t === 'ink') {
    drag = { kind: 'ink', p, pgEl, pts: [[u, v]] };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'ink');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('stroke', $('#oColor').value); path.setAttribute('stroke-width', (+$('#oSize').value / 6) * S.zoom);
    path.setAttribute('fill', 'none'); svg.appendChild(path); pgEl.querySelector('.ov').appendChild(svg); drag.path = path;
    pgEl.setPointerCapture(e.pointerId); e.preventDefault();
  }
});
pagesEl.addEventListener('pointermove', e => {
  if (!drag) return;
  const { p, pgEl } = drag; const [u, v] = pointerBase(e, p, pgEl);
  const W = p.w * S.zoom, H = p.h * S.zoom;
  if (drag.kind === 'move') {
    const du = u - drag.u0, dv = v - drag.v0; if (!drag.moved && Math.abs(du) + Math.abs(dv) < 0.002) return;
    if (!drag.moved) { hist.u.push(drag.before); hist.r.length = 0; updUndo(); drag.moved = true; }
    for (const { o, orig } of drag.items) {
      if (o.t === 'ink') o.pts = orig.pts.map(q => [q[0] + du, q[1] + dv]);
      else { o.x = orig.x + du; o.y = orig.y + dv; }
    }
    drawOv(p);
  } else if (drag.kind === 'resize') {
    const o = drag.o, du = u - drag.u0, dv = v - drag.v0;
    if (!drag.moved) { hist.u.push(drag.before); hist.r.length = 0; updUndo(); drag.moved = true; }
    if (o.t === 'text') { o.fs = Math.max(0.004, drag.orig.fs * (1 + dv / Math.max(0.01, drag.orig.fs * 1.25 * Math.max(1, o.text.split('\n').length)))); }
    else if (o.t === 'img' || o.t === 'stamp') { const k = Math.max(0.1, (drag.orig.w + du) / drag.orig.w); o.w = drag.orig.w * k; o.h = drag.orig.h * k; }
    else { o.w = Math.max(0.005, drag.orig.w + du); o.h = Math.max(0.005, drag.orig.h + dv); }
    drawOv(p);
  } else if (drag.kind === 'rect' || drag.kind === 'marquee') {
    const x = Math.min(u, drag.u0), y = Math.min(v, drag.v0), w = Math.abs(u - drag.u0), h = Math.abs(v - drag.v0);
    Object.assign(drag.d.style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' });
    drag.r = { x, y, w, h };
  } else if (drag.kind === 'erase') {
    if (eraseAt(p, u, v)) { drag.hit = true; drawOv(p); }
  } else if (drag.kind === 'ink') {
    drag.pts.push([u, v]);
    drag.path.setAttribute('d', drag.pts.map((q, k) => (k ? 'L' : 'M') + (q[0] * W).toFixed(1) + ' ' + (q[1] * H).toFixed(1)).join(''));
  }
});
pagesEl.addEventListener('pointerup', e => {
  if (!drag) return;
  const d = drag; drag = null; const p = d.p;
  if (d.kind === 'marquee') {
    d.d.remove(); const r = d.r; if (!r || r.w < 0.006 || r.h < 0.004) return;
    const prev = d.add && S.osel && S.osel.pid === p.id ? selIdx() : [];
    const idxs = [...new Set([...prev, ...p.objs.map((o, i) => hits(objBox(p, o), r) ? i : -1).filter(i => i >= 0)])];
    selectMany(p.id, idxs);
    textInRect(p, r).then(text => showRangeBar(p, d.pgEl, r, text, idxs));
    return;
  }
  if (d.kind === 'erase') {
    if (d.hit) { hist.u.push(d.before); if (hist.u.length > 60) hist.u.shift(); hist.r.length = 0; updUndo(); changed(p); }
    return;
  }
  if (d.kind === 'rect') {
    d.d.remove(); const r = d.r; if (!r || r.w < 0.004 || r.h < 0.003) return;
    mark();
    const o = S.tool === 'highlight' ? { t: 'rect', ...r, fill: hlColor, op: 0.4 } : S.tool === 'whiteout' ? { t: 'rect', ...r, fill: woColor, op: 1 } : { t: 'rect', ...r, stroke: $('#oColor').value, fill: 'none' };
    p.objs.push(o); changed(p);
  } else if (d.kind === 'ink') {
    if (d.pts.length < 2) { drawOv(p); return; }
    mark(); p.objs.push({ t: 'ink', pts: simplify(d.pts), color: $('#oColor').value, lw: (+$('#oSize').value / 6) / p.h }); changed(p);
  } else if (d.moved) { refreshThumb(p); renderNotes(); }
});
pagesEl.addEventListener('dblclick', e => {
  const oEl = e.target.closest('.ov .o.t'); if (!oEl) return;
  const p = pgById(oEl.closest('.pg').dataset.id); editText(p, +oEl.dataset.i);
});
function simplify(pts) { const out = [pts[0]]; for (const q of pts) { const l = out[out.length - 1]; if (Math.hypot(q[0] - l[0], q[1] - l[1]) > 0.0015) out.push(q); } out.push(pts[pts.length - 1]); return out; }

function editText(p, i, isNew) {
  const o = p.objs[i]; const el = elById(p.id); if (!el) return;
  const pi = el.querySelector('.pi'); const H = p.h * S.zoom, W = p.w * S.zoom;
  const ta = document.createElement('textarea'); ta.className = 'edit-ta'; ta.value = o.text;
  Object.assign(ta.style, { left: o.x * 100 + '%', top: o.y * 100 + '%', fontSize: o.fs * H + 'px', color: o.color, fontWeight: o.b ? 700 : 400, width: Math.max(o.cw ? o.cw * W + 20 : 0, 180) + 'px', height: Math.max(o.ch ? o.ch * H : 0, o.fs * H * 1.35 * Math.max(1, o.text.split('\n').length)) + 6 + 'px' });
  pi.appendChild(ta);
  const node = el.querySelector(`.ov [data-i="${i}"]`); if (node) node.style.visibility = 'hidden';
  setTimeout(() => { ta.focus(); ta.select(); }, 0);
  let fin = false;
  const commit = keep => {
    if (fin) return; fin = true;
    if (keep) o.text = ta.value.replace(/\s+$/, '');
    ta.remove();
    if (!o.text && !o.cw) { p.objs.splice(i, 1); if (isNew) hist.u.pop(), updUndo(); }
    changed(p);
  };
  ta.addEventListener('blur', () => commit(true));
  ta.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.preventDefault(); commit(!isNew); } if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); ta.blur(); } ev.stopPropagation(); });
}

// Image tool
$('#fImg').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let url = await readFile(f, 'url');
  if (!/^data:image\/(png|jpe?g)/.test(url)) { const im = await loadImg(url); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; c.getContext('2d').drawImage(im, 0, 0); url = c.toDataURL('image/png'); }
  placeImage(url);
};
async function placeImage(url, widthFrac = 0.4) {
  const p = S.pages[S.cur]; if (!p) return;
  const im = await loadImg(url); const id = uid(); S.imgs.set(id, url);
  const w = widthFrac, h = w * (im.height / im.width) * (p.w / p.h);
  mark(); p.objs.push({ t: 'img', id, x: 0.5 - w / 2, y: Math.max(0.05, 0.4 - h / 2), w, h }); changed(p);
  setTool('select'); selectObj(p.id, p.objs.length - 1); toast('画像を配置しました。ドラッグで移動、右下の点で拡大縮小できます。');
}

/* ---------- notes (comments) ---------- */
function reviewerName() { try { return localStorage.getItem('pdfk-name') || ''; } catch (e) { return ''; } }
function allNotes() { const out = []; S.pages.forEach((p, pi) => p.objs.forEach((o, i) => { if (o.t === 'note') out.push({ p, pi, o, i }); })); return out; }
function renderNotes() {
  const list = allNotes();
  const rv = S.review ? S.review.notes : [];
  $('#noteList').innerHTML = list.map(({ p, pi, o, i }) => `<li data-pid="${p.id}" data-i="${i}" class="${o.done ? 'res' : ''}"><div class="meta"><span class="pn">p.${pi + 1}</span>${esc(o.author || 'あなた')}<span>${new Date(o.time).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></div><textarea aria-label="コメント本文" placeholder="コメントを入力">${esc(o.text)}</textarea><div class="acts"><button data-a="go">表示</button><button data-a="done">${o.done ? '未解決に戻す' : '解決'}</button><button data-a="del">削除</button></div></li>`).join('')
    + rv.map(n => `<li class="${n.done ? 'res' : ''}" data-rv="${esc(n.id)}"><div class="meta"><span class="pn">p.${n.page + 1}</span>${esc(n.author || '匿名')}<span>${new Date(n.time).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span><span>共有レビュー</span></div><p style="margin:6px 0;white-space:pre-wrap">${esc(n.text)}</p><div class="acts"><button data-a="rgo">表示</button><button data-a="rdone">${n.done ? '未解決に戻す' : '解決'}</button><button data-a="rdel">削除</button></div></li>`).join('')
    || '<li class="hint" style="border:0">まだコメントはありません。</li>';
}
$('#noteList').addEventListener('input', e => {
  const li = e.target.closest('li'); if (!li || e.target.tagName !== 'TEXTAREA') return;
  const p = pgById(li.dataset.pid); const o = p.objs[+li.dataset.i]; o.text = e.target.value;
  const n = elById(p.id)?.querySelector(`.ov [data-i="${li.dataset.i}"]`); if (n) n.title = o.text;
});
$('#noteList').addEventListener('focusin', e => { if (e.target.tagName === 'TEXTAREA') mark(); });
$('#noteList').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return; const li = b.closest('li'); const a = b.dataset.a;
  if (a.startsWith('r')) { reviewAction(a, li.dataset.rv); return; }
  const p = pgById(li.dataset.pid), i = +li.dataset.i;
  if (a === 'go') { scrollToPage(S.pages.indexOf(p)); selectObj(p.id, i); }
  if (a === 'done') { mark(); p.objs[i].done = !p.objs[i].done; changed(p); }
  if (a === 'del') { mark(); p.objs.splice(i, 1); S.osel = null; changed(p); }
});
function openNote(pid, i, focus) {
  showPanel('notes');
  setTimeout(() => { const li = $(`#noteList li[data-pid="${pid}"][data-i="${i}"]`); if (li) { li.scrollIntoView({ block: 'nearest' }); if (focus) li.querySelector('textarea').focus(); } }, 30);
}

/* ---------- thumbnails & organizing ---------- */
const thumbCache = new Map();
function thumbHTML(p, i) {
  return `<div class="th${S.sel.has(p.id) ? ' sel' : ''}${i === S.cur ? ' cur' : ''}" draggable="true" data-id="${p.id}" tabindex="0"><div class="tw"><canvas style="transform:rotate(${p.rot}deg);aspect-ratio:${p.w}/${p.h};width:${Math.min(100, p.w / p.h * 110)}%"></canvas></div><div class="tn">${i + 1}${S.srcs.length > 1 ? ' · ' + esc(baseName(S.srcs[p.src].name)).slice(0, 14) : ''}</div><div class="tb"><button data-a="l" title="左に回転">⟲</button><button data-a="r" title="右に回転">⟳</button><button data-a="x" title="削除">✕</button></div></div>`;
}
// Thumbnails are drawn only when they scroll near view (opening a long PDF no longer renders every page up front)
const thumbIO = new IntersectionObserver(es => { es.forEach(e => { if (e.isIntersecting) { thumbIO.unobserve(e.target); thumbQ.push(e.target); } }); pumpRender(); }, { root: $('#tlist'), rootMargin: '400px 0px' });
function renderThumbs() {
  thumbIO.disconnect(); thumbQ.length = 0;
  $('#tlist').innerHTML = S.pages.map(thumbHTML).join('');
  $$('#tlist .th').forEach(el => thumbIO.observe(el));
}
function renderGrid() {
  const g = $('#grid'); g.innerHTML = S.pages.map(thumbHTML).join('');
  $$('#grid .th').forEach(el => drawThumb(el, 2));
}
async function drawThumb(el, k = 1) {
  const p = pgById(el.dataset.id); if (!p) return;
  const cv = el.querySelector('canvas');
  const side = !!el.closest('#tlist'); // sidebar thumbnails follow the sidebar width
  if (side) k = Math.max(1, Math.round(($('#tlist').clientWidth - 40) / 140 * 4) / 4);
  const s = (k * 140) / Math.max(p.w, p.h);
  const key = p.id + ':' + k + ':' + p.objs.length + ':' + JSON.stringify(p.objs).length;
  let c = thumbCache.get(key);
  if (!c) { c = await renderPageImage(p, s * Math.max(2, Math.min(3, window.devicePixelRatio || 1) * 1.5), { noRot: true }); thumbCache.set(key, c); }
  cv.width = c.width; cv.height = c.height; cv.style.width = side ? Math.min(100, p.w / p.h * 110) + '%' : p.w * s + 'px'; cv.getContext('2d').drawImage(c, 0, 0);
}
/* sidebar widths: drag the edges, double-click to reset; remembered in this browser */
(() => {
  const main = $('#main'), DEF = { L: 184, R: 300 }, LIM = { L: [120, 480], R: [220, 640] };
  const keyOf = s => 'pdfk-w' + s;
  const apply = (s, w) => {
    const other = s === 'L' ? (parseFloat(main.style.getPropertyValue('--rw')) || DEF.R) : (parseFloat(main.style.getPropertyValue('--lw')) || DEF.L);
    const maxByView = main.clientWidth - other - 320; // keep room for the page view
    w = Math.round(Math.max(LIM[s][0], Math.min(LIM[s][1], maxByView, w)));
    main.style.setProperty(s === 'L' ? '--lw' : '--rw', w + 'px'); return w;
  };
  for (const s of ['L', 'R']) { try { const v = +localStorage.getItem(keyOf(s)); if (v) main.style.setProperty(s === 'L' ? '--lw' : '--rw', v + 'px'); } catch (e) { } }
  let _th;
  const after = s => { if (s === 'L') { clearTimeout(_th); _th = setTimeout(renderThumbs, 120); } };
  const save = (s, w) => { try { localStorage.setItem(keyOf(s), w); } catch (e) { } };
  for (const s of ['L', 'R']) {
    const h = $('#rsz' + s);
    h.addEventListener('pointerdown', e => {
      if (e.button !== 0) return; e.preventDefault(); h.setPointerCapture(e.pointerId);
      h.classList.add('on'); document.body.classList.add('resizing');
      const r = main.getBoundingClientRect(); let w = 0;
      const move = ev => { w = apply(s, s === 'L' ? ev.clientX - r.left : r.right - ev.clientX); };
      const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); h.classList.remove('on'); document.body.classList.remove('resizing'); if (w) { save(s, w); after(s); } };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
    });
    h.addEventListener('dblclick', () => { main.style.removeProperty(s === 'L' ? '--lw' : '--rw'); try { localStorage.removeItem(keyOf(s)); } catch (e) { } after(s); });
    h.addEventListener('keydown', e => { // keyboard: arrow keys move the edge
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); e.stopPropagation();
      const cur = parseFloat(getComputedStyle(main).getPropertyValue(s === 'L' ? '--lw' : '--rw')) || DEF[s];
      const d = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 40 : 10) * (s === 'L' ? 1 : -1);
      save(s, apply(s, cur + d)); after(s);
    });
  }
})();
function refreshThumb(p) { $$(`.th[data-id="${p.id}"]`).forEach(el => drawThumb(el, el.closest('#grid') ? 2 : 1)); }
function thumbsClick(e) {
  const th = e.target.closest('.th'); if (!th) return; const id = th.dataset.id; const i = S.pages.findIndex(p => p.id === id);
  const b = e.target.closest('button');
  if (b) { const a = b.dataset.a; if (a === 'x') delPages([id]); else rotPages([id], a === 'l' ? -90 : 90); return; }
  if (e.shiftKey && S.sel.size) { const last = S.pages.findIndex(p => S.sel.has(p.id)); const [a, z] = [Math.min(last, i), Math.max(last, i)]; S.pages.slice(a, z + 1).forEach(p => S.sel.add(p.id)); }
  else if (e.ctrlKey || e.metaKey || S.mode === 'org') S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id);
  else { S.sel.clear(); S.sel.add(id); }
  $$('.th').forEach(t => t.classList.toggle('sel', S.sel.has(t.dataset.id)));
  if (S.mode === 'edit') scrollToPage(i);
}
let dragId = null;
const hasFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
// where a dropped file goes: before/after the thumbnail under the pointer, or at the end when dropped on empty space
function fileDropTarget(root, e) {
  const th = e.target.closest('.th');
  if (th) { const r = th.getBoundingClientRect(); const after = root.id === 'grid' ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2; const i = S.pages.findIndex(p => p.id === th.dataset.id); return { th, after, at: i + (after ? 1 : 0) }; }
  const last = [...root.querySelectorAll('.th')].pop();
  return { th: last, after: true, at: S.pages.length };
}
function thumbsDrag(root) {
  root.addEventListener('click', thumbsClick);
  root.addEventListener('dragstart', e => { const th = e.target.closest('.th'); if (!th) return; dragId = th.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); });
  root.addEventListener('dragover', e => {
    if (hasFiles(e)) { // a file dragged in from outside: show where it will be inserted
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; $$('.th').forEach(t => t.classList.remove('drop-before', 'drop-after'));
      const t = fileDropTarget(root, e); if (t.th) t.th.classList.add(t.after ? 'drop-after' : 'drop-before'); return;
    }
    if (!dragId) return; const th = e.target.closest('.th'); e.preventDefault(); $$('.th').forEach(t => t.classList.remove('drop-before', 'drop-after'));
    if (th && th.dataset.id !== dragId) { const r = th.getBoundingClientRect(); const after = root.id === 'grid' ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2; th.classList.add(after ? 'drop-after' : 'drop-before'); }
  });
  root.addEventListener('drop', e => {
    if (hasFiles(e)) {
      e.preventDefault(); e.stopPropagation(); $$('.th').forEach(t => t.classList.remove('drop-before', 'drop-after'));
      const t = fileDropTarget(root, e), files = [...e.dataTransfer.files];
      if (S.pages.length) openFiles(files, true, t.at); else openFiles(files, false);
      return;
    }
    if (!dragId) return; e.preventDefault(); const th = e.target.closest('.th'); $$('.th').forEach(t => t.classList.remove('drop-before', 'drop-after'));
    if (!th || th.dataset.id === dragId) { dragId = null; return; }
    const r = th.getBoundingClientRect(); const after = root.id === 'grid' ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
    const moving = S.sel.has(dragId) ? S.pages.filter(p => S.sel.has(p.id)) : [pgById(dragId)];
    if (moving.some(p => p.id === th.dataset.id)) { dragId = null; return; }
    mark(); S.pages = S.pages.filter(p => !moving.includes(p));
    let at = S.pages.findIndex(p => p.id === th.dataset.id) + (after ? 1 : 0);
    S.pages.splice(at, 0, ...moving); dragId = null; renderAll(); toast('ページを並べ替えました');
  });
  root.addEventListener('dragleave', e => { if (!root.contains(e.relatedTarget)) $$('.th').forEach(t => t.classList.remove('drop-before', 'drop-after')); });
  root.addEventListener('dragend', () => { dragId = null; $$('.th').forEach(t => t.classList.remove('drop-before', 'drop-after')); });
}
thumbsDrag($('#tlist')); thumbsDrag($('#grid'));
const targetIds = () => S.sel.size ? [...S.sel] : S.pages[S.cur] ? [S.pages[S.cur].id] : [];
function rotPages(ids, d) { if (!ids.length) return; mark(); ids.forEach(id => { const p = pgById(id); p.rot = ((p.rot + d) % 360 + 360) % 360; }); const c = S.cur; renderAll(); if (S.mode === 'edit') scrollToPage(c, true); }
function delPages(ids) {
  if (!ids.length) return; if (ids.length >= S.pages.length) { toast('すべてのページは削除できません'); return; }
  mark(); S.pages = S.pages.filter(p => !ids.includes(p.id)); ids.forEach(i => S.sel.delete(i)); renderAll(); toast(`${ids.length}ページを削除しました`);
}
$('#aRotL').onclick = () => rotPages(targetIds(), -90);
$('#aRotR').onclick = () => rotPages(targetIds(), 90);
$('#aDel').onclick = () => delPages(targetIds());
$('#aBlank').onclick = async () => {
  const ref = S.pages[S.cur]; const d = await PDFLib.PDFDocument.create(); d.addPage(ref ? [ref.view[2] - ref.view[0], ref.view[3] - ref.view[1]] : [595.28, 841.89]);
  const at = S.pages.indexOf(pgById(targetIds().slice(-1)[0])) + 1; await appendBytes(await d.save(), '白紙', at || S.pages.length); toast('白紙ページを挿入しました');
};
$('#aExt').onclick = async () => {
  const ids = targetIds(); const pages = S.pages.filter(p => ids.includes(p.id)); if (!pages.length) return;
  busy('抽出中…'); try { const b = await buildPdf(pages); await saveFile(new Blob([b], { type: 'application/pdf' }), `${baseName(S.name)}_抽出.pdf`); } catch (e) { toast('失敗: ' + e.message); } done();
};
$('#aSplit').onclick = async () => {
  const n = S.pages.length;
  const b = await dialog('PDFを分割', `<label><input type="radio" name="sm" value="range" checked> 範囲で分割（カンマ区切りで1ファイルずつ）<input type="text" id="sRange" value="1-${Math.ceil(n / 2)}, ${Math.ceil(n / 2) + 1}-${n}"></label><label><input type="radio" name="sm" value="every"> 一定ページごと <input type="number" id="sEvery" min="1" max="${n}" value="1" style="width:6em"> ページずつ</label><p class="hint">全${n}ページ。複数ファイルはZIPにまとめて保存します。</p>`, { ok: '分割して保存' });
  if (!b) return;
  const mode = b.querySelector('input[name=sm]:checked').value; let groups = [];
  if (mode === 'every') { const k = Math.max(1, +b.querySelector('#sEvery').value || 1); for (let i = 0; i < n; i += k) groups.push(S.pages.slice(i, i + k)); }
  else groups = parseRanges(b.querySelector('#sRange').value, n).map(r => r.map(i => S.pages[i]));
  groups = groups.filter(g => g.length); if (!groups.length) { toast('範囲が正しくありません'); return; }
  try {
    const zip = new JSZip();
    for (let i = 0; i < groups.length; i++) { busy(`分割中 ${i + 1}/${groups.length}`, i / groups.length); zip.file(`${baseName(S.name)}_${String(i + 1).padStart(2, '0')}.pdf`, await buildPdf(groups[i])); }
    busy('ZIPを作成中…', 1);
    if (groups.length === 1) await saveFile(new Blob([await zip.file(/\.pdf$/)[0].async('uint8array')], { type: 'application/pdf' }), `${baseName(S.name)}_01.pdf`);
    else await saveFile(await zip.generateAsync({ type: 'blob' }), `${baseName(S.name)}_分割.zip`);
  } catch (e) { console.error(e); toast('失敗: ' + e.message); }
  done();
};
function parseRanges(s, n) {
  return s.split(/[,、，]/).map(t => t.trim()).filter(Boolean).map(t => {
    const m = t.match(/^(\d+)\s*[-~〜ー]\s*(\d+)?$/); let a, z;
    if (m) { a = +m[1]; z = m[2] ? +m[2] : n; } else if (/^\d+$/.test(t)) a = z = +t; else return [];
    a = Math.max(1, a); z = Math.min(n, z); const r = []; for (let i = a; i <= z; i++) r.push(i - 1); return r;
  });
}

/* ---------- drawing objects on canvas (for export & thumbnails) ---------- */
async function drawObjs(ctx, p, W, H, { skipText = false } = {}) {
  for (const o of p.objs) {
    ctx.save();
    switch (o.t) {
      case 'rect':
        if (o.stroke) { ctx.strokeStyle = o.stroke; ctx.lineWidth = Math.max(1.5, H * 0.002); ctx.strokeRect(o.x * W, o.y * H, o.w * W, o.h * H); }
        else { ctx.globalAlpha = o.op ?? 1; if (o.op < 1) ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = o.fill; ctx.fillRect(o.x * W, o.y * H, o.w * W, o.h * H); }
        break;
      case 'text': {
        if (o.cw) { ctx.fillStyle = '#fff'; ctx.fillRect(o.x * W, o.y * H, o.cw * W, o.ch * H); }
        if (skipText) break;
        const fs = o.fs * H; ctx.font = `${o.b ? 700 : 400} ${fs}px "Noto Sans JP","Hanken Grotesk",sans-serif`; ctx.fillStyle = o.color;
        o.text.split('\n').forEach((l, k) => ctx.fillText(l, o.x * W + (o.cw ? 2 * W / 1000 : 0), o.y * H + k * fs * 1.25 + fs * 0.98));
        break;
      }
      case 'ink':
        ctx.strokeStyle = o.color; ctx.lineWidth = o.lw * H; ctx.lineCap = ctx.lineJoin = 'round'; ctx.globalAlpha = o.op ?? 1;
        ctx.beginPath(); o.pts.forEach((q, k) => k ? ctx.lineTo(q[0] * W, q[1] * H) : ctx.moveTo(q[0] * W, q[1] * H)); ctx.stroke(); break;
      case 'img': try { const im = await loadImg(S.imgs.get(o.id)); ctx.drawImage(im, o.x * W, o.y * H, o.w * W, o.h * H); } catch (e) { } break;
      case 'stamp': {
        const x = o.x * W, y = o.y * H, w = o.w * W, h = o.h * H, r = h * 0.18;
        ctx.fillStyle = '#ffffffaa'; ctx.strokeStyle = o.color; ctx.lineWidth = Math.max(2, h * 0.07);
        ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); ctx.fill(); ctx.stroke();
        ctx.fillStyle = o.color; ctx.font = `700 ${h * 0.5}px "Noto Sans JP",sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(o.label, x + w / 2, y + h / 2 + h * 0.02, w * 0.9); break;
      }
      case 'note': if (!skipText) { ctx.fillStyle = '#ffe600'; ctx.strokeStyle = '#111'; const s = Math.max(8, H * 0.022); ctx.fillRect(o.x * W, o.y * H, s, s); ctx.strokeRect(o.x * W, o.y * H, s, s); } break;
    }
    ctx.restore();
  }
}
// Page + overlay composited (rotation applied unless noRot)
async function renderPageImage(p, scale, { noRot = false, objs = true, notes = true } = {}) {
  const pg = await S.srcs[p.src].pdf.getPage(p.idx + 1);
  const vp = pg.getViewport({ scale });
  const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  await pg.render({ canvasContext: x, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
  if (objs) await drawObjs(x, notes ? p : { ...p, objs: p.objs.filter(o => o.t !== 'note') }, c.width, c.height);
  if (noRot || !p.rot) return c;
  const r = document.createElement('canvas'); const odd = p.rot % 180 !== 0; r.width = odd ? c.height : c.width; r.height = odd ? c.width : c.height;
  const y = r.getContext('2d'); y.translate(r.width / 2, r.height / 2); y.rotate(p.rot * Math.PI / 180); y.drawImage(c, -c.width / 2, -c.height / 2);
  return r;
}

/* ---------- font for Japanese text in saved PDFs ---------- */
// BIZ UDPGothic (SIL OFL, see fonts/OFL.txt), bundled in fonts/. Embedded whole: fontkit's subsetting drops CJK glyphs.
const FONT_LOCAL = 'fonts/BIZUDPGothic-Regular.ttf';
const FONT_URL = 'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/bizudpgothic/BIZUDPGothic-Regular.ttf';
let fontBytes = null, fontTried = false, fontSrc = '';
function idb(mode, fn) {
  return new Promise(res => {
    try {
      const rq = indexedDB.open('pdfk', 1); rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
      rq.onsuccess = () => { try { const tx = rq.result.transaction('kv', mode); const st = tx.objectStore('kv'); const r = fn(st); tx.oncomplete = () => res(r && r.result); tx.onerror = () => res(null); } catch (e) { res(null); } };
      rq.onerror = () => res(null);
    } catch (e) { res(null); }
  });
}
async function fetchFont(url) { try { const r = await fetch(url); if (!r.ok) return null; const b = new Uint8Array(await r.arrayBuffer()); return b.length > 1000 ? b : null; } catch (e) { return null; } }
// Order: font the user registered → bundled font → copy cached in this browser → CDN (when the bundled file can't be read, e.g. opened as file://)
async function getFont() {
  if (fontBytes) return fontBytes;
  const user = await idb('readonly', st => st.get('userfont'));
  if (user) { fontSrc = 'user'; return fontBytes = new Uint8Array(user); }
  if (fontTried) return null; fontTried = true;
  busy('日本語フォントを読み込み中…');
  let b = await fetchFont(FONT_LOCAL);
  if (b) { fontSrc = 'bundled'; }
  else {
    const cached = await idb('readonly', st => st.get('font2'));
    if (cached) { b = new Uint8Array(cached); fontSrc = 'cache'; }
    else { busy('日本語フォントを取得中（初回のみ・約4.6MB）…'); b = await fetchFont(FONT_URL); if (b) { fontSrc = 'cdn'; idb('readwrite', st => st.put(b.buffer, 'font2')); } }
  }
  busy('PDFを作成中…');
  return fontBytes = b;
}
async function setUserFont(file) { fontBytes = new Uint8Array(await readFile(file)); fontSrc = 'user'; idb('readwrite', st => st.put(fontBytes.buffer, 'userfont')); toast('フォントを登録しました: ' + file.name); }
async function clearUserFont() { await idb('readwrite', st => st.delete('userfont')); fontBytes = null; fontTried = false; fontSrc = ''; toast('同梱フォント（BIZ UDPゴシック）に戻しました'); }

/* ---------- building the output PDF ---------- */
function b2uFor(p) {
  const [x0, y0, x1, y1] = p.view, W = x1 - x0, H = y1 - y0;
  return (u, v) => { switch (p.r0) { case 90: return [x0 + v * W, y0 + u * H]; case 180: return [x1 - u * W, y0 + v * H]; case 270: return [x1 - v * W, y1 - u * H]; default: return [x0 + u * W, y1 - v * H]; } };
}
async function embedJP(doc, fb) { if (!doc._jp) { doc.registerFontkit(fontkit); doc._jp = await doc.embedFont(fb, { subset: false }); } return doc._jp; }
function formsNonAscii(srcId) { return Object.entries(S.forms).some(([k, v]) => +k.split('|')[0] === srcId && typeof v === 'string' && !isAnsi(v)); }
async function prepareForms(doc, srcId, flatten, warn) {
  let form; try { form = doc.getForm(); } catch (e) { return; }
  const fields = form.getFields(); if (!fields.length) return;
  for (const [k, v] of Object.entries(S.forms)) {
    const bar = k.indexOf('|'); if (+k.slice(0, bar) !== srcId) continue; const name = k.slice(bar + 1);
    try {
      const f = form.getField(name);
      if (f instanceof PDFLib.PDFTextField) f.setText(String(v ?? ''));
      else if (f instanceof PDFLib.PDFCheckBox) v ? f.check() : f.uncheck();
      else if (f instanceof PDFLib.PDFRadioGroup) { if (v) f.select(v); else f.clear(); }
      else if (f instanceof PDFLib.PDFDropdown || f instanceof PDFLib.PDFOptionList) { if (v) f.select(v); else f.clear(); }
    } catch (e) { console.warn('form', name, e); }
  }
  const jp = formsNonAscii(srcId);
  try {
    if (jp) {
      const fb = await getFont();
      if (fb) { const f = await embedJP(doc, fb); form.updateFieldAppearances(f); }
      else { form.acroForm.dict.set(PDFLib.PDFName.of('NeedAppearances'), PDFLib.PDFBool.True); if (flatten) { warn.push('日本語のフォーム値は、フォントがないため結合・抽出後のPDFに残せませんでした（「共有」タブでフォントを登録できます）'); return; } }
    } else form.updateFieldAppearances();
    if (flatten) form.flatten();
  } catch (e) { console.warn(e); warn.push('フォームの一部を保存できませんでした'); }
}
async function buildPdf(pages = S.pages, { ocrLayer = true } = {}) {
  const warn = [];
  const needJP = pages.some(p => p.objs.some(o => o.t === 'text' && !isAnsi(o.text)) || (ocrLayer && p.ocr && p.ocr.some(l => !isAnsi(l.s))));
  const fb = needJP ? await getFont() : null;
  if (needJP || pages.some(p => p.fields.length)) await need('fontkit').catch(() => { });
  const identity = pages === S.pages && S.srcs.length && pages.length === S.srcs[0].pdf.numPages && pages.every((p, i) => p.src === 0 && p.idx === i);
  const libs = {};
  const getLib = async id => libs[id] ||= await PDFLib.PDFDocument.load(S.srcs[id].bytes, { ignoreEncryption: true });
  let out;
  if (identity) { out = await getLib(0); await prepareForms(out, 0, false, warn); }
  else {
    out = await PDFLib.PDFDocument.create();
    const prepped = new Set();
    for (const p of pages) {
      const d = await getLib(p.src);
      if (!prepped.has(p.src)) { prepped.add(p.src); await prepareForms(d, p.src, true, warn); }
      const [cp] = await out.copyPages(d, [p.idx]); out.addPage(cp);
    }
  }
  let font = null;
  if (fb) { try { font = await embedJP(out, fb); } catch (e) { console.warn(e); } }
  const helv = await out.embedFont(PDFLib.StandardFonts.Helvetica), helvB = await out.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const outPages = out.getPages();
  let missed = 0;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i], pg = outPages[i]; const b2u = b2uFor(p); const R = PDFLib.degrees(p.r0);
    pg.setRotation(PDFLib.degrees((p.r0 + p.rot) % 360));
    // 白塗り: take the glyphs under each white-out out of the page itself, not just hide them
    // (文字修正 covers only hide the original text)
    const covers = p.objs.filter(isWo);
    if (covers.length) {
      const rects = covers.map(o => { const [x1, y1] = b2u(o.x, o.y), [x2, y2] = b2u(o.x + o.w, o.y + o.h); return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]; });
      // a white-out may cover a picture or blank space: only count it as missed if text was seen under it
      let items = []; try { await getPageText(p); items = S.srcs[p.src].txt?.[p.idx] || []; } catch (e) { }
      const hasText = covers.map(o => items.some(t => { const cx = t.x + t.w / 2, cy = t.y + t.h / 2; return t.s.trim() && cx >= o.x && cx <= o.x + o.w && cy >= o.y && cy <= o.y + o.h; }));
      try { const r = await RD.redactPage(out, pg, rects); missed += hasText.filter((h, k) => h && (r.failed || !r.hits[k])).length; }
      catch (e) { console.warn('redact', e); missed += hasText.filter(Boolean).length; }
    }
    const pickFont = (s, bold) => isAnsi(s) ? (bold ? helvB : helv) : font;
    const textObjs = p.objs.filter(o => o.t === 'text' && o.text && pickFont(o.text, o.b));
    const rasterObjs = p.objs.filter(o => o.t !== 'note' && !(o.t === 'text' && textObjs.includes(o) && !o.cw));
    if (rasterObjs.length) {
      // text written as real (selectable) text below is blanked here; its white cover stays
      const k = 2.5, c2 = document.createElement('canvas'); c2.width = Math.round(p.w * k); c2.height = Math.round(p.h * k);
      await drawObjs(c2.getContext('2d'), { ...p, objs: rasterObjs.map(o => textObjs.includes(o) ? { ...o, text: '' } : o) }, c2.width, c2.height);
      const png = await out.embedPng(c2.toDataURL('image/png'));
      const [ax, ay] = b2u(0, 1);
      pg.drawImage(png, { x: ax, y: ay, width: p.w, height: p.h, rotate: R });
    }
    for (const o of textObjs) {
      const f = pickFont(o.text, o.b); const size = o.fs * p.h;
      o.text.split('\n').forEach((line, k) => {
        if (!line) return;
        const by = o.y + (k * size * 1.25 + size * 0.98) / p.h; const [x, y] = b2u(o.x + (o.cw ? 0.002 : 0), by);
        try { pg.drawText(line, { x, y, size, font: f, color: hexRgb(o.color), rotate: R }); } catch (e) { console.warn(e); }
      });
    }
    if (ocrLayer && p.ocr) for (const l of p.ocr) {
      const f = isAnsi(l.s) ? helv : font; if (!f || !l.s.trim()) continue;
      try {
        const wAt1 = f.widthOfTextAtSize(l.s, 1); const size = Math.max(1, Math.min(l.h * p.h * 0.9, wAt1 ? l.w * p.w / wAt1 : 12));
        const [x, y] = b2u(l.x, l.y + l.h * 0.82); pg.drawText(l.s, { x, y, size, font: f, opacity: 0, rotate: R });
      } catch (e) { }
    }
    for (const o of p.objs.filter(o => o.t === 'note')) {
      const [x, y] = b2u(o.x, o.y);
      const an = out.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [x, y - 20, x + 20, y], Contents: PDFLib.PDFHexString.fromText(o.text || ''), T: PDFLib.PDFHexString.fromText(o.author || 'PDF工房'), Name: 'Comment', C: [1, 0.9, 0], F: 4 });
      const ref = out.context.register(an);
      let annots = pg.node.lookup(PDFLib.PDFName.of('Annots'));
      if (!annots) { annots = out.context.obj([]); pg.node.set(PDFLib.PDFName.of('Annots'), annots); }
      annots.push(ref);
    }
  }
  if (missed) warn.push(`白塗りした${missed}か所で下の文字をPDFから取り除けませんでした（塗りつぶして隠してあります）`);
  if (needJP && !font) warn.push('日本語フォントを取得できなかったため、日本語の文字は画像として保存しました（OCR文字層は英数字のみ）');
  out.setProducer('PDF工房'); out.setModificationDate(new Date());
  const bytes = await out.save({ updateFieldAppearances: false });
  if (warn.length) setTimeout(() => toast(warn.join(' / '), 7000), 600);
  return bytes;
}
async function savePdf() {
  if (!S.pages.length) return;
  const def = baseName(S.name) + (hist.u.length || S.srcs.length > 1 ? '_編集済' : '');
  const dl = await dialog('PDFを保存', `<label class="fnl">ファイル名<input type="text" id="saveName" value="${esc(def)}" spellcheck="false" autocomplete="off"><span class="fnx">.pdf</span></label><p class="hint">使えない文字（\\ / : * ? " < > |）は自動で取り除きます。</p>`,
    { ok: '保存', onOpen: d => { const i = d.querySelector('#saveName'); i.focus(); i.select(); i.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); $('#dlgOk').click(); } }); } });
  if (!dl) return;
  let nm = dl.querySelector('#saveName').value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().replace(/\.pdf$/i, '').trim();
  if (!nm) nm = def;
  busy('PDFを作成中…');
  try { const b = await buildPdf(); await saveFile(new Blob([b], { type: 'application/pdf' }), nm + '.pdf'); }
  catch (e) { console.error(e); toast('保存に失敗しました: ' + e.message, 6000); }
  done();
}
$('#bSave').onclick = savePdf;
$('#bUndo').onclick = undo; $('#bRedo').onclick = redo;

/* ---------- modes, panels, keyboard, drop ---------- */
function setMode(m) {
  S.mode = m; document.body.classList.remove('m-edit', 'm-org', 'm-conv', 'm-diff'); document.body.classList.add('m-' + m);
  $$('#modes button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  $('#pages').hidden = m !== 'edit'; $('#grid').hidden = m !== 'org'; $('#conv').hidden = m !== 'conv'; $('#diff').hidden = m !== 'diff';
  if (m === 'org') renderGrid();
  if (m === 'conv') renderConv();
  if (m === 'diff') renderDiff();
  if (m === 'edit') { const c = S.cur; renderAll(); scrollToPage(c, true); }
  view.scrollTop = m === 'edit' ? view.scrollTop : 0;
}
$('#modes').onclick = e => { const b = e.target.closest('button'); if (b) setMode(b.dataset.m); };
function showPanel(name) {
  $$('#ptabs button').forEach(b => b.classList.toggle('on', b.dataset.p === name));
  $$('.pbody > section').forEach(s => s.hidden = s.dataset.p !== name);
  if (window.innerWidth <= 1000) document.body.classList.add('pan');
  if (name === 'share') renderShare();
  if (name === 'form') renderFormPanel();
}
$('#ptabs').onclick = e => { const b = e.target.closest('button'); if (b) showPanel(b.dataset.p); };
$('#bPanel').onclick = () => document.body.classList.toggle('pan');
$('#bOpen').onclick = () => $('#fOpen').click();
$('#bAdd').onclick = () => $('#fAdd').click();
$('#fOpen').onchange = e => { openFiles(e.target.files, false); e.target.value = ''; };
$('#fAdd').onchange = e => { openFiles(e.target.files, true); e.target.value = ''; };
document.addEventListener('keydown', e => {
  if (e.target.closest('input,textarea,select,[contenteditable]')) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); savePdf(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'f') { e.preventDefault(); showPanel('search'); $('#q').focus(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if ((k === 'delete' || k === 'backspace') && S.osel) { e.preventDefault(); delSel(); return; }
  if (k === 'escape') { selectObj(null); setTool('select'); return; }
  const map = { v: 'select', t: 'text', e: 'edittext', h: 'highlight', p: 'ink', x: 'eraser', c: 'note' };
  if (map[k] && S.mode === 'edit') setTool(map[k]);
  if (S.mode === 'edit' && (k === 'pagedown' || k === 'arrowright' && !S.osel)) { e.preventDefault(); scrollToPage(Math.min(S.pages.length - 1, S.cur + 1)); }
  if (S.mode === 'edit' && (k === 'pageup' || k === 'arrowleft' && !S.osel)) { e.preventDefault(); scrollToPage(Math.max(0, S.cur - 1)); }
  if (S.osel && ['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
    e.preventDefault(); const d = e.shiftKey ? 0.01 : 0.002; const dx = k === 'arrowleft' ? -d : k === 'arrowright' ? d : 0, dy = k === 'arrowup' ? -d : k === 'arrowdown' ? d : 0;
    mark(); hideRangeBar(); const p = selPage();
    for (const i of selIdx()) { const o = p.objs[i]; if (o.t === 'ink') o.pts = o.pts.map(q => [q[0] + dx, q[1] + dy]); else { o.x += dx; o.y += dy; } }
    drawOv(p);
  }
});
['dragover', 'drop'].forEach(ev => view.addEventListener(ev, e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); if (ev === 'drop') openFiles(e.dataTransfer.files, S.pages.length > 0 && S.mode !== 'conv' ? true : false);
}));
