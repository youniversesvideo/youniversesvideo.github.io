// YOUNIVERSES · Convertidor. Todo se procesa en el dispositivo.
import { decodeImage, encodeImage, toJpegData, canEncode } from "./image.js";
import { pdfFromImages, pdfFromBlocks } from "./pdfwrite.js";
import { readDocx, writeDocx, writeTxt, writeHtml, writeRtf, readText } from "./docx.js";
import { pdfToBlocks, pdfToImages, openPdf } from "./pdfread.js";
import { loadFFmpeg, ffmpegRun, AUDIO_OUT, VIDEO_OUT, AUDIO_TO_VIDEO, decodeAudioFile, toWav, toAiff, nativeVideo, withEdits, editBuffer, sizeArgs, bitrateFor } from "./media.js";
import { zipWrite } from "./zip.js";
import { readCsv, readXlsx, readOds, readOdt, readPptx } from "./officeread.js";
import { cropToRatio, removePlainBackground, removeBackgroundAI } from "./imgedit.js";
let tools = null; // pdftools.js (pdf-lib) se carga solo al usar la pestaña PDF
const pdfTools = () => (tools ||= import("./pdftools.js").catch((e) => { tools = null; throw new Error("No se pudo cargar la herramienta de PDF (" + (e.message || e) + ")."); }));

const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}
const size = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
const base = (n) => n.replace(/\.[^.]+$/, "") || "archivo";
const extOf = (n) => (n.split(".").pop() || "").toLowerCase();

let claudeDownloads = null;
try { if (window.claude && typeof window.claude.use === "function") window.claude.use("downloads").then((d) => (claudeDownloads = d)).catch(() => {}); } catch {}

// ---------------------------------------------------------------- pestañas
const TABS = {
  audio: {
    title: "Audio", icon: "♪", accept: "audio/*,.mp3,.wav,.m4a,.aac,.ogg,.oga,.opus,.flac,.wma,.aif,.aiff,.aifc,.ac3,.amr,.caf,.mka,.alac,.ape,.wv,.mp2",
    help: "Convierte audio a MP3, M4A, AAC, WAV, AIFF, OGG, OPUS, FLAC, ALAC, WMA, AC3 o MP2, o crea un vídeo con el sonido. También puedes recortarlo y ajustar el volumen.",
    state: { out: "mp3", br: "192k", cover: null, trim: { on: false }, vol: "0" },
    options(st) {
      return [
        chips("Formato de audio", Object.entries(AUDIO_OUT).map(([k, v]) => [k, v.label]), st.out, (v) => { st.out = v; render(); }, (k) => st.out === k),
        chips("…o convertir a vídeo MP4", Object.entries(AUDIO_TO_VIDEO).map(([k, v]) => ["v-" + k, v.label]), st.out, (v) => { st.out = v; render(); }, (k) => st.out === k),
        st.out === "v-image" ? coverPicker(st) : null,
        ["mp3", "m4a", "aac", "opus", "wma", "ac3", "mp2"].includes(st.out) ? chips("Calidad", [["128k", "128 kbps"], ["192k", "192 kbps"], ["320k", "320 kbps"]], st.br, (v) => (st.br = v)) : null,
        ...mediaEdit(st, "audio"),
      ];
    },
    async convert(file, st, prog) {
      const ed = edits(st, file);
      if (st.out === "wav") return { blob: toWav(editBuffer(await decodeAudioFile(file), ed)), name: base(file.name) + ".wav" };
      if (st.out === "aiff") {
        try { return { blob: toAiff(editBuffer(await decodeAudioFile(file), ed)), name: base(file.name) + ".aiff" }; } catch {}
      }
      if (st.out.startsWith("v-")) {
        const k = st.out.slice(2);
        if (k === "image" && !st.cover) throw new Error("Elige primero la imagen para el vídeo.");
        const inputs = [{ name: "in." + (extOf(file.name) || "mp3"), file }];
        if (k === "image") inputs.push({ name: "cover." + (extOf(st.cover.name) || "jpg"), file: st.cover });
        const blob = await ffmpegRun({ inputs, args: withEdits(AUDIO_TO_VIDEO[k].args(inputs[0].name, inputs[1]?.name), inputs[0].name, ed), output: "out.mp4", mime: "video/mp4", onProgress: prog });
        return { blob, name: base(file.name) + ".mp4" };
      }
      const o = AUDIO_OUT[st.out];
      const inA = "in." + (extOf(file.name) || "bin");
      const blob = await ffmpegRun({ inputs: [{ name: inA, file }], args: withEdits(["-i", inA, ...o.args(st.br)], inA, ed), output: "out." + o.ext, mime: o.mime, onProgress: prog });
      return { blob, name: base(file.name) + "." + o.ext };
    },
    needsEngine: (st) => st.out !== "wav" && st.out !== "aiff",
  },
  video: {
    title: "Vídeo", icon: "▶", accept: "video/*,.mp4,.mov,.webm,.mkv,.avi,.m4v,.3gp,.wmv,.flv,.mpeg",
    help: "Convierte vídeo a MP4, WebM, MOV, MKV, AVI o GIF animado, o saca solo el sonido. También puedes comprimirlo a un tamaño, recortarlo y ajustar el volumen.",
    state: { out: "mp4", res: "orig", q: "media", br: "192k", size: 0, trim: { on: false }, vol: "0" },
    options(st) {
      const audio = st.out.startsWith("a-");
      return [
        chips("Formato de vídeo", Object.entries(VIDEO_OUT).map(([k, v]) => [k, v.label]), st.out, (v) => { st.out = v; render(); }, (k) => st.out === k),
        chips("…o solo el sonido", Object.entries(AUDIO_OUT).map(([k, v]) => ["a-" + k, v.label]), st.out, (v) => { st.out = v; render(); }, (k) => st.out === k),
        audio ? null : chips("Resolución", [["orig", "Original"], ["1080", "1080p"], ["720", "720p"], ["480", "480p"]], st.res, (v) => (st.res = v)),
        ["mp4", "mov", "mkv"].includes(st.out) ? chips("Comprimir para que ocupe como máximo", [[0, "Sin límite"], [8, "8 MB"], [16, "16 MB · WhatsApp"], [25, "25 MB · correo"], [50, "50 MB"], [100, "100 MB"]], st.size, (v) => { st.size = +v; render(); }) : null,
        ["mp4", "mov", "mkv"].includes(st.out) && st.size ? h("p", { class: "hint" }, "Ajusta la calidad y, si hace falta, la resolución para no pasar de ese tamaño. Cuanto más largo el vídeo, más calidad se pierde.") : null,
        audio || st.out === "gif" || (st.size && ["mp4", "mov", "mkv"].includes(st.out)) ? null : chips("Calidad", [["alta", "Alta"], ["media", "Media"], ["baja", "Ligera"]], st.q, (v) => (st.q = v)),
        ...mediaEdit(st, "video"),
      ];
    },
    async convert(file, st, prog) {
      const inName = "in." + (extOf(file.name) || "mp4");
      if (st.out.startsWith("a-")) return TABS.audio.convert(file, { out: st.out.slice(2), br: st.br, trim: st.trim, vol: st.vol }, prog);
      const o = VIDEO_OUT[st.out];
      const ed = edits(st, file);
      let body = o.args(st);
      if (st.size && ["mp4", "mov", "mkv"].includes(st.out)) {
        const dur = ed.trim && ed.trim.on ? ed.trim.e - ed.trim.s : await mediaDuration(file);
        if (!dur) throw new Error("No se pudo leer la duración del vídeo para calcular el tamaño.");
        if (bitrateFor(st.size, dur).tooSmall) throw new Error(`Este vídeo es demasiado largo para que quepa en ${st.size} MB. Elige un tamaño mayor o recórtalo.`);
        body = sizeArgs(st.size, dur);
        if (st.out !== "mp4") body = body.filter((a, i, arr) => a !== "-movflags" && arr[i - 1] !== "-movflags");
      }
      try {
        const blob = await ffmpegRun({ inputs: [{ name: inName, file }], args: withEdits(["-i", inName, ...body], inName, ed, { audio: st.out !== "gif" }), output: "out." + o.ext, mime: o.mime, onProgress: prog });
        if (st.size && blob.size > st.size * 1048576) return { blob, name: base(file.name) + "." + o.ext, note: "ocupa algo más de lo pedido; prueba un tamaño menor" };
        return { blob, name: base(file.name) + "." + o.ext };
      } catch (e) {
        if ((st.out === "mp4" || st.out === "webm") && !st.size && !ed.trim && st.vol === "0" && /cargar|load|fetch|import/i.test(e.message)) {
          const blob = await nativeVideo(file, st.out, prog); // sin motor: regrabación en tiempo real
          return { blob, name: base(file.name) + "." + (blob.type.includes("webm") ? "webm" : "mp4"), note: "Convertido sin el motor (en tiempo real)." };
        }
        throw e;
      }
    },
    needsEngine: (st) => st.out !== "a-wav",
  },
  imagen: {
    title: "Imagen", icon: "▣", accept: "image/*,.heic,.heif,.avif,.svg,.bmp,.ico,.tif,.tiff,.gif,.jfif,.pjpeg,.apng",
    help: "Convierte imágenes (también HEIC de iPhone, SVG, GIF y TIFF) a PNG, JPG, WebP, AVIF, GIF, TIFF, BMP, ICO, SVG o PDF. Recórtalas para redes sociales o quítales el fondo.",
    state: { out: "jpg", q: 0.9, max: 0, join: true, page: "fit", crop: "orig", fit: "fill", bg: "blur", rmbg: "no", tol: 40 },
    options(st) {
      return [
        chips("Formato", [["png", "PNG"], ["jpg", "JPG"], ["webp", "WebP"], ["avif", "AVIF"], ["gif", "GIF"], ["tiff", "TIFF"], ["bmp", "BMP"], ["ico", "ICO (icono)"], ["svg", "SVG"], ["pdf", "PDF"]], st.out, (v) => { st.out = v; render(); }, (k) => st.out === k),
        ["jpg", "webp", "avif", "pdf"].includes(st.out) ? slider("Calidad", st.q, 0.4, 1, 0.01, (v) => Math.round(v * 100) + "%", (v) => (st.q = v)) : null,
        chips("Recortar para redes", [["orig", "Sin recortar"], ["1:1", "1:1 · cuadrado"], ["4:5", "4:5 · Instagram"], ["9:16", "9:16 · Historias, Reels, Shorts"], ["16:9", "16:9 · YouTube"], ["3:2", "3:2 · foto"]], st.crop, (v) => { st.crop = v; render(); }),
        st.crop !== "orig" ? chips("Cómo ajustar", [["fill", "Recortar lo que sobra"], ["fit", "Imagen entera con fondo"]], st.fit, (v) => { st.fit = v; render(); }) : null,
        st.crop !== "orig" && st.fit === "fit" ? chips("Fondo", [["blur", "Desenfocado"], ["white", "Blanco"], ["black", "Negro"], ["transp", "Transparente"]], st.bg, (v) => (st.bg = v)) : null,
        chips("Quitar fondo", [["no", "No"], ["plain", "Fondo liso (de un color)"], ["ai", "Automático con IA"]], st.rmbg, (v) => { st.rmbg = v; if (v !== "no" && ["jpg", "bmp", "pdf"].includes(st.out)) st.out = "png"; render(); }),
        st.rmbg === "plain" ? slider("Tolerancia de color", st.tol, 5, 120, 1, (v) => String(v), (v) => (st.tol = v)) : null,
        st.rmbg !== "no" ? h("p", { class: "hint" }, st.rmbg === "ai" ? "Pensado para personas y retratos. La primera vez descarga un modelo de IA (unos 25 MB) y después funciona sin conexión." : "Para logotipos, productos o capturas sobre un fondo de un solo color. Sube la tolerancia si quedan restos del fondo.") : null,
        (st.rmbg !== "no" || (st.fit === "fit" && st.bg === "transp" && st.crop !== "orig")) && ["jpg", "bmp", "pdf"].includes(st.out) ? h("p", { class: "hint" }, "Este formato no admite transparencia: el fondo quedará blanco. Usa PNG o WebP para conservarla.") : null,
        st.out === "svg" ? h("p", { class: "hint" }, "El SVG lleva la imagen incrustada: se abre en cualquier editor de SVG, pero no se convierte en trazos vectoriales.") : null,
        st.out === "gif" ? h("p", { class: "hint" }, "GIF admite 256 colores: ideal para logotipos e iconos; en fotos verás algo de grano.") : null,
        st.out !== "ico" ? chips("Tamaño máximo", [[0, "Original"], [4096, "4096 px"], [2048, "2048 px"], [1080, "1080 px"], [512, "512 px"]], st.max, (v) => (st.max = +v)) : null,
        st.out === "pdf" ? chips("Páginas", [["join", "Todas en un solo PDF"], ["each", "Un PDF por imagen"]], st.join ? "join" : "each", (v) => (st.join = v === "join")) : null,
        st.out === "pdf" ? chips("Tamaño de página", [["fit", "Como la imagen"], ["a4", "A4"]], st.page, (v) => (st.page = v)) : null,
      ];
    },
    async prepare(file, st, prog) {
      let img = await decodeImage(file);
      if (st.rmbg === "plain") img = removePlainBackground(img, st.tol);
      if (st.rmbg === "ai") img = await removeBackgroundAI(img, (t) => prog && prog(t));
      if (st.crop !== "orig") img = cropToRatio(img, st.crop, { mode: st.fit, bg: st.bg });
      return img;
    },
    async convert(file, st, prog) {
      const img = await TABS.imagen.prepare(file, st, prog);
      if (st.out === "pdf") return { blob: pdfFromImages([await toJpegData(img, { quality: st.q, maxSide: st.max })], { page: st.page }), name: base(file.name) + ".pdf" };
      const blob = await encodeImage(img, st.out, { quality: st.q, maxSide: st.max });
      return { blob, name: base(file.name) + "." + st.out };
    },
    async convertAll(files, st, onFile) {
      if (st.out !== "pdf" || !st.join || files.length < 2) return null;
      const pages = [];
      for (let i = 0; i < files.length; i++) { onFile(i, "Preparando…"); pages.push(await toJpegData(await TABS.imagen.prepare(files[i], st), { quality: st.q, maxSide: st.max })); onFile(i, "Añadida al PDF"); }
      return [{ blob: pdfFromImages(pages, { page: st.page }), name: `imagenes-${files.length}-paginas.pdf` }];
    },
  },
  documentos: {
    title: "Documentos ↔ PDF", icon: "⇄", accept: ".pdf,.docx,.txt,.odt,.xlsx,.ods,.csv,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/csv",
    help: "PDF a Word (texto editable o aspecto exacto), RTF, TXT o HTML · Word, Excel, PowerPoint, OpenDocument (ODT, ODS), CSV o TXT a PDF y a otros formatos.",
    state: { out: "docx" },
    options(st) {
      return [
        chips("Convertir a", [["docx", "Word · texto editable"], ["docx-img", "Word · aspecto exacto"], ["pdf", "PDF"], ["rtf", "RTF"], ["txt", "TXT"], ["html", "HTML"]], st.out, (v) => { st.out = v; render(); }, (k) => st.out === k),
        h("p", { class: "hint" }, st.out === "docx" ? "Recupera el texto y los títulos para editarlos; el diseño puede cambiar."
          : st.out === "docx-img" ? "Cada página del PDF queda igual que el original, como imagen dentro del Word (no se puede editar el texto)."
          : st.out === "pdf" ? "Desde Word (.docx): mantiene títulos, negritas, cursivas, listas, tablas e imágenes. Desde texto (.txt): respeta cada línea, sangría y espacio, como en el Bloc de notas." : "Funciona con PDF, Word, Excel, PowerPoint, ODT, ODS, CSV y TXT."),
        h("p", { class: "hint" }, "Excel, ODS y CSV: cada hoja como tabla (con valores, no fórmulas). PowerPoint: cada diapositiva como una página con su diseño; las animaciones, los gráficos y algunos efectos no se incluyen."),
      ];
    },
    async convert(file, st, prog) {
      const ext = extOf(file.name);
      const out = st.out;
      if (ext === "pdf" && out === "pdf") throw new Error("Ya es un PDF.");
      if (ext !== "pdf" && out === "docx-img") throw new Error("«Aspecto exacto» es solo para PDF.");
      if (ext === "docx" && out === "docx") throw new Error("Ya es un Word.");
      if (ext === "pptx") {
        const { slides, text } = await readPptx(file, (p, n) => prog(p / n));
        if (out === "pdf") return { blob: pdfFromImages(slides, { page: "fit" }), name: base(file.name) + ".pdf" };
        if (out === "txt") return { blob: new Blob([text], { type: "text/plain;charset=utf-8" }), name: base(file.name) + ".txt" };
        if (out === "rtf") throw new Error("Una presentación no se puede pasar a RTF. Prueba PDF, Word o HTML.");
        blocks = slides.flatMap((sl, i) => [...(i ? [{ type: "pagebreak" }] : []), { type: "img", jpeg: sl.jpeg, w: sl.w, h: sl.h, full: true }]);
        return { blob: out === "html" ? writeHtml(blocks, base(file.name)) : writeDocx(blocks, { margins: 360 }), name: base(file.name) + "." + (out === "html" ? "html" : "docx") };
      }
      let blocks;
      const pageProg = (p, n) => prog(p / n);
      if (out === "docx-img") {
        const pages = await pdfToImages(file, { onPage: pageProg });
        blocks = pages.flatMap((p, i) => [...(i ? [{ type: "pagebreak" }] : []), { type: "img", jpeg: p.jpeg, w: p.w, h: p.h }]);
        return { blob: writeDocx(blocks, { margins: 360 }), name: base(file.name) + ".docx" };
      }
      if (ext === "pdf") blocks = await pdfToBlocks(file, pageProg);
      else if (ext === "docx") blocks = await readDocx(file);
      else if (ext === "xlsx") blocks = await readXlsx(file);
      else if (ext === "ods") blocks = await readOds(file);
      else if (ext === "odt") blocks = await readOdt(file);
      else if (ext === "csv") blocks = await readCsv(file);
      else if (ext === "txt" || file.type.startsWith("text/")) blocks = await readText(file);
      else if (["doc", "xls", "ppt"].includes(ext)) throw new Error(`Los archivos .${ext} antiguos no son compatibles: ábrelo y guárdalo como .${ext}x.`);
      else throw new Error("Formato no compatible. Usa PDF, Word, Excel, PowerPoint, ODT, ODS, CSV o TXT.");
      const wide = blocks.some((b) => b.type === "table" && b.rows[0] && b.rows[0].length > 6);
      const writers = { docx: () => writeDocx(blocks), pdf: () => pdfFromBlocks(blocks, { title: base(file.name), landscape: wide }), rtf: () => writeRtf(blocks), txt: () => writeTxt(blocks), html: () => writeHtml(blocks, base(file.name)) };
      return { blob: writers[out](), name: base(file.name) + "." + (out === "docx-img" ? "docx" : out) };
    },
  },
  pdf: {
    title: "PDF", icon: "▤",
    accept: (st) => (st.op === "img2pdf" ? "image/*,.heic,.svg,.bmp,.tif,.tiff" : ".pdf,application/pdf"),
    help: "Une, separa, organiza, numera, comprime y protege PDF, añade marcas de agua, o pasa imágenes a PDF y PDF a imágenes.",
    state: { op: "merge", split: "each", ranges: "", page: "fit", q: 0.9, fmt: "jpg", dpi: 150, level: "media", pw: "", pw2: "", show: false,
      org: null, npos: "bc", nfmt: "n", nstart: 1, nsize: 11, nskip: false, wtext: "CONFIDENCIAL", wcolor: "#d0021b", wop: 0.18, wdiag: true },
    single: (st) => st.op === "organize",
    optionsFirst: true,
    reorder: (st) => st.op === "merge" || st.op === "img2pdf",
    after: (st) => (st.op === "organize" && files.length ? pageOrganizer(st) : null),
    goLabel: (st, n) => ({ organize: "Guardar PDF", number: "Numerar páginas", watermark: "Añadir marca de agua", merge: n > 1 ? `Unir ${n} PDF` : "Unir", split: "Separar", img2pdf: "Crear PDF", pdf2img: "Convertir a imágenes", compress: "Comprimir", protect: "Poner contraseña", unlock: "Quitar contraseña" })[st.op],
    options(st) {
      const OPS = [["merge", "Unir varios PDF en uno"], ["split", "Separar páginas"], ["img2pdf", "Imágenes → PDF (un solo PDF)"], ["pdf2img", "PDF → imágenes"], ["compress", "Comprimir PDF"], ["protect", "Poner contraseña"], ["unlock", "Quitar contraseña"], ["organize", "Organizar páginas (ordenar, girar, borrar)"], ["number", "Numerar páginas"], ["watermark", "Marca de agua"]];
      const sel = h("select", { class: "op-select", onchange: () => { const prevImg = st.op === "img2pdf"; st.op = sel.value; if (prevImg !== (st.op === "img2pdf")) files = []; render(); } },
        ...OPS.map(([v, l]) => h("option", { value: v, selected: st.op === v }, l)));
      const out = [h("div", { class: "field" }, h("div", { class: "lbl" }, "¿Qué quieres hacer?"), sel)];
      const hint = (t) => h("p", { class: "hint" }, t);
      const pwField = (label, key) => {
        const inp = h("input", { type: st.show ? "text" : "password", class: "txt", value: st[key], autocomplete: "new-password", oninput: () => (st[key] = inp.value) });
        return h("div", { class: "field" }, h("div", { class: "lbl" }, label), inp);
      };
      if (st.op === "merge") out.push(hint("Se unen en el orden de la lista. Usa las flechas ↑ ↓ para cambiarlo."));
      if (st.op === "organize") out.push(hint("Añade un PDF y verás sus páginas: muévelas con las flechas (o arrastrándolas en el ordenador), gíralas o bórralas."));
      if (st.op === "number") {
        out.push(chips("Posición", [["bc", "Abajo centro"], ["br", "Abajo derecha"], ["bl", "Abajo izquierda"], ["tc", "Arriba centro"], ["tr", "Arriba derecha"]], st.npos, (v) => (st.npos = v)));
        out.push(chips("Formato", [["n", "1"], ["pag", "Página 1"], ["of", "1 / 10"], ["pagof", "Página 1 de 10"]], st.nfmt, (v) => (st.nfmt = v)));
        out.push(chips("Tamaño", [[9, "Pequeño"], [11, "Normal"], [14, "Grande"]], st.nsize, (v) => (st.nsize = +v)));
        const inp = h("input", { type: "number", class: "txt", min: 0, value: st.nstart, oninput: () => (st.nstart = Math.max(0, parseInt(inp.value) || 0)), style: "max-width:8rem" });
        out.push(h("div", { class: "field" }, h("div", { class: "lbl" }, "Empezar en el número"), inp));
        out.push(h("label", { class: "check" }, h("input", { type: "checkbox", checked: st.nskip, onchange: (e) => (st.nskip = e.target.checked) }), " Sin número en la primera página (portada)"));
      }
      if (st.op === "watermark") {
        const inp = h("input", { type: "text", class: "txt", value: st.wtext, maxLength: 60, oninput: () => (st.wtext = inp.value) });
        out.push(h("div", { class: "field" }, h("div", { class: "lbl" }, "Texto"), inp));
        out.push(chips("Color", [["#d0021b", "Rojo"], ["#333333", "Gris oscuro"], ["#1d4ed8", "Azul"], ["#6d4aff", "Violeta"]], st.wcolor, (v) => (st.wcolor = v)));
        out.push(slider("Transparencia", 1 - st.wop, 0.5, 0.95, 0.01, (v) => Math.round(v * 100) + "%", (v) => (st.wop = 1 - v)));
        out.push(chips("Dirección", [["d", "Diagonal"], ["h", "Horizontal"]], st.wdiag ? "d" : "h", (v) => (st.wdiag = v === "d")));
      }
      if (st.op === "split") {
        out.push(chips("Cómo separar", [["each", "Cada página en un PDF"], ["ranges", "Por rangos (un PDF por rango)"], ["extract", "Extraer páginas a un PDF"]], st.split, (v) => { st.split = v; render(); }));
        if (st.split !== "each") {
          const inp = h("input", { type: "text", class: "txt", value: st.ranges, placeholder: "Ej.: 1-3, 5, 8-10", inputmode: "numeric", oninput: () => (st.ranges = inp.value) });
          out.push(h("div", { class: "field" }, h("div", { class: "lbl" }, "Páginas"), inp));
          out.push(hint(st.split === "ranges" ? "Cada rango separado por comas será un PDF. «8-» significa de la 8 al final." : "Las páginas indicadas se juntan en un solo PDF, en ese orden."));
        }
      }
      if (st.op === "img2pdf") {
        out.push(chips("Tamaño de página", [["fit", "Como la imagen"], ["a4", "A4"]], st.page, (v) => (st.page = v)));
        out.push(slider("Calidad", st.q, 0.4, 1, 0.01, (v) => Math.round(v * 100) + "%", (v) => (st.q = v)));
        out.push(hint("Todas las imágenes van a un solo PDF, una por página, en el orden de la lista."));
      }
      if (st.op === "pdf2img") {
        out.push(chips("Formato", [["jpg", "JPG"], ["png", "PNG"], ["webp", "WebP"]], st.fmt, (v) => (st.fmt = v)));
        out.push(chips("Resolución", [[72, "Baja · 72 ppp"], [150, "Media · 150 ppp"], [300, "Alta · 300 ppp"]], st.dpi, (v) => (st.dpi = +v)));
        out.push(hint("Una imagen por página. Si hay varias, se descargan juntas en un ZIP."));
      }
      if (st.op === "compress") {
        out.push(chips("Compresión", [["media", "Recomendada"], ["fuerte", "Fuerte"], ["maxima", "Máxima"]], st.level, (v) => { st.level = v; render(); }));
        out.push(hint(st.level === "maxima" ? "Convierte cada página en imagen: reduce mucho, pero el texto deja de poderse seleccionar o buscar."
          : st.level === "fuerte" ? "Reduce más las fotos (se nota algo al ampliar). El texto se mantiene igual." : "Reduce las fotos sin que se note y mantiene el texto intacto."));
      }
      if (st.op === "protect") {
        out.push(pwField("Contraseña", "pw"), pwField("Repite la contraseña", "pw2"));
        out.push(h("label", { class: "check" }, h("input", { type: "checkbox", checked: st.show, onchange: (e) => { st.show = e.target.checked; render(); } }), " Mostrar contraseña"));
        out.push(hint("Cifrado AES de 256 bits. Hará falta esta contraseña para abrir el PDF. No la guardamos en ningún sitio: si la olvidas, no se puede recuperar."));
      }
      if (st.op === "unlock") {
        out.push(pwField("Contraseña actual", "pw"));
        out.push(h("label", { class: "check" }, h("input", { type: "checkbox", checked: st.show, onchange: (e) => { st.show = e.target.checked; render(); } }), " Mostrar contraseña"));
        out.push(hint("Hace falta la contraseña actual. Si el PDF se abre sin contraseña pero no deja imprimir o copiar, déjala en blanco para quitar esas restricciones."));
      }
      return out;
    },
    async convertAll(list, st, onFile) {
      const T = await pdfTools();
      const res = [];
      const each = async (fn) => {
        for (let i = 0; i < list.length; i++) {
          onFile(i, "Procesando…", "busy", 0);
          try { const r = await fn(list[i], (p) => onFile(i, `Procesando… ${Math.round(p * 100)} %`, "busy", p)); res.push(...r.items); onFile(i, r.status, "done", 1, r.items); }
          catch (e) { onFile(i, String(e.message || e), "err", 0); }
        }
      };
      if (st.op === "merge") {
        if (list.length < 2) throw new Error("Añade al menos dos PDF para unirlos.");
        const blob = await T.mergePdfs(list, (i, s) => onFile(i, s, "busy", 1));
        list.forEach((_, i) => onFile(i, "Unido", "done", 1));
        return [{ blob, name: `${base(list[0].name)}-unido.pdf` }];
      }
      if (st.op === "img2pdf") {
        const pages = [];
        for (let i = 0; i < list.length; i++) {
          onFile(i, "Preparando…", "busy", 0);
          try { pages.push(await toJpegData(await decodeImage(list[i]), { quality: st.q })); onFile(i, "Añadida al PDF", "done", 1); }
          catch (e) { onFile(i, String(e.message || e), "err", 0); }
        }
        if (!pages.length) return [];
        return [{ blob: pdfFromImages(pages, { page: st.page }), name: list.length > 1 ? `imagenes-${pages.length}-paginas.pdf` : base(list[0].name) + ".pdf" }];
      }
      if (st.op === "split") {
        await each(async (f, prog) => { const r = await T.splitPdf(f, { mode: st.split, ranges: st.ranges }, prog); return { items: r.results, status: `Listo · ${r.results.length} PDF de ${r.total} páginas` }; });
      }
      if (st.op === "pdf2img") {
        const type = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" }[st.fmt];
        await each(async (f, prog) => {
          const pages = await pdfToImages(f, { scale: st.dpi / 72, quality: 0.9, type, onPage: (p, n) => prog(p / n) });
          return { items: pages.map((p, k) => ({ blob: p.blob, name: `${base(f.name)}-pag-${String(k + 1).padStart(String(pages.length).length, "0")}.${st.fmt}` })), status: `Listo · ${pages.length} imágenes` };
        });
      }
      if (st.op === "compress") {
        await each(async (f, prog) => {
          let blob = await T.compressPdf(f, st.level, prog);
          let status;
          if (blob.size >= f.size) { blob = f; status = "Ya estaba optimizado: no se pudo reducir más"; }
          else status = `${size(f.size)} → ${size(blob.size)} (−${Math.round((1 - blob.size / f.size) * 100)} %)`;
          return { items: [{ blob: new Blob([blob], { type: "application/pdf" }), name: base(f.name) + "-comprimido.pdf" }], status };
        });
      }
      if (st.op === "protect") {
        if (!st.pw) throw new Error("Escribe la contraseña.");
        if (st.pw !== st.pw2) throw new Error("Las dos contraseñas no coinciden.");
        await each(async (f) => ({ items: [{ blob: await T.addPassword(f, st.pw), name: base(f.name) + "-protegido.pdf" }], status: "Protegido con contraseña" }));
      }
      if (st.op === "organize") {
        const o = st.org;
        if (!o || o.file !== list[0]) throw new Error("Espera a que se muestren las páginas.");
        onFile(0, "Guardando…", "busy", 0);
        const blob = await T.organizePdf(list[0], o.pages);
        onFile(0, `Listo · ${o.pages.length} páginas`, "done", 1, [{ blob, name: base(list[0].name) + "-organizado.pdf" }]);
        return [{ blob, name: base(list[0].name) + "-organizado.pdf" }];
      }
      if (st.op === "number") {
        await each(async (f) => ({ items: [{ blob: await T.numberPages(f, { pos: st.npos, format: st.nfmt, start: st.nstart, size: st.nsize, skipFirst: st.nskip, lang: document.documentElement.getAttribute("data-lang") || "es" }), name: base(f.name) + "-numerado.pdf" }], status: "Páginas numeradas" }));
      }
      if (st.op === "watermark") {
        await each(async (f) => ({ items: [{ blob: await T.watermarkPdf(f, { text: st.wtext, color: st.wcolor, opacity: st.wop, diagonal: st.wdiag }), name: base(f.name) + "-marca-de-agua.pdf" }], status: "Marca de agua añadida" }));
      }
      if (st.op === "unlock") {
        await each(async (f) => ({ items: [{ blob: await T.removePassword(f, st.pw), name: base(f.name) + "-sin-contraseña.pdf" }], status: "Contraseña quitada" }));
      }
      return res;
    },
  },
};

// ---------------------------------------------------------------- estado y controles
let tab = (location.hash || "#audio").slice(1);
if (tab === "enlace") tab = "audio";
// Enlaces directos desde las páginas de cada función: /convertidor/?tab=pdf&op=merge
{
  const q = new URLSearchParams(location.search);
  if (q.get("tab") && TABS[q.get("tab")]) tab = q.get("tab");
  const st = TABS[tab] && TABS[tab].state;
  if (st) for (const [k, v] of q) if (k !== "tab" && k in st && typeof st[k] !== "object") st[k] = typeof st[k] === "number" ? +v : typeof st[k] === "boolean" ? v === "1" : v;
  if ([...q.keys()].length) history.replaceState(null, "", location.pathname + "#" + tab);
}
if (!TABS[tab]) tab = "audio";
let files = [];
let ranOnce = false; // tras convertir, los archivos nuevos sustituyen a la lista anterior
const addFiles = (list) => {
  if (ranOnce) { files = []; ranOnce = false; }
  const T = TABS[tab];
  if (T.single && T.single(T.state)) files = list.slice(0, 1); else files.push(...list);
  render();
};

function chips(label, options, value, onPick) {
  const wrap = h("div", { class: "chips" });
  for (const [v, l] of options) {
    wrap.append(h("button", { type: "button", class: String(v) === String(value) ? "on" : "", onclick: () => {
      wrap.querySelectorAll("button").forEach((b) => b.classList.remove("on"));
      document.querySelectorAll(".opts .chips button").forEach((b) => { if (b.dataset.v === String(value) && b.closest(".chips") !== wrap) b.classList.remove("on"); });
      onPick(v);
    }, "data-v": String(v) }, l));
  }
  return h("div", { class: "field" }, h("div", { class: "lbl" }, label), wrap);
}
function slider(label, value, min, max, step, show, onInput) {
  const out = h("span", {}, show(value));
  const inp = h("input", { type: "range", min, max, step, value, oninput: () => { out.textContent = show(+inp.value); onInput(+inp.value); } });
  return h("div", { class: "field" }, h("div", { class: "lbl" }, label, " ", out), inp);
}
function coverPicker(st) {
  const inp = h("input", { type: "file", accept: "image/*", hidden: true, onchange: () => { st.cover = inp.files[0] || null; render(); } });
  return h("div", { class: "field" }, h("div", { class: "lbl" }, "Imagen del vídeo"),
    h("button", { type: "button", class: "ghost", onclick: () => inp.click() }, st.cover ? "🖼 " + st.cover.name : "Elegir imagen…"), inp);
}

// ---------------------------------------------------------------- organizar páginas de un PDF
function pageOrganizer(st) {
  const f = files[0];
  const wrap = h("div", { class: "org" });
  if (!st.org || st.org.file !== f) {
    st.org = { file: f, pages: [], thumbs: [], loading: true };
    const o = st.org;
    (async () => {
      try {
        const pdf = await openPdf(f);
        o.pages = Array.from({ length: pdf.numPages }, (_, i) => ({ i, rot: 0 }));
        o.thumbs = new Array(pdf.numPages).fill(null);
        o.loading = false; if (st.org === o) render();
        for (let p = 1; p <= pdf.numPages && st.org === o; p++) {
          const page = await pdf.getPage(p);
          const vp0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: 180 / Math.max(vp0.width, vp0.height) });
          const c = document.createElement("canvas"); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: x, viewport: vp }).promise;
          o.thumbs[p - 1] = c.toDataURL("image/jpeg", 0.75);
          const img = document.querySelector(`.org [data-src="${p - 1}"]`);
          if (img) img.src = o.thumbs[p - 1];
        }
      } catch (e) { o.error = String(e.message || e); o.loading = false; if (st.org === o) render(); }
    })();
  }
  const o = st.org;
  if (o.error) return h("p", { class: "hint err" }, o.error);
  if (o.loading) return h("p", { class: "hint" }, "Leyendo páginas…");
  const move = (k, d) => { const j = k + d; if (j < 0 || j >= o.pages.length) return; [o.pages[k], o.pages[j]] = [o.pages[j], o.pages[k]]; render(); };
  let dragFrom = -1;
  o.pages.forEach((pg, k) => {
    const card = h("div", { class: "pg", draggable: true,
      ondragstart: () => (dragFrom = k), ondragover: (e) => e.preventDefault(),
      ondrop: (e) => { e.preventDefault(); if (dragFrom < 0 || dragFrom === k) return; const [m] = o.pages.splice(dragFrom, 1); o.pages.splice(k, 0, m); render(); } },
      h("div", { class: "pg-img" }, h("img", { src: o.thumbs[pg.i] || "data:image/gif;base64,R0lGODlhAQABAAAAACw=", "data-src": pg.i, alt: "Página " + (pg.i + 1), style: `transform: rotate(${pg.rot}deg)` })),
      h("div", { class: "pg-n" }, String(k + 1), pg.i !== k ? h("small", {}, ` (era ${pg.i + 1})`) : null),
      h("div", { class: "pg-b" },
        h("button", { title: "Mover antes", "aria-label": "Mover antes", disabled: k === 0, onclick: () => move(k, -1) }, "←"),
        h("button", { title: "Girar a la izquierda", "aria-label": "Girar a la izquierda", onclick: () => { pg.rot = (pg.rot + 270) % 360; render(); } }, "⟲"),
        h("button", { title: "Girar a la derecha", "aria-label": "Girar a la derecha", onclick: () => { pg.rot = (pg.rot + 90) % 360; render(); } }, "⟳"),
        h("button", { title: "Borrar", "aria-label": "Borrar página", class: "del", onclick: () => { o.pages.splice(k, 1); render(); } }, "🗑"),
        h("button", { title: "Mover después", "aria-label": "Mover después", disabled: k === o.pages.length - 1, onclick: () => move(k, 1) }, "→")));
    wrap.append(card);
  });
  return h("div", {}, h("div", { class: "org-bar" }, h("span", {}, `${o.pages.length} páginas`),
    h("button", { type: "button", class: "ghost small", onclick: () => { st.org = null; render(); } }, "Deshacer cambios")), wrap);
}

// ---------------------------------------------------------------- recorte y volumen (audio y vídeo)
const fmtT = (t) => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s < 10 ? "0" : ""}${s.toFixed(1)}`; };
const urls = new WeakMap();
const urlOf = (f) => { if (!urls.has(f)) urls.set(f, URL.createObjectURL(f)); return urls.get(f); };
function mediaDuration(file) {
  return new Promise((res) => {
    const el = document.createElement(file.type.startsWith("audio") ? "audio" : "video");
    el.preload = "metadata"; el.src = urlOf(file);
    el.onloadedmetadata = () => res(isFinite(el.duration) ? el.duration : 0); el.onerror = () => res(0);
  });
}
/** Edición válida solo para el archivo que se configuró. */
function edits(st, file) { return { trim: st.trim && st.trim.on && st.trim.file === file ? st.trim : null, vol: st.vol }; }
function mediaEdit(st, kind) {
  const out = [];
  out.push(chips("Volumen", [["0", "Igual"], ["norm", "Igualar (normalizar)"], ["+3", "+3 dB"], ["+6", "+6 dB"], ["+10", "+10 dB"], ["-3", "−3 dB"], ["-6", "−6 dB"]], st.vol, (v) => (st.vol = v)));
  if (files.length !== 1) { out.push(h("p", { class: "hint" }, "Para recortar, añade un solo archivo.")); return out; }
  const f = files[0];
  if (st.trim.file !== f) st.trim = { on: st.trim.on, file: f, s: 0, e: 0, dur: 0 };
  const T = st.trim;
  out.push(chips("Recortar", [["no", "No"], ["si", "Sí, elegir inicio y fin"]], T.on ? "si" : "no", (v) => { T.on = v === "si"; render(); }));
  if (!T.on) return out;
  const el = h(kind === "video" ? "video" : "audio", { controls: true, playsInline: true, preload: "metadata", src: urlOf(f), class: "trim-player" });
  const sIn = h("input", { type: "range", min: 0, max: 1, step: 0.05, value: 0 }), eIn = h("input", { type: "range", min: 0, max: 1, step: 0.05, value: 1 });
  const sLbl = h("b"), eLbl = h("b"), lenLbl = h("span", { class: "muted" });
  const sync = () => { sLbl.textContent = fmtT(T.s); eLbl.textContent = fmtT(T.e); lenLbl.textContent = ` · duración ${fmtT(T.e - T.s)}`; sIn.value = T.s; eIn.value = T.e; };
  const ready = () => {
    T.dur = el.duration || 0; sIn.max = eIn.max = T.dur;
    if (!T.e || T.e > T.dur) T.e = T.dur;
    sync();
  };
  el.addEventListener("loadedmetadata", ready);
  sIn.oninput = () => { T.s = Math.min(+sIn.value, T.e - 0.1); el.currentTime = T.s; sync(); };
  eIn.oninput = () => { T.e = Math.max(+eIn.value, T.s + 0.1); el.currentTime = T.e; sync(); };
  el.addEventListener("timeupdate", () => { if (!el.paused && el.currentTime >= T.e) { el.pause(); el.currentTime = T.e; } });
  const btn = (label, fn) => h("button", { type: "button", class: "ghost small", onclick: fn }, label);
  out.push(h("div", { class: "trim" }, el,
    h("div", { class: "trim-row" }, h("span", {}, "Inicio "), sLbl, sIn, btn("Usar posición actual", () => { T.s = Math.min(el.currentTime, T.e - 0.1); sync(); })),
    h("div", { class: "trim-row" }, h("span", {}, "Fin "), eLbl, eIn, btn("Usar posición actual", () => { T.e = Math.max(el.currentTime, T.s + 0.1); sync(); })),
    h("div", { class: "trim-row" }, btn("▶ Escuchar el recorte", () => { el.currentTime = T.s; el.play(); }), lenLbl)));
  if (T.dur) setTimeout(ready);
  return out;
}

function saveButtons(name, blob) {
  const list = [];
  if (claudeDownloads) {
    list.push(h("button", { class: "primary small", onclick: async () => {
      try { await claudeDownloads.save({ filename: name, data: blob }); } catch (e) { if (e && e.code !== "declined") alert2("No se pudo guardar: " + (e.message || e.code)); }
    } }, "Guardar"));
    return list;
  }
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && matchMedia("(pointer: coarse)").matches && navigator.canShare({ files: [file] })) {
    list.push(h("button", { class: "ghost small", onclick: async () => { try { await navigator.share({ files: [file], title: name }); } catch {} } }, "Compartir"));
  }
  list.push(h("a", { class: "primary small", href: URL.createObjectURL(blob), download: name }, "Descargar"));
  return list;
}
function alert2(msg) { const t = $("#conv-toast"); t.textContent = msg; t.hidden = false; clearTimeout(alert2.t); alert2.t = setTimeout(() => (t.hidden = true), 4000); }

// ---------------------------------------------------------------- interfaz
function render() {
  const T = TABS[tab];
  document.querySelectorAll(".conv-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  const root = $("#conv-panel");
  root.textContent = "";
  root.append(h("p", { class: "conv-help" }, T.help));
  const opts = h("div", { class: "opts" }, ...T.options(T.state));
  if (T.optionsFirst) root.append(opts);

  {
    const input = h("input", { type: "file", multiple: !(T.single && T.single(T.state)), accept: typeof T.accept === "function" ? T.accept(T.state) : T.accept, hidden: true, onchange: () => { addFiles([...input.files]); input.value = ""; } });
    const drop = h("label", { class: "drop", tabIndex: 0 }, input,
      h("span", { class: "drop-icon" }, T.icon), h("b", {}, "Elige o arrastra tus archivos"), h("span", {}, "Se procesan en tu dispositivo: no se suben a ningún sitio."));
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles([...e.dataTransfer.files]); });
    root.append(drop);
  }

  if (files.length) {
    const list = h("ul", { class: "files" });
    files.forEach((f, i) => list.append(h("li", { id: "file-" + i },
      h("div", { class: "fi" }, h("b", {}, f.name), h("span", {}, size(f.size))),
      h("div", { class: "fs" }), h("div", { class: "bar" }, h("i")),
      T.reorder && T.reorder(T.state) && files.length > 1 ? h("div", { class: "mv" },
        h("button", { "aria-label": "Subir", disabled: i === 0, onclick: () => { [files[i - 1], files[i]] = [files[i], files[i - 1]]; render(); } }, "↑"),
        h("button", { "aria-label": "Bajar", disabled: i === files.length - 1, onclick: () => { [files[i + 1], files[i]] = [files[i], files[i + 1]]; render(); } }, "↓")) : null,
      h("button", { class: "x", "aria-label": "Quitar", onclick: () => { files.splice(i, 1); render(); } }, "✕"))));
    root.append(list);
  }
  if (!T.optionsFirst) root.append(opts);
  if (T.after) { const a = T.after(T.state); if (a) root.append(a); }
  const go = h("button", { class: "primary big", disabled: !files.length, onclick: () => run(go) }, T.goLabel ? T.goLabel(T.state, files.length) : files.length > 1 ? `Convertir ${files.length} archivos` : "Convertir");
  root.append(h("div", { class: "go" }, go, files.length ? h("button", { class: "ghost", onclick: () => { files = []; render(); } }, "Vaciar") : null));
  root.append(h("div", { id: "results" }));
}

async function run(btn) {
  const T = TABS[tab], st = T.state;
  btn.disabled = true;
  const results = [];
  const row = (i) => $("#file-" + i);
  const setStatus = (i, text, p, cls) => {
    const r = row(i); if (!r) return;
    r.querySelector(".fs").textContent = text;
    if (p != null) r.querySelector(".bar i").style.width = Math.round(p * 100) + "%";
    r.className = cls || "";
  };
  try {
    if (T.needsEngine && T.needsEngine(st)) {
      setStatus(0, "Preparando el motor de conversión (unos 30 MB, solo la primera vez)…", 0, "busy");
      try { await loadFFmpeg(); }
      catch (e) {
        if (!(tab === "video" && (st.out === "mp4" || st.out === "webm") && !st.size && st.vol === "0" && !(st.trim && st.trim.on))) {
          throw new Error("No se pudo descargar el motor de conversión. Necesitas conexión a internet la primera vez" + (window.claude ? " (dentro de claude.ai no está disponible: usa youniversesvideo.netlify.app/convertidor)." : "."));
        }
      }
    }
    const all = T.convertAll && (await T.convertAll(files, st, (i, s, cls = "busy", p = 1, items) => {
      setStatus(i, s, p, cls);
      if (items && items.length === 1 && row(i)) row(i).querySelector(".x")?.replaceWith(h("div", { class: "save" }, ...saveButtons(items[0].name, items[0].blob)));
    }));
    if (all) {
      results.push(...all.map((r) => ({ ...r, i: -1 })));
      if (!all.length && !files.some((_, i) => row(i) && row(i).className === "err")) alert2("No se generó ningún archivo.");
    } else for (let i = 0; i < files.length; i++) {
      setStatus(i, "Convirtiendo…", 0, "busy");
      try {
        const r = await T.convert(files[i], st, (p) => typeof p === "string" ? setStatus(i, p, null, "busy") : setStatus(i, `Convirtiendo… ${Math.round(p * 100)} %`, p, "busy"));
        setStatus(i, `Listo · ${size(r.blob.size)}${r.note ? " · " + r.note : ""}`, 1, "done");
        const rr = row(i); rr.querySelector(".x").replaceWith(h("div", { class: "save" }, ...saveButtons(r.name, r.blob)));
        results.push({ ...r, i });
      } catch (e) {
        (window.yvReport && window.yvReport(e, tab), setStatus(i, String(e.message || e), 0, "err"));
      }
    }
  } catch (e) {
    alert2(String(e.message || e));
    for (let i = 0; i < files.length; i++) if (row(i) && row(i).className === "busy") (window.yvReport && window.yvReport(e, tab), setStatus(i, String(e.message || e), 0, "err"));
  }
  const res = $("#results");
  const fromAll = results.filter((r) => r.i === -1);
  if (fromAll.length === 1 && !(tab === "pdf" && files.length === 1 && !["merge", "img2pdf"].includes(st.op))) {
    res.append(h("div", { class: "result-all" }, h("b", {}, fromAll[0].name), h("span", {}, size(fromAll[0].blob.size)), ...saveButtons(fromAll[0].name, fromAll[0].blob)));
  } else if (fromAll.length > 1) {
    const zip = zipWrite(await Promise.all(fromAll.map(async (r) => ({ name: r.name, data: new Uint8Array(await r.blob.arrayBuffer()) }))));
    res.append(h("div", { class: "result-all" }, h("b", {}, `Todos los archivos (${fromAll.length}) en ZIP`), h("span", {}, size(zip.size)), ...saveButtons("youniverses-" + (tab === "pdf" ? st.op : "convertidos") + ".zip", zip)));
    if (fromAll.length <= 60) res.append(h("ul", { class: "files out" }, ...fromAll.map((r) => h("li", { class: "done" }, h("div", { class: "fi" }, h("b", {}, r.name), h("span", {}, size(r.blob.size))), h("div", { class: "save" }, ...saveButtons(r.name, r.blob))))));
  } else if (results.length > 1) {
    const zip = zipWrite(await Promise.all(results.map(async (r) => ({ name: r.name, data: new Uint8Array(await r.blob.arrayBuffer()) }))));
    res.append(h("div", { class: "result-all" }, h("b", {}, `Todos los archivos (${results.length})`), h("span", {}, size(zip.size)), ...saveButtons("youniverses-convertidos.zip", zip)));
  }
  btn.disabled = false;
  btn.textContent = "Convertir de nuevo";
  ranOnce = true;
}

document.querySelectorAll(".conv-tabs button").forEach((b) => b.addEventListener("click", () => {
  tab = b.dataset.tab; files = []; ranOnce = false; history.replaceState(null, "", "#" + tab); render();
}));
window.addEventListener("hashchange", () => { const t = location.hash.slice(1); if (TABS[t] && t !== tab) { tab = t; files = []; render(); } });
canEncode("image/avif");
render();

window.__conv = { TABS, get files() { return files; }, set files(v) { files = v; }, render, run: () => run($(".go .primary")) };
