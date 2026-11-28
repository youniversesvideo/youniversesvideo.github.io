// Mezcla de audio sin reproducir en tiempo real (OfflineAudioContext): rápida y exacta.
// Se usa para exportar «solo audio» y para preparar el audio de la transcripción.
import { clipLen, totalDuration } from "./model.js";

const decoded = new Map(); // mediaId -> AudioBuffer | null

export async function decodeMedia(rec) {
  if (decoded.has(rec.id)) return decoded.get(rec.id);
  let buf = null;
  try {
    const data = await rec.blob.arrayBuffer();
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = new OAC(2, 1, 48000);
    buf = await new Promise((res, rej) => {
      const p = ctx.decodeAudioData(data, res, rej);
      if (p && p.then) p.then(res, rej);
    });
  } catch { buf = null; } // vídeo sin pista de sonido o formato no compatible
  decoded.set(rec.id, buf);
  return buf;
}

/** Clips que suenan: [{ clip, track }] */
export function soundingClips(project, onlyIds = null) {
  const out = [];
  for (const tr of project.tracks) {
    if ((tr.kind !== "video" && tr.kind !== "audio") || tr.muted) continue;
    for (const c of tr.clips) {
      if (c.kind === "image" || c.muted || !c.mediaId) continue;
      if (onlyIds && !onlyIds.has(c.id)) continue;
      out.push({ clip: c, track: tr });
    }
  }
  return out;
}

/**
 * Mezcla el sonido del proyecto (o de algunos clips) en un AudioBuffer.
 * opts: { sampleRate, channels, from, to, onlyIds }
 */
export async function mixdown(project, media, opts = {}) {
  const sr = opts.sampleRate || 48000, ch = opts.channels || 2;
  const from = opts.from || 0, to = opts.to ?? totalDuration(project);
  const length = Math.max(1, Math.ceil((to - from) * sr));
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new OAC(ch, length, sr);
  for (const { clip: c, track: tr } of soundingClips(project, opts.onlyIds)) {
    const rec = media.get(c.mediaId);
    if (!rec) continue;
    const buf = await decodeMedia(rec);
    if (!buf) continue;
    const len = clipLen(c);
    let start = c.start - from, offset = c.in || 0, dur = len;
    if (start + dur <= 0 || start >= to - from) continue;
    if (start < 0) { offset -= start; dur += start; start = 0; }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    const vol = c.volume ?? 1;
    const fi = tr.kind === "audio" ? c.fadeIn : c.aFadeIn, fo = tr.kind === "audio" ? c.fadeOut : c.aFadeOut;
    const t0 = c.start - from, t1 = t0 + len;
    g.gain.setValueAtTime(fi > 0 ? 0 : vol, Math.max(0, t0));
    if (fi > 0) g.gain.linearRampToValueAtTime(vol, Math.max(0, t0 + fi));
    if (fo > 0) { g.gain.setValueAtTime(vol, Math.max(0, t1 - fo)); g.gain.linearRampToValueAtTime(0, Math.max(0, t1)); }
    src.connect(g).connect(ctx.destination);
    src.start(start, offset, dur);
  }
  return ctx.startRendering ? await new Promise((res, rej) => {
    ctx.oncomplete = (e) => res(e.renderedBuffer);
    const p = ctx.startRendering();
    if (p && p.then) p.then(res, rej);
  }) : null;
}

export function toWav(buffer) {
  const ch = buffer.numberOfChannels, sr = buffer.sampleRate, n = buffer.length;
  const out = new ArrayBuffer(44 + n * ch * 2);
  const v = new DataView(out);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * ch * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * ch * 2, true);
  const chans = []; for (let c = 0; c < ch; c++) chans.push(buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const s = Math.max(-1, Math.min(1, chans[c][i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2;
  }
  return new Blob([out], { type: "audio/wav" });
}

/** Mono a 16 kHz (lo que necesita el reconocimiento de voz). */
export async function toMono16k(buffer) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new OAC(1, Math.max(1, Math.ceil(buffer.duration * 16000)), 16000);
  const src = ctx.createBufferSource();
  src.buffer = buffer; src.connect(ctx.destination); src.start();
  const r = await ctx.startRendering();
  return r.getChannelData(0);
}
