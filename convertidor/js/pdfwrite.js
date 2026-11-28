// Escritor de PDF propio: páginas de imágenes y documentos de texto con las fuentes estándar (Helvetica).
const enc = new TextEncoder();

// Caracteres de Windows-1252 fuera de Latin-1 (WinAnsiEncoding).
const WIN = { "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e,
  "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f };
function pdfString(s) {
  let out = "(";
  for (const ch of s) {
    let code = ch.codePointAt(0);
    if (WIN[ch]) code = WIN[ch];
    else if (code > 255 || (code > 126 && code < 160)) code = 63; // «?» para lo que la fuente estándar no tiene
    if (code === 40 || code === 41 || code === 92) out += "\\" + String.fromCharCode(code);
    else if (code < 32 || code > 126) out += "\\" + code.toString(8).padStart(3, "0");
    else out += String.fromCharCode(code);
  }
  return out + ")";
}

class PdfDoc {
  constructor() { this.objs = []; }
  add(body) { this.objs.push(body); return this.objs.length; }
  reserve() { this.objs.push(null); return this.objs.length; }
  set(id, body) { this.objs[id - 1] = body; }
  stream(dict, data) {
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    return { dict: `${dict} /Length ${bytes.length}`, bytes };
  }
  build(rootId, info) {
    const chunks = [enc.encode("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")];
    let pos = chunks[0].length;
    const offsets = [];
    this.objs.forEach((o, i) => {
      offsets.push(pos);
      let part;
      if (o && o.bytes) {
        const head = enc.encode(`${i + 1} 0 obj\n<< ${o.dict} >>\nstream\n`), tail = enc.encode("\nendstream\nendobj\n");
        chunks.push(head, o.bytes, tail); pos += head.length + o.bytes.length + tail.length; return;
      }
      part = enc.encode(`${i + 1} 0 obj\n${o}\nendobj\n`);
      chunks.push(part); pos += part.length;
    });
    const infoId = info ? this.objs.length + 1 : 0;
    if (info) { offsets.push(pos); const p = enc.encode(`${infoId} 0 obj\n<< /Producer (YOUNIVERSES) /Title ${pdfString(info.title || "")} >>\nendobj\n`); chunks.push(p); pos += p.length; }
    const n = offsets.length + 1;
    let xref = `xref\n0 ${n}\n0000000000 65535 f \n`;
    for (const o of offsets) xref += String(o).padStart(10, "0") + " 00000 n \n";
    xref += `trailer\n<< /Size ${n} /Root ${rootId} 0 R${info ? ` /Info ${infoId} 0 R` : ""} >>\nstartxref\n${pos}\n%%EOF\n`;
    chunks.push(enc.encode(xref));
    return new Blob(chunks, { type: "application/pdf" });
  }
}

const A4 = [595.28, 841.89];

/** images: [{ jpeg: Uint8Array, w, h }] · page: "fit" (tamaño de la imagen) o "a4" */
export function pdfFromImages(images, { page = "fit", margin = 28 } = {}) {
  const doc = new PdfDoc();
  const catalog = doc.reserve(), pages = doc.reserve();
  const kids = [];
  for (const im of images) {
    const img = doc.add(doc.stream(`/Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, im.jpeg));
    let pw, ph, dw, dh, dx, dy;
    if (page === "a4") {
      [pw, ph] = im.w > im.h ? [A4[1], A4[0]] : A4;
      const s = Math.min((pw - 2 * margin) / im.w, (ph - 2 * margin) / im.h);
      dw = im.w * s; dh = im.h * s; dx = (pw - dw) / 2; dy = (ph - dh) / 2;
    } else { pw = dw = im.pw || im.w * 0.75; ph = dh = im.ph || im.h * 0.75; dx = dy = 0; }
    const content = doc.add(doc.stream("", `q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${dx.toFixed(2)} ${dy.toFixed(2)} cm /Im0 Do Q`));
    kids.push(doc.add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${pw.toFixed(2)} ${ph.toFixed(2)}] /Resources << /XObject << /Im0 ${img} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  doc.set(pages, `<< /Type /Pages /Kids [${kids.map((k) => k + " 0 R").join(" ")}] /Count ${kids.length} >>`);
  doc.set(catalog, `<< /Type /Catalog /Pages ${pages} 0 R >>`);
  return doc.build(catalog, { title: "YOUNIVERSES" });
}

// ---------------------------------------------------------------- texto
const FONT_NAMES = { r: "Helvetica", b: "Helvetica-Bold", i: "Helvetica-Oblique", bi: "Helvetica-BoldOblique" };
const measureCtx = (typeof document !== "undefined" ? document.createElement("canvas") : new OffscreenCanvas(1, 1)).getContext("2d");
function fontKey(r) { return (r.b ? "b" : "") + (r.i ? "i" : "") || "r"; }
function width(text, key, size) {
  measureCtx.font = `${key.includes("i") ? "italic " : ""}${key.includes("b") ? "bold " : ""}${size}px Helvetica, Arial, "Liberation Sans", sans-serif`;
  return measureCtx.measureText(text).width;
}

/**
 * blocks: [{ type: "p"|"h"|"li"|"img"|"table"|"pagebreak", runs: [{ text, b, i }], level, align, jpeg, w, h, rows }]
 */
export function pdfFromBlocks(blocks, { title = "", margin = 56, landscape = false } = {}) {
  const doc = new PdfDoc();
  const catalog = doc.reserve(), pages = doc.reserve();
  const fonts = {};
  for (const [k, n] of Object.entries(FONT_NAMES)) fonts[k] = doc.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${n} /Encoding /WinAnsiEncoding >>`);
  const hasPre = blocks.some((b) => b.pre);
  if (hasPre) { fonts.m = doc.add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>"); margin = Math.min(margin, 48); }
  if (landscape) margin = Math.min(margin, 36);
  const [PW, PH] = landscape ? [A4[1], A4[0]] : A4;
  const maxW = PW - 2 * margin;
  // Texto plano: letra de ancho fijo (Courier, 0,6 em por carácter) para que las columnas y sangrías queden igual.
  // El tamaño se ajusta para que quepa la línea más larga (entre 8 y 10,5 pt); si aun así no cabe, se parte.
  const preMax = hasPre ? Math.max(1, ...blocks.filter((b) => b.pre).map((b) => b.runs.map((r) => r.text).join("").trimEnd().length)) : 1;
  const preSize = Math.max(8, Math.min(10.5, maxW / (0.6 * preMax)));
  const preCols = Math.floor(maxW / (0.6 * preSize));
  const kids = [];
  let ops = [], xobjs = {}, y = PH - margin;
  const flush = () => {
    const content = doc.add(doc.stream("", ops.join("\n")));
    const xo = Object.entries(xobjs).map(([n, id]) => `/${n} ${id} 0 R`).join(" ");
    const fr = Object.entries(fonts).map(([k, id]) => `/F${k} ${id} 0 R`).join(" ");
    kids.push(doc.add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << ${fr} >>${xo ? ` /XObject << ${xo} >>` : ""} >> /Contents ${content} 0 R >>`));
    ops = []; xobjs = {}; y = PH - margin;
  };
  const need = (hgt) => { if (y - hgt < margin && ops.length) flush(); };
  let imgN = 0;

  function layoutRuns(runs, size, indent = 0, align = "left") {
    // Trocea en palabras manteniendo el estilo de cada una.
    const words = [];
    for (const r of runs) {
      const key = fontKey(r);
      const parts = String(r.text).replace(/\t/g, "    ").split(/(\s+)/);
      for (const p of parts) if (p) words.push({ text: p, key, space: /^\s+$/.test(p) });
    }
    const avail = maxW - indent;
    const lines = [];
    let line = [], lw = 0;
    for (const w of words) {
      const ww = width(w.text, w.key, size);
      if (!w.space && lw + ww > avail && line.length) {
        while (line.length && line[line.length - 1].space) { lw -= line[line.length - 1].w; line.pop(); }
        lines.push({ items: line, w: lw }); line = []; lw = 0;
      }
      if (w.space && !line.length) continue;
      if (!w.space && ww > avail) { // palabra larguísima: se corta
        let rest = w.text;
        while (rest) { let k = rest.length; while (k > 1 && width(rest.slice(0, k), w.key, size) > avail) k--; lines.push({ items: [{ ...w, text: rest.slice(0, k), w: width(rest.slice(0, k), w.key, size) }], w: avail }); rest = rest.slice(k); }
        continue;
      }
      line.push({ ...w, w: ww }); lw += ww;
    }
    if (line.length) lines.push({ items: line, w: lw });
    const lh = size * 1.35;
    for (const ln of lines) {
      need(lh);
      y -= lh;
      let x = margin + indent;
      if (align === "center") x = margin + (maxW - ln.w) / 2;
      else if (align === "right") x = margin + maxW - ln.w;
      let s = `BT ${x.toFixed(2)} ${(y + size * 0.3).toFixed(2)} Td`;
      let cur = "";
      for (const it of ln.items) { if (it.key !== cur) { s += ` /F${it.key} ${size} Tf`; cur = it.key; } s += ` ${pdfString(it.text)} Tj`; }
      ops.push(s + " ET");
    }
    return lines.length;
  }

  function preLine(text) {
    const lh = preSize * 1.3;
    text = text.replace(/\s+$/, "");
    if (!text) { need(lh); y -= lh; return; }
    // sangría de continuación: la de la línea, más la viñeta o número si lo hay
    const lead = /^(\s*)((?:[-*•·]|\d+[.)])\s+)?/.exec(text);
    const hang = Math.min(preCols - 10, lead[1].length + (lead[2] || "").length);
    const parts = [];
    let rest = text, first = true;
    while (rest.length) {
      const room = first ? preCols : preCols - hang;
      if (rest.length <= room) { parts.push((first ? "" : " ".repeat(hang)) + rest); break; }
      let cut = rest.lastIndexOf(" ", room);
      if (cut <= (first ? hang : 0)) cut = room;
      parts.push((first ? "" : " ".repeat(hang)) + rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).replace(/^ +/, ""); first = false;
    }
    for (const t of parts) {
      need(lh); y -= lh;
      ops.push(`BT /Fm ${preSize.toFixed(2)} Tf ${margin.toFixed(2)} ${(y + preSize * 0.3).toFixed(2)} Td ${pdfString(t)} Tj ET`);
    }
  }

  for (const b of blocks) {
    if (b.pre) { preLine(b.runs.map((r) => r.text).join("")); continue; }
    if (b.type === "pagebreak") { if (ops.length) flush(); continue; }
    if (b.type === "img") {
      let w = b.dispW || b.w * 0.75, hgt = b.dispH || b.h * 0.75;
      const s = Math.min(1, maxW / w, (PH - 2 * margin) / hgt);
      w *= s; hgt *= s;
      need(hgt + 6);
      const id = doc.add(doc.stream(`/Type /XObject /Subtype /Image /Width ${b.w} /Height ${b.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, b.jpeg));
      const name = "Im" + imgN++;
      xobjs[name] = id;
      y -= hgt;
      const x = b.align === "center" || b.full ? margin + (maxW - w) / 2 : margin;
      ops.push(`q ${w.toFixed(2)} 0 0 ${hgt.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /${name} Do Q`);
      y -= 6;
      continue;
    }
    if (b.type === "table") {
      // Columnas proporcionales al contenido; la letra se reduce (hasta 6,5 pt) si no caben.
      const cols = Math.max(...b.rows.map((r) => r.length), 1), pad = 3.5;
      const natural = (size) => Array.from({ length: cols }, (_, c) => Math.min(maxW * 0.45, Math.max(18, ...b.rows.map((r) => {
        const t = String(r[c] ?? ""); return Math.max(...t.split("\n").map((l) => width(l.slice(0, 60), b.header && r === b.rows[0] ? "b" : "r", size))) + 2 * pad;
      }))));
      let size = 10, nat = natural(size);
      while (nat.reduce((a, v) => a + v, 0) > maxW && size > 6.5) { size -= 0.5; nat = natural(size); }
      const sum = nat.reduce((a, v) => a + v, 0);
      const cw = sum > maxW ? nat.map((v) => (v / sum) * maxW) : nat.map((v) => v + (maxW - sum) / cols * (sum > maxW * 0.6 ? 1 : 0));
      const lh = size * 1.25;
      const wrapCell = (cell, w, key) => {
        const out = [];
        for (const para of String(cell ?? "").split("\n")) {
          let cur = "";
          for (const word of para.split(/\s+/)) {
            const t = cur ? cur + " " + word : word;
            if (width(t, key, size) > w - 2 * pad && cur) { out.push(cur); cur = word; } else cur = t;
            while (width(cur, key, size) > w - 2 * pad && cur.length > 1) { let k = cur.length - 1; while (k > 1 && width(cur.slice(0, k), key, size) > w - 2 * pad) k--; out.push(cur.slice(0, k)); cur = cur.slice(k); }
          }
          out.push(cur);
        }
        return out;
      };
      const drawRow = (row, isHead) => {
        const key = isHead ? "b" : "r";
        const cellLines = cw.map((w, c) => wrapCell(row[c], w, key));
        const rh = Math.max(...cellLines.map((l) => l.length)) * lh + 2 * pad;
        let x = margin;
        if (isHead) ops.push(`0.93 g ${x.toFixed(2)} ${(y - rh).toFixed(2)} ${cw.reduce((a, v) => a + v, 0).toFixed(2)} ${rh.toFixed(2)} re f 0 g`);
        cw.forEach((w, c) => {
          ops.push(`0.6 G 0.5 w ${x.toFixed(2)} ${(y - rh).toFixed(2)} ${w.toFixed(2)} ${rh.toFixed(2)} re S 0 G`);
          const num = !isHead && /^[-+]?[\d.,\s]+(\s?[%€$])?$/.test(String(row[c] ?? "").trim());
          cellLines[c].forEach((t, k) => {
            const tx = num ? x + w - pad - width(t, key, size) : x + pad;
            ops.push(`BT /F${key} ${size} Tf ${tx.toFixed(2)} ${(y - pad - (k + 1) * lh + size * 0.3).toFixed(2)} Td ${pdfString(t)} Tj ET`);
          });
          x += w;
        });
        return rh;
      };
      const head = b.header ? b.rows[0] : null;
      b.rows.forEach((row, ri) => {
        const isHead = head && ri === 0;
        const est = Math.max(...cw.map((w, c) => wrapCell(row[c], w, isHead ? "b" : "r").length)) * lh + 2 * pad;
        if (y - est < margin && ops.length) { flush(); if (head && !isHead) y -= drawRow(head, true); }
        y -= drawRow(row, isHead);
      });
      y -= 8;
      continue;
    }
    const isH = b.type === "h";
    const size = isH ? [0, 22, 17, 14, 12.5][Math.min(4, b.level || 1)] : b.size || 11;
    const runs = isH ? b.runs.map((r) => ({ ...r, b: true })) : b.runs;
    if (isH) { need(size * 3); y -= size * 0.6; }
    if (b.type === "li") {
      const indent = 16 + 14 * (b.level || 0);
      need(size * 1.35);
      const yBefore = y;
      const n = layoutRuns(runs, size, indent, "left");
      if (n) ops.push(`BT /Fr ${size} Tf ${(margin + indent - 11).toFixed(2)} ${(yBefore - size * 1.35 + size * 0.3).toFixed(2)} Td ${pdfString(b.ordered ? (b.n || 1) + "." : "•")} Tj ET`);
      y -= size * 0.25;
      continue;
    }
    const plain = runs.map((r) => r.text).join("");
    if (!plain.trim()) { y -= size * 0.9; continue; }
    layoutRuns(runs, size, 0, b.align || "left");
    y -= size * (isH ? 0.5 : 0.55);
  }
  if (ops.length || !kids.length) flush();
  doc.set(pages, `<< /Type /Pages /Kids [${kids.map((k) => k + " 0 R").join(" ")}] /Count ${kids.length} >>`);
  doc.set(catalog, `<< /Type /Catalog /Pages ${pages} 0 R >>`);
  return doc.build(catalog, { title });
}
