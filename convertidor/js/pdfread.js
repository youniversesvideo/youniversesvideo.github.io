// Lectura de PDF con pdf.js: desde el repositorio de GitHub (si está configurado en archivos.js) o desde esta web.
import { REMOTO, conRespaldo } from "../../archivos.js";
const LOCAL = new URL("../vendor/pdfjs/", import.meta.url).href;
let VENDOR = LOCAL;
let loading = null;

export async function pdfjs() {
  if (!loading) loading = conRespaldo((base) => import(base + "pdf.min.mjs").then((lib) => {
    VENDOR = base;
    lib.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
    return lib;
  }), REMOTO && REMOTO + "pdfjs/", LOCAL).catch((e) => { loading = null; throw new Error("No se pudo cargar el lector de PDF (" + (e.message || e) + ")."); });
  return loading;
}

export async function openPdf(file, password) {
  const lib = await pdfjs();
  try {
    return await lib.getDocument({
      data: new Uint8Array(await file.arrayBuffer()), password,
      standardFontDataUrl: VENDOR + "standard_fonts/", cMapUrl: LOCAL + "cmaps/", cMapPacked: true,
      wasmUrl: VENDOR + "wasm/", iccUrl: VENDOR + "iccs/", isEvalSupported: false, enableScripting: false,
    }).promise;
  } catch (e) {
    if (e && e.name === "PasswordException") throw new Error("Este PDF tiene contraseña. Quítala primero en la pestaña PDF → «Quitar contraseña».");
    throw new Error("No se pudo leer el PDF: puede que esté dañado.");
  }
}

/** Texto editable: reconstruye líneas, párrafos y títulos a partir de la posición del texto. */
export async function pdfToBlocks(file, onPage = () => {}) {
  const pdf = await openPdf(file);
  const blocks = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    onPage(p, pdf.numPages);
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items.filter((it) => it.str !== undefined).map((it) => ({ s: it.str, x: it.transform[4], y: it.transform[5], h: Math.abs(it.transform[3]) || it.height || 10, w: it.width, eol: it.hasEOL }));
    if (!items.length) { if (p < pdf.numPages) blocks.push({ type: "pagebreak" }); continue; }
    // Agrupa en líneas por altura (y) parecida
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const ln = lines.find((l) => Math.abs(l.y - it.y) < Math.max(2, it.h * 0.35));
      if (ln) ln.items.push(it); else lines.push({ y: it.y, items: [it] });
    }
    lines.sort((a, b) => b.y - a.y);
    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);
      let text = "", lastEnd = null;
      for (const it of l.items) {
        if (lastEnd !== null && it.x - lastEnd > it.h * 0.15 && !text.endsWith(" ") && !it.s.startsWith(" ")) text += " ";
        text += it.s; lastEnd = it.x + it.w;
      }
      l.text = text.replace(/[\ue000-\uf8ff\uf0b7]/g, "•").replace(/\s+/g, " ").trim();
      l.right = lastEnd;
      l.h = Math.max(...l.items.map((i) => i.h));
      l.x = l.items[0].x;
    }
    const maxRight = Math.max(...lines.map((l) => l.right || 0));
    const sizes = lines.map((l) => l.h).sort((a, b) => a - b);
    const body = sizes[Math.floor(sizes.length / 2)] || 10;
    // Une líneas en párrafos según el espacio entre ellas
    let para = null;
    const push = () => { if (para && para.text.trim()) blocks.push(para.level ? { type: "h", level: para.level, runs: [{ text: para.text.trim() }] } : { type: para.li ? "li" : "p", runs: [{ text: para.text.trim() }] }); para = null; };
    let prev = null;
    for (const l of lines) {
      if (!l.text) continue;
      const level = l.h > body * 1.6 ? 1 : l.h > body * 1.25 ? 2 : 0;
      const gap = prev ? prev.y - l.y : 0;
      const bullet = /^[•·▪●◦\-–]\s+/.test(l.text) || /^\d+[.)]\s+/.test(l.text);
      // también empieza párrafo si la línea anterior acababa corta o cambia la sangría
      const shortPrev = prev && prev.right < maxRight * 0.72;
      const indentChange = prev && !(para && para.li) && Math.abs(l.x - prev.x) > body * 1.5;
      const newPara = !para || level !== para.level || level > 0 || bullet || gap > prev.h * 1.75 || shortPrev || indentChange;
      if (newPara) {
        push();
        if (bullet && !level) { para = { text: l.text.replace(/^[•·▪●◦\-–]\s+/, ""), level: 0, li: true }; prev = l; continue; }
        para = { text: l.text, level };
      } else para.text = para.text.endsWith("-") ? para.text.slice(0, -1) + l.text : para.text + " " + l.text;
      prev = l;
    }
    push();
    if (p < pdf.numPages) blocks.push({ type: "pagebreak" });
  }
  return blocks;
}

/** Aspecto exacto: cada página como imagen. */
export async function pdfToImages(file, { scale = 2, quality = 0.88, type = "image/jpeg", onPage = () => {} } = {}) {
  const pdf = await openPdf(file);
  const out = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    onPage(p, pdf.numPages);
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale });
    const c = document.createElement("canvas");
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const blob = await new Promise((r) => c.toBlob(r, type, quality));
    const pt = page.getViewport({ scale: 1 });
    out.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), blob, w: c.width, h: c.height, pw: pt.width, ph: pt.height });
    page.cleanup(); c.width = c.height = 0;
  }
  return out;
}
