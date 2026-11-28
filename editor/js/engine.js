// Biblioteca de medios y motor de reproducción (vídeo + mezcla de audio con Web Audio).
import { totalDuration, clipLen, activeClip } from "./model.js";

export const media = new Map(); // id -> { id, name, kind, blob, url, duration, w, h, el, thumb, hasAudio }
const roleEls = new Map(); // `${id}:${role}` -> elemento de audio/vídeo
let mediaChanged = () => {};
export function onMediaChange(fn) { mediaChanged = fn; }

export function kindOf(file) {
  const t = file.type || "";
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("image/")) return "image";
  if (t.startsWith("audio/")) return "audio";
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (["mp4", "mov", "m4v", "webm", "mkv", "3gp"].includes(ext)) return "video";
  if (["jpg", "jpeg", "png", "gif", "webp", "heic", "avif", "bmp"].includes(ext)) return "image";
  if (["mp3", "m4a", "aac", "wav", "ogg", "opus", "flac"].includes(ext)) return "audio";
  return null;
}

function makeMediaEl(kind, url) {
  const el = document.createElement(kind === "audio" ? "audio" : "video");
  el.preload = "auto";
  el.playsInline = true;
  el.setAttribute("playsinline", "");
  el.setAttribute("webkit-playsinline", "");
  el.crossOrigin = "anonymous";
  el.src = url;
  for (const ev of ["seeked", "loadeddata", "canplay"]) el.addEventListener(ev, () => mediaChanged(el));
  return el;
}

function once(el, ev, ms = 15000) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error("timeout")), ms);
    el.addEventListener(ev, () => { clearTimeout(to); resolve(); }, { once: true });
    el.addEventListener("error", () => { clearTimeout(to); reject(el.error || new Error("error")); }, { once: true });
  });
}

async function makeThumb(el, kind) {
  try {
    const c = document.createElement("canvas");
    const [w, h] = kind === "image" ? [el.naturalWidth, el.naturalHeight] : [el.videoWidth, el.videoHeight];
    if (!w || !h) return null;
    c.height = 96; c.width = Math.max(32, Math.round((96 * w) / h));
    if (kind === "video") {
      el.currentTime = Math.min(0.5, (el.duration || 1) / 3);
      await once(el, "seeked", 5000);
    }
    c.getContext("2d").drawImage(el, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.6);
  } catch { return null; }
}

/** Carga un archivo (o un blob guardado) en la biblioteca. */
export async function loadMedia({ id, name, kind, blob, duration: knownDuration }) {
  const url = URL.createObjectURL(blob);
  const rec = { id, name, kind, blob, url, duration: 0, w: 0, h: 0, el: null, thumb: null, hasAudio: true };
  if (kind === "image") {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    rec.el = img; rec.w = img.naturalWidth; rec.h = img.naturalHeight;
    rec.thumb = await makeThumb(img, "image");
  } else {
    const el = makeMediaEl(kind, url);
    el.muted = false;
    if (el.readyState < 1) await once(el, "loadedmetadata");
    rec.duration = isFinite(el.duration) ? el.duration : 0;
    if (!rec.duration && knownDuration) rec.duration = knownDuration; // grabaciones del navegador sin duración en cabecera
    if (!rec.duration) {
      // Algunos archivos no indican la duración hasta leerlos enteros.
      el.currentTime = 1e7; await once(el, "seeked").catch(() => {}); rec.duration = el.duration || 0; el.currentTime = 0;
    }
    rec.w = el.videoWidth || 0; rec.h = el.videoHeight || 0;
    rec.el = el;
    if (kind === "video") {
      if (el.readyState < 2) await once(el, "loadeddata").catch(() => {});
      rec.thumb = await makeThumb(el, "video");
      el.currentTime = 0;
    }
    rec.firstEl = el;
  }
  media.set(id, rec);
  return rec;
}

export function unloadAll() {
  for (const r of media.values()) { try { r.el.pause && r.el.pause(); } catch {} URL.revokeObjectURL(r.url); }
  for (const el of roleEls.values()) { try { el.pause(); el.removeAttribute("src"); el.load(); } catch {} }
  media.clear(); roleEls.clear();
}

/** Un elemento por archivo y pista: así el mismo vídeo puede estar en dos capas a la vez. */
function elFor(mediaId, trackId) {
  const key = `${mediaId}:${trackId}`;
  let el = roleEls.get(key);
  if (!el) {
    const rec = media.get(mediaId);
    if (!rec || rec.kind === "image") return null;
    if (rec.firstEl && !rec.firstElUsed) { el = rec.firstEl; rec.firstElUsed = true; }
    else el = makeMediaEl(rec.kind === "audio" ? "audio" : "video", rec.url);
    roleEls.set(key, el);
  }
  return el;
}

export class Engine {
  constructor(getProject, onTick) {
    this.getProject = getProject;
    this.onTick = onTick;
    this.time = 0;
    this.playing = false;
    this.actx = null;
    this.master = null;
    this.nodes = new Map(); // el -> GainNode
    this.lastDraw = 0;
    this._raf = 0;
    this.onEnded = null;
  }

  ensureAudio() {
    if (!this.actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.actx = new AC({ latencyHint: "playback" });
      this.master = this.actx.createGain();
      this.master.connect(this.actx.destination);
    }
    if (this.actx.state !== "running") this.actx.resume().catch(() => {});
    return this.actx;
  }

  gainFor(el) {
    let g = this.nodes.get(el);
    if (!g && this.actx) {
      try {
        const src = this.actx.createMediaElementSource(el);
        g = this.actx.createGain();
        g.gain.value = 0;
        el.volume = 1; // a partir de aquí el volumen lo controla la mezcla (y los fundidos)
        src.connect(g).connect(this.master);
        this.nodes.set(el, g);
      } catch { return null; }
    }
    return g;
  }

  /** En iOS cada elemento debe «desbloquearse» dentro de un toque del usuario. */
  unlock() {
    this.ensureAudio();
    this.prepare();
    for (const el of roleEls.values()) {
      this.gainFor(el);
      if (el.paused && !el.dataset.unlocked) {
        const p = el.play();
        if (p) p.then(() => { if (!this.playing) el.pause(); el.dataset.unlocked = "1"; }).catch(() => {});
      }
    }
  }

  duration() { return totalDuration(this.getProject()); }

  play() {
    const dur = this.duration();
    if (!dur) return;
    if (this.time >= dur - 0.05) this.time = 0;
    this.unlock();
    this.playing = true;
    this.setWaiting(true); // arranca cuando todos los vídeos activos están listos
    this.sync(false);
    this.loop();
  }

  pause() {
    this.playing = false;
    this.waiting = false;
    for (const el of roleEls.values()) if (!el.paused) el.pause();
    this.onTick(this.time, true);
  }

  seek(t, opts = {}) {
    this.time = Math.max(0, Math.min(t, this.duration()));
    if (this.playing) { this.setWaiting(true); this.sync(false); }
    else this.sync(false);
    this.onTick(this.time, true, opts.scroll === false);
  }

  setWaiting(w) {
    if (this.waiting === w) return;
    this.waiting = w;
    this.waitSince = performance.now();
    if (this.onWaiting) this.onWaiting(w);
  }

  /** ¿Están listos (con imagen y sin buscar) todos los elementos que deben sonar o verse ahora? */
  activeReady() {
    for (const [el] of this.want || []) if (el.seeking || el.readyState < 2) return false;
    return true;
  }

  loop() {
    cancelAnimationFrame(this._raf);
    const step = () => {
      if (!this.playing) return;
      const now = performance.now();
      if (this.waiting) {
        this.sync(false);
        if (this.activeReady() || now - this.waitSince > 4000) {
          this.setWaiting(false);
          this.t0 = now - this.time * 1000;
          this.sync(true);
        }
        this.onTick(this.time, false);
        this._raf = requestAnimationFrame(step);
        return;
      }
      const dur = this.duration();
      this.time = (now - this.t0) / 1000;
      if (this.time >= dur) {
        this.time = dur;
        this.sync(false);
        this.pause();
        if (this.onEnded) this.onEnded();
        return;
      }
      this.sync(true);
      // Si algún vídeo se atasca o se desfasa, se espera y se resincroniza todo junto.
      if (this.stalled) {
        this.stallSince = this.stallSince || now;
        if (now - this.stallSince > 120) {
          this.stallSince = 0;
          // En la vista previa, si un vídeo va algo retrasado pero sigue reproduciéndose (móvil con poca potencia),
          // el reloj se ajusta a ese vídeo en vez de pararlo y buscar: así no da tirones ni parece a cámara lenta.
          // Al exportar (onWaiting activo) se mantiene la sincronía estricta.
          const lag = this.onWaiting ? null : this.laggard();
          if (lag != null) {
            this.time = lag.time; this.t0 = now - this.time * 1000;
            this.sync(true);
            for (const [el, w] of this.want) if (el !== lag.el && !el.seeking && Math.abs(el.currentTime - w.time) > 0.2) el.currentTime = w.time;
            this.stalled = false;
          } else { this.setWaiting(true); this.sync(false); }
        }
      } else this.stallSince = 0;
      this.onTick(this.time, false);
      this._raf = requestAnimationFrame(step);
    };
    this._raf = requestAnimationFrame(step);
  }

  /** Crea de antemano los elementos que usará el proyecto (para poder desbloquearlos en iOS). */
  prepare() {
    for (const tr of this.getProject().tracks) {
      if (tr.kind !== "video" && tr.kind !== "audio") continue;
      for (const c of tr.clips) if (c.mediaId) { const el = elFor(c.mediaId, tr.id); if (el && this.actx) this.gainFor(el); }
    }
  }

  /** Coloca cada elemento en el punto correcto y ajusta los volúmenes (con fundidos). */
  sync(playing) {
    const p = this.getProject();
    const t = this.time;
    const want = new Map(); // el -> { time, vol }
    for (const tr of p.tracks) {
      if (tr.kind !== "video" && tr.kind !== "audio") continue;
      const c = activeClip(tr, t);
      if (c && c.kind !== "image" && !(this.visualOnly && (tr.kind === "audio" || (this.skipMedia && this.skipMedia.has(c.mediaId))))) {
        const el = elFor(c.mediaId, tr.id);
        if (el) {
          const into = t - c.start, left = c.start + clipLen(c) - t;
          const fi = tr.kind === "audio" ? c.fadeIn : c.aFadeIn, fo = tr.kind === "audio" ? c.fadeOut : c.aFadeOut;
          let vol = tr.muted || c.muted ? 0 : (c.volume ?? 1);
          if (fi > 0) vol *= Math.min(1, into / fi);
          if (fo > 0) vol *= Math.min(1, left / fo);
          want.set(el, { time: c.in + into, vol: Math.max(0, vol), base: c.start - c.in, end: c.start + clipLen(c) });
        }
      }
      // Prepara el siguiente clip de la pista para que no haya salto.
      const next = this.visualOnly ? null : tr.clips.find((x) => x.start > t && x.start - t < 1.2 && x.kind !== "image");
      if (next) {
        const nel = elFor(next.mediaId, tr.id);
        if (nel && !want.has(nel) && nel.paused && Math.abs(nel.currentTime - next.in) > 0.05 && !nel.seeking) nel.currentTime = next.in;
      }
    }

    this.want = want;
    this.stalled = false;
    for (const el of roleEls.values()) {
      const w = want.get(el);
      const g = this.nodes.get(el);
      if (!w) {
        if (!el.paused) el.pause();
        if (g) g.gain.value = 0;
        continue;
      }
      if (g) { g.gain.setTargetAtTime(w.vol, this.actx.currentTime, 0.015); if (el.volume !== 1) el.volume = 1; }
      else el.volume = Math.min(1, w.vol);
      if (playing) {
        if (el.paused) {
          if (Math.abs(el.currentTime - w.time) > 0.05) el.currentTime = w.time;
          el.play().catch(() => {});
        }
        if (el.seeking || el.readyState < 3 || Math.abs(el.currentTime - w.time) > 0.35) this.stalled = true;
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - w.time) > 0.03 && !el.seeking) el.currentTime = w.time;
      }
    }
  }

  /** Vídeo que va por detrás pero se está reproduciendo bien: devuelve el instante del proyecto en el que está. */
  laggard() {
    let best = null;
    for (const [el, w] of this.want || []) {
      if (el.tagName !== "VIDEO" || el.paused || el.seeking || el.readyState < 2) continue;
      const behind = w.time - el.currentTime;
      if (behind > 0.3 && behind < 2.5) {
        const t = el.currentTime + w.base;
        if (!best || t < best.time) best = { el, time: t };
      }
    }
    return best;
  }

  /** Fuente dibujable para un clip visual (o null si aún no tiene imagen). */
  sourceFor(clip, track) {
    const rec = media.get(clip.mediaId);
    if (!rec) return null;
    if (rec.kind === "image") return rec.el;
    const el = elFor(clip.mediaId, track.id);
    return el && el.readyState >= 2 ? el : null;
  }

  allEls() { return [...roleEls.values()]; }
}

