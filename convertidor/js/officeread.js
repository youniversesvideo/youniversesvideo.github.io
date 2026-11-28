// Lectores de documentos de oficina → «bloques» (Excel, CSV, OpenDocument) e imágenes de diapositivas (PowerPoint).
import { zipRead } from "./zip.js";
import { decodeText, toJpeg } from "./docx.js";

const td = new TextDecoder();
async function openZip(file, what) {
  try { const z = zipRead(await file.arrayBuffer()); return { z, text: async (n) => (z.has(n) ? td.decode(await z.get(n)()) : null), bin: async (n) => (z.has(n) ? z.get(n)() : null) }; }
  catch { throw new Error(`«${file.name}» no parece un archivo ${what} válido.`); }
}
const parseXml = (s) => new DOMParser().parseFromString(s, "application/xml");
const kids = (el, name) => (el ? [...el.childNodes].filter((n) => n.nodeType === 1 && (!name || n.localName === name)) : []);
const kid = (el, name) => kids(el, name)[0] || null;
const desc = (el, name) => (el ? [...el.getElementsByTagNameNS("*", name)] : []);
const at = (el, name) => { if (!el) return null; for (const a of el.attributes) if (a.localName === name) return a.value; return null; };
function relsOf(xml, base) {
  const out = {};
  if (!xml) return out;
  for (const r of desc(parseXml(xml), "Relationship")) {
    let t = at(r, "Target");
    if (at(r, "TargetMode") === "External") continue;
    out[at(r, "Id")] = t.startsWith("/") ? t.slice(1) : normPath(base + t);
  }
  return out;
}
function normPath(p) { const out = []; for (const s of p.split("/")) { if (s === "..") out.pop(); else if (s && s !== ".") out.push(s); } return out.join("/"); }

/** Quita filas y columnas vacías del final. */
function tidy(rows) {
  rows = rows.map((r) => { let n = r.length; while (n && !String(r[n - 1] ?? "").trim()) n--; return r.slice(0, n).map((v) => v ?? ""); });
  while (rows.length && !rows[rows.length - 1].length) rows.pop();
  const cols = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array(cols - r.length).fill("")]);
}

// ---------------------------------------------------------------- CSV
export async function readCsv(file) {
  const text = (await decodeText(await file.arrayBuffer())).replace(/^﻿/, "");
  const first = text.split(/\r?\n/, 1)[0] || "";
  const count = (ch) => first.split(ch).length - 1;
  const delim = [";", ",", "\t", "|"].sort((a, b) => count(b) - count(a))[0];
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"' && !cell) q = true;
    else if (c === delim) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const t = tidy(rows);
  if (!t.length) throw new Error("El CSV está vacío.");
  return [{ type: "table", rows: t, header: true }];
}

// ---------------------------------------------------------------- Excel (.xlsx)
const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
function excelDate(serial, withTime, onlyTime) {
  const ms = Math.round((serial - 25569) * 86400000);
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  const date = `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  const time = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  return onlyTime ? time : withTime && (d.getUTCHours() || d.getUTCMinutes()) ? `${date} ${time}` : date;
}
function formatNumber(v, code) {
  const n = Number(v);
  if (!isFinite(n)) return String(v);
  if (!code || /^general$/i.test(code)) return n.toLocaleString("es-ES", { maximumFractionDigits: 10, useGrouping: false });
  const clean = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  const pct = clean.includes("%");
  const dec = (/0\.(0+)/.exec(clean) || [, ""])[1].length;
  const s = (pct ? n * 100 : n).toLocaleString("es-ES", { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: /#,##0|0,0/.test(clean) });
  const cur = /€/.test(code) ? " €" : /\$/.test(code) ? " $" : "";
  return s + (pct ? " %" : "") + cur;
}
const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

export async function readXlsx(file) {
  const { text } = await openZip(file, "de Excel (.xlsx)");
  const wb = await text("xl/workbook.xml");
  if (!wb) throw new Error("No parece un archivo de Excel (.xlsx). Los .xls antiguos: ábrelos y guárdalos como .xlsx.");
  const rels = relsOf(await text("xl/_rels/workbook.xml.rels"), "xl/");
  const shared = [];
  const ss = await text("xl/sharedStrings.xml");
  if (ss) for (const si of desc(parseXml(ss), "si")) shared.push(desc(si, "t").filter((t) => t.parentNode.localName !== "rPh").map((t) => t.textContent).join(""));
  const fmts = {}, xfs = [];
  const st = await text("xl/styles.xml");
  if (st) {
    const sd = parseXml(st);
    for (const f of desc(sd, "numFmt")) fmts[at(f, "numFmtId")] = at(f, "formatCode");
    const cx = desc(sd, "cellXfs")[0];
    for (const x of kids(cx, "xf")) xfs.push(+at(x, "numFmtId") || 0);
  }
  const fmtOf = (s) => { const id = xfs[s] ?? 0; return { id, code: fmts[id] || (id === 9 ? "0%" : id === 10 ? "0.00%" : id === 2 ? "0.00" : id === 4 ? "#,##0.00" : id === 3 ? "#,##0" : "") }; };
  const blocks = [];
  const sheets = desc(parseXml(wb), "sheet").filter((s) => at(s, "state") !== "hidden" && at(s, "state") !== "veryHidden");
  for (const sh of sheets) {
    const path = rels[sh.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") || at(sh, "id")];
    const xml = path && (await text(path));
    if (!xml) continue;
    const rows = [];
    for (const r of desc(parseXml(xml), "row")) {
      const ri = (+at(r, "r") || rows.length + 1) - 1;
      const row = rows[ri] || (rows[ri] = []);
      kids(r, "c").forEach((c, k) => {
        const ref = at(c, "r"); const ci = ref ? colIndex(ref) : k;
        const t = at(c, "t"), v = kid(c, "v")?.textContent ?? "";
        let val = "";
        if (t === "s") val = shared[+v] ?? "";
        else if (t === "inlineStr") val = desc(c, "t").map((x) => x.textContent).join("");
        else if (t === "b") val = v === "1" ? "VERDADERO" : "FALSO";
        else if (t === "str" || t === "e") val = v;
        else if (v !== "") {
          const { id, code } = fmtOf(+at(c, "s") || 0);
          const clean = (code || "").replace(/"[^"]*"|\[[^\]]*\]/g, "");
          const isDate = BUILTIN_DATE.has(id) || (/[dy]/i.test(clean) && !/^[#0.,%\s]*$/.test(clean)) || /^\s*h+:mm/i.test(clean);
          val = isDate ? excelDate(+v, /h/i.test(clean) || [22].includes(id), /^\s*\[?h+\]?:mm/i.test(clean) || [18, 19, 20, 21, 45, 46, 47].includes(id)) : formatNumber(v, code);
        }
        row[ci] = val;
      });
    }
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
    const t = tidy(rows);
    if (!t.length) continue;
    if (blocks.length) blocks.push({ type: "pagebreak" });
    if (sheets.length > 1) blocks.push({ type: "h", level: 2, runs: [{ text: at(sh, "name") || "Hoja" }] });
    blocks.push({ type: "table", rows: t, header: true });
  }
  if (!blocks.length) throw new Error("La hoja de cálculo está vacía.");
  return blocks;
}

// ---------------------------------------------------------------- OpenDocument (.ods, .odt)
const ODT_TEXT = (el) => {
  let s = "";
  for (const n of el.childNodes) {
    if (n.nodeType === 3) s += n.nodeValue;
    else if (n.localName === "s") s += " ".repeat(+at(n, "c") || 1);
    else if (n.localName === "tab") s += "\t";
    else if (n.localName === "line-break") s += "\n";
    else if (n.localName !== "annotation" && n.localName !== "note") s += ODT_TEXT(n);
  }
  return s;
};

export async function readOds(file) {
  const { text } = await openZip(file, "OpenDocument (.ods)");
  const xml = await text("content.xml");
  if (!xml) throw new Error("No parece una hoja de cálculo de OpenDocument (.ods).");
  const tables = desc(parseXml(xml), "table").filter((t) => t.parentNode.localName === "spreadsheet");
  const blocks = [];
  for (const tb of tables) {
    const rows = [];
    for (const tr of desc(tb, "table-row")) {
      const row = [];
      for (const c of kids(tr).filter((n) => n.localName === "table-cell" || n.localName === "covered-table-cell")) {
        const type = at(c, "value-type");
        let v = kids(c, "p").map(ODT_TEXT).join("\n");
        if (!v && type === "date") v = (at(c, "date-value") || "").split("T")[0].split("-").reverse().join("/");
        const rep = Math.min(+at(c, "number-columns-repeated") || 1, v ? 1000 : 64);
        for (let k = 0; k < rep; k++) row.push(v);
      }
      const rep = Math.min(+at(tr, "number-rows-repeated") || 1, row.some((v) => v) ? 1000 : 1);
      for (let k = 0; k < rep; k++) rows.push(row);
    }
    const t = tidy(rows);
    if (!t.length) continue;
    if (blocks.length) blocks.push({ type: "pagebreak" });
    if (tables.length > 1) blocks.push({ type: "h", level: 2, runs: [{ text: at(tb, "name") || "Hoja" }] });
    blocks.push({ type: "table", rows: t, header: true });
  }
  if (!blocks.length) throw new Error("La hoja de cálculo está vacía.");
  return blocks;
}

const lenPt = (v) => { const m = /^([\d.]+)(in|cm|mm|pt|px)?$/.exec(v || ""); if (!m) return 0; return +m[1] * ({ in: 72, cm: 28.3465, mm: 2.83465, pt: 1, px: 0.75 }[m[2] || "pt"]); };

export async function readOdt(file) {
  const { text, bin } = await openZip(file, "OpenDocument (.odt)");
  const xml = await text("content.xml");
  if (!xml) throw new Error("No parece un documento de OpenDocument (.odt).");
  const doc = parseXml(xml);
  const styleXml = await text("styles.xml");
  const styles = {};
  const readStyles = (d) => {
    for (const s of desc(d, "style")) {
      const tp = kid(s, "text-properties"), pp = kid(s, "paragraph-properties");
      styles[at(s, "name")] = { parent: at(s, "parent-style-name"), b: tp && /bold|[6-9]00/.test(at(tp, "font-weight") || "") ? true : undefined,
        i: tp && /italic|oblique/.test(at(tp, "font-style") || "") ? true : undefined,
        align: pp ? { center: "center", end: "right", right: "right" }[at(pp, "text-align")] : undefined, level: at(s, "default-outline-level") };
    }
  };
  if (styleXml) readStyles(parseXml(styleXml));
  readStyles(doc);
  const prop = (name, k) => { for (let s = styles[name], n = 0; s && n < 10; s = styles[s.parent], n++) if (s[k] !== undefined) return s[k]; return undefined; };
  const blocks = [];
  async function runsOf(p) {
    const runs = [];
    const walk = async (el, b, i) => {
      for (const n of el.childNodes) {
        if (n.nodeType === 3) { if (n.nodeValue) runs.push({ text: n.nodeValue, b, i }); continue; }
        const ln = n.localName;
        if (ln === "s") runs.push({ text: " ".repeat(+at(n, "c") || 1), b, i });
        else if (ln === "tab") runs.push({ text: "\t", b, i });
        else if (ln === "line-break") runs.push({ text: "\n", b, i });
        else if (ln === "frame") { const im = desc(n, "image")[0]; const href = im && at(im, "href"); if (href) imgs.push({ href, w: lenPt(at(n, "width")), h: lenPt(at(n, "height")) }); }
        else if (ln === "span" || ln === "a" || ln === "bookmark-ref") { const sn = at(n, "style-name"); await walk(n, prop(sn, "b") ?? b, prop(sn, "i") ?? i); }
        else if (ln !== "annotation" && ln !== "note" && ln !== "bookmark" && ln !== "soft-page-break") await walk(n, b, i);
      }
    };
    const imgs = [];
    const sn = at(p, "style-name");
    await walk(p, prop(sn, "b"), prop(sn, "i"));
    return { runs, imgs, align: prop(sn, "align") };
  }
  async function addImage({ href, w, h }) {
    const data = await bin(href.replace(/^\.\//, ""));
    if (!data) return;
    try { const j = await toJpeg(new Blob([data])); blocks.push({ type: "img", ...j, ...(w && h ? { dispW: w, dispH: h } : {}) }); } catch {}
  }
  async function walkBody(el, listLevel = -1) {
    for (const n of kids(el)) {
      const ln = n.localName;
      if (ln === "h" || ln === "p") {
        const { runs, imgs, align } = await runsOf(n);
        for (const im of imgs) await addImage(im);
        if (ln === "h") blocks.push({ type: "h", level: Math.min(3, +at(n, "outline-level") || 1), runs });
        else if (listLevel >= 0) blocks.push({ type: "li", level: listLevel, runs });
        else blocks.push({ type: "p", runs, align });
      } else if (ln === "list") {
        for (const it of kids(n, "list-item").concat(kids(n, "list-header"))) await walkBody(it, listLevel + 1);
      } else if (ln === "table") {
        const rows = desc(n, "table-row").map((tr) => kids(tr).filter((c) => /table-cell$/.test(c.localName)).map((c) => kids(c, "p").map(ODT_TEXT).join("\n")));
        const t = tidy(rows); if (t.length) blocks.push({ type: "table", rows: t });
      } else if (ln === "section" || ln === "index-body" || /-index$|table-of-content/.test(ln)) await walkBody(n, listLevel);
      else if (ln === "soft-page-break") { /* nada */ }
    }
  }
  const body = desc(doc, "text").find((t) => t.parentNode.localName === "body");
  await walkBody(body);
  if (!blocks.length) throw new Error("El documento está vacío.");
  return blocks;
}

// ---------------------------------------------------------------- PowerPoint (.pptx) → imágenes de diapositivas
const EMU_PT = 12700;
function hsl(r, g, b) { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2; if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; } return [h, s, l]; }
function rgbFromHsl(h, s, l) { if (!s) return [l, l, l].map((v) => Math.round(v * 255)); const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; }; return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255)); }

export async function readPptx(file, onSlide = () => {}) {
  const { text, bin } = await openZip(file, "de PowerPoint (.pptx)");
  const pres = await text("ppt/presentation.xml");
  if (!pres) throw new Error("No parece una presentación de PowerPoint (.pptx). Los .ppt antiguos: ábrelos y guárdalos como .pptx.");
  const pd = parseXml(pres);
  const sz = desc(pd, "sldSz")[0];
  const SW = +at(sz, "cx") || 12192000, SH = +at(sz, "cy") || 6858000;
  const prels = relsOf(await text("ppt/_rels/presentation.xml.rels"), "ppt/");
  const slidePaths = desc(pd, "sldId").map((s) => prels[s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") || s.getAttribute("r:id")]).filter(Boolean);
  const cache = {};
  const loadPart = async (path) => {
    if (!cache[path]) cache[path] = (async () => {
      const xml = await text(path); if (!xml) return null;
      const dir = path.replace(/[^/]*$/, "");
      return { doc: parseXml(xml), rels: relsOf(await text(dir + "_rels/" + path.split("/").pop() + ".rels"), dir), path };
    })();
    return cache[path];
  };
  const imgCache = {};
  const loadImg = (path) => (imgCache[path] ||= (async () => { const d = await bin(path); if (!d) return null; try { return await createImageBitmap(new Blob([d])); } catch { return null; } })());

  const scale = 1600 / SW; // píxeles por EMU (diapositivas de 1600 px de ancho)
  const W = Math.round(SW * scale), H = Math.round(SH * scale);
  const out = [];
  const allText = [];
  for (let si = 0; si < slidePaths.length; si++) {
    onSlide(si + 1, slidePaths.length);
    const slide = await loadPart(slidePaths[si]);
    if (!slide) continue;
    if (at(slide.doc.documentElement, "show") === "0") continue; // diapositiva oculta
    const layoutPath = Object.values(slide.rels).find((p) => /slideLayouts\//.test(p));
    const layout = layoutPath ? await loadPart(layoutPath) : null;
    const masterPath = layout && Object.values(layout.rels).find((p) => /slideMasters\//.test(p));
    const master = masterPath ? await loadPart(masterPath) : null;
    const themePath = master && Object.values(master.rels).find((p) => /theme\//.test(p));
    const theme = themePath ? await loadPart(themePath) : null;
    // colores del tema
    const scheme = {};
    if (theme) { const cs = desc(theme.doc, "clrScheme")[0]; for (const c of kids(cs)) { const v = kid(c, "srgbClr"), sys = kid(c, "sysClr"); scheme[c.localName] = at(v, "val") || at(sys, "lastClr") || "000000"; } }
    const cmEl = master && desc(master.doc, "clrMap")[0];
    const clrMap = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };
    if (cmEl) for (const a of cmEl.attributes) clrMap[a.localName] = a.value;
    const fonts = {};
    if (theme) { fonts.mj = at(kid(desc(theme.doc, "majorFont")[0], "latin"), "typeface"); fonts.mn = at(kid(desc(theme.doc, "minorFont")[0], "latin"), "typeface"); }
    const color = (el, ph) => {
      if (!el) return null;
      const c = kids(el).find((n) => /Clr$/.test(n.localName)) || (/Clr$/.test(el.localName) ? el : null);
      if (!c) return null;
      let hex;
      if (c.localName === "srgbClr") hex = at(c, "val");
      else if (c.localName === "schemeClr") { let v = at(c, "val"); if (v === "phClr") return ph || null; v = clrMap[v] || v; hex = scheme[v]; }
      else if (c.localName === "sysClr") hex = at(c, "lastClr") || "000000";
      else if (c.localName === "prstClr") hex = { black: "000000", white: "ffffff", red: "ff0000", blue: "0000ff", green: "008000", gray: "808080" }[at(c, "val")] || "000000";
      if (!hex) return null;
      let r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16), a = 1;
      for (const m of kids(c)) {
        const v = (+at(m, "val") || 0) / 100000;
        if (m.localName === "lumMod" || m.localName === "lumOff") { const [h, s, l] = hsl(r, g, b); const nl = m.localName === "lumMod" ? l * v : Math.min(1, l + v); [r, g, b] = rgbFromHsl(h, s, nl); }
        else if (m.localName === "tint") { r = Math.round(r + (255 - r) * (1 - v)); g = Math.round(g + (255 - g) * (1 - v)); b = Math.round(b + (255 - b) * (1 - v)); }
        else if (m.localName === "shade") { r = Math.round(r * v); g = Math.round(g * v); b = Math.round(b * v); }
        else if (m.localName === "alpha") a = v;
      }
      return `rgba(${r},${g},${b},${a})`;
    };
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const x = c.getContext("2d");
    x.fillStyle = "#fff"; x.fillRect(0, 0, W, H);
    // fondo
    for (const part of [slide, layout, master]) {
      if (!part) continue;
      const bg = desc(part.doc, "bg")[0];
      if (!bg) continue;
      const bgPr = kid(bg, "bgPr"), bgRef = kid(bg, "bgRef");
      if (bgPr) {
        const blip = desc(bgPr, "blip")[0];
        if (blip) { const im = await loadImg(part.rels[at(blip, "embed")]); if (im) x.drawImage(im, 0, 0, W, H); }
        else { const sf = kid(bgPr, "solidFill") || desc(bgPr, "gs")[0]; const col = color(sf); if (col) { x.fillStyle = col; x.fillRect(0, 0, W, H); } }
      } else if (bgRef) { const col = color(bgRef); if (col) { x.fillStyle = col; x.fillRect(0, 0, W, H); } }
      break;
    }
    // marcadores de posición heredados (diseño y patrón)
    const phOf = (sp) => { const ph = desc(kid(sp, "nvSpPr") || kid(sp, "nvPicPr") || kid(sp, "nvGraphicFramePr") || sp, "ph")[0]; return ph ? { type: at(ph, "type") || "body", idx: at(ph, "idx") } : null; };
    const findPh = (part, ph) => {
      if (!part || !ph) return null;
      const sps = desc(part.doc, "sp");
      const t = (s) => phOf(s);
      return sps.find((s) => t(s) && ph.idx != null && t(s).idx === ph.idx && (t(s).type === ph.type || ph.type === "body" || t(s).type === "body"))
        || sps.find((s) => t(s) && t(s).type === ph.type)
        || (ph.type === "ctrTitle" ? sps.find((s) => t(s) && t(s).type === "title") : null)
        || (ph.type === "subTitle" || ph.type === "obj" ? sps.find((s) => t(s) && t(s).type === "body") : null);
    };
    const txStyle = (ph) => {
      const ts = master && desc(master.doc, "txStyles")[0];
      if (!ts) return null;
      if (!ph) return kid(ts, "otherStyle");
      return ph.type === "title" || ph.type === "ctrTitle" ? kid(ts, "titleStyle") : kid(ts, "bodyStyle");
    };
    const xfrmOf = (sp) => { const pr = kid(sp, "spPr") || kid(sp, "grpSpPr"); return pr ? kid(pr, "xfrm") : kid(sp, "xfrm"); };

    async function drawShape(sp, part, T) {
      const ln = sp.localName;
      if (ln === "grpSp") {
        const xf = xfrmOf(sp);
        let T2 = T;
        if (xf) {
          const off = kid(xf, "off"), ext = kid(xf, "ext"), choff = kid(xf, "chOff"), chext = kid(xf, "chExt");
          const sx = chext && +at(chext, "cx") ? +at(ext, "cx") / +at(chext, "cx") : 1, sy = chext && +at(chext, "cy") ? +at(ext, "cy") / +at(chext, "cy") : 1;
          const ox = +at(off, "x") - (choff ? +at(choff, "x") : 0) * sx, oy = +at(off, "y") - (choff ? +at(choff, "y") : 0) * sy;
          T2 = { x: (v) => T.x(ox + v * sx), y: (v) => T.y(oy + v * sy), sx: T.sx * sx, sy: T.sy * sy };
        }
        for (const ch of kids(sp)) await drawShape(ch, part, T2);
        return;
      }
      if (!["sp", "pic", "cxnSp", "graphicFrame"].includes(ln)) return;
      const ph = phOf(sp);
      const lph = ph && part === slide ? findPh(layout, ph) : null;
      const mph = ph ? findPh(master, ph) : null;
      let xf = ln === "graphicFrame" ? kid(sp, "xfrm") : xfrmOf(sp);
      for (const alt of [lph, mph]) if (!xf || !kid(xf, "off")) xf = alt ? xfrmOf(alt) : xf;
      if (!xf || !kid(xf, "off")) return;
      const off = kid(xf, "off"), ext = kid(xf, "ext");
      const X = T.x(+at(off, "x")), Y = T.y(+at(off, "y")), Wd = +at(ext, "cx") * T.sx * scale, Ht = +at(ext, "cy") * T.sy * scale;
      const rot = (+at(xf, "rot") || 0) / 60000, flipH = at(xf, "flipH") === "1", flipV = at(xf, "flipV") === "1";
      x.save();
      if (rot || flipH || flipV) { x.translate(X + Wd / 2, Y + Ht / 2); x.rotate((rot * Math.PI) / 180); x.scale(flipH ? -1 : 1, flipV ? -1 : 1); x.translate(-(X + Wd / 2), -(Y + Ht / 2)); }
      try {
        if (ln === "pic") {
          const blip = desc(sp, "blip")[0];
          const im = blip && (await loadImg(part.rels[at(blip, "embed")]));
          if (im) {
            const sr = desc(sp, "srcRect")[0];
            const l = (+at(sr, "l") || 0) / 1e5, t = (+at(sr, "t") || 0) / 1e5, r = (+at(sr, "r") || 0) / 1e5, b = (+at(sr, "b") || 0) / 1e5;
            x.drawImage(im, im.width * l, im.height * t, im.width * (1 - l - r), im.height * (1 - t - b), X, Y, Wd, Ht);
          }
        } else if (ln === "graphicFrame") {
          const tbl = desc(sp, "tbl")[0];
          if (tbl) drawTable(tbl, X, Y, Wd);
        } else {
          const spPr = kid(sp, "spPr"), style = kid(sp, "style");
          const geom = at(desc(spPr, "prstGeom")[0], "prst") || (ln === "cxnSp" ? "line" : "rect");
          let fill = null, line = null, lw = 1;
          if (spPr && kid(spPr, "solidFill")) fill = color(kid(spPr, "solidFill"));
          else if (spPr && kid(spPr, "gradFill")) fill = color(desc(spPr, "gs")[0]);
          else if (!(spPr && kid(spPr, "noFill")) && style && +at(kid(style, "fillRef"), "idx") > 0) fill = color(kid(style, "fillRef"));
          const lnEl = spPr && kid(spPr, "ln");
          if (lnEl && kid(lnEl, "solidFill")) line = color(kid(lnEl, "solidFill"));
          else if (!(lnEl && kid(lnEl, "noFill")) && style && +at(kid(style, "lnRef"), "idx") > 0) line = color(kid(style, "lnRef"));
          if (lnEl && at(lnEl, "w")) lw = Math.max(1, +at(lnEl, "w") * scale);
          const path = new Path2D();
          if (geom === "ellipse") path.ellipse(X + Wd / 2, Y + Ht / 2, Math.abs(Wd / 2), Math.abs(Ht / 2), 0, 0, Math.PI * 2);
          else if (geom === "line" || /Connector/.test(geom)) { path.moveTo(X, Y); path.lineTo(X + Wd, Y + Ht); fill = null; }
          else if (geom === "roundRect") { const r = Math.min(Wd, Ht) * 0.1667; path.roundRect ? path.roundRect(X, Y, Wd, Ht, r) : path.rect(X, Y, Wd, Ht); }
          else if (geom === "triangle") { path.moveTo(X + Wd / 2, Y); path.lineTo(X + Wd, Y + Ht); path.lineTo(X, Y + Ht); path.closePath(); }
          else path.rect(X, Y, Wd, Ht);
          if (fill) { x.fillStyle = fill; x.fill(path); }
          if (line) { x.strokeStyle = line; x.lineWidth = lw; x.stroke(path); }
          const txBody = kid(sp, "txBody");
          if (txBody) {
            const fontRefCol = style ? color(kid(style, "fontRef")) : null;
            drawText(txBody, [kid(lph, "txBody"), kid(mph, "txBody")], ph, X, Y, Wd, Ht, fontRefCol);
          }
        }
      } finally { x.restore(); }
    }

    function lvlProps(chain, lvl) {
      // busca propiedades de párrafo y de texto en: forma → diseño → patrón → estilos del patrón
      const res = {};
      for (const src of chain) {
        if (!src) continue;
        const lp = src.localName && /Style$|lstStyle/.test(src.localName) ? kid(src, `lvl${lvl + 1}pPr`) : null;
        if (!lp) continue;
        for (const k of ["algn", "marL", "indent"]) if (res[k] == null && at(lp, k) != null) res[k] = at(lp, k);
        if (res.bu == null) { if (kid(lp, "buNone")) res.bu = ""; else if (kid(lp, "buChar")) res.bu = at(kid(lp, "buChar"), "char"); else if (kid(lp, "buAutoNum")) res.bu = "#"; }
        const dr = kid(lp, "defRPr");
        if (dr) {
          if (res.sz == null && at(dr, "sz")) res.sz = +at(dr, "sz") / 100;
          if (res.b == null && at(dr, "b") != null) res.b = at(dr, "b") === "1";
          if (res.i == null && at(dr, "i") != null) res.i = at(dr, "i") === "1";
          if (res.color == null && kid(dr, "solidFill")) res.color = color(kid(dr, "solidFill"));
          if (res.font == null && kid(dr, "latin")) res.font = at(kid(dr, "latin"), "typeface");
        }
      }
      return res;
    }

    function drawText(txBody, inherited, ph, X, Y, Wd, Ht, fontRefCol) {
      const bodies = [txBody, ...inherited];
      const bodyPr = bodies.map((b) => kid(b, "bodyPr")).filter(Boolean);
      const bp = (k) => { for (const b of bodyPr) if (at(b, k) != null) return at(b, k); return null; };
      const lIns = (+(bp("lIns") ?? 91440)) * scale, rIns = (+(bp("rIns") ?? 91440)) * scale, tIns = (+(bp("tIns") ?? 45720)) * scale, bIns = (+(bp("bIns") ?? 45720)) * scale;
      const anchor = bp("anchor") || "t";
      const fit = bodyPr.map((b) => kid(b, "normAutofit")).find(Boolean);
      const fontScale = fit && at(fit, "fontScale") ? +at(fit, "fontScale") / 100000 : 1;
      const chain = [kid(txBody, "lstStyle"), ...inherited.map((b) => kid(b, "lstStyle")), txStyle(ph)];
      const isTitle = ph && (ph.type === "title" || ph.type === "ctrTitle");
      const boxW = Wd - lIns - rIns;
      const paras = [];
      let autoN = 0;
      for (const p of kids(txBody, "p")) {
        const pPr = kid(p, "pPr");
        const lvl = +at(pPr, "lvl") || 0;
        const L = lvlProps(chain, lvl);
        const nearColor = lvlProps(chain.slice(0, -1), lvl).color; // sin los estilos generales del patrón
        // propiedades directas del párrafo
        const P = { ...L };
        if (pPr) { for (const k of ["algn", "marL", "indent"]) if (at(pPr, k) != null) P[k] = at(pPr, k); if (kid(pPr, "buNone")) P.bu = ""; else if (kid(pPr, "buChar")) P.bu = at(kid(pPr, "buChar"), "char"); else if (kid(pPr, "buAutoNum")) P.bu = "#"; }
        if (!ph || isTitle || ph.type === "subTitle" || ph.type === "ctrTitle") { if (!pPr || (!kid(pPr, "buChar") && !kid(pPr, "buAutoNum"))) P.bu = ""; }
        const baseSz = (P.sz || (isTitle ? 44 : ph ? 28 : 18)) * fontScale;
        const runs = [];
        for (const r of kids(p)) {
          if (r.localName === "br") { runs.push({ br: true }); continue; }
          if (r.localName !== "r" && r.localName !== "fld") continue;
          const rPr = kid(r, "rPr");
          const t = kid(r, "t")?.textContent ?? "";
          let face = (rPr && kid(rPr, "latin") && at(kid(rPr, "latin"), "typeface")) || P.font || (isTitle ? "+mj-lt" : "+mn-lt");
          face = face === "+mj-lt" ? fonts.mj : face === "+mn-lt" ? fonts.mn : face;
          runs.push({ text: t, sz: (rPr && at(rPr, "sz") ? +at(rPr, "sz") / 100 * fontScale : baseSz), b: rPr && at(rPr, "b") != null ? at(rPr, "b") === "1" : !!P.b, i: rPr && at(rPr, "i") != null ? at(rPr, "i") === "1" : !!P.i,
            color: (rPr && kid(rPr, "solidFill") && color(kid(rPr, "solidFill"))) || nearColor || fontRefCol || P.color || null, face, u: rPr && at(rPr, "u") && at(rPr, "u") !== "none" });
        }
        const endSz = (() => { const e = kid(p, "endParaRPr"); return e && at(e, "sz") ? +at(e, "sz") / 100 * fontScale : baseSz; })();
        const txt = runs.filter((r) => !r.br).map((r) => r.text).join("");
        if (txt.trim()) allText.push(txt);
        if (P.bu === "#") P.bu = ++autoN + ".";
        paras.push({ P, runs, endSz, lvl });
      }
      // maquetación
      const tx1 = color({ localName: "schemeClr", attributes: [{ localName: "val", value: "tx1" }], childNodes: [] }) || "#000";
      const lines = [];
      for (const { P, runs, endSz } of paras) {
        const marL = (+(P.marL ?? 0)) * scale, indent = (+(P.indent ?? 0)) * scale;
        const words = [];
        for (const r of runs) {
          if (r.br) { words.push({ br: true }); continue; }
          for (const part of r.text.split(/(\s+)/)) if (part) words.push({ ...r, text: part, space: /^\s+$/.test(part) });
        }
        let line = { items: [], w: 0, h: 0, P, first: true, marL, indent }, x0 = marL + indent;
        const flush = () => { if (!line.h) line.h = endSz * 1.2 * scale * EMU_PT; lines.push(line); line = { items: [], w: 0, h: 0, P, first: false, marL, indent }; x0 = marL; };
        for (const w of words) {
          if (w.br) { flush(); continue; }
          const px = w.sz * EMU_PT * scale;
          x.font = `${w.i ? "italic " : ""}${w.b ? "bold " : ""}${px}px "${w.face || "Calibri"}", Calibri, Carlito, Arial, sans-serif`;
          const ww = x.measureText(w.text).width;
          if (!w.space && line.items.length && x0 + line.w + ww > boxW) { while (line.items.length && line.items[line.items.length - 1].space) line.w -= line.items.pop().w; flush(); }
          if (w.space && !line.items.length) continue;
          line.items.push({ ...w, w: ww, px, font: x.font }); line.w += ww; line.h = Math.max(line.h, px * 1.2);
        }
        flush();
        lines[lines.length - 1].last = true;
      }
      const total = lines.reduce((s, l) => s + l.h, 0) + paras.length * 0;
      let yy = Y + tIns;
      const avail = Ht - tIns - bIns;
      if (anchor === "ctr") yy = Y + tIns + (avail - total) / 2;
      else if (anchor === "b") yy = Y + Ht - bIns - total;
      x.textBaseline = "alphabetic";
      for (const l of lines) {
        const algn = l.P.algn || "l";
        const startX = X + lIns + (l.first ? l.marL + l.indent : l.marL);
        let xx = startX;
        const lw = l.w;
        if (algn === "ctr") xx = X + lIns + l.marL + (boxW - l.marL - lw) / 2;
        else if (algn === "r") xx = X + Wd - rIns - lw;
        const base = yy + l.h * 0.8;
        if (l.first && l.P.bu && l.items.length) {
          const f = l.items[0];
          x.font = f.font; x.fillStyle = f.color || tx1;
          x.fillText(l.P.bu === "" ? "" : l.P.bu, X + lIns + l.marL + l.indent, base);
          if (algn === "l") xx = X + lIns + l.marL;
        }
        for (const it of l.items) {
          x.font = it.font; x.fillStyle = it.color || tx1;
          x.fillText(it.text, xx, base);
          if (it.u) x.fillRect(xx, base + it.px * 0.1, it.w, Math.max(1, it.px * 0.06));
          xx += it.w;
        }
        yy += l.h;
      }
    }

    function drawTable(tbl, X, Y, Wd) {
      const cols = desc(kid(tbl, "tblGrid"), "gridCol").map((g) => +at(g, "w") * scale);
      const tblPr = kid(tbl, "tblPr");
      const styled = tblPr && desc(tblPr, "tableStyleId").length;
      const acc = color({ localName: "schemeClr", attributes: [{ localName: "val", value: "accent1" }], childNodes: [] }) || "rgba(68,114,196,1)";
      const mix = (k) => { const m = /rgba\((\d+),(\d+),(\d+)/.exec(acc); return m ? `rgb(${[1, 2, 3].map((i) => Math.round(255 - (255 - +m[i]) * k)).join(",")})` : "#eee"; };
      let yy = Y, ri = 0;
      for (const tr of kids(tbl, "tr")) {
        const head = styled && at(tblPr, "firstRow") === "1" && ri === 0;
        const band = styled && !head ? ((ri - (at(tblPr, "firstRow") === "1" ? 1 : 0)) % 2 === 0 ? mix(0.25) : mix(0.12)) : null;
        ri++;
        const rh = +at(tr, "h") * scale;
        let xx = X, maxH = rh;
        const cells = kids(tr, "tc");
        // primero calcula la altura necesaria
        cells.forEach((tc, k) => {
          const txt = desc(tc, "p").map((p) => desc(p, "t").map((t) => t.textContent).join("")).join("\n");
          const rPr = desc(tc, "rPr")[0];
          const px = (rPr && at(rPr, "sz") ? +at(rPr, "sz") / 100 : 18) * EMU_PT * scale;
          x.font = `${px}px Calibri, Carlito, Arial, sans-serif`;
          const lines = wrapText(txt, (cols[k] || 100) - 16);
          tc._lines = lines; tc._px = px; tc._b = rPr && at(rPr, "b") === "1";
          maxH = Math.max(maxH, lines.length * px * 1.25 + 12);
        });
        cells.forEach((tc, k) => {
          const cw = cols[k] || 100;
          const tcPr = kid(tc, "tcPr");
          const fill = tcPr && kid(tcPr, "solidFill") ? color(kid(tcPr, "solidFill")) : head ? acc : band;
          if (fill) { x.fillStyle = fill; x.fillRect(xx, yy, cw, maxH); }
          x.strokeStyle = styled ? "#fff" : "rgba(0,0,0,.35)"; x.lineWidth = styled ? 2 : 1; x.strokeRect(xx, yy, cw, maxH);
          const rPr = desc(tc, "rPr")[0];
          x.fillStyle = (rPr && kid(rPr, "solidFill") && color(kid(rPr, "solidFill"))) || (head ? "#fff" : "#000");
          x.font = `${tc._b || head ? "bold " : ""}${tc._px}px Calibri, Carlito, Arial, sans-serif`;
          tc._lines.forEach((t, i) => x.fillText(t, xx + 8, yy + 6 + (i + 0.85) * tc._px * 1.25));
          xx += cw;
        });
        yy += maxH;
      }
    }
    function wrapText(t, maxW) {
      const out = [];
      for (const para of String(t).split("\n")) {
        let cur = "";
        for (const w of para.split(/\s+/)) { const tt = cur ? cur + " " + w : w; if (x.measureText(tt).width > maxW && cur) { out.push(cur); cur = w; } else cur = tt; }
        out.push(cur);
      }
      return out;
    }

    const ident = { x: (v) => v * scale, y: (v) => v * scale, sx: 1, sy: 1 };
    // formas del patrón y del diseño que no son marcadores (logotipos, barras…), luego la diapositiva
    const showMaster = at(slide.doc.documentElement, "showMasterSp") !== "0" && (!layout || at(layout.doc.documentElement, "showMasterSp") !== "0");
    for (const part of [showMaster ? master : null, layout]) {
      if (!part) continue;
      const tree = desc(part.doc, "spTree")[0];
      for (const sp of kids(tree)) if (!phOf(sp)) await drawShape(sp, part, ident);
    }
    const tree = desc(slide.doc, "spTree")[0];
    for (const sp of kids(tree)) await drawShape(sp, slide, ident);
    const jpg = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
    out.push({ jpeg: new Uint8Array(await jpg.arrayBuffer()), w: W, h: H, pw: SW / EMU_PT, ph: SH / EMU_PT });
    allText.push("\f");
  }
  if (!out.length) throw new Error("La presentación no tiene diapositivas.");
  return { slides: out, text: allText.join("\n").replace(/\n\f\n?/g, "\n\n").trim() };
}
