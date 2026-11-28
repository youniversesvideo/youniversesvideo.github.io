// Exportación rápida con WebCodecs: cada fotograma se dibuja y se codifica uno a uno (sin reproducir en tiempo real),
// el sonido se mezcla aparte y todo se une en un MP4. Suele ir varias veces más rápido que la duración del vídeo
// y no depende de que la pestaña esté a la vista.
import { renderFrame, totalDuration } from "./render.js";
import { Adjuster } from "./gl.js";
import { outputSize } from "./export.js";
import { muxMP4 } from "./mp4mux.js";
import { mixdown } from "./audio.js";
import { FrameProvider } from "./frames.js";
import { activeClip } from "./model.js";

const FPS = 30;
const VIDEO_CODECS = ["avc1.640028", "avc1.4d0028", "avc1.42e028"];

/** Ceder el control sin temporizadores (que el navegador ralentiza en segundo plano). */
const chan = new MessageChannel(); const waiters = [];
chan.port1.onmessage = () => { const r = waiters.shift(); r && r(); };
const yieldNow = () => new Promise((r) => { waiters.push(r); chan.port2.postMessage(0); });

let cached = null;
/** ¿Se puede usar la exportación rápida? Devuelve { codec, audio: "aac" | "opus" | null } o null. */
export async function fastExportSupport(W = 1920, H = 1080, software = false) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") return null;
  const key = W + "x" + H + (software ? "s" : "");
  const hw = software ? { hardwareAcceleration: "prefer-software" } : {};
  if (cached && cached.key === key) return cached.value;
  let codec = null;
  for (const c of VIDEO_CODECS) {
    try { if ((await VideoEncoder.isConfigSupported({ codec: c, width: W, height: H, bitrate: 8e6, framerate: FPS, avc: { format: "avc" }, ...hw })).supported) { codec = c; break; } } catch {}
  }
  let audio = null;
  if (codec && typeof AudioEncoder !== "undefined") {
    for (const [c, name] of [["mp4a.40.2", "aac"], ["opus", "opus"]]) {
      try { if ((await AudioEncoder.isConfigSupported({ codec: c, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 })).supported) { audio = name; break; } } catch {}
    }
  }
  const value = codec ? { codec, audio, hw } : null;
  cached = { key, value };
  return value;
}

/** Espera (sin temporizadores) a que los vídeos que se ven en este instante tengan su imagen. */
async function settle(engine) {
  for (let i = 0; i < 12; i++) {
    if (engine.activeReady()) return true;
    const busy = [...(engine.want || new Map()).keys()].filter((el) => el.seeking || el.readyState < 2);
    if (!busy.length) return true;
    await Promise.race([
      ...busy.map((el) => new Promise((r) => { const f = () => { el.removeEventListener("seeked", f); el.removeEventListener("loadeddata", f); el.removeEventListener("canplay", f); r(); };
        el.addEventListener("seeked", f); el.addEventListener("loadeddata", f); el.addEventListener("canplay", f); })),
      new Promise((r) => setTimeout(r, 250)),
    ]);
  }
  return false;
}

/** Espera una promesa, pero no para siempre: se corta si tarda demasiado o si se cancela la exportación. */
function bounded(p, ms, what, signal) {
  let tm, off = () => {};
  const timeout = new Promise((_, rej) => { tm = setTimeout(() => rej(Object.assign(new Error("Se atascó: " + what), { stall: what })), ms); });
  const abort = new Promise((_, rej) => {
    if (!signal) return;
    if (signal.aborted) return rej(new DOMException("cancelado", "AbortError"));
    const f = () => rej(new DOMException("cancelado", "AbortError"));
    signal.addEventListener("abort", f, { once: true }); off = () => signal.removeEventListener("abort", f);
  });
  return Promise.race([p, timeout, abort]).finally(() => { clearTimeout(tm); off(); });
}

export async function exportFast({ engine, project, media, quality = "1080", visual = true, audio = true, onProgress = () => {}, signal, software = false }) {
  const dur = totalDuration(project);
  if (!dur) throw new Error("El proyecto está vacío.");
  const { W, H } = outputSize(project.format, quality);
  const sup = await fastExportSupport(W, H, software);
  if (!sup) return null;

  // 1) sonido: mezcla sin reproducir
  let audioTrack = null;
  if (audio && sup.audio) {
    onProgress(0, "audio");
    const buf = await bounded(mixdown(project, media, { sampleRate: 48000, channels: 2 }), Math.max(60000, dur * 3000), "mezcla del sonido", signal);
    if (buf) audioTrack = await bounded(encodeAudio(buf, sup.audio, signal), Math.max(60000, dur * 2000), "codificación del sonido", signal);
  }
  if (signal && signal.aborted) return null;

  // 2) imagen: fotograma a fotograma
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: false });
  const adjuster = new Adjuster();
  const src = (c, tr) => engine.sourceFor(c, tr);
  const samples = [];
  let description = null, encError = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta && meta.decoderConfig && meta.decoderConfig.description) description = new Uint8Array(meta.decoderConfig.description instanceof ArrayBuffer ? meta.decoderConfig.description : meta.decoderConfig.description.buffer.slice(meta.decoderConfig.description.byteOffset, meta.decoderConfig.description.byteOffset + meta.decoderConfig.description.byteLength));
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
      samples.push({ data, pts: chunk.timestamp, key: chunk.type === "key" });
    },
    error: (e) => { encError = e; },
  });
  enc.configure({ codec: sup.codec, width: W, height: H, bitrate: W * H >= 1920 * 1080 ? 10_000_000 : 5_000_000, framerate: FPS, avc: { format: "avc" }, latencyMode: "quality", ...sup.hw });

  // Vídeos que se pueden decodificar directamente (mucho más rápido que buscar en el <video> cada fotograma)
  const providers = new Map(); // `${mediaId}:${trackId}` -> FrameProvider
  const usable = new Set();
  if (visual) {
    onProgress(0, "prep");
    const pairs = new Set();
    for (const tr of project.tracks) if (tr.kind === "video") for (const c of tr.clips) if (c.mediaId && media.get(c.mediaId)?.kind === "video") pairs.add(c.mediaId + ":" + tr.id);
    const opened = new Map();
    for (const key of pairs) {
      const mediaId = key.split(":")[0];
      let p = null;
      try {
        p = await bounded(FrameProvider.open(media.get(mediaId).blob), 15000, "lectura del vídeo", signal);
        if (p) {
          // prueba: si no da el primer fotograma enseguida, ese vídeo se coloca de la forma normal
          await bounded(p.frameAt(0), 6000, "primer fotograma", signal);
          providers.set(key, p); usable.add(mediaId);
        }
      } catch (e) {
        console.warn("fotogramas", e); if (p) try { p.close(); } catch {}
        if (e && e.name === "AbortError") { try { enc.close(); } catch {} return null; }
      }
      onProgress(0, "prep");
    }
  }
  const current = new Map(); // clip.id -> fotograma listo para dibujar
  const getSrc = (c, tr) => current.get(c.id) || src(c, tr);
  const frames = Math.max(1, Math.round(dur * FPS));
  engine.pause();
  engine.visualOnly = true; // el sonido ya está mezclado: solo hace falta colocar los vídeos
  engine.skipMedia = usable;
  try {
  for (let i = 0; i < frames; i++) {
    if (signal && signal.aborted) { try { enc.close(); } catch {} engine.visualOnly = false; engine.skipMedia = null; for (const p of providers.values()) p.close(); return null; }
    if (encError) throw encError;
    const t = Math.min(dur - 0.001, i / FPS);
    if (visual) {
      current.clear();
      for (const tr of project.tracks) {
        if (tr.kind !== "video" || tr.hidden) continue;
        const c = activeClip(tr, t);
        const p = c && providers.get(c.mediaId + ":" + tr.id);
        if (p) {
          try { const f = await bounded(p.frameAt((c.in || 0) + (t - c.start)), 5000, "fotograma", signal); if (f) current.set(c.id, f); }
          catch (e) {
            if (e && e.name === "AbortError") throw e;
            console.warn("Este vídeo se coloca de la forma normal:", e);
            providers.delete(c.mediaId + ":" + tr.id); usable.delete(c.mediaId); try { p.close(); } catch {}
            engine.skipMedia = usable;
          }
        }
      }
      engine.time = t;
      engine.sync(false);
      await settle(engine);
      if (renderFrame(ctx, W, H, project, t, getSrc, { adjuster }) === false) {
        await settle(engine);
        renderFrame(ctx, W, H, project, t, getSrc, { adjuster, force: true });
      }
    } else if (i === 0) { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H); }
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
    enc.encode(frame, { keyFrame: i % (FPS * 2) === 0 });
    frame.close();
    // no acumular demasiados fotogramas pendientes
    // (con tiempo máximo: algunos codificadores por hardware se quedan parados y el evento no llega nunca)
    while (enc.encodeQueueSize > 6) {
      if ((signal && signal.aborted) || encError) break;
      await new Promise((r) => { const tm = setTimeout(r, 50); if ("ondequeue" in enc) enc.addEventListener("dequeue", () => { clearTimeout(tm); r(); }, { once: true }); });
    }
    if (i % 3 === 0) { onProgress(i / frames, "video"); await yieldNow(); }
  }
  await bounded(enc.flush(), 60000, "cierre del vídeo", signal);
  enc.close();
  } catch (e) {
    try { enc.close(); } catch {}
    if (e && e.name === "AbortError") return null;
    throw e;
  } finally { engine.visualOnly = false; engine.skipMedia = null; for (const p of providers.values()) p.close(); }
  if (encError) throw encError;
  if (!description) throw new Error("El codificador no devolvió la configuración del vídeo.");
  onProgress(1, "mux");
  const blob = muxMP4({ video: { width: W, height: H, description, samples }, audio: audioTrack, fps: FPS });
  return { blob, ext: "mp4", mime: "video/mp4", width: W, height: H, fast: true };
}

async function encodeAudio(buf, codecName, signal) {
  const sr = 48000, ch = Math.min(2, buf.numberOfChannels);
  const out = [];
  let description = null, err = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      if (meta && meta.decoderConfig && meta.decoderConfig.description && !description) {
        const d = meta.decoderConfig.description;
        description = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
      }
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
      out.push({ data, duration: Math.round(((chunk.duration || (codecName === "aac" ? 1024 / sr * 1e6 : 20000)) * sr) / 1e6) });
    },
    error: (e) => { err = e; },
  });
  enc.configure({ codec: codecName === "aac" ? "mp4a.40.2" : "opus", sampleRate: sr, numberOfChannels: ch, bitrate: 192000 });
  const block = 4800; // 0,1 s
  const chans = []; for (let c = 0; c < ch; c++) chans.push(buf.getChannelData(c));
  for (let s = 0; s < buf.length; s += block) {
    if (signal && signal.aborted) break;
    const n = Math.min(block, buf.length - s);
    const data = new Float32Array(n * ch);
    for (let c = 0; c < ch; c++) data.set(chans[c].subarray(s, s + n), c * n);
    const ad = new AudioData({ format: "f32-planar", sampleRate: sr, numberOfFrames: n, numberOfChannels: ch, timestamp: Math.round((s * 1e6) / sr), data });
    enc.encode(ad); ad.close();
    if (err) break;
    for (let w = 0; enc.encodeQueueSize > 40 && w < 100; w++) await new Promise((r) => setTimeout(r, 10));
  }
  await enc.flush(); enc.close();
  if (err) throw err;
  if (codecName === "aac" && !description) {
    // AudioSpecificConfig AAC-LC, 48 kHz, estéreo
    description = new Uint8Array([0x11, 0x90]);
  }
  return { codec: codecName, sampleRate: sr, channels: ch, description, bitrate: 192000, samples: out };
}
