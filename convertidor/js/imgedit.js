// Edición de imágenes: recorte a formatos de redes sociales y quitar fondo.
const canvasOf = (w, h) => { const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const dims = (s) => [s.width || s.naturalWidth, s.height || s.naturalHeight];

export const RATIOS = { "1:1": 1, "4:5": 4 / 5, "9:16": 9 / 16, "16:9": 16 / 9, "3:2": 3 / 2, "1.91:1": 1.91 };

/**
 * Ajusta la imagen a una proporción.
 * mode "fill": recorta lo que sobra (centrado) · "fit": la imagen entera, con fondo (blur, blanco, negro o transparente).
 */
export function cropToRatio(src, ratio, { mode = "fill", bg = "blur" } = {}) {
  const [sw, sh] = dims(src);
  const r = RATIOS[ratio] || ratio;
  if (mode === "fill") {
    let cw = sw, ch = sw / r;
    if (ch > sh) { ch = sh; cw = sh * r; }
    const c = canvasOf(cw, ch);
    c.getContext("2d").drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, c.width, c.height);
    return c;
  }
  // encajar: lienzo que contiene la imagen entera
  let W = Math.max(sw, sh * r), H = W / r;
  if (H < sh) { H = sh; W = H * r; }
  const c = canvasOf(W, H), x = c.getContext("2d");
  if (bg === "blur") {
    const k = Math.max(W / sw, H / sh), r = Math.round(Math.max(W, H) / 40), m = r * 3;
    x.drawImage(src, 0, 0, W, H); // base opaca para que el desenfoque no deje bordes transparentes
    x.filter = `blur(${r}px) brightness(0.8)`;
    x.drawImage(src, (W - sw * k) / 2 - m, (H - sh * k) / 2 - m, sw * k + 2 * m, sh * k + 2 * m);
    x.filter = "none";
  } else if (bg !== "transp") { x.fillStyle = bg === "black" ? "#000" : "#fff"; x.fillRect(0, 0, W, H); }
  x.drawImage(src, (W - sw) / 2, (H - sh) / 2, sw, sh);
  return c;
}

/**
 * Quita un fondo liso (de un color): parte de los bordes y vuelve transparentes
 * los píxeles conectados de color parecido, con borde suavizado.
 */
export function removePlainBackground(src, tolerance = 40) {
  const [w, h] = dims(src);
  const c = canvasOf(w, h), x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(src, 0, 0, w, h);
  const img = x.getImageData(0, 0, w, h), d = img.data;
  // color de fondo: mediana de los píxeles del borde
  const border = [];
  const push = (i) => border.push(i);
  for (let i = 0; i < w; i++) { push(i); push((h - 1) * w + i); }
  for (let j = 0; j < h; j++) { push(j * w); push(j * w + w - 1); }
  const med = (k) => { const v = border.map((p) => d[p * 4 + k]).sort((a, b) => a - b); return v[v.length >> 1]; };
  const bg = [med(0), med(1), med(2)];
  const dist = (p) => { const o = p * 4; return Math.sqrt((d[o] - bg[0]) ** 2 + (d[o + 1] - bg[1]) ** 2 + (d[o + 2] - bg[2]) ** 2); };
  const soft = tolerance * 1.6;
  const seen = new Uint8Array(w * h), q = new Int32Array(w * h);
  let head = 0, tail = 0;
  for (const p of border) if (!seen[p] && dist(p) < soft) { seen[p] = 1; q[tail++] = p; }
  while (head < tail) {
    const p = q[head++], dd = dist(p), o = p * 4;
    if (dd <= tolerance) d[o + 3] = 0;
    else { d[o + 3] = Math.min(d[o + 3], Math.round(255 * (dd - tolerance) / (soft - tolerance))); continue; } // borde: no se expande
    const px = p % w, py = (p / w) | 0;
    if (px > 0 && !seen[p - 1]) { seen[p - 1] = 1; if (dist(p - 1) < soft) q[tail++] = p - 1; }
    if (px < w - 1 && !seen[p + 1]) { seen[p + 1] = 1; if (dist(p + 1) < soft) q[tail++] = p + 1; }
    if (py > 0 && !seen[p - w]) { seen[p - w] = 1; if (dist(p - w) < soft) q[tail++] = p - w; }
    if (py < h - 1 && !seen[p + w]) { seen[p + w] = 1; if (dist(p + w) < soft) q[tail++] = p + w; }
  }
  x.putImageData(img, 0, 0);
  return c;
}

// Quitar fondo con IA (MODNet, pensado para personas y retratos) mediante transformers.js.
// La biblioteca se descarga de jsDelivr y el modelo de Hugging Face la primera vez.
let ai = null;
async function loadAI(onStatus) {
  if (!ai) ai = (async () => {
    onStatus && onStatus("Descargando el modelo de IA (unos 25 MB, solo la primera vez)…");
    const lib = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1");
    lib.env.allowLocalModels = false;
    const model = await lib.AutoModel.from_pretrained("Xenova/modnet", { dtype: "fp32" });
    const processor = await lib.AutoProcessor.from_pretrained("Xenova/modnet");
    return { lib, model, processor };
  })().catch((e) => { ai = null; throw new Error("No se pudo descargar el modelo de IA. Necesitas conexión a internet la primera vez" + (window.claude ? " (dentro de claude.ai no está disponible: usa youniversesvideo.netlify.app/convertidor)." : ".")); });
  return ai;
}
export async function removeBackgroundAI(src, onStatus) {
  const { lib, model, processor } = await loadAI(onStatus);
  onStatus && onStatus("Quitando el fondo…");
  const [w, h] = dims(src);
  const c = canvasOf(w, h), x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(src, 0, 0, w, h);
  const image = lib.RawImage.fromCanvas ? lib.RawImage.fromCanvas(c) : await lib.RawImage.fromBlob(await new Promise((r) => c.toBlob(r, "image/png")));
  const { pixel_values } = await processor(image);
  const { output } = await model({ input: pixel_values });
  const mask = await lib.RawImage.fromTensor(output[0].mul(255).to("uint8")).resize(w, h);
  const img = x.getImageData(0, 0, w, h);
  for (let i = 0; i < w * h; i++) img.data[i * 4 + 3] = mask.data[i];
  x.putImageData(img, 0, 0);
  return c;
}
