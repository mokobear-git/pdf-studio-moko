/* PDF工房 — search, forms panel, OCR, compare, review sharing, sample document, start-up */
'use strict';

/* ---------- search ---------- */
const SR = { q: '', hits: [], cur: -1 };
function indexText() { setTimeout(async () => { for (const p of S.pages.slice()) { while (!renderIdle()) await sleep(400); try { await getPageText(p); } catch (e) { } } if ($('#q').value.trim()) doSearch(); }, 800); } // deferred so the first pages render first
let _sq;
$('#q').addEventListener('input', () => { clearTimeout(_sq); _sq = setTimeout(doSearch, 220); });
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (SR.hits.length) goHit((SR.cur + (e.shiftKey ? -1 : 1) + SR.hits.length) % SR.hits.length); } });
async function doSearch() {
  const q = $('#q').value.trim().normalize('NFKC').toLowerCase(); SR.q = q; SR.hits = []; SR.cur = -1;
  if (!q) { $('#qRes').innerHTML = ''; $('#qInfo').textContent = 'テキストとOCR結果から探します。'; hiliteSearch(); return; }
  for (let pi = 0; pi < S.pages.length; pi++) {
    const p = S.pages[pi]; const items = [...await getPageText(p), ...(p.ocr || [])];
    let str = '', map = [];
    items.forEach((it, k) => { const s = it.s.normalize('NFKC').toLowerCase(); map.push([str.length, str.length + s.length, k]); str += s; if (it.eol) str += ' '; });
    let at = str.indexOf(q);
    while (at >= 0 && SR.hits.length < 500) {
      const end = at + q.length; const boxes = map.filter(m => m[0] < end && m[1] > at).map(m => items[m[2]]);
      SR.hits.push({ pi, boxes, snip: str.slice(Math.max(0, at - 18), at), m: str.slice(at, end), post: str.slice(end, end + 24) });
      at = str.indexOf(q, end);
    }
  }
  $('#qInfo').textContent = SR.hits.length ? `${SR.hits.length}件見つかりました（Enterで次へ）` : '見つかりませんでした。スキャンPDFならOCRを実行してください。';
  $('#qRes').innerHTML = SR.hits.slice(0, 200).map((h, i) => `<li><button data-h="${i}"><span class="pn">p.${h.pi + 1}</span>…${esc(h.snip)}<mark>${esc(h.m)}</mark>${esc(h.post)}…</button></li>`).join('');
  hiliteSearch();
}
$('#qRes').onclick = e => { const b = e.target.closest('button[data-h]'); if (b) goHit(+b.dataset.h); };
function goHit(i) {
  SR.cur = i; const h = SR.hits[i]; if (S.mode !== 'edit') setMode('edit');
  scrollToPage(h.pi); hiliteSearch();
  $$('#qRes button').forEach(b => b.style.borderColor = +b.dataset.h === i ? 'var(--ink)' : '');
  setTimeout(() => { const el = $$('.pg')[h.pi]?.querySelector('.hl i.cur'); el && el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 350);
}
function hiliteSearch() {
  $$('.pg').forEach((el, pi) => {
    const hl = el.querySelector('.hl'); if (!hl) return;
    hl.innerHTML = SR.hits.map((h, i) => h.pi === pi ? h.boxes.map(b => `<i class="${i === SR.cur ? 'cur' : ''}" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.w * 100}%;height:${b.h * 100}%"></i>`).join('') : '').join('');
  });
}

/* ---------- forms panel ---------- */
function renderFormPanel() {
  const seen = new Map();
  S.pages.forEach((p, pi) => p.fields.forEach(f => { const k = p.src + '|' + f.name; if (!seen.has(k)) seen.set(k, { ...f, k, pi, src: p.src, opts: [...f.opts], bvs: [f.bv] }); else if (f.radio) seen.get(k).bvs.push(f.bv); }));
  const box = $('#formList');
  if (!seen.size) { box.innerHTML = '<p class="hint">この文書には入力フォームがありません。</p>'; $('#formInfo').hidden = true; return; }
  $('#formInfo').hidden = false;
  box.innerHTML = `<div class="fgroup">${[...seen.values()].map(f => {
    const v = S.forms[f.k], k = esc(f.k), lab = `<span>${esc(f.name)} <span class="hint">p.${f.pi + 1}</span></span>`;
    if (f.type === 'Btn' && f.cb) return `<label class="fitem chk"><input type="checkbox" data-k="${k}"${v ? ' checked' : ''}>${lab}</label>`;
    if (f.type === 'Btn' && f.radio) return `<div class="fitem">${lab}${[...new Set(f.bvs)].map(b => `<label class="chk" style="display:flex;gap:6px"><input type="radio" name="pr_${k}" data-k="${k}" value="${esc(b)}"${v === b ? ' checked' : ''}>${esc(b)}</label>`).join('')}</div>`;
    if (f.type === 'Ch') return `<label class="fitem">${lab}<select data-k="${k}"><option value=""></option>${f.opts.map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    if (f.ml) return `<label class="fitem">${lab}<textarea data-k="${k}" rows="3">${esc(v)}</textarea></label>`;
    return `<label class="fitem">${lab}<input type="text" data-k="${k}" value="${esc(v)}"></label>`;
  }).join('')}</div><button id="fClear" class="wide">入力をすべてクリア</button>`;
}
$('#formList').addEventListener('change', e => { const k = e.target.dataset?.k; if (k != null) setField(k, e.target); });
$('#formList').addEventListener('input', e => { const k = e.target.dataset?.k; if (k != null && /text|textarea/.test(e.target.type)) setField(k, e.target, true); });
$('#formList').addEventListener('click', e => {
  if (e.target.id !== 'fClear') return; mark();
  for (const k in S.forms) S.forms[k] = typeof S.forms[k] === 'boolean' ? false : '';
  S.pages.forEach(drawForm); renderFormPanel(); toast('フォームをクリアしました');
});

/* ---------- OCR ---------- */
function fillEngines() {
  const o = [];
  if (IN_CLAUDE) o.push('<option value="claude">Claude（画像から読み取り）</option>');
  o.push('<option value="tess">端末内で認識（Tesseract・日本語＋英語）</option>');
  $('#ocrEngine').innerHTML = o.join('');
  const sync = () => $$('[data-tess]').forEach(el => el.hidden = $('#ocrEngine').value !== 'tess');
  $('#ocrEngine').onchange = sync; sync();
}
const JA = '[\\u3000-\\u30ff\\u3400-\\u9fff\\uff00-\\uffef]';
const fixJa = s => s.replace(new RegExp(`(${JA})\\s+`, 'g'), '$1').replace(new RegExp(`\\s+(?=${JA})`, 'g'), '').trim();
/* Japanese clean-up after recognition: fixes the look-alike mix-ups Tesseract makes most often */
const OCR_KATA = 'ァ-ヺー', OCR_HIRA = 'ぁ-ゖ', OCR_KAN = '\\u4e00-\\u9fff々〆', OCR_NUMK = '〇一二三四五六七八九十百千万億';
const postJa = s => {
  const kata = `[${OCR_KATA}]`, kan = `[${OCR_KAN}]`, any = `${OCR_KATA}${OCR_HIRA}${OCR_KAN}`;
  s = s.replace(/[\uff66-\uff9f]+/g, m => m.normalize('NFKC')); // half-width katakana → full-width
  s = s.replace(new RegExp(`(^|[^${OCR_KATA}${OCR_HIRA}])ー+`, 'g'), (m, a) => a + '一'.repeat(m.length - a.length)); // ー only follows kana
  const toKata = { '口': 'ロ', '力': 'カ', '工': 'エ', '二': 'ニ', '八': 'ハ', '夕': 'タ', '卜': 'ト', '一': 'ー' }, toKan = { 'ロ': '口', 'カ': '力', 'エ': '工', 'ニ': '二', 'ハ': '八', 'タ': '夕' };
  s = s.replace(new RegExp(`(?<=${kata})[口力工二八夕卜一](?=${kata}|$|[^${OCR_KAN}${OCR_HIRA}])`, 'g'), c => toKata[c]);
  s = s.replace(new RegExp(`(?<=${kan})[ロカエニハタ](?=${kan})`, 'g'), c => toKan[c]);
  s = s.replace(new RegExp(`[こニ](?=[${OCR_NUMK}])|(?<=[${OCR_NUMK}])[こニ]`, 'g'), '二');
  s = s.replace(new RegExp(`(?<=[${any}])[,，](?=.)`, 'g'), '、').replace(new RegExp(`(?<=[${any}])[.．](?=$|[${any}「」])`, 'g'), '。');
  return s;
};
/* image clean-up before recognition: greyscale + contrast stretch (1st–99th percentile) */
function ocrPrep(cv) {
  const x = cv.getContext('2d'), id = x.getImageData(0, 0, cv.width, cv.height), a = id.data, n = a.length / 4, hist = new Uint32Array(256), g = new Uint8Array(n);
  for (let i = 0, j = 0; i < a.length; i += 4, j++) { const v = (a[i] * 299 + a[i + 1] * 587 + a[i + 2] * 114) / 1000 | 0; g[j] = v; hist[v]++; }
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.01) { lo = v; break; } }
  acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.01) { hi = v; break; } }
  const k = 255 / Math.max(1, hi - lo);
  for (let i = 0, j = 0; i < a.length; i += 4, j++) { const v = Math.max(0, Math.min(255, (g[j] - lo) * k)); a[i] = a[i + 1] = a[i + 2] = v; }
  x.putImageData(id, 0, 0); return cv;
}
// page image as the user sees it (their rotation applied), and a mapping of its boxes back to the unrotated page
async function ocrImage(p, scale) {
  const cv = await renderPageImage(p, scale, { objs: false });
  const back = (X, Y) => { switch (p.rot) { case 90: return [Y, 1 - X]; case 180: return [1 - X, 1 - Y]; case 270: return [1 - Y, X]; default: return [X, Y]; } };
  const box = (x0, y0, x1, y1) => { const a = back(x0 / cv.width, y0 / cv.height), b = back(x1 / cv.width, y1 / cv.height); return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) }; };
  return { cv, box };
}
async function tessPass(worker, p, { dpi = 300, psm = '3' }) {
  const sc = Math.min(dpi / 72, 5000 / Math.max(p.w, p.h));
  const { cv, box } = await ocrImage(p, sc); ocrPrep(cv);
  await worker.setParameters({ tessedit_pageseg_mode: psm, preserve_interword_spaces: '1', user_defined_dpi: String(Math.round(sc * 72)) });
  const { data } = await worker.recognize(cv);
  return data.lines.map(l => ({ s: fixJa(l.text), conf: l.confidence, ...box(l.bbox.x0, l.bbox.y0, l.bbox.x1, l.bbox.y1) })).filter(l => l.s);
}
// several readings of one page: keep the most confident one, then add lines only the others found
const ocrJunk = l => /^[\s|｜_\-—–ー=~.:;,'"`!！\/\\()\[\]{}<>]*$/.test(l.s) || (l.conf < 35 && [...l.s].length <= 3);
const ocrScore = ls => ls.reduce((t, l) => t + [...l.s].length * Math.max(0, l.conf - 30) / 70, 0);
function ocrMerge(cands) {
  const area = b => b.w * b.h, ov = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  cands = cands.map(c => c.filter(l => !ocrJunk(l)));
  const best = cands.slice().sort((a, b) => ocrScore(b) - ocrScore(a))[0] || []; const out = best.slice();
  for (const c of cands) if (c !== best) for (const l of c) if (l.conf >= 60 && !out.some(o => ov(o, l) > 0.3 * Math.min(area(o), area(l)))) out.push(l);
  return out;
}
const OCR_PASSES = {
  h: { best: [{ dpi: 300, psm: '3' }, { dpi: 300, psm: '11' }, { dpi: 200, psm: '3' }], fast: [{ dpi: 300, psm: '3' }] },
  v: { best: [{ dpi: 300, psm: '5' }, { dpi: 300, psm: '3' }, { dpi: 200, psm: '5' }], fast: [{ dpi: 300, psm: '5' }] }
};
$('#ocrRun').onclick = () => runOcr();
async function runOcr() {
  const scope = $('#ocrScope').value; let targets = scope === 'cur' ? [S.pages[S.cur]] : S.pages.slice();
  if (scope === 'notext') { const t = []; for (const p of targets) if (!(await getPageText(p)).length) t.push(p); targets = t; }
  targets = targets.filter(Boolean);
  if (!targets.length) { toast('対象のページがありません'); return; }
  const engine = $('#ocrEngine').value; let stop = false; busyAbort = () => { stop = true; ctl && ctl.abort(); }; let ctl = null;
  $('#busyStop').hidden = false;
  const before = snap(); let doneN = 0; const out = [];
  try {
    let worker = null, sample = null;
    const dir = $('#ocrDir').value === 'v' ? 'v' : 'h', passes = OCR_PASSES[dir][$('#ocrMode').value === 'fast' ? 'fast' : 'best'];
    let passK = 0;
    if (engine === 'tess') {
      busy('OCRエンジンを準備中（初回は言語データの取得に時間がかかります）…', 0.02);
      await need('tess');
      const label = () => `文字を認識中 ${doneN + 1}/${targets.length}ページ` + (passes.length > 1 ? `（読み比べ ${passK + 1}/${passes.length}）` : '');
      worker = await Tesseract.createWorker(dir === 'v' ? ['jpn_vert', 'jpn'] : ['jpn', 'eng'], 1, { logger: m => { if (m.status === 'recognizing text') busy(label(), (doneN + (passK + m.progress) / passes.length) / targets.length); } });
    } else {
      sample = await window.claude.use('sample');
      if (!sample) throw new Error('この表示ではClaudeを使えません');
      const lim = await sample.limits().catch(() => null);
      if (!lim || !lim.images) throw new Error('この表示では画像をClaudeに送れません。「端末内で認識」を選んでください');
    }
    for (const p of targets) {
      if (stop) break;
      busy(`ページを読み取り中 ${doneN + 1}/${targets.length}`, doneN / targets.length);
      let lines = [];
      if (worker) {
        const cands = [];
        for (passK = 0; passK < passes.length && !stop; passK++) cands.push(await tessPass(worker, p, passes[passK]));
        if (stop && !cands.length) break;
        lines = ocrMerge(cands).map(l => ({ s: postJa(l.s), x: l.x, y: l.y, w: l.w, h: l.h })).filter(l => l.s)
          .sort((a, b) => dir === 'v' ? (b.x + b.w / 2) - (a.x + a.w / 2) || a.y - b.y : (a.y + a.h / 2) - (b.y + b.h / 2) || a.x - b.x);
      } else {
        const { cv, box } = await ocrImage(p, Math.min(2.6, 2000 / Math.max(p.w, p.h)));
        const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.9));
        ctl = new AbortController();
        const res = await sample.json('この画像は文書の1ページです。書かれている文字をすべて正確に読み取り、行ごとに返してください。返答はJSONのみ: {"lines":[{"text":"行の文字","box":[x0,y0,x1,y1]}]} 。boxは画像の左上を(0,0)、右下を(1000,1000)とした、その行を囲む矩形。上から読み順に並べ、表は行ごとに左から右へ。文字がなければ {"lines":[]}。', { images: [blob], signal: ctl.signal });
        lines = (res && Array.isArray(res.lines) ? res.lines : []).map(l => { const b = (Array.isArray(l.box) ? l.box : [0, 0, 1000, 30]).map(Number); const q = box(b[0] / 1000 * cv.width, b[1] / 1000 * cv.height, b[2] / 1000 * cv.width, b[3] / 1000 * cv.height); return { s: String(l.text || '').trim(), x: q.x, y: q.y, w: Math.max(0.01, q.w), h: Math.max(0.008, q.h) }; }).filter(l => l.s);
      }
      p.ocr = lines; doneN++;
      out.push(`— p.${S.pages.indexOf(p) + 1} —\n` + lines.map(l => l.s).join('\n'));
    }
    if (worker) await worker.terminate();
  } catch (e) {
    console.error(e);
    const msg = e && e.code ? ({ not_granted: 'Claudeの利用が許可されませんでした', rate_limited: '利用回数の上限に達しました。しばらくしてから再度お試しください', cancelled: '中止しました', invalid_json: '読み取り結果を解釈できませんでした。もう一度お試しください' }[e.code] || e.message) : (e.message || String(e));
    toast('OCR: ' + msg, 7000);
  }
  done();
  if (doneN) { hist.u.push(before); hist.r.length = 0; updUndo(); toast(`${doneN}ページの文字を認識しました。検索できます。保存すると文字層が埋め込まれます。`, 5000); }
  $('#ocrOut').textContent = out.join('\n\n');
  if ($('#q').value.trim()) doSearch();
}

/* ---------- compare two PDFs ---------- */
const D = { a: null, b: null, tab: 'text', res: null };
async function textItemsOf(pdf, idx) {
  const pg = await pdf.getPage(idx + 1); const vp = pg.getViewport({ scale: 1 }); const tc = await pg.getTextContent();
  return tc.items.filter(it => it.str).map(it => { const tx = pdfjsLib.Util.transform(vp.transform, it.transform); const fh = Math.hypot(tx[2], tx[3]); return { s: it.str, x: tx[4] / vp.width, y: (tx[5] - fh) / vp.height, w: it.width / vp.width, h: fh / vp.height }; });
}
function renderDiff() {
  const nameA = D.a ? D.a.name : (S.pages.length ? `今開いている文書（${S.name}）` : '未選択');
  $('#diff').innerHTML = `<h2>2つのPDFを比較</h2><p class="lead">版の違うPDFを並べて、文章の追加・削除と、見た目の変化を洗い出します。</p>
  <div class="dsel"><div class="slot"><b>比較元 A（古い版）</b><span>${esc(nameA)}</span><div><button id="dA">別のファイルを選ぶ</button>${D.a ? '<button id="dAcur">今の文書に戻す</button>' : ''}</div></div>
  <div class="slot"><b>比較先 B（新しい版）</b><span>${esc(D.b ? D.b.name : '未選択')}</span><div><button id="dB" class="${D.b ? '' : 'primary'}">ファイルを選ぶ</button></div></div></div>
  <button id="dRun" class="wide" style="max-width:320px"${D.b ? '' : ' disabled'}>比較する</button>${!D.a && S.pages.some(p => p.ocr) ? ' <label class="hint" style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="dOcr"> Aのページで読み取ったOCR結果も比較に含める</label>' : ''}
  <div id="dOut"></div><input type="file" id="dFile" hidden accept=".pdf">`;
  if (D.res) showDiff();
}
$('#diff').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'dA' || b.id === 'dB') {
    const f = $('#dFile'); f.onchange = async () => {
      const file = f.files[0]; if (!file) return;
      try { const bytes = new Uint8Array(await readFile(file)); const pdf = await openPdfBytes(bytes); D[b.id === 'dA' ? 'a' : 'b'] = { name: file.name, pdf }; D.res = null; renderDiff(); } catch (er) { toast('PDFを開けませんでした'); }
    }; f.click();
  }
  if (b.id === 'dAcur') { D.a = null; D.res = null; renderDiff(); }
  if (b.id === 'dRun') runDiff();
  if (b.dataset.dt) { D.tab = b.dataset.dt; showDiff(); }
});
async function docLines(side) {
  const out = [];
  if (side === 'a' && !D.a) { for (let i = 0; i < S.pages.length; i++) (await pageLines(S.pages[i], { ocr: !!$('#dOcr')?.checked })).forEach(L => out.push({ t: L.text, pg: i + 1 })); return out; }
  const pdf = D[side].pdf; for (let i = 0; i < pdf.numPages; i++) groupLines(await textItemsOf(pdf, i)).forEach(L => out.push({ t: L.text, pg: i + 1 }));
  return out;
}
async function runDiff() {
  try {
    busy('文章を取り出しています…', 0.1); await need('diff');
    const A = await docLines('a'), B = await docLines('b');
    busy('差分を計算中…', 0.5);
    const parts = Diff.diffArrays(A.map(l => l.t), B.map(l => l.t));
    let ia = 0, ib = 0; const rows = []; let add = 0, del = 0;
    for (let k = 0; k < parts.length; k++) {
      const pt = parts[k];
      if (!pt.added && !pt.removed) { pt.value.forEach(() => { rows.push({ k: 'same', a: A[ia], b: B[ib] }); ia++; ib++; }); continue; }
      if (pt.removed && parts[k + 1] && parts[k + 1].added) {
        const nx = parts[k + 1]; const n = Math.max(pt.value.length, nx.value.length);
        for (let j = 0; j < n; j++) {
          const la = j < pt.value.length ? A[ia + j] : null, lb = j < nx.value.length ? B[ib + j] : null;
          if (la && lb) { const cd = Diff.diffChars(la.t, lb.t); rows.push({ k: 'd', a: la, html: cd.map(c => c.added ? '' : c.removed ? `<del>${esc(c.value)}</del>` : esc(c.value)).join('') }); rows.push({ k: 'a', b: lb, html: cd.map(c => c.removed ? '' : c.added ? `<ins>${esc(c.value)}</ins>` : esc(c.value)).join('') }); }
          else if (la) rows.push({ k: 'd', a: la, html: esc(la.t) }); else rows.push({ k: 'a', b: lb, html: esc(lb.t) });
        }
        del += pt.value.length; add += nx.value.length; ia += pt.value.length; ib += nx.value.length; k++; continue;
      }
      if (pt.removed) { pt.value.forEach(() => { rows.push({ k: 'd', a: A[ia], html: esc(A[ia].t) }); ia++; }); del += pt.value.length; }
      else { pt.value.forEach(() => { rows.push({ k: 'a', b: B[ib], html: esc(B[ib].t) }); ib++; }); add += pt.value.length; }
    }
    const nA = D.a ? D.a.pdf.numPages : S.pages.length, nB = D.b.pdf.numPages;
    D.res = { rows, add, del, nA, nB, same: rows.filter(r => r.k === 'same').length, vis: null }; D.tab = 'text';
    showDiff();
  } catch (e) { console.error(e); toast('比較に失敗しました: ' + e.message); }
  done();
}
function showDiff() {
  const r = D.res; const out = $('#dOut'); if (!out || !r) return;
  const changedOnly = r.rows.map((x, i) => x.k !== 'same' ? i : -1).filter(i => i >= 0);
  const keep = new Set(); changedOnly.forEach(i => { for (let j = i - 2; j <= i + 2; j++) keep.add(j); });
  let html = '', last = -2;
  r.rows.forEach((x, i) => {
    if (!keep.has(i)) return; if (i !== last + 1 && html) html += `<div class="dline pg"><span></span><span></span><span>…</span></div>`; last = i;
    const pg = x.k === 'a' ? 'B' + x.b.pg : 'A' + x.a.pg;
    html += `<div class="dline ${x.k === 'same' ? '' : x.k}"><span class="ln">${pg}</span><span>${x.k === 'a' ? '+' : x.k === 'd' ? '−' : ''}</span><span>${x.k === 'same' ? esc(x.a.t) : x.html}</span></div>`;
  });
  out.innerHTML = `<div class="dsum"><div class="add"><strong>${r.add}</strong>行 追加</div><div class="del"><strong>${r.del}</strong>行 削除</div><div><strong>${r.same}</strong>行 同じ</div><div><strong>${r.nA} → ${r.nB}</strong>ページ数</div></div>
  <div class="dtabs"><button data-dt="text" class="${D.tab === 'text' ? 'on' : ''}">文章の差分</button><button data-dt="vis" class="${D.tab === 'vis' ? 'on' : ''}">見た目の差分</button></div>
  ${D.tab === 'text' ? (changedOnly.length ? `<p class="hint">変更のある行と前後2行を表示。左の列は A/B とページ番号です。</p><div class="dtext">${html}</div>` : '<p>文章に違いは見つかりませんでした。図や画像の違いは「見た目の差分」で確認できます。</p>') : '<div class="dvis" id="dVis"><p class="hint">描画中…</p></div>'}`;
  if (D.tab === 'vis') visualDiff();
}
async function renderDocPage(side, i, width) {
  if (side === 'a' && !D.a) { const p = S.pages[i]; const [w] = dispDims(p); return renderPageImage(p, width / w, { notes: false }); }
  const pdf = D[side].pdf; const pg = await pdf.getPage(i + 1); const vp0 = pg.getViewport({ scale: 1 }); const vp = pg.getViewport({ scale: width / vp0.width });
  const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  await pg.render({ canvasContext: x, viewport: vp }).promise; return c;
}
async function visualDiff() {
  const box = $('#dVis'); const r = D.res; const n = Math.min(r.nA, r.nB, 40); const W = 760; box.innerHTML = '';
  for (let i = 0; i < n; i++) {
    if (D.tab !== 'vis') return;
    const a = await renderDocPage('a', i, W), b = await renderDocPage('b', i, W);
    const h = Math.min(a.height, b.height); const ca = a.getContext('2d').getImageData(0, 0, W, h), cb = b.getContext('2d').getImageData(0, 0, W, h);
    const out = document.createElement('canvas'); out.width = W; out.height = h; const ox = out.getContext('2d'); const od = ox.createImageData(W, h);
    let diffPx = 0;
    for (let j = 0; j < ca.data.length; j += 4) {
      const la = (ca.data[j] + ca.data[j + 1] + ca.data[j + 2]) / 3, lb = (cb.data[j] + cb.data[j + 1] + cb.data[j + 2]) / 3; const d = lb - la;
      if (Math.abs(d) > 50) { diffPx++; if (d < 0) { od.data[j] = 22; od.data[j + 1] = 150; od.data[j + 2] = 70; } else { od.data[j] = 220; od.data[j + 1] = 30; od.data[j + 2] = 30; } }
      else { const g = 255 - (255 - la) * 0.25; od.data[j] = od.data[j + 1] = od.data[j + 2] = g; }
      od.data[j + 3] = 255;
    }
    ox.putImageData(od, 0, 0);
    const pct = diffPx / (W * h) * 100;
    const fig = document.createElement('figure'); const cap = document.createElement('figcaption');
    cap.innerHTML = `<b>${i + 1}ページ</b> — ${pct < 0.005 ? '違いなし' : `変化 ${pct.toFixed(2)}%（<span style="color:#16964a">緑＝Bで追加</span>・<span style="color:#dc1e1e">赤＝Bで削除</span>）`}`;
    fig.append(cap, out); box.appendChild(fig);
  }
  if (r.nA !== r.nB) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = `ページ数が異なります（A: ${r.nA} / B: ${r.nB}）。先頭から${n}ページを比べています。`; box.appendChild(p); }
}

/* ---------- review sharing & annotation exchange ---------- */
let DB = null, ASSETS = null;
async function caps() {
  if (!IN_CLAUDE) return;
  try { [DB, ASSETS] = await Promise.all([window.claude.use('db'), window.claude.use('assets')]); } catch (e) { }
}
async function renderShare() {
  const box = $('#shareBody'); if (!box) return;
  const nm = reviewerName();
  let html = `<label class="fitem">表示名（コメントに付きます）<input type="text" id="rvName" value="${esc(nm)}" placeholder="例: 山田"></label>`;
  if (!IN_CLAUDE) {
    html += `<h3 style="font-size:14px;margin:14px 0 4px">リンクでレビュー</h3><p class="hint">リンク共有でのレビューは、claude.ai で公開されたこのアプリで使えます。ローカルで使う場合は、コメント付きで保存したPDFを送るか、下の注釈データを書き出して相手に渡してください。</p>`;
  } else if (S.review) {
    html += `<div class="banner" style="border-radius:8px;position:static">レビュー中: ${esc(S.review.meta.name)}</div><p class="hint">このレビューへのリンクは、画面上部の共有メニューの「リンクをコピー」で取得できます（末尾が <b>#review-${esc(S.review.id)}</b> のリンク）。相手にこの成果物の閲覧以上の権限があれば、「コメント」ツールでページに付箋を貼れて、全員に即時に表示されます。</p><p class="hint">共有コメント: ${S.review.notes.length}件</p><button id="rvLeave" class="wide">レビューを閉じる</button>`;
  } else {
    html += `<h3 style="font-size:14px;margin:14px 0 4px">リンクでレビュー</h3><p class="hint">今の文書（編集を反映）をアップロードして、レビュー用のリンクを作ります。受け取った人はブラウザで開いて、ページにコメントを付けられます。コメントは全員にリアルタイムで共有されます。</p>`;
    html += ASSETS && DB ? `<button id="rvCreate" class="wide">レビュー用リンクを作成</button>` : `<p class="hint">${DB ? 'アップロードは編集権限のある人だけが行えます。' : 'サインインしていないため、この表示ではレビュー共有を使えません。'}</p>`;
    if (DB) html += `<div id="rvList"></div>`;
  }
  html += `<h3 style="font-size:14px;margin:18px 0 4px">注釈データの受け渡し</h3><p class="hint">注釈・コメントだけをJSONで書き出し、同じPDFを開いた相手が読み込めます。</p><div style="display:flex;gap:6px;flex-wrap:wrap"><button id="anExp" style="border-color:var(--line)">注釈を書き出す</button><button id="anImp" style="border-color:var(--line)">注釈を読み込む</button></div><input type="file" id="anFile" hidden accept=".json">`;
  html += `<h3 style="font-size:14px;margin:18px 0 4px">保存PDFの日本語フォント</h3><p class="hint">追加した日本語テキスト・フォーム・OCR文字層は、このフォントで検索できる文字としてPDFに埋め込みます。${fontSrc === 'user' ? '今は<b>登録したフォント</b>を使っています。' : 'アプリに同梱の<b>BIZ UDPゴシック</b>（SIL Open Font License）を使います。'}別の書体にしたい場合は .ttf / .otf を登録できます。</p><button id="fontPick" style="border-color:var(--line)">フォントファイルを登録</button>${fontSrc === 'user' ? ' <button id="fontReset" style="border-color:var(--line)">同梱フォントに戻す</button>' : ''}<input type="file" id="fontFile" hidden accept=".ttf,.otf">`;
  box.innerHTML = html;
  if (DB && !S.review && $('#rvList')) {
    try {
      const qs = await DB.collection('reviews').orderBy('created', 'desc').limit(15).get();
      if (qs.docs.length) $('#rvList').innerHTML = `<h3 style="font-size:13px;margin:14px 0 4px;color:var(--mute);font-weight:500">これまでのレビュー</h3>` + qs.docs.map(d => { const r = d.data(); return `<button class="wide" style="text-align:left;font-weight:400;border-color:var(--line)" data-rv-open="${esc(d.id)}">${esc(r.name)}<br><span class="hint">${new Date(r.created).toLocaleString('ja-JP')}・${esc(r.by || '')}</span></button>`; }).join('');
    } catch (e) { }
  }
}
$('#shareBody').addEventListener('change', e => { if (e.target.id === 'rvName') { try { localStorage.setItem('pdfk-name', e.target.value.trim()); } catch (er) { } } });
$('#shareBody').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'rvCreate') createReview();
  if (b.id === 'rvLeave') { leaveReview(); }
  if (b.dataset.rvOpen) { location.hash = 'review-' + b.dataset.rvOpen; }
  if (b.id === 'fontReset') { await clearUserFont(); renderShare(); }
  if (b.id === 'fontPick') { const f = $('#fontFile'); f.onchange = async () => { if (f.files[0]) { await setUserFont(f.files[0]); renderShare(); } }; f.click(); }
  if (b.id === 'anExp') {
    const used = new Set(); S.pages.forEach(p => p.objs.forEach(o => o.t === 'img' && used.add(o.id)));
    const data = { app: 'PDF工房', v: 1, name: S.name, pages: S.pages.map(p => ({ objs: p.objs, rot: p.rot })), forms: S.forms, imgs: Object.fromEntries([...used].map(id => [id, S.imgs.get(id)])) };
    saveFile(new Blob([JSON.stringify(data)], { type: 'application/json' }), baseName(S.name) + '_注釈.json');
  }
  if (b.id === 'anImp') {
    const f = $('#anFile'); f.onchange = async () => {
      try {
        const d = JSON.parse(await readFile(f.files[0], 'text')); f.value = '';
        if (d.app !== 'PDF工房' || !Array.isArray(d.pages)) throw new Error('形式が違います');
        mark(); Object.entries(d.imgs || {}).forEach(([k, v]) => typeof v === 'string' && v.startsWith('data:image/') && S.imgs.set(k, v));
        d.pages.forEach((q, i) => { const p = S.pages[i]; if (p && Array.isArray(q.objs)) p.objs.push(...q.objs.filter(o => o && typeof o === 'object' && typeof o.t === 'string')); });
        if (d.forms && typeof d.forms === 'object') for (const [k, v] of Object.entries(d.forms)) if (k in S.forms && (typeof v === 'string' || typeof v === 'boolean')) S.forms[k] = v;
        renderAll(); toast('注釈を読み込みました');
      } catch (er) { toast('読み込めませんでした: ' + er.message); }
    }; f.click();
  }
});
async function createReview() {
  if (!DB || !ASSETS) return;
  busy('レビュー用にアップロード中…');
  try {
    const bytes = await buildPdf();
    const a = await ASSETS.upload(new Blob([bytes], { type: 'application/pdf' }));
    const rid = uid() + uid().slice(0, 4);
    await DB.doc('reviews/' + rid).set({ name: S.name, asset: a.id, created: Date.now(), pages: S.pages.length, by: reviewerName() });
    done(); location.hash = 'review-' + rid;
    toast('レビューを作成しました。共有メニューの「リンクをコピー」で相手に送れます。', 7000);
  } catch (e) { console.error(e); done(); toast('作成できませんでした: ' + (e.message || e.code || e), 7000); }
}
async function openReview(rid) {
  if (!DB) { toast('レビューを開くにはサインインが必要です'); return false; }
  busy('レビューを読み込み中…');
  try {
    const sn = await DB.doc('reviews/' + rid).get();
    if (!sn.exists) throw new Error('レビューが見つかりません');
    const r = sn.data();
    const res = await fetch('/_blob/' + encodeURIComponent(r.asset)); if (!res.ok) throw new Error('PDFを取得できませんでした');
    await loadAsNew(new Uint8Array(await res.arrayBuffer()), String(r.name || 'review.pdf'));
    if (S.review?.unsub) S.review.unsub();
    S.review = { id: rid, meta: r, notes: [] };
    S.review.unsub = DB.collection(`reviews/${rid}/notes`).onSnapshot(qs => {
      S.review.notes = qs.docs.map(d => { const n = d.data(); return { id: d.id, page: +n.page || 0, x: +n.x || 0, y: +n.y || 0, text: String(n.text || ''), author: String(n.author || ''), time: +n.time || 0, done: !!n.done }; }).sort((a, b) => a.time - b.time);
      renderNotes(); S.pages.forEach(drawOv); if (!$('#shareBody').closest('section').hidden) renderShare();
    }, err => console.warn(err));
    document.querySelector('.banner')?.remove();
    const bn = document.createElement('div'); bn.className = 'banner'; bn.innerHTML = `<b>レビュー中</b><span></span><button id="bnNote" style="border-color:#111">コメントを付ける</button><button id="bnLeave" style="border-color:#111">閉じる</button>`;
    bn.querySelector('span').textContent = `${r.name}（共有されたPDF）— 「コメント」ツールで付けた付箋は全員に表示されます`;
    view.prepend(bn);
    bn.querySelector('#bnNote').onclick = () => setTool('note'); bn.querySelector('#bnLeave').onclick = leaveReview;
    done(); showPanel('notes'); return true;
  } catch (e) { console.error(e); done(); toast(e.message || 'レビューを開けませんでした', 7000); return false; }
}
function leaveReview() {
  if (S.review?.unsub) S.review.unsub(); S.review = null; document.querySelector('.banner')?.remove();
  history.replaceState(null, '', location.pathname + location.search); renderNotes(); S.pages.forEach(drawOv); renderShare();
}
async function addReviewNote(page, x, y) {
  const b = await dialog('コメントを追加', `<label>コメント<textarea id="rvText" rows="4"></textarea></label><label>表示名<input type="text" id="rvAuthor" value="${esc(reviewerName())}"></label>`, { ok: '投稿', onOpen: b => setTimeout(() => b.querySelector('#rvText').focus(), 30) });
  if (!b) return; const text = b.querySelector('#rvText').value.trim(); const author = b.querySelector('#rvAuthor').value.trim(); if (!text) return;
  try { localStorage.setItem('pdfk-name', author); } catch (e) { }
  try { await DB.doc(`reviews/${S.review.id}/notes/${uid()}`).set({ page, x, y, text, author, time: Date.now(), done: false }); toast('コメントを共有しました'); }
  catch (e) { toast('投稿できませんでした（コメントには操作権限が必要です）', 6000); }
}
async function reviewAction(a, id) {
  const n = S.review && S.review.notes.find(x => x.id === id); if (!n) return;
  if (a === 'rgo') { scrollToPage(n.page); return; }
  try {
    if (a === 'rdone') await DB.doc(`reviews/${S.review.id}/notes/${id}`).update({ done: !n.done });
    if (a === 'rdel') await DB.doc(`reviews/${S.review.id}/notes/${id}`).delete();
  } catch (e) { toast('変更できませんでした（権限が必要です）'); }
}
async function route() {
  const m = location.hash.match(/^#review-([a-z0-9]+)$/i);
  if (m && IN_CLAUDE) { await caps(); if (await openReview(m[1])) { renderShare(); return true; } }
  return false;
}
addEventListener('hashchange', () => { if (/^#review-/.test(location.hash)) route(); });

/* ---------- sample document ---------- */
async function makeSample() {
  const doc = await PDFLib.PDFDocument.create(); const helv = await doc.embedFont(PDFLib.StandardFonts.Helvetica), hb = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const [W, H] = A4, K = 2;
  const cv = (draw) => { const c = document.createElement('canvas'); c.width = W * K; c.height = H * K; const x = c.getContext('2d'); x.scale(K, K); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.fillStyle = '#111'; draw(x); return c.toDataURL('image/png'); };
  const jp = (x, s, px, X, Y, w = 400) => { x.font = `${w} ${px}px "Noto Sans JP","Yu Gothic",Meiryo,sans-serif`; x.fillText(s, X, Y); };
  // page 1: quotation (Japanese part is an image, like a scan; numbers are real text)
  const p1 = cv(x => {
    jp(x, '御見積書', 26, 56, 96, 700); x.fillRect(56, 108, 483, 2);
    jp(x, '株式会社サンプル商事 御中', 14, 56, 146, 500); jp(x, '下記の通りお見積り申し上げます。', 11, 56, 170);
    jp(x, '発行日 2026年12月18日', 10, 400, 146); jp(x, '有効期限 2027年1月31日', 10, 400, 162);
    jp(x, '見本工業株式会社', 12, 400, 196, 700); jp(x, '東京都千代田区見本町1-2-3', 9.5, 400, 212); jp(x, '担当: 営業部 佐藤', 9.5, 400, 226);
    x.fillStyle = '#f0f0ec'; x.fillRect(56, 250, 483, 44); x.fillStyle = '#111'; jp(x, 'お見積金額（税込）', 12, 70, 278, 500);
    const rows = [['品目', '数量', '単価', '金額'], ['業務システム設計', '1式', '300,000', '300,000'], ['画面開発（10画面）', '10', '45,000', '450,000'], ['データ移行作業', '1式', '120,000', '120,000'], ['操作研修（半日）', '2', '60,000', '120,000'], ['', '', '小計', '990,000'], ['', '', '消費税(10%)', '99,000']];
    const cols = [56, 300, 360, 450, 539]; let y = 330;
    rows.forEach((r, i) => { if (i === 0) { x.fillStyle = '#111'; x.fillRect(56, y - 16, 483, 24); x.fillStyle = '#fff'; } else x.fillStyle = '#111'; r.forEach((s, k) => { x.textAlign = k === 0 ? 'left' : 'right'; jp(x, s, 11, k === 0 ? cols[0] + 8 : cols[k + 1] - 8, y, i === 0 ? 700 : 400); }); x.textAlign = 'left'; x.fillStyle = '#bbb'; x.fillRect(56, y + 8, 483, 0.7); y += 30; });
    x.fillStyle = '#111'; jp(x, '備考', 11, 56, 580, 700);
    ['・納期はご発注後、約2か月を予定しております。', '・お支払い条件: 月末締め翌月末払い', '・本見積の内容は打ち合わせにより変更となる場合があります。'].forEach((s, i) => jp(x, s, 10.5, 56, 602 + i * 20));
    x.strokeStyle = '#c62828'; x.lineWidth = 2; x.beginPath(); x.arc(505, 205, 22, 0, 7); x.stroke(); x.fillStyle = '#c62828'; jp(x, '見本', 12, 493, 210, 700);
  });
  const pg1 = doc.addPage(A4); pg1.drawImage(await doc.embedPng(p1), { x: 0, y: 0, width: W, height: H });
  pg1.drawText('Quotation No. Q-2026-1218', { x: 56, y: H - 60, size: 9, font: helv, color: PDFLib.rgb(.35, .35, .35) });
  pg1.drawText('JPY 1,089,000', { x: 330, y: H - 280, size: 18, font: hb });
  pg1.drawText('Total amount includes 10% consumption tax.', { x: 56, y: H - 545, size: 9, font: helv, color: PDFLib.rgb(.35, .35, .35) });
  // page 2: application form with real form fields
  const p2 = cv(x => {
    jp(x, '研修参加申込書', 24, 56, 92, 700); x.fillRect(56, 104, 483, 2); jp(x, '必要事項をご記入のうえ、ご返送ください。', 11, 56, 132);
    [['お名前', 170], ['会社名', 220], ['メールアドレス', 270], ['参加コース', 320], ['ご要望など', 370]].forEach(([s, y]) => jp(x, s, 12, 56, y, 500));
    jp(x, '個人情報の取り扱いに同意します', 11.5, 84, 512); jp(x, '※ 本書はサンプルです。', 9.5, 56, 790);
  });
  const pg2 = doc.addPage(A4); pg2.drawImage(await doc.embedPng(p2), { x: 0, y: 0, width: W, height: H });
  const form = doc.getForm();
  const tf = (n, y, h = 24, ml) => { const f = form.createTextField(n); if (ml) f.enableMultiline(); f.addToPage(pg2, { x: 170, y: H - y - 8, width: 360, height: h, font: helv, borderWidth: 0.8, borderColor: PDFLib.rgb(.6, .6, .6) }); f.setFontSize(11); return f; };
  tf('name', 170); tf('company', 220); tf('email', 270);
  const dd = form.createDropdown('course'); dd.addOptions(['Basic', 'Standard', 'Premium']); dd.addToPage(pg2, { x: 170, y: H - 328, width: 200, height: 24, font: helv, borderWidth: 0.8, borderColor: PDFLib.rgb(.6, .6, .6) });
  tf('request', 445, 90, true);
  const cb = form.createCheckBox('agree'); cb.addToPage(pg2, { x: 58, y: H - 516, width: 16, height: 16, borderWidth: 0.8, borderColor: PDFLib.rgb(.4, .4, .4) });
  // page 3: plain text page (selectable, searchable, editable)
  const pg3 = doc.addPage(A4); let y = H - 80;
  pg3.drawText('Project Kickoff Notes', { x: 56, y, size: 22, font: hb }); y -= 34;
  ['Date: December 18, 2026', 'Attendees: Sales, Engineering, Customer Success', '', '1. Scope: business system design, 10 screens, data migration.', '2. Schedule: design in January, development February to March.', '3. Budget: within the quotation total of JPY 1,089,000.', '4. Risks: legacy data quality; training availability in March.', '', 'Action items', '- Confirm the unit price basis for screen development.', '- Share the data migration checklist by January 9.', '- Book two half-day training sessions.'].forEach(s => { pg3.drawText(s, { x: 56, y, size: 12, font: s === 'Action items' ? hb : helv }); y -= 22; });
  return await doc.save();
}
async function loadSample() {
  const bytes = await makeSample();
  await loadAsNew(bytes, 'サンプル見積書.pdf');
  const [p1, p2] = S.pages;
  p1.objs.push({ t: 'rect', x: 0.094, y: 0.446, w: 0.812, h: 0.024, fill: '#ffe600', op: 0.4 });
  p1.objs.push({ t: 'note', x: 0.92, y: 0.448, text: '画面開発の単価の根拠を確認してください。', author: '佐藤', time: Date.now() - 3600e3 });
  S.forms['0|name'] = '山田 花子'; S.forms['0|company'] = 'Sample Trading Co.'; S.forms['0|course'] = 'Standard';
  renderAll(); scrollToPage(0, true);
  $('#docName').textContent = 'サンプル見積書.pdf（サンプル文書）';
}

/* ---------- start ---------- */
(async () => {
  fillEngines(); setTool('select'); document.body.classList.add('m-edit'); updUndo();
  if (await idb('readonly', st => st.count('userfont'))) fontSrc = 'user';
  try {
    if (IN_CLAUDE) caps().then(() => renderShare());
    if (!(await route())) { $('#docName').textContent = ''; renderAll(); }
  } catch (e) { console.error(e); toast('起動に失敗しました: ' + e.message, 8000); $('#docName').textContent = ''; renderAll(); }
  renderShare();
})();
