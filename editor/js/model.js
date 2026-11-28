// Modelo de proyecto por capas.
// Orden de las pistas en project.tracks = orden visual de arriba abajo:
//   textos → color/luz → vídeo e imagen (la pista base es la última de este grupo) → audio
// Las capas de vídeo se dibujan de abajo arriba; las de color/luz afectan solo a lo que tienen debajo.

export const RANK = { text: 0, adjust: 1, video: 2, audio: 3 };
export const TRACK_NAMES = { text: "Texto", adjust: "Color y efectos", video: "Vídeo", audio: "Audio" };

const uid = () => Math.random().toString(36).slice(2, 10);
export { uid };

export function blankProject() {
  return { version: 2, format: "16:9", media: [], markers: [], tracks: [{ id: uid(), kind: "video", main: true, clips: [] }, { id: uid(), kind: "audio", clips: [] }] };
}

export function clipLen(c) {
  return c.kind === "video" || c.kind === "audio" ? c.out - c.in : c.dur;
}
export const clipEnd = (c) => c.start + clipLen(c);

export function baseTrack(p) {
  return p.tracks.find((t) => t.main);
}

/** Recoloca la pista base sin huecos, ordena el resto y quita pistas vacías. */
export function normalize(p) {
  let base = baseTrack(p);
  if (!base) { base = { id: uid(), kind: "video", main: true, clips: [] }; p.tracks.push(base); }
  let t = 0;
  for (const c of base.clips) { c.start = t; t += clipLen(c); }
  for (const tr of p.tracks) if (!tr.main) tr.clips.sort((a, b) => a.start - b.start);
  p.tracks = p.tracks.filter((tr) => tr.main || tr.clips.length);
  // siempre hay al menos una pista de audio (vacía si hace falta), lista para añadir música o grabar
  if (!p.tracks.some((tr) => tr.kind === "audio")) p.tracks.push({ id: uid(), kind: "audio", clips: [] });
  if (!Array.isArray(p.markers)) p.markers = [];
  // Orden por categoría, conservando el orden relativo; la pista base al final de las de vídeo.
  p.tracks = p.tracks
    .map((tr, i) => ({ tr, i }))
    .sort((a, b) => (RANK[a.tr.kind] - RANK[b.tr.kind]) || ((a.tr.main ? 1 : 0) - (b.tr.main ? 1 : 0)) || (a.i - b.i))
    .map((x) => x.tr);
  return p;
}

export function totalDuration(p) {
  let d = 0;
  for (const tr of p.tracks) for (const c of tr.clips) d = Math.max(d, clipEnd(c));
  return d;
}

export function activeClip(tr, t) {
  const n = tr.clips.length;
  for (let i = 0; i < n; i++) {
    const c = tr.clips[i];
    const e = clipEnd(c);
    if (t >= c.start && (t < e || (tr.main && i === n - 1 && t <= e + 1e-6))) return c;
  }
  return null;
}

export function findClip(p, id) {
  for (const track of p.tracks) {
    const i = track.clips.findIndex((c) => c.id === id);
    if (i >= 0) return { clip: track.clips[i], track, index: i };
  }
  return null;
}

function fits(tr, start, len, ignoreId) {
  return tr.clips.every((c) => c.id === ignoreId || clipEnd(c) <= start + 1e-6 || c.start >= start + len - 1e-6);
}

function insertTrack(p, kind) {
  const tr = { id: uid(), kind, clips: [] };
  // Las nuevas pistas visuales van arriba de su grupo; las de audio, al final.
  let idx = p.tracks.findIndex((x) => RANK[x.kind] >= RANK[kind]);
  if (kind === "audio" || idx < 0) idx = kind === "audio" ? p.tracks.length : p.tracks.length;
  p.tracks.splice(idx, 0, tr);
  return tr;
}

/** Pista libre de la categoría para colocar un clip (la crea si hace falta). */
export function trackFor(p, kind, start, len, ignoreId) {
  const candidates = p.tracks.filter((t) => t.kind === kind && !t.main);
  // Para vídeo, la capa libre más baja; para el resto, la primera libre.
  const order = kind === "video" ? [...candidates].reverse() : candidates;
  for (const tr of order) if (fits(tr, start, len, ignoreId)) return tr;
  return insertTrack(p, kind);
}

/** Mueve un clip a la pista vecina (arriba = -1, abajo = +1) de su misma categoría. */
export function moveToNeighbor(p, id, dir) {
  const f = findClip(p, id);
  if (!f || f.track.main) return false;
  const { clip, track } = f;
  const same = p.tracks.filter((t) => t.kind === track.kind && !t.main);
  const i = same.indexOf(track);
  const neighbor = same[i + dir];
  let target = neighbor && fits(neighbor, clip.start, clipLen(clip), clip.id) ? neighbor : null;
  if (!target) {
    // Sin hueco en la capa vecina: nueva capa al otro lado de ella (o junto a la actual si no hay vecina).
    if (!neighbor && track.clips.length === 1) return false;
    const ref = neighbor || track;
    target = { id: uid(), kind: track.kind, clips: [] };
    p.tracks.splice(p.tracks.indexOf(ref) + (dir > 0 ? 1 : 0), 0, target);
  }
  track.clips = track.clips.filter((c) => c !== clip);
  target.clips.push(clip);
  normalize(p);
  return true;
}

/** Convierte proyectos guardados con la versión anterior (pistas fijas). */
export function migrate(p) {
  if (!p || p.version === 2) return p;
  const n = { version: 2, format: p.format || "16:9", media: p.media || [], tracks: [] };
  const texts = (p.texts || []).map((x) => ({ ...x, kind: "text" }));
  if (texts.length) n.tracks.push({ id: uid(), kind: "text", clips: texts });
  n.tracks.push({ id: uid(), kind: "video", main: true, clips: (p.main || []).map((c) => ({ opacity: 1, blend: "source-over", ...c, start: 0 })) });
  const audio = (p.audio || []).map((a) => ({ ...a, kind: "audio", fadeIn: a.fadeIn ? 1.5 : 0, fadeOut: a.fadeOut ? 1.5 : 0 }));
  if (audio.length) n.tracks.push({ id: uid(), kind: "audio", clips: audio });
  return normalize(n);
}

export const ADJUST_PRESETS = {
  none: { label: "Ninguno", bright: 0, contrast: 0, sat: 0, temp: 0, tint: 0, vignette: 0, colorAmt: 0 },
  warm: { label: "Cálido", bright: 0.03, contrast: 0.08, sat: 0.12, temp: 0.45, tint: 0.05, vignette: 0.15, colorAmt: 0 },
  cold: { label: "Frío", bright: 0, contrast: 0.1, sat: -0.05, temp: -0.45, tint: 0, vignette: 0.15, colorAmt: 0 },
  bw: { label: "B/N", bright: 0.02, contrast: 0.2, sat: -1, temp: 0, tint: 0, vignette: 0.25, colorAmt: 0 },
  vintage: { label: "Vintage", bright: 0.04, contrast: -0.1, sat: -0.3, temp: 0.3, tint: 0.1, vignette: 0.45, colorAmt: 0.12, color: "#d9a066", colorBlend: "soft-light" },
  drama: { label: "Dramático", bright: -0.05, contrast: 0.4, sat: -0.15, temp: -0.1, tint: 0, vignette: 0.55, colorAmt: 0 },
  night: { label: "Noche", bright: -0.15, contrast: 0.15, sat: -0.35, temp: -0.6, tint: -0.05, vignette: 0.5, colorAmt: 0.25, color: "#1b2a6b", colorBlend: "multiply" },
  vivid: { label: "Intenso", bright: 0.04, contrast: 0.18, sat: 0.45, temp: 0.05, tint: 0, vignette: 0, colorAmt: 0 },
};

export function newAdjust(start, dur, preset = "warm") {
  const P = ADJUST_PRESETS[preset];
  return { id: uid(), kind: "adjust", start, dur, preset, color: "#6c5ce7", colorBlend: "soft-light", fadeIn: 0, fadeOut: 0,
    bright: 0, contrast: 0, sat: 0, temp: 0, tint: 0, vignette: 0, colorAmt: 0, fx: "none", fxAmt: 0.7, ...strip(P) };
}
export function applyPreset(c, preset) {
  Object.assign(c, { color: c.color || "#6c5ce7", colorBlend: "soft-light" }, strip(ADJUST_PRESETS[preset]));
  c.preset = preset;
}
function strip(P) { const { label, ...rest } = P; return rest; }

export const BLENDS = [
  ["source-over", "Normal"], ["screen", "Pantalla"], ["multiply", "Multiplicar"], ["overlay", "Superponer"],
  ["soft-light", "Luz suave"], ["hard-light", "Luz fuerte"], ["lighter", "Sumar luz"], ["color-dodge", "Sobreexponer"],
  ["lighten", "Aclarar"], ["darken", "Oscurecer"], ["difference", "Diferencia"], ["exclusion", "Exclusión"],
  ["color", "Color"], ["luminosity", "Luminosidad"],
];
