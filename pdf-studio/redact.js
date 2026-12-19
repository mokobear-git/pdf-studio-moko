/* PDF工房 — remove the glyphs under 白塗り (white-out) boxes from a page's content stream.
   The page's text operators are re-read with their positions; every glyph whose centre falls inside a
   cover is replaced by an equal blank advance, so the rest of the line keeps its place. */
'use strict';
const RD = (() => {
  const PN = n => PDFLib.PDFName.of(n);
  const num = x => (x && typeof x.asNumber === 'function') ? x.asNumber() : (typeof x === 'number' ? x : 0);
  const nameOf = x => (x instanceof PDFLib.PDFName) ? x.decodeText() : '';
  const toStr = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s; };
  const toBytes = s => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };
  const hex = s => { let h = ''; for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(2, '0'); return h; };
  const fmt = x => String(+(+x).toFixed(4));
  const mul = (A, B) => [A[0] * B[0] + A[1] * B[2], A[0] * B[1] + A[1] * B[3], A[2] * B[0] + A[3] * B[2], A[2] * B[1] + A[3] * B[3], A[4] * B[0] + A[5] * B[2] + B[4], A[4] * B[1] + A[5] * B[3] + B[5]];
  const ap = (M, x, y) => [x * M[0] + y * M[2] + M[4], x * M[1] + y * M[3] + M[5]];
  const isWs = c => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
  const isDelim = c => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;

  /* ---- content stream tokenizer: returns operators with their operands and source span ---- */
  function lex(src) {
    const n = src.length; let i = 0;
    const skipWs = () => { for (;;) { while (i < n && isWs(src.charCodeAt(i))) i++; if (src[i] === '%') { while (i < n && src[i] !== '\n' && src[i] !== '\r') i++; } else return; } };
    function value() {
      const c = src[i];
      if (c === '(') {
        let depth = 1, out = ''; i++;
        while (i < n) {
          const ch = src[i++];
          if (ch === '\\') {
            const e = src[i++];
            if (e === 'n') out += '\n'; else if (e === 'r') out += '\r'; else if (e === 't') out += '\t'; else if (e === 'b') out += '\b'; else if (e === 'f') out += '\f';
            else if (e >= '0' && e <= '7') { let o = e; for (let k = 0; k < 2 && src[i] >= '0' && src[i] <= '7'; k++) o += src[i++]; out += String.fromCharCode(parseInt(o, 8) & 255); }
            else if (e === '\r') { if (src[i] === '\n') i++; }
            else if (e !== '\n' && e !== undefined) out += e;
          } else if (ch === '(') { depth++; out += ch; }
          else if (ch === ')') { if (--depth === 0) break; out += ch; }
          else out += ch;
        }
        return { str: out };
      }
      if (c === '<' && src[i + 1] === '<') { i += 2; for (;;) { skipWs(); if (i >= n) break; if (src[i] === '>' && src[i + 1] === '>') { i += 2; break; } value(); } return { dict: true }; }
      if (c === '<') {
        const j = src.indexOf('>', i); const end = j < 0 ? n : j;
        let h = src.slice(i + 1, end).replace(/[^0-9a-fA-F]/g, ''); if (h.length % 2) h += '0';
        i = end + 1; let out = ''; for (let k = 0; k < h.length; k += 2) out += String.fromCharCode(parseInt(h.substr(k, 2), 16));
        return { str: out };
      }
      if (c === '[') { i++; const arr = []; for (;;) { skipWs(); if (i >= n) break; if (src[i] === ']') { i++; break; } arr.push(value()); } return { arr }; }
      if (c === '/') { let j = i + 1; while (j < n && !isWs(src.charCodeAt(j)) && !isDelim(src.charCodeAt(j))) j++; const v = src.slice(i + 1, j); i = j; return { name: v }; }
      let j = i; while (j < n && !isWs(src.charCodeAt(j)) && !isDelim(src.charCodeAt(j))) j++;
      if (j === i) { i++; return { kw: '' }; } // stray delimiter
      const w = src.slice(i, j); i = j;
      return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(w) ? parseFloat(w) : { kw: w };
    }
    const ops = []; let args = [], argStart = -1;
    for (;;) {
      skipWs(); if (i >= n) break;
      const st = i; const v = value();
      if (v && typeof v === 'object' && v.kw !== undefined) {
        if (v.kw === 'BI') { // inline image: skip its binary data up to EI
          for (;;) { skipWs(); if (i >= n) break; const t = value(); if (t && t.kw === 'ID') break; }
          i++; const re = /[\s\0]EI(?=[\s\0]|$)/g; re.lastIndex = i; const m = re.exec(src); i = m ? m.index + m[0].length : n;
        }
        ops.push({ op: v.kw, args, s: argStart < 0 ? st : argStart, e: i }); args = []; argStart = -1;
      } else { if (argStart < 0) argStart = st; args.push(v); }
    }
    return ops;
  }

  /* ---- fonts: how many bytes per code and the width of each code ---- */
  let scratch = null; const stdCache = {};
  const STD_ALIAS = { Arial: 'Helvetica', 'Arial,Bold': 'Helvetica-Bold', 'Arial,Italic': 'Helvetica-Oblique', 'Arial,BoldItalic': 'Helvetica-BoldOblique', TimesNewRoman: 'Times-Roman', 'TimesNewRoman,Bold': 'Times-Bold', 'TimesNewRoman,Italic': 'Times-Italic', 'TimesNewRoman,BoldItalic': 'Times-BoldItalic', CourierNew: 'Courier', 'CourierNew,Bold': 'Courier-Bold' };
  function stdWidths(base) {
    base = base.replace(/^[A-Z]{6}\+/, ''); base = STD_ALIAS[base] || base;
    if (!Object.values(PDFLib.StandardFonts).includes(base) || !scratch) return null;
    if (stdCache[base]) return stdCache[base];
    const f = scratch.embedStandardFont(base), m = new Map();
    for (let c = 32; c < 256; c++) { try { m.set(c, f.widthOfTextAtSize(String.fromCharCode(c), 1000)); } catch (e) { } }
    return stdCache[base] = m;
  }
  function buildFont(f, ctx) {
    const sub = nameOf(f.lookup(PN('Subtype')));
    if (sub === 'Type0') {
      const enc = nameOf(f.lookup(PN('Encoding')));
      const identity = enc === 'Identity-H' || enc === 'Identity-V';
      const desc = f.lookup(PN('DescendantFonts')); const d0 = desc instanceof PDFLib.PDFArray ? desc.lookup(0) : null;
      const dw = d0 && d0.lookup(PN('DW')) ? num(d0.lookup(PN('DW'))) : 1000;
      const map = new Map(), ranges = [];
      const w = d0 && d0.lookup(PN('W'));
      if (w instanceof PDFLib.PDFArray) {
        const a = w.asArray().map(x => ctx.lookup(x));
        for (let k = 0; k < a.length;) {
          const c = num(a[k]), nx = a[k + 1];
          if (nx instanceof PDFLib.PDFArray) { nx.asArray().forEach((x, j) => map.set(c + j, num(ctx.lookup(x)))); k += 2; }
          else { ranges.push([c, num(nx), num(a[k + 2])]); k += 3; }
        }
      }
      return { bytes: 2, map, ranges, dw, scale: 0.001, known: identity };
    }
    const ws = f.lookup(PN('Widths')); let map = null;
    if (ws instanceof PDFLib.PDFArray) { const fc = num(f.lookup(PN('FirstChar'))); map = new Map(); ws.asArray().forEach((x, j) => map.set(fc + j, num(ctx.lookup(x)))); }
    const fd = f.lookup(PN('FontDescriptor')); const mw = fd instanceof PDFLib.PDFDict && fd.lookup(PN('MissingWidth')) ? num(fd.lookup(PN('MissingWidth'))) : 0;
    let scale = 0.001;
    if (sub === 'Type3') { const fm = f.lookup(PN('FontMatrix')); if (fm instanceof PDFLib.PDFArray) scale = num(fm.lookup(0)) || 0.001; }
    const std = map ? null : stdWidths(nameOf(f.lookup(PN('BaseFont'))));
    return { bytes: 1, map: map || std || new Map(), ranges: [], dw: map ? mw : 500, scale, known: !!(map || std) };
  }
  const widthOf = (F, code) => { const v = F.map.get(code); if (v !== undefined) return v; for (const r of F.ranges) if (code >= r[0] && code <= r[1]) return r[2]; return F.dw; };

  /* ---- rewrite one page; rects are user-space boxes [x0, y0, x1, y1] ---- */
  async function redactPage(doc, pg, rects) {
    if (!scratch) scratch = await PDFLib.PDFDocument.create();
    const ctx = doc.context, node = pg.node;
    const hits = rects.map(() => 0);
    const cont = node.Contents(); if (!cont) return { hits };
    const streams = cont instanceof PDFLib.PDFArray ? cont.asArray().map(r => ctx.lookup(r)) : [cont];
    const parts = [];
    for (const s of streams) {
      if (s instanceof PDFLib.PDFRawStream) parts.push(toStr(PDFLib.decodePDFRawStream(s).decode()));
      else if (s && typeof s.getUnencodedContents === 'function') parts.push(toStr(s.getUnencodedContents()));
      else return { hits, failed: true };
    }
    const src = parts.join('\n');
    const resources = node.Resources(); const fonts = resources && resources.lookup(PN('Font'));
    const fcache = {};
    const fontInfo = name => {
      if (name in fcache) return fcache[name];
      let info = null;
      try { const f = fonts instanceof PDFLib.PDFDict ? fonts.lookup(PN(name)) : null; if (f instanceof PDFLib.PDFDict) info = buildFont(f, ctx); } catch (e) { console.warn('font', name, e); }
      return fcache[name] = info;
    };
    const inside = (x, y) => rects.findIndex(r => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]);

    let gs = { ctm: [1, 0, 0, 1, 0, 0], Tc: 0, Tw: 0, Th: 1, TL: 0, font: null, fs: 0, rise: 0 }; const stack = [];
    let Tm = [1, 0, 0, 1, 0, 0], Tlm = Tm;
    const td = (tx, ty) => { Tlm = mul([1, 0, 0, 1, tx, ty], Tlm); Tm = Tlm; };
    // walks the glyphs of a show operator; returns a new TJ array if any glyph was removed
    function show(els) {
      const F = gs.font, fs = gs.fs, Th = gs.Th || 1; if (!F) return null;
      const out = []; let changed = false, first = true, wholeOp = false;
      for (const el of els) {
        if (typeof el === 'number') { out.push(el); Tm = mul([1, 0, 0, 1, -el / 1000 * fs * Th, 0], Tm); continue; }
        if (!el || el.str === undefined) continue;
        const s = el.str; let keep = '';
        for (let k = 0; k + F.bytes <= s.length; k += F.bytes) {
          const code = F.bytes === 2 ? (s.charCodeAt(k) << 8) | s.charCodeAt(k + 1) : s.charCodeAt(k);
          const w0 = widthOf(F, code) * F.scale;
          const adv = (w0 * fs + gs.Tc + (F.bytes === 1 && code === 32 ? gs.Tw : 0)) * Th;
          const Trm = mul(mul([fs * Th, 0, 0, fs, 0, gs.rise], Tm), gs.ctm);
          const [cx, cy] = ap(Trm, w0 / 2, 0.3);
          let ri = inside(cx, cy);          // with unknown widths only whole operators that start inside a cover are removed
          if (!F.known) { if (first) wholeOp = ri >= 0; ri = wholeOp ? (ri >= 0 ? ri : -2) : -1; }
          first = false;
          if (ri !== -1) {
            changed = true; if (ri >= 0) hits[ri]++;
            if (keep) { out.push({ str: keep }); keep = ''; }
            out.push(fs ? -(adv / Th) * 1000 / fs : 0);
          } else keep += s.substr(k, F.bytes);
          Tm = mul([1, 0, 0, 1, adv, 0], Tm);
        }
        if (keep) out.push({ str: keep });
      }
      return changed ? out : null;
    }
    const tj = arr => {
      const m = []; for (const x of arr) { if (typeof x === 'number' && typeof m[m.length - 1] === 'number') m[m.length - 1] += x; else m.push(x); }
      return '[' + m.map(x => typeof x === 'number' ? fmt(x) : '<' + hex(x.str) + '>').join(' ') + '] TJ';
    };
    const edits = [];
    for (const o of lex(src)) {
      const a = o.args, n0 = k => +a[k] || 0;
      switch (o.op) {
        case 'q': stack.push({ ...gs }); break;
        case 'Q': if (stack.length) gs = stack.pop(); break;
        case 'cm': if (a.length >= 6) gs.ctm = mul(a.slice(-6).map(Number), gs.ctm); break;
        case 'BT': Tm = Tlm = [1, 0, 0, 1, 0, 0]; break;
        case 'Tc': gs.Tc = n0(0); break;
        case 'Tw': gs.Tw = n0(0); break;
        case 'Tz': gs.Th = (a.length ? n0(0) : 100) / 100; break;
        case 'TL': gs.TL = n0(0); break;
        case 'Ts': gs.rise = n0(0); break;
        case 'Tf': gs.font = a[0] && a[0].name !== undefined ? fontInfo(a[0].name) : null; gs.fs = n0(1); break;
        case 'Td': td(n0(0), n0(1)); break;
        case 'TD': gs.TL = -n0(1); td(n0(0), n0(1)); break;
        case 'Tm': if (a.length >= 6) Tm = Tlm = a.slice(-6).map(Number); break;
        case 'T*': td(0, -gs.TL); break;
        case 'Tj': case "'": case '"': {
          let pre = '';
          if (o.op === "'") { td(0, -gs.TL); pre = 'T* '; }
          if (o.op === '"') { gs.Tw = n0(0); gs.Tc = n0(1); td(0, -gs.TL); pre = `${fmt(gs.Tw)} Tw ${fmt(gs.Tc)} Tc T* `; }
          const r = show([a[a.length - 1]]);
          if (r) edits.push({ s: o.s, e: o.e, text: pre + tj(r) });
          break;
        }
        case 'TJ': { const r = show((a[0] && a[0].arr) || []); if (r) edits.push({ s: o.s, e: o.e, text: tj(r) }); break; }
      }
    }
    if (!edits.length) return { hits };
    let out = '', at = 0;
    for (const ed of edits) { out += src.slice(at, ed.s) + ed.text; at = ed.e; }
    out += src.slice(at);
    node.set(PN('Contents'), ctx.register(ctx.flateStream(toBytes(out))));
    return { hits };
  }
  return { redactPage };
})();
