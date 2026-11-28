// Documentos: modelo común de «bloques» y lectores/escritores DOCX, RTF, TXT y HTML.
import { zipWrite, zipRead } from "./zip.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Convierte cualquier imagen (Blob) a JPEG para incrustarla. */
export async function toJpeg(blob, maxSide = 2400, quality = 0.9) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.drawImage(bmp, 0, 0, w, h);
  bmp.close && bmp.close();
  const out = await new Promise((r) => c.toBlob(r, "image/jpeg", quality));
  return { jpeg: new Uint8Array(await out.arrayBuffer()), w, h };
}

// ---------------------------------------------------------------- DOCX → bloques
export async function readDocx(file) {
  const files = zipRead(await file.arrayBuffer());
  const get = async (n) => (files.has(n) ? new TextDecoder().decode(await files.get(n)()) : null);
  const xml = await get("word/document.xml");
  if (!xml) throw new Error("No parece un documento de Word (.docx).");
  const relsXml = await get("word/_rels/document.xml.rels");
  const rels = {};
  if (relsXml) for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(m[0])?.[1], target = /Target="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) rels[id] = target.replace(/^\/?(word\/)?/, "word/");
  }
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const kids = (el, name) => [...el.childNodes].filter((n) => n.localName === name);
  const attr = (el, name) => el && (el.getAttributeNS(W, name) || el.getAttribute("w:" + name));
  const blocks = [];

  async function imageFromDrawing(dr) {
    const blip = dr.getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/main", "blip")[0];
    const id = blip && (blip.getAttributeNS(R, "embed") || blip.getAttribute("r:embed"));
    const path = id && rels[id];
    if (!path || !files.has(path)) return null;
    // Tamaño con el que aparece en el documento (EMU → puntos)
    const ext = dr.getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing", "extent")[0];
    const dispW = ext ? +ext.getAttribute("cx") / 12700 : 0, dispH = ext ? +ext.getAttribute("cy") / 12700 : 0;
    const mime = /\.png$/i.test(path) ? "image/png" : /\.gif$/i.test(path) ? "image/gif" : /\.bmp$/i.test(path) ? "image/bmp" : "image/jpeg";
    try { return { type: "img", dispW, dispH, ...(await toJpeg(new Blob([await files.get(path)()], { type: mime }))) }; } catch { return null; }
  }

  async function paragraph(p) {
    const pPr = kids(p, "pPr")[0];
    const style = attr(pPr && kids(pPr, "pStyle")[0], "val") || "";
    const align = attr(pPr && kids(pPr, "jc")[0], "val");
    const numPr = pPr && kids(pPr, "numPr")[0];
    const runs = [], imgs = [];
    let pageBreak = false;
    const walk = async (node) => {
      for (const n of node.childNodes) {
        if (n.localName === "r") {
          const rPr = kids(n, "rPr")[0];
          const on = (tag) => { const e = rPr && kids(rPr, tag)[0]; if (!e) return false; const v = attr(e, "val"); return v !== "0" && v !== "false"; };
          const b = on("b"), i = on("i");
          for (const c of n.childNodes) {
            if (c.localName === "t") runs.push({ text: c.textContent, b, i });
            else if (c.localName === "tab") runs.push({ text: "\t", b, i });
            else if (c.localName === "br") { if (attr(c, "type") === "page") pageBreak = true; else runs.push({ text: " ", b, i }); }
            else if (c.localName === "drawing" || c.localName === "pict") { const im = await imageFromDrawing(c); if (im) imgs.push(im); }
          }
        } else if (["hyperlink", "smartTag", "ins", "fldSimple", "sdt", "sdtContent"].includes(n.localName)) await walk(n);
      }
    };
    await walk(p);
    const m = /(heading|ttulo|titulo|title|encabezado)\s*(\d)?/i.exec(style);
    const level = m ? Math.min(4, +(m[2] || 1)) : 0;
    const out = [];
    if (pageBreak) out.push({ type: "pagebreak" });
    if (runs.length || !imgs.length) {
      if (numPr || /list|lista|vi(ñ|n)eta|bullet|number/i.test(style)) out.push({ type: "li", runs, level: numPr ? +(attr(kids(numPr, "ilvl")[0], "val") || 0) : 0 });
      else if (level) out.push({ type: "h", runs, level });
      else out.push({ type: "p", runs, align: align === "both" ? "left" : align === "end" ? "right" : align });
    }
    out.push(...imgs);
    return out;
  }

  async function table(tbl) {
    const rows = [];
    for (const tr of kids(tbl, "tr")) {
      const row = [];
      for (const tc of kids(tr, "tc")) row.push([...tc.getElementsByTagNameNS(W, "t")].map((t) => t.textContent).join(" ").trim());
      rows.push(row);
    }
    return { type: "table", rows };
  }

  const body = doc.getElementsByTagNameNS(W, "body")[0];
  for (const n of body.childNodes) {
    if (n.localName === "p") blocks.push(...(await paragraph(n)));
    else if (n.localName === "tbl") blocks.push(await table(n));
    else if (n.localName === "sdt") for (const p of n.getElementsByTagNameNS(W, "p")) blocks.push(...(await paragraph(p)));
  }
  return blocks;
}

// ---------------------------------------------------------------- bloques → DOCX
export function writeDocx(blocks, { margins = 1440 } = {}) {
  const media = [];
  const EMU = 9525, maxW = (11906 - 2 * margins) / 1440 * 914400, maxH = (16838 - 2 * margins) / 1440 * 914400;
  const runXml = (r) => {
    const props = (r.b ? "<w:b/>" : "") + (r.i ? "<w:i/>" : "") + (r.size ? `<w:sz w:val="${Math.round(r.size * 2)}"/>` : "");
    return String(r.text).split("\t").map((t, k) => (k ? "<w:r><w:tab/></w:r>" : "") + (t ? `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>` : "")).join("");
  };
  const body = blocks.map((b) => {
    if (b.type === "pagebreak") return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    if (b.type === "img") {
      const n = media.length + 1;
      media.push({ name: `word/media/image${n}.jpeg`, data: b.jpeg });
      let cx = b.dispW ? b.dispW * 12700 : b.w * EMU, cy = b.dispH ? b.dispH * 12700 : b.h * EMU;
      const s = Math.min(1, maxW / cx, maxH / cy); cx = Math.round(cx * s); cy = Math.round(cy * s);
      return `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Imagen ${n}"/>`
        + `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">`
        + `<pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}.jpeg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg${n}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
        + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    }
    if (b.type === "table") {
      const cols = Math.max(...b.rows.map((r) => r.length), 1);
      const grid = `<w:tblGrid>${('<w:gridCol w:w="' + Math.floor((11906 - 2 * margins) / cols) + '"/>').repeat(cols)}</w:tblGrid>`;
      return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`).join("")}</w:tblBorders></w:tblPr>${grid}`
        + b.rows.map((r) => `<w:tr>${Array.from({ length: cols }, (_, i) => `<w:tc><w:p>${runXml({ text: r[i] || "" })}</w:p></w:tc>`).join("")}</w:tr>`).join("") + "</w:tbl><w:p/>";
    }
    const runs = (b.runs || []).map(runXml).join("");
    if (b.type === "h") return `<w:p><w:pPr><w:pStyle w:val="Heading${Math.min(3, b.level || 1)}"/></w:pPr>${runs}</w:p>`;
    if (b.type === "li") return `<w:p><w:pPr><w:ind w:left="${360 + 360 * (b.level || 0)}" w:hanging="260"/></w:pPr><w:r><w:t xml:space="preserve">• </w:t></w:r>${runs}</w:p>`;
    if (b.pre) return `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${(b.runs || []).map((r) => runXml(r).replace(/<w:r>(<w:rPr>)?/g, (m, pr) => '<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/>' + (pr ? "" : "</w:rPr>"))).join("")}</w:p>`;
    const jc = b.align && b.align !== "left" ? `<w:jc w:val="${b.align === "right" ? "right" : "center"}"/>` : "";
    return `<w:p>${jc ? `<w:pPr>${jc}</w:pPr>` : ""}${runs}</w:p>`;
  }).join("");
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${margins}" w:right="${margins}" w:bottom="${margins}" w:left="${margins}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const heading = (n, sz) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${sz}"/></w:rPr></w:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="es-ES"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${heading(1, 36)}${heading(2, 30)}${heading(3, 26)}
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${media.map((m, i) => `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.jpeg"/>`).join("")}</Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const root = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>YOUNIVERSES</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`;
  return zipWrite([
    { name: "[Content_Types].xml", data: types }, { name: "_rels/.rels", data: root },
    { name: "docProps/core.xml", data: core },
    { name: "word/document.xml", data: doc }, { name: "word/styles.xml", data: styles },
    { name: "word/_rels/document.xml.rels", data: rels }, ...media,
  ], "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
}

// ---------------------------------------------------------------- otros formatos
const textOf = (b) => (b.runs || []).map((r) => r.text).join("");

export function writeTxt(blocks) {
  let out = "";
  blocks.forEach((b, i) => {
    const t = b.type === "table" ? b.rows.map((r) => r.join("\t")).join("\n")
      : b.type === "pagebreak" ? "\f" : b.type === "img" ? "[imagen]" : (b.type === "li" ? "• " : "") + textOf(b);
    if (i) out += b.pre && blocks[i - 1].pre ? "\n" : "\n\n";
    out += t;
  });
  return new Blob([out], { type: "text/plain;charset=utf-8" });
}

export function writeHtml(blocks, title = "Documento") {
  const run = (r) => { let t = esc(r.text).replace(/\t/g, "&emsp;"); if (r.b) t = `<strong>${t}</strong>`; if (r.i) t = `<em>${t}</em>`; return t; };
  let html = "", inList = false, inPre = false;
  for (const b of blocks) {
    if (!b.pre && inPre) { html += "</pre>\n"; inPre = false; }
    if (b.pre) { if (!inPre) { html += "<pre>"; inPre = true; } else html += "\n"; html += esc(textOf(b)); continue; }
    if (b.type !== "li" && inList) { html += "</ul>\n"; inList = false; }
    if (b.type === "li") { if (!inList) { html += "<ul>\n"; inList = true; } html += `<li>${b.runs.map(run).join("")}</li>\n`; }
    else if (b.type === "h") html += `<h${Math.min(6, b.level || 1)}>${b.runs.map(run).join("")}</h${Math.min(6, b.level || 1)}>\n`;
    else if (b.type === "img") { let s = ""; for (let i = 0; i < b.jpeg.length; i += 0x8000) s += String.fromCharCode(...b.jpeg.subarray(i, i + 0x8000)); html += `<p><img src="data:image/jpeg;base64,${btoa(s)}" style="max-width:100%" alt=""></p>\n`; }
    else if (b.type === "table") html += `<table>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</table>\n`;
    else if (b.type === "pagebreak") html += '<hr class="page">\n';
    else html += `<p${b.align && b.align !== "left" ? ` style="text-align:${b.align}"` : ""}>${b.runs.map(run).join("") || "&nbsp;"}</p>\n`;
  }
  if (inList) html += "</ul>\n";
  if (inPre) html += "</pre>\n";
  return new Blob([`<!doctype html>\n<html lang="es"><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font-family:Calibri,Arial,sans-serif;max-width:800px;margin:2rem auto;padding:0 1rem;line-height:1.5}table{border-collapse:collapse}td{border:1px solid #999;padding:4px 8px}hr.page{border:0;border-top:1px dashed #ccc;margin:2rem 0}pre{white-space:pre-wrap;font-family:Consolas,"Courier New",monospace;font-size:14px;line-height:1.35}</style></head><body>\n${html}</body></html>`], { type: "text/html;charset=utf-8" });
}

export function writeRtf(blocks) {
  const enc = (s) => [...String(s)].map((ch) => { const c = ch.codePointAt(0); if (ch === "\\" || ch === "{" || ch === "}") return "\\" + ch; if (ch === "\t") return "\\tab "; if (c < 128) return ch; return c > 0xffff ? "?" : `\\u${c > 32767 ? c - 65536 : c}?`; }).join("");
  const run = (r) => (r.b ? "{\\b " : "") + (r.i ? "{\\i " : "") + enc(r.text) + (r.i ? "}" : "") + (r.b ? "}" : "");
  const out = blocks.map((b) => {
    if (b.type === "pagebreak") return "\\page";
    if (b.type === "img") return "\\pard [imagen]\\par";
    if (b.type === "table") return b.rows.map((r) => "\\pard " + r.map(enc).join("\\tab ") + "\\par").join("\n");
    if (b.pre) return `\\pard\\sa0\\f1\\fs20 ${enc(textOf(b))}\\par`;
    if (b.type === "h") return `\\pard\\sb240\\sa120{\\b\\fs${[0, 36, 30, 26, 24][Math.min(4, b.level || 1)]} ${b.runs.map(run).join("")}}\\par`;
    if (b.type === "li") return `\\pard\\li360\\fi-200 \\u8226? ${b.runs.map(run).join("")}\\par`;
    return `\\pard${b.align === "center" ? "\\qc" : b.align === "right" ? "\\qr" : ""}\\sa120 ${b.runs.map(run).join("")}\\par`;
  }).join("\n");
  return new Blob([`{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0 Calibri;}{\\f1\\fmodern Consolas;}}\\fs22\n${out}\n}`], { type: "application/rtf" });
}

/** TXT/HTML/RTF sencillos → bloques (para convertir texto a PDF o Word). */
export async function decodeText(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } // (quita la marca BOM sola)
  catch { return new TextDecoder("windows-1252").decode(b); } // TXT de Bloc de notas antiguo (ANSI)
}

// Texto plano: cada línea se conserva tal cual (sangrías, espacios, líneas en blanco) y se marca «pre».
export async function readText(file) {
  const text = (await decodeText(await file.arrayBuffer())).replace(/\r\n?/g, "\n").replace(/\n$/, "");
  const blocks = [];
  for (const page of text.split("\f")) {
    if (blocks.length) blocks.push({ type: "pagebreak" });
    for (const line of page.split("\n")) blocks.push({ type: "p", pre: true, runs: [{ text: expandTabs(line) }] });
  }
  return blocks;
}
export function expandTabs(line, tab = 8) {
  let out = "";
  for (const ch of line) out += ch === "\t" ? " ".repeat(tab - (out.length % tab)) : ch;
  return out;
}
