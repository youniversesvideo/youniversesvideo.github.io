// Imágenes: decodificar con el navegador y codificar a PNG, JPG, WebP, AVIF, GIF, TIFF, BMP, ICO o SVG.
export async function decodeImage(file) {
  if (/svg/i.test(file.type) || /\.svg$/i.test(file.name)) return decodeSvg(file);
  try { return await createImageBitmap(file); } catch {}
  if (/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) return decodeHeic(file);
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    return img;
  } catch { throw new Error(`Este navegador no puede abrir «${file.name}».`); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

// HEIC/HEIF (fotos de iPhone): Safari las abre solo; en el resto se usa heic2any (jsDelivr) la primera vez.
let heicLib = null;
async function decodeHeic(file) {
  try { const img = new Image(); img.src = URL.createObjectURL(file); await img.decode(); return img; } catch {}
  if (!heicLib) heicLib = new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js";
    s.onload = () => res(window.heic2any); s.onerror = () => { heicLib = null; rej(new Error("Para abrir fotos HEIC hace falta conexión a internet la primera vez" + (window.claude ? " (dentro de claude.ai no está disponible: usa youniversesvideo.netlify.app/convertidor)." : "."))); };
    document.head.append(s);
  });
  const heic2any = await heicLib;
  let out;
  try { out = await heic2any({ blob: file, toType: "image/png" }); }
  catch { throw new Error(`No se pudo abrir «${file.name}». Puede que sea una variante de HEIC no compatible.`); }
  return createImageBitmap(Array.isArray(out) ? out[0] : out);
}

// SVG: se dibuja a buena resolución (lado mayor de al menos 2048 px) para que no salga pixelado.
async function decodeSvg(file) {
  const text = await file.text();
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== "svg") throw new Error(`«${file.name}» no es un SVG válido.`);
  const num = (v) => { const m = /^\s*([\d.]+)\s*(px)?\s*$/.exec(v || ""); return m ? parseFloat(m[1]) : 0; };
  const vb = (svg.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
  let w = num(svg.getAttribute("width")), hh = num(svg.getAttribute("height"));
  if ((!w || !hh) && vb.length === 4 && vb[2] > 0 && vb[3] > 0) { if (w) hh = w * vb[3] / vb[2]; else if (hh) w = hh * vb[2] / vb[3]; else { w = vb[2]; hh = vb[3]; } }
  if (!w || !hh) { w = 1024; hh = 1024; }
  const k = Math.max(1, 2048 / Math.max(w, hh));
  const W = Math.round(w * k), H = Math.round(hh * k);
  svg.setAttribute("width", W); svg.setAttribute("height", H);
  if (vb.length !== 4) svg.setAttribute("viewBox", `0 0 ${w} ${hh}`);
  svg.setAttribute("preserveAspectRatio", svg.getAttribute("preserveAspectRatio") || "xMidYMid meet");
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
  try {
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    c.getContext("2d").drawImage(img, 0, 0, W, H);
    return c;
  } catch { throw new Error(`Este navegador no puede abrir «${file.name}».`); }
  finally { URL.revokeObjectURL(url); }
}

export function drawToCanvas(src, { maxSide = 0, bg = null } = {}) {
  const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
  const k = maxSide ? Math.min(1, maxSide / Math.max(sw, sh)) : 1;
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
  const x = c.getContext("2d");
  if (bg) { x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height); }
  x.imageSmoothingQuality = "high";
  x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));

const support = {};
export async function canEncode(type) {
  if (type in support) return support[type];
  const c = document.createElement("canvas"); c.width = c.height = 2;
  const b = await toBlob(c, type, 0.8);
  return (support[type] = !!b && b.type === type);
}

function bmp(c) {
  const { width: w, height: h } = c;
  const data = c.getContext("2d").getImageData(0, 0, w, h).data;
  const row = Math.ceil((w * 3) / 4) * 4, size = 54 + row * h;
  const out = new DataView(new ArrayBuffer(size));
  out.setUint16(0, 0x424d); out.setUint32(2, size, true); out.setUint32(10, 54, true);
  out.setUint32(14, 40, true); out.setInt32(18, w, true); out.setInt32(22, h, true); out.setUint16(26, 1, true); out.setUint16(28, 24, true);
  out.setUint32(34, row * h, true); out.setInt32(38, 2835, true); out.setInt32(42, 2835, true);
  for (let y = 0; y < h; y++) {
    let o = 54 + (h - 1 - y) * row;
    for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; const a = data[i + 3] / 255; out.setUint8(o++, data[i + 2] * a + 255 * (1 - a)); out.setUint8(o++, data[i + 1] * a + 255 * (1 - a)); out.setUint8(o++, data[i] * a + 255 * (1 - a)); }
  }
  return new Blob([out.buffer], { type: "image/bmp" });
}

async function ico(src) {
  // Icono cuadrado (PNG dentro de ICO) de 256 px como máximo.
  const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
  const size = Math.min(256, Math.max(sw, sh));
  const c = document.createElement("canvas"); c.width = c.height = size;
  const k = size / Math.max(sw, sh);
  c.getContext("2d").drawImage(src, (size - sw * k) / 2, (size - sh * k) / 2, sw * k, sh * k);
  const png = new Uint8Array(await (await toBlob(c, "image/png")).arrayBuffer());
  const head = new DataView(new ArrayBuffer(22));
  head.setUint16(2, 1, true); head.setUint16(4, 1, true);
  head.setUint8(6, size >= 256 ? 0 : size); head.setUint8(7, size >= 256 ? 0 : size);
  head.setUint16(10, 1, true); head.setUint16(12, 32, true); head.setUint32(14, png.length, true); head.setUint32(18, 22, true);
  return new Blob([head.buffer, png], { type: "image/x-icon" });
}

function tiff(c) {
  // TIFF sin compresión, RGBA, una sola tira.
  const { width: w, height: h } = c;
  const px = c.getContext("2d").getImageData(0, 0, w, h).data;
  const tags = [[256, 4, w], [257, 4, h], [258, 3, 4, "bps"], [259, 3, 1], [262, 3, 2], [273, 4, 0, "strip"], [277, 3, 4], [278, 4, h], [279, 4, px.length], [284, 3, 1], [338, 3, 2]];
  const ifd = 8, ifdLen = 2 + tags.length * 12 + 4, bps = ifd + ifdLen, strip = bps + 8;
  const out = new DataView(new ArrayBuffer(strip + px.length));
  out.setUint16(0, 0x4949); out.setUint16(2, 42, true); out.setUint32(4, ifd, true);
  out.setUint16(ifd, tags.length, true);
  tags.forEach(([tag, type, val, ref], i) => {
    const o = ifd + 2 + i * 12;
    out.setUint16(o, tag, true); out.setUint16(o + 2, type, true); out.setUint32(o + 4, ref === "bps" ? 4 : 1, true);
    if (ref === "bps") out.setUint32(o + 8, bps, true);
    else if (ref === "strip") out.setUint32(o + 8, strip, true);
    else if (type === 3) out.setUint16(o + 8, val, true); else out.setUint32(o + 8, val, true);
  });
  for (let i = 0; i < 4; i++) out.setUint16(bps + i * 2, 8, true);
  new Uint8Array(out.buffer, strip).set(px);
  return new Blob([out.buffer], { type: "image/tiff" });
}

function gif(c) {
  // GIF de 256 colores: paleta por corte de mediana + compresión LZW.
  const { width: w, height: h } = c;
  const px = c.getContext("2d").getImageData(0, 0, w, h).data;
  const n = w * h;
  let transparent = false;
  const hist = new Map();
  for (let i = 0; i < n; i++) {
    if (px[i * 4 + 3] < 128) { transparent = true; continue; }
    const k = ((px[i * 4] >> 3) << 10) | ((px[i * 4 + 1] >> 3) << 5) | (px[i * 4 + 2] >> 3);
    hist.set(k, (hist.get(k) || 0) + 1);
  }
  const maxColors = transparent ? 255 : 256;
  let boxes = [[...hist.entries()].map(([k, cnt]) => [k >> 10, (k >> 5) & 31, k & 31, cnt])];
  while (boxes.length < maxColors) {
    let bi = -1, best = 0, axis = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      // se parte la caja con más error (varianza ponderada por número de píxeles)
      let cnt = 0; const sum = [0, 0, 0], sq = [0, 0, 0];
      for (const e of b) { cnt += e[3]; for (let a = 0; a < 3; a++) { sum[a] += e[a] * e[3]; sq[a] += e[a] * e[a] * e[3]; } }
      for (let a = 0; a < 3; a++) { const r = sq[a] - sum[a] * sum[a] / cnt; if (r > best) { best = r; bi = i; axis = a; } }
    });
    if (bi < 0) break;
    const b = boxes[bi].sort((x, y) => x[axis] - y[axis]);
    const total = b.reduce((s, e) => s + e[3], 0); let acc = 0, cut = 1;
    for (let i = 0; i < b.length - 1; i++) { acc += b[i][3]; if (acc >= total / 2) { cut = i + 1; break; } }
    boxes.splice(bi, 1, b.slice(0, cut), b.slice(cut));
  }
  const pal = boxes.filter((b) => b.length).map((b) => { let r = 0, g = 0, bl = 0, t = 0; for (const e of b) { r += e[0] * e[3]; g += e[1] * e[3]; bl += e[2] * e[3]; t += e[3]; } return [r / t * 8.226, g / t * 8.226, bl / t * 8.226].map((v) => Math.min(255, Math.round(v))); });
  if (!pal.length) pal.push([0, 0, 0]);
  const tIndex = transparent ? pal.length : -1;
  if (transparent) pal.push([0, 0, 0]);
  const cache = new Map();
  const idx = new Uint8Array(n);
  const nearest = (r, g, b) => {
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let best = cache.get(k);
    if (best === undefined) { let bd = 1e9; best = 0; for (let j = 0; j < pal.length; j++) { if (j === tIndex) continue; const d = (pal[j][0] - r) ** 2 + (pal[j][1] - g) ** 2 + (pal[j][2] - b) ** 2; if (d < bd) { bd = d; best = j; } } cache.set(k, best); }
    return best;
  };
  // Difuminado Floyd–Steinberg para suavizar degradados.
  const err = new Float32Array((w + 2) * 3 * 2);
  for (let y = 0; y < h; y++) {
    const cur = (y & 1) * (w + 2) * 3, nxt = ((y + 1) & 1) * (w + 2) * 3;
    err.fill(0, nxt, nxt + (w + 2) * 3);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (px[i * 4 + 3] < 128) { idx[i] = tIndex; continue; }
      const e = cur + (x + 1) * 3;
      const r = Math.max(0, Math.min(255, px[i * 4] + err[e])), g = Math.max(0, Math.min(255, px[i * 4 + 1] + err[e + 1])), b = Math.max(0, Math.min(255, px[i * 4 + 2] + err[e + 2]));
      const j = nearest(r | 0, g | 0, b | 0); idx[i] = j;
      const d = [r - pal[j][0], g - pal[j][1], b - pal[j][2]];
      for (let c = 0; c < 3; c++) {
        err[e + 3 + c] += d[c] * 7 / 16; err[nxt + x * 3 + c] += d[c] * 3 / 16;
        err[nxt + (x + 1) * 3 + c] += d[c] * 5 / 16; err[nxt + (x + 2) * 3 + c] += d[c] / 16;
      }
    }
  }
  const bytes = [];
  const push = (...v) => bytes.push(...v);
  const u16 = (v) => push(v & 255, v >> 8);
  push(71, 73, 70, 56, 57, 97); u16(w); u16(h); push(0xf7, 0, 0);
  for (let i = 0; i < 256; i++) { const p = pal[i] || [0, 0, 0]; push(p[0], p[1], p[2]); }
  if (transparent) push(0x21, 0xf9, 4, 1, 0, 0, tIndex, 0);
  push(0x2c); u16(0); u16(0); u16(w); u16(h); push(0);
  // LZW
  const minCode = 8, clear = 256, eoi = 257;
  push(minCode);
  let block = [], cur = 0, nbits = 0;
  const flushByte = (b) => { block.push(b); if (block.length === 255) { push(255, ...block); block = []; } };
  let size = minCode + 1, next = eoi + 1;
  const emit = (code) => { cur |= code << nbits; nbits += size; while (nbits >= 8) { flushByte(cur & 255); cur >>= 8; nbits -= 8; } };
  let dict = new Map();
  emit(clear);
  let prefix = idx[0];
  for (let i = 1; i < n; i++) {
    const k = idx[i], key = prefix * 256 + k, hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next < 4096) { dict.set(key, next++); if (next > (1 << size) && size < 12) size++; }
    else { emit(clear); dict = new Map(); size = minCode + 1; next = eoi + 1; }
    prefix = k;
  }
  emit(prefix); emit(eoi);
  if (nbits > 0) flushByte(cur & 255);
  if (block.length) push(block.length, ...block);
  push(0, 0x3b);
  return new Blob([new Uint8Array(bytes)], { type: "image/gif" });
}

async function svgWrap(c) {
  // SVG con la imagen incrustada (PNG), para usarla en editores y webs que piden SVG.
  const png = await toBlob(c, "image/png");
  const b64 = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(png); });
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${c.width}" height="${c.height}" viewBox="0 0 ${c.width} ${c.height}"><image width="${c.width}" height="${c.height}" href="${b64}" xlink:href="${b64}"/></svg>\n`;
  return new Blob([svg], { type: "image/svg+xml" });
}

export const IMAGE_FORMATS = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", gif: "image/gif", tiff: "image/tiff", svg: "image/svg+xml" };

export async function encodeImage(src, fmt, { quality = 0.9, maxSide = 0, bg = "#ffffff" } = {}) {
  if (fmt === "ico") return ico(src);
  const opaque = fmt === "jpg" || fmt === "bmp";
  const c = drawToCanvas(src, { maxSide, bg: opaque ? bg : null });
  if (fmt === "bmp") return bmp(c);
  if (fmt === "tiff") return tiff(c);
  if (fmt === "gif") return gif(c);
  if (fmt === "svg") return svgWrap(c);
  const type = IMAGE_FORMATS[fmt];
  if (!(await canEncode(type))) throw new Error(`Este navegador no puede crear ${fmt.toUpperCase()}. Prueba con Chrome o Edge.`);
  return toBlob(c, type, quality);
}

export async function toJpegData(src, { quality = 0.9, maxSide = 0 } = {}) {
  const c = drawToCanvas(src, { maxSide, bg: "#ffffff" });
  const b = await toBlob(c, "image/jpeg", quality);
  return { jpeg: new Uint8Array(await b.arrayBuffer()), w: c.width, h: c.height };
}
