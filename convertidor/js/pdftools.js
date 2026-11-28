// Herramientas de PDF con pdf-lib: unir, separar, comprimir y contraseñas.
// pdf-lib se descarga del repositorio de GitHub (si está configurado en archivos.js) o, si no, de esta web.
import { REMOTO, conRespaldo } from "../../archivos.js";
import { openSecurity, makeSecurity, mapStrings, hexOf } from "./pdfcrypt.js";
import { pdfToImages } from "./pdfread.js";
import { pdfFromImages } from "./pdfwrite.js";
const L = await conRespaldo((url) => import(url), REMOTO && REMOTO + "pdf-lib/pdf-lib.esm.min.js", new URL("../vendor/pdf-lib.esm.min.js", import.meta.url).href);

const { PDFDocument, PDFParser, PDFRawStream, PDFName, PDFNumber, PDFArray, PDFDict, PDFRef, PDFHexString, PDFObjectStreamParser, PDFXRefStreamParser, decodePDFRawStream } = L;
const N = (s) => PDFName.of(s);
const ENDOBJ = [101, 110, 100, 111, 98, 106];

export class PasswordError extends Error {}

// ---------------------------------------------------------------- lectura con descifrado
// pdf-lib no sabe descifrar: se intercepta la lectura de cada objeto para descifrarlo antes
// de que se procesen los flujos de objetos comprimidos.
let hook = null; // { scan: true } o { sec, encRef }
const original = PDFParser.prototype.parseIndirectObject;
PDFParser.prototype.parseIndirectObject = async function () {
  if (!hook) return original.call(this);
  const ref = this.parseIndirectObjectHeader();
  this.skipWhitespaceAndComments();
  let object = this.parseObject();
  this.skipWhitespaceAndComments();
  this.matchKeyword(ENDOBJ);
  const type = object instanceof PDFRawStream ? object.dict.lookup(N("Type")) : null;
  if (type === N("XRef")) { PDFXRefStreamParser.forStream(object).parseIntoContext(); return ref; }
  if (hook.sec && ref !== hook.encRef) object = await decryptObject(ref, object, hook.sec);
  if (type === N("ObjStm") && !hook.scan) { await PDFObjectStreamParser.forStream(object, this.shouldWaitForTick).parseIntoContext(); return ref; }
  this.context.assign(ref, object);
  return ref;
};

async function decryptObject(ref, obj, sec) {
  if (obj instanceof PDFRawStream) {
    await mapStrings(obj.dict, (b) => sec.decryptString(ref, b), L);
    const type = obj.dict.lookup(N("Type"));
    if (type === N("Metadata") && !sec.encryptMetadata) return obj;
    return PDFRawStream.of(obj.dict, await sec.decryptStream(ref, obj.contents));
  }
  return mapStrings(obj, (b) => sec.decryptString(ref, b), L);
}

const isEncryptedError = (e) => e && (e.name === "EncryptedPDFError" || /encrypted/i.test(e.message || ""));

/** Abre un PDF; si tiene contraseña, lo descifra con la indicada (o vacía, para los que solo tienen restricciones). */
export async function loadPdf(file, password = "") {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return { doc: await PDFDocument.load(bytes, { updateMetadata: false }), wasEncrypted: false };
  } catch (e) {
    // un PDF cifrado con objetos comprimidos puede fallar antes de avisar de que está cifrado
    if (!isEncryptedError(e) && !/\/Encrypt\b/.test(new TextDecoder("latin1").decode(bytes))) throw new Error(`«${file.name}» no parece un PDF válido o está dañado.`);
  }
  // 1) lectura rápida para encontrar /Encrypt e /ID
  let ctx;
  hook = { scan: true };
  try { ctx = await PDFParser.forBytesWithOptions(bytes, Infinity, false, false).parseDocument(); }
  finally { hook = null; }
  const encRef = ctx.trailerInfo.Encrypt;
  const enc = ctx.lookup(encRef);
  if (!(enc instanceof PDFDict)) throw new Error(`«${file.name}» no parece un PDF válido o está dañado.`);
  const idArr = ctx.lookup(ctx.trailerInfo.ID);
  const id0 = idArr instanceof PDFArray && idArr.size() ? ctx.lookup(idArr.get(0)).asBytes() : new Uint8Array(0);
  const sec = await openSecurity(enc, id0, password, L);
  if (!sec) throw new PasswordError(password ? "La contraseña no es correcta." : "Este PDF tiene contraseña.");
  // 2) lectura completa descifrando
  let doc;
  hook = { sec, encRef: encRef instanceof PDFRef ? encRef : null };
  try { doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false }); }
  finally { hook = null; }
  if (doc.context.trailerInfo.Encrypt instanceof PDFRef) doc.context.delete(doc.context.trailerInfo.Encrypt);
  doc.context.trailerInfo.Encrypt = undefined;
  return { doc, wasEncrypted: true };
}

async function loadOrAsk(file) {
  try { return (await loadPdf(file)).doc; }
  catch (e) {
    if (e instanceof PasswordError) throw new Error(`«${file.name}» tiene contraseña. Quítala primero con «Quitar contraseña».`);
    throw e;
  }
}

const toBlob = (bytes) => new Blob([bytes], { type: "application/pdf" });
const save = async (doc, opts = {}) => toBlob(await doc.save({ updateFieldAppearances: false, addDefaultPage: false, ...opts }));

// ---------------------------------------------------------------- unir y separar
export async function mergePdfs(files, onFile = () => {}) {
  const out = await PDFDocument.create();
  for (let i = 0; i < files.length; i++) {
    onFile(i, "Añadiendo…");
    const src = await loadOrAsk(files[i]);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
    onFile(i, `Añadido · ${pages.length} pág.`);
  }
  out.setProducer("YOUNIVERSES"); out.setCreator("YOUNIVERSES");
  return save(out);
}

/** "1-3, 5, 8-" → [[0,1,2],[4],[7,…]] (índices desde 0). */
export function parseRanges(text, total) {
  const groups = [];
  for (const part of String(text).split(/[,;]+/)) {
    const t = part.trim(); if (!t) continue;
    const m = /^(\d*)\s*[-–]\s*(\d*)$/.exec(t) || /^(\d+)$/.exec(t);
    if (!m) throw new Error(`No entiendo «${t}». Escribe páginas como 1-3, 5, 8-10.`);
    let a = m[1] ? +m[1] : 1, b = m.length > 2 ? (m[2] ? +m[2] : total) : a;
    if (a > b) [a, b] = [b, a];
    a = Math.max(1, a); b = Math.min(total, b);
    if (a > total) continue;
    groups.push(Array.from({ length: b - a + 1 }, (_, k) => a - 1 + k));
  }
  if (!groups.length) throw new Error(`Ninguna de esas páginas existe: el PDF tiene ${total}.`);
  return groups;
}

export async function splitPdf(file, { mode = "each", ranges = "" }, onProgress = () => {}) {
  const src = await loadOrAsk(file);
  const total = src.getPageCount();
  const base = file.name.replace(/\.pdf$/i, "");
  let groups;
  if (mode === "each") groups = src.getPageIndices().map((i) => [i]);
  else {
    groups = parseRanges(ranges, total);
    if (mode === "extract") groups = [[...new Set(groups.flat())]];
  }
  const label = (g) => (g.length === 1 ? `pag-${g[0] + 1}` : g.every((v, k) => !k || v === g[k - 1] + 1) ? `pags-${g[0] + 1}-${g[g.length - 1] + 1}` : `seleccion-${g.length}-pags`);
  const out = [];
  for (let k = 0; k < groups.length; k++) {
    onProgress((k + 1) / groups.length);
    const doc = await PDFDocument.create();
    (await doc.copyPages(src, groups[k])).forEach((p) => doc.addPage(p));
    out.push({ blob: await save(doc), name: `${base}-${label(groups[k])}.pdf` });
  }
  return { results: out, total };
}

// ---------------------------------------------------------------- contraseñas
export async function removePassword(file, password) {
  let res;
  try { res = await loadPdf(file, password); }
  catch (e) { if (e instanceof PasswordError) throw new Error(password ? "La contraseña no es correcta." : "Este PDF pide contraseña para abrirse: escríbela arriba."); throw e; }
  if (!res.wasEncrypted) throw new Error("Este PDF no tiene contraseña.");
  return save(res.doc);
}

export async function addPassword(file, password) {
  if (!password) throw new Error("Escribe la contraseña.");
  let doc;
  try { ({ doc } = await loadPdf(file)); }
  catch (e) { if (e instanceof PasswordError) throw new Error("Este PDF ya tiene contraseña. Quítala primero si quieres cambiarla."); throw e; }
  const ctx = doc.context;
  const sec = await makeSecurity(password, password, L, ctx);
  // cifra cadenas y flujos de todos los objetos
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream || obj.constructor.name === "PDFContentStream" || obj instanceof L.PDFStream) {
      const raw = obj instanceof PDFRawStream ? obj : PDFRawStream.of(obj.dict, obj.getContents());
      await mapStrings(raw.dict, sec.encrypt, L);
      ctx.assign(ref, PDFRawStream.of(raw.dict, await sec.encrypt(raw.contents)));
    } else {
      const n = await mapStrings(obj, sec.encrypt, L);
      if (n !== obj) ctx.assign(ref, n);
    }
  }
  ctx.trailerInfo.Encrypt = ctx.register(sec.dict);
  const id = PDFHexString.of(hexOf(crypto.getRandomValues(new Uint8Array(16))));
  const prev = ctx.lookup(ctx.trailerInfo.ID);
  ctx.trailerInfo.ID = ctx.obj([prev instanceof PDFArray && prev.size() ? prev.get(0) : id, id]);
  return save(doc, { useObjectStreams: false });
}

// ---------------------------------------------------------------- comprimir
async function deflate(bytes) {
  const cs = new CompressionStream("deflate");
  const out = new Response(new Blob([bytes]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

export const COMPRESS_LEVELS = {
  media: { label: "Recomendada", max: 2000, q: 0.72 },
  fuerte: { label: "Fuerte", max: 1400, q: 0.55 },
  maxima: { label: "Máxima (páginas como imagen)", dpi: 110, q: 0.6 },
};

export async function compressPdf(file, level = "media", onProgress = () => {}) {
  const L2 = COMPRESS_LEVELS[level];
  if (L2.dpi) {
    const pages = await pdfToImages(file, { scale: L2.dpi / 72, quality: L2.q, onPage: (p, n) => onProgress(p / n) });
    return pdfFromImages(pages, { page: "fit" });
  }
  const doc = await loadOrAsk(file);
  const ctx = doc.context;
  const objs = ctx.enumerateIndirectObjects();
  // máscaras de transparencia: no se tocan (deben seguir en escala de grises)
  const masks = new Set();
  for (const [, o] of objs) if (o instanceof PDFRawStream) { const m = o.dict.get(N("SMask")); if (m instanceof PDFRef) masks.add(m); }
  let done = 0;
  for (const [ref, obj] of objs) {
    done++; if (done % 20 === 0) onProgress(done / objs.length);
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.lookup(N("Subtype")) !== N("Image")) {
      // flujos sin comprimir (texto de páginas, fuentes…): se comprimen sin pérdida
      if (!d.has(N("Filter")) && obj.contents.length > 256 && d.lookup(N("Type")) !== N("Metadata")) {
        try { const z = await deflate(obj.contents); if (z.length < obj.contents.length) { d.set(N("Filter"), N("FlateDecode")); ctx.assign(ref, PDFRawStream.of(d, z)); } } catch {}
      }
      continue;
    }
    try {
      const nb = await recompressImage(ref, obj, L2, masks, ctx);
      if (nb) ctx.assign(ref, nb);
    } catch { /* si una imagen no se puede tratar, se deja como estaba */ }
  }
  onProgress(1);
  return save(doc, { useObjectStreams: true });
}

async function recompressImage(ref, obj, lvl, masks, ctx) {
  const d = obj.dict;
  if (masks.has(ref) || d.has(N("Mask")) || d.has(N("Decode")) || d.lookup(N("ImageMask"))) return null;
  const w = d.lookup(N("Width"), PDFNumber).asNumber(), h = d.lookup(N("Height"), PDFNumber).asNumber();
  const bpc = d.lookup(N("BitsPerComponent"));
  if (!bpc || bpc.asNumber() !== 8 || w * h < 40000) return null;
  const f0 = d.lookup(N("Filter"));
  const filters = f0 instanceof PDFArray ? Array.from({ length: f0.size() }, (_, k) => f0.lookup(k)) : f0 ? [f0] : [];
  const SIMPLE = ["ASCII85Decode", "ASCIIHexDecode", "FlateDecode", "LZWDecode", "RunLengthDecode"].map(N);
  const last = filters[filters.length - 1];
  const pre = last === N("DCTDecode") ? filters.slice(0, -1) : filters;
  if (!pre.every((f) => SIMPLE.includes(f))) return null;
  const filter = last === N("DCTDecode") ? last : filters.length ? N("FlateDecode") : null;
  let cs = d.lookup(N("ColorSpace")), comps = 0;
  if (cs === N("DeviceRGB")) comps = 3;
  else if (cs === N("DeviceGray")) comps = 1;
  else if (cs instanceof PDFArray && cs.lookup(0) === N("ICCBased")) { const s = cs.lookup(1); const n = s && s.dict.lookup(N("N")); comps = n ? n.asNumber() : 0; }
  if (comps !== 1 && comps !== 3) return null;
  let source;
  // quita las capas de codificación sencillas (ASCII85, Flate…) para llegar al JPEG o a los píxeles
  const unwrap = (fs) => {
    if (!fs.length) return obj.contents;
    const td = obj.dict.clone(ctx); td.set(N("Filter"), ctx.obj(fs)); td.delete(N("DecodeParms"));
    return decodePDFRawStream(PDFRawStream.of(td, obj.contents)).decode();
  };
  if (filter === N("DCTDecode")) source = await createImageBitmap(new Blob([unwrap(pre)], { type: "image/jpeg" }));
  else if (filter === N("FlateDecode") || !filters.length) {
    const parms = d.lookup(N("DecodeParms"));
    const pd = parms instanceof PDFArray ? parms.lookup(parms.size() - 1) : parms;
    if (pd instanceof PDFDict && pd.lookup(N("Predictor")) && pd.lookup(N("Predictor")).asNumber() > 1) return null;
    const raw = unwrap(pre);
    if (raw.length < w * h * comps) return null;
    const img = new ImageData(w, h);
    for (let i = 0, j = 0; i < w * h; i++, j += comps) {
      const r = raw[j], g = comps === 3 ? raw[j + 1] : r, b = comps === 3 ? raw[j + 2] : r;
      img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = 255;
    }
    source = await createImageBitmap(img);
  } else return null;
  const k = Math.min(1, lvl.max / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = "high";
  x.drawImage(source, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", lvl.q));
  const jpeg = new Uint8Array(await blob.arrayBuffer());
  c.width = c.height = 0;
  if (jpeg.length > obj.contents.length * 0.9) return null;
  d.set(N("Width"), PDFNumber.of(Math.round(w * k))); d.set(N("Height"), PDFNumber.of(Math.round(h * k)));
  d.set(N("Filter"), N("DCTDecode")); d.set(N("ColorSpace"), N("DeviceRGB")); d.set(N("BitsPerComponent"), PDFNumber.of(8));
  d.delete(N("DecodeParms"));
  return PDFRawStream.of(d, jpeg);
}

export async function pageCount(file) { return (await loadOrAsk(file)).getPageCount(); }

// ---------------------------------------------------------------- organizar, numerar, marca de agua
/** pages: [{ i, rot }] en el orden final (rot en grados, múltiplo de 90). */
export async function organizePdf(file, pages) {
  if (!pages.length) throw new Error("No queda ninguna página.");
  const src = await loadOrAsk(file);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, pages.map((p) => p.i));
  copied.forEach((pg, k) => {
    const r = ((pg.getRotation().angle + pages[k].rot) % 360 + 360) % 360;
    pg.setRotation(L.degrees(r));
    out.addPage(pg);
  });
  return save(out);
}

// Coloca texto en coordenadas «como se ve» la página (teniendo en cuenta /Rotate y el recorte).
function placer(page) {
  const box = page.getCropBox ? page.getCropBox() : { x: 0, y: 0, ...page.getSize() };
  const r = ((page.getRotation().angle % 360) + 360) % 360;
  const { x: ox, y: oy, width: w, height: hgt } = box;
  const W = r % 180 ? hgt : w, H = r % 180 ? w : hgt;
  const map = (vx, vy) => {
    if (r === 90) return [ox + w - vy, oy + vx];
    if (r === 180) return [ox + w - vx, oy + hgt - vy];
    if (r === 270) return [ox + vy, oy + hgt - vx];
    return [ox + vx, oy + vy];
  };
  return { W, H, rot: r, draw(text, vx, vy, { angle = 0, ...opts }) { const [x, y] = map(vx, vy); page.drawText(text, { ...opts, x, y, rotate: L.degrees(r + angle) }); } };
}
// Las fuentes estándar solo tienen caracteres de Europa occidental.
function safeText(font, text) { return [...text].map((c) => { try { font.encodeText(c); return c; } catch { return "?"; } }).join(""); }
const hexRgb = (hex) => { const n = parseInt(hex.replace("#", ""), 16); return L.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };

export async function numberPages(file, { pos = "bc", format = "n", start = 1, size = 11, skipFirst = false, lang = "es" } = {}) {
  const W = lang === "en" ? { pag: "Page", de: "of" } : { pag: "Página", de: "de" };
  const doc = await loadOrAsk(file);
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const pages = doc.getPages(), total = pages.length;
  pages.forEach((page, k) => {
    if (skipFirst && k === 0) return;
    const n = start + k - (skipFirst ? 1 : 0), last = start + total - 1 - (skipFirst ? 1 : 0);
    const text = safeText(font, format === "n" ? String(n) : format === "pag" ? `${W.pag} ${n}` : format === "of" ? `${n} / ${last}` : `${W.pag} ${n} ${W.de} ${last}`);
    const P = placer(page), tw = font.widthOfTextAtSize(text, size), m = Math.max(18, Math.min(P.W, P.H) * 0.04);
    const vx = pos[1] === "l" ? m : pos[1] === "r" ? P.W - m - tw : (P.W - tw) / 2;
    const vy = pos[0] === "t" ? P.H - m - size : m;
    P.draw(text, vx, vy, { font, size, color: L.rgb(0.2, 0.2, 0.2) });
  });
  return save(doc);
}

export async function watermarkPdf(file, { text = "CONFIDENCIAL", size = 0, opacity = 0.18, color = "#d0021b", diagonal = true, bold = true } = {}) {
  if (!text.trim()) throw new Error("Escribe el texto de la marca de agua.");
  const doc = await loadOrAsk(file);
  const font = await doc.embedFont(bold ? L.StandardFonts.HelveticaBold : L.StandardFonts.Helvetica);
  const t = safeText(font, text.trim());
  for (const page of doc.getPages()) {
    const P = placer(page);
    const ang = diagonal ? Math.atan2(P.H, P.W) : 0;
    const span = diagonal ? Math.hypot(P.W, P.H) * 0.75 : P.W * 0.8;
    const sz = size || Math.max(12, Math.min(160, span / Math.max(1, font.widthOfTextAtSize(t, 1))));
    const tw = font.widthOfTextAtSize(t, sz), th = sz * 0.7;
    const cx = P.W / 2, cy = P.H / 2, c = Math.cos(ang), s = Math.sin(ang);
    const vx = cx - (tw / 2) * c + (th / 2) * s, vy = cy - (tw / 2) * s - (th / 2) * c;
    P.draw(t, vx, vy, { font, size: sz, color: hexRgb(color), opacity, angle: (ang * 180) / Math.PI });
  }
  return save(doc);
}
