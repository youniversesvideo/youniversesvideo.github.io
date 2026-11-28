// Audio y vídeo: ffmpeg (WebAssembly) bajo demanda y alternativas nativas del navegador.
const CORE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/";
let worker = null, loadP = null, seq = 0;
const pending = new Map();
let progressCb = null;

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./ffmpeg-worker.js", import.meta.url));
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "progress") { if (progressCb) progressCb(Math.max(0, Math.min(1, m.data.progress || 0))); return; }
    if (m.type === "log") return;
    const p = pending.get(m.id); if (!p) return;
    pending.delete(m.id);
    m.ok ? p.resolve(m) : p.reject(new Error(m.error || `ffmpeg terminó con error (${m.ret})`));
  };
  worker.onerror = (e) => { for (const p of pending.values()) p.reject(new Error(e.message || "Error del motor de conversión")); pending.clear(); };
  return worker;
}
function call(msg, transfer = []) {
  const id = ++seq;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); getWorker().postMessage({ ...msg, id }, transfer); });
}

/** Carga ffmpeg (unos 30 MB la primera vez; luego queda en la caché del navegador). */
export function loadFFmpeg() {
  if (!loadP) loadP = call({ cmd: "load", coreURL: CORE + "ffmpeg-core.js", wasmURL: CORE + "ffmpeg-core.wasm" })
    .catch((e) => { loadP = null; worker && worker.terminate(); worker = null; throw e; });
  return loadP;
}
export const ffmpegReady = () => !!loadP;

/** inputs: [{ name, file }] · args: argumentos de ffmpeg (sin -i de entrada si ya van en args) */
export async function ffmpegRun({ inputs, args, output, mime, onProgress }) {
  await loadFFmpeg();
  const files = [];
  for (const i of inputs) files.push({ name: i.name, data: new Uint8Array(await i.file.arrayBuffer()) });
  progressCb = onProgress;
  try {
    const r = await call({ cmd: "exec", files, args: [...args, output], output }, files.map((f) => f.data.buffer));
    return new Blob([r.out], { type: mime });
  } finally { progressCb = null; }
}

// ---------------------------------------------------------------- recetas
export const AUDIO_OUT = {
  mp3: { label: "MP3", ext: "mp3", mime: "audio/mpeg", args: (br) => ["-vn", "-c:a", "libmp3lame", "-b:a", br] },
  m4a: { label: "M4A (AAC)", ext: "m4a", mime: "audio/mp4", args: (br) => ["-vn", "-c:a", "aac", "-b:a", br] },
  wav: { label: "WAV", ext: "wav", mime: "audio/wav", args: () => ["-vn", "-c:a", "pcm_s16le"], native: true },
  ogg: { label: "OGG (Vorbis)", ext: "ogg", mime: "audio/ogg", args: () => ["-vn", "-c:a", "libvorbis", "-q:a", "5"] },
  opus: { label: "OPUS", ext: "opus", mime: "audio/ogg", args: (br) => ["-vn", "-c:a", "libopus", "-b:a", br === "320k" ? "256k" : br] },
  flac: { label: "FLAC", ext: "flac", mime: "audio/flac", args: () => ["-vn", "-c:a", "flac"] },
  aiff: { label: "AIFF", ext: "aiff", mime: "audio/aiff", args: () => ["-vn", "-c:a", "pcm_s16be"] },
  aac: { label: "AAC", ext: "aac", mime: "audio/aac", args: (br) => ["-vn", "-c:a", "aac", "-b:a", br, "-f", "adts"] },
  alac: { label: "ALAC (Apple sin pérdida)", ext: "m4a", mime: "audio/mp4", args: () => ["-vn", "-c:a", "alac"] },
  wma: { label: "WMA", ext: "wma", mime: "audio/x-ms-wma", args: (br) => ["-vn", "-c:a", "wmav2", "-b:a", br === "320k" ? "256k" : br, "-f", "asf"] },
  ac3: { label: "AC3", ext: "ac3", mime: "audio/ac3", args: (br) => ["-vn", "-c:a", "ac3", "-b:a", br] },
  mp2: { label: "MP2", ext: "mp2", mime: "audio/mpeg", args: (br) => ["-vn", "-c:a", "mp2", "-b:a", br] },
};

const scaleFor = (res) => (res && res !== "orig"
  ? ["-vf", `scale='if(gte(iw,ih),-2,min(iw,${res}))':'if(gte(iw,ih),min(ih,${res}),-2)'`] : []);
const CRF = { alta: 20, media: 25, baja: 31 };

export const VIDEO_OUT = {
  mp4: { label: "MP4 (H.264)", ext: "mp4", mime: "video/mp4", args: (o) => [...scaleFor(o.res), "-c:v", "libx264", "-preset", "veryfast", "-crf", String(CRF[o.q]), "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"] },
  webm: { label: "WebM", ext: "webm", mime: "video/webm", args: (o) => [...scaleFor(o.res), "-c:v", "libvpx", "-crf", { alta: "6", media: "10", baja: "20" }[o.q], "-b:v", { alta: "4M", media: "2M", baja: "1M" }[o.q], "-deadline", "realtime", "-cpu-used", "8", "-c:a", "libopus", "-b:a", "128k"] },
  mov: { label: "MOV", ext: "mov", mime: "video/quicktime", args: (o) => [...scaleFor(o.res), "-c:v", "libx264", "-preset", "veryfast", "-crf", String(CRF[o.q]), "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k"] },
  mkv: { label: "MKV", ext: "mkv", mime: "video/x-matroska", args: (o) => [...scaleFor(o.res), "-c:v", "libx264", "-preset", "veryfast", "-crf", String(CRF[o.q]), "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k"] },
  avi: { label: "AVI", ext: "avi", mime: "video/x-msvideo", args: (o) => [...scaleFor(o.res), "-c:v", "mpeg4", "-q:v", { alta: "3", media: "5", baja: "8" }[o.q], "-c:a", "libmp3lame", "-b:a", "192k"] },
  gif: { label: "GIF animado", ext: "gif", mime: "image/gif", args: (o) => ["-an", "-vf", `fps=12,scale=${o.res && o.res !== "orig" ? Math.min(+o.res, 720) : 480}:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer`, "-loop", "0"] },
};

export const AUDIO_TO_VIDEO = {
  black: { label: "Fondo negro", args: (inName) => ["-f", "lavfi", "-i", "color=c=black:s=1280x720:r=24", "-i", inName, "-shortest", "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"] },
  image: { label: "Con una imagen", args: (inName, img) => ["-loop", "1", "-i", img, "-i", inName, "-shortest", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"] },
  waves: { label: "Ondas de sonido", args: (inName) => ["-i", inName, "-filter_complex", "[0:a]showwaves=s=1280x720:mode=cline:rate=25:colors=0x8b7dff,format=yuv420p[v]", "-map", "[v]", "-map", "0:a", "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"] },
};

// ---------------------------------------------------------------- alternativas nativas
export async function decodeAudioFile(file) {
  const data = await file.arrayBuffer();
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new OAC(2, 1, 48000);
  return new Promise((res, rej) => { const p = ctx.decodeAudioData(data, res, () => rej(new Error("Este navegador no puede leer el audio de ese archivo."))); if (p && p.then) p.then(res, () => {}); });
}

// ---------------------------------------------------------------- recorte y volumen
/** Opciones de edición → argumentos de ffmpeg: recorte (antes de -i) y filtro de audio. */
export function editArgs(ed = {}) {
  const pre = [], af = [];
  if (ed.trim && ed.trim.on) { if (ed.trim.s > 0.01) pre.push("-ss", ed.trim.s.toFixed(3)); if (ed.trim.e < ed.trim.dur - 0.01) pre.push("-to", ed.trim.e.toFixed(3)); }
  if (ed.vol === "norm") af.push("loudnorm=I=-16:TP=-1.5:LRA=11");
  else if (ed.vol && ed.vol !== "0") af.push(`volume=${ed.vol}dB`);
  return { pre, af: af.length ? ["-af", af.join(",")] : [] };
}
/** Inserta el recorte antes de la entrada indicada. */
export function withEdits(args, inName, ed, { audio = true } = {}) {
  const { pre, af } = editArgs(ed);
  const out = [...args];
  const k = out.indexOf(inName);
  if (pre.length && k > 0) out.splice(k - 1, 0, ...pre);
  if (audio && af.length && !out.includes("-filter_complex") && !out.includes("-an")) {
    const after = out.indexOf(inName) + 1; out.splice(after, 0, ...af);
  }
  return out;
}
/** Lo mismo sin ffmpeg, sobre el sonido ya decodificado. */
export function editBuffer(buf, ed = {}) {
  const sr = buf.sampleRate, ch = buf.numberOfChannels;
  let a = 0, b = buf.length;
  if (ed.trim && ed.trim.on) { a = Math.max(0, Math.floor(ed.trim.s * sr)); b = Math.min(buf.length, Math.ceil(ed.trim.e * sr)); }
  const n = Math.max(1, b - a);
  const out = new AudioBuffer({ length: n, numberOfChannels: ch, sampleRate: sr });
  let gain = 1;
  if (ed.vol === "norm") {
    let sum = 0, peak = 0;
    for (let c = 0; c < ch; c++) { const d = buf.getChannelData(c); for (let i = a; i < b; i++) { const v = d[i]; sum += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); } }
    const rms = Math.sqrt(sum / (n * ch)) || 1e-9;
    gain = Math.min(10 ** (-16 / 20) / rms, 10 ** (-1 / 20) / (peak || 1));
  } else if (ed.vol && ed.vol !== "0") gain = 10 ** (parseFloat(ed.vol) / 20);
  for (let c = 0; c < ch; c++) {
    const d = buf.getChannelData(c).subarray(a, b), o = out.getChannelData(c);
    for (let i = 0; i < n; i++) o[i] = Math.max(-1, Math.min(1, d[i] * gain));
  }
  return out;
}

/** Bitrate de vídeo para que el archivo quede por debajo de un tamaño (MB). */
export function bitrateFor(targetMB, seconds) {
  const totalK = (targetMB * 8 * 1024 * 0.94) / Math.max(1, seconds); // kbit/s con margen para el contenedor
  const audioK = totalK < 500 ? 64 : 128;
  const videoK = Math.max(80, Math.floor(totalK - audioK));
  const maxH = videoK < 400 ? 360 : videoK < 900 ? 480 : videoK < 2000 ? 720 : videoK < 4500 ? 1080 : 0;
  return { videoK, audioK, maxH, tooSmall: totalK - audioK < 80 };
}
export function sizeArgs(targetMB, seconds) {
  const { videoK, audioK, maxH } = bitrateFor(targetMB, seconds);
  return [...(maxH ? ["-vf", `scale='if(gte(iw,ih),-2,min(iw,${maxH}))':'if(gte(iw,ih),min(ih,${maxH}),-2)'`] : []),
    "-c:v", "libx264", "-preset", "veryfast", "-b:v", videoK + "k", "-maxrate", Math.round(videoK * 1.25) + "k", "-bufsize", videoK * 2 + "k",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", audioK + "k", "-movflags", "+faststart"];
}

export function toWav(buffer) {
  const ch = Math.min(2, buffer.numberOfChannels), sr = buffer.sampleRate, n = buffer.length;
  const out = new ArrayBuffer(44 + n * ch * 2), v = new DataView(out);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * ch * 2, true); str(8, "WAVE"); str(12, "fmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * ch * 2, true);
  const chans = []; for (let c = 0; c < ch; c++) chans.push(buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const s = Math.max(-1, Math.min(1, chans[c][i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return new Blob([out], { type: "audio/wav" });
}

export function toAiff(buffer) {
  const ch = Math.min(2, buffer.numberOfChannels), sr = buffer.sampleRate, n = buffer.length;
  const data = n * ch * 2, out = new ArrayBuffer(54 + data), v = new DataView(out);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "FORM"); v.setUint32(4, 46 + data); str(8, "AIFF");
  str(12, "COMM"); v.setUint32(16, 18); v.setInt16(20, ch); v.setUint32(22, n); v.setInt16(26, 16);
  // frecuencia como número de 80 bits (IEEE 754 extendido)
  let e = Math.floor(Math.log2(sr)), m = sr / 2 ** e;
  v.setUint16(28, 16383 + e); v.setUint32(30, Math.floor(m * 2 ** 31) >>> 0); v.setUint32(34, 0);
  str(38, "SSND"); v.setUint32(42, 8 + data); v.setUint32(46, 0); v.setUint32(50, 0);
  const chans = []; for (let c = 0; c < ch; c++) chans.push(buffer.getChannelData(c));
  let o = 54;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const s = Math.max(-1, Math.min(1, chans[c][i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff); o += 2; }
  return new Blob([out], { type: "audio/aiff" });
}

/** Regraba un vídeo en tiempo real con MediaRecorder (sin ffmpeg). */
export async function nativeVideo(file, want, onProgress) {
  const types = want === "webm" ? ["video/webm;codecs=vp9,opus", "video/webm"] : ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4"];
  const mime = types.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } });
  const v = document.createElement("video");
  if (!mime || !v.captureStream && !v.mozCaptureStream) throw new Error("Este navegador no puede convertir vídeo sin el motor de conversión.");
  v.src = URL.createObjectURL(file); v.playsInline = true; v.muted = false; v.volume = 0.0001;
  await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = () => j(new Error("Este navegador no puede abrir ese vídeo.")); });
  const stream = (v.captureStream || v.mozCaptureStream).call(v);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
  const chunks = []; rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((r) => (rec.onstop = r));
  v.ontimeupdate = () => onProgress && onProgress(v.currentTime / (v.duration || 1));
  rec.start(1000); await v.play();
  await new Promise((r) => (v.onended = r));
  rec.stop(); await done; URL.revokeObjectURL(v.src);
  return new Blob(chunks, { type: mime.split(";")[0] });
}
