// Dibuja un fotograma del proyecto en un canvas. Lo usan la vista previa y la exportación.

export const FORMATS = {
  "9:16": { w: 1080, h: 1920 },
  "16:9": { w: 1920, h: 1080 },
  "1:1": { w: 1080, h: 1080 },
};

export const FONTS = {
  sans: 'Inter, "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif',
  display: 'Impact, "Arial Black", "Helvetica Neue", Arial, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: '"Courier New", ui-monospace, monospace',
  round: '"Trebuchet MS", "Comic Sans MS", system-ui, sans-serif',
};

// Fondo desenfocado barato: se reduce la imagen a muy poca resolución y se amplía suavizada.
// Funciona igual en todos los navegadores (Safari no admite ctx.filter) y apenas gasta batería.
let blurCanvas = null;
function blurredBackground(ctx, W, H, src, sw, sh) {
  if (!blurCanvas) blurCanvas = document.createElement("canvas");
  const bw = Math.max(8, Math.round(W / 24)), bh = Math.max(8, Math.round(H / 24));
  if (blurCanvas.width !== bw || blurCanvas.height !== bh) { blurCanvas.width = bw; blurCanvas.height = bh; }
  const b = blurCanvas.getContext("2d");
  const s = Math.max(bw / sw, bh / sh) * 1.15;
  b.imageSmoothingEnabled = true;
  b.drawImage(src, (bw - sw * s) / 2, (bh - sh * s) / 2, sw * s, sh * s);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(blurCanvas, 0, 0, W, H);
  ctx.fillStyle = "rgba(0,0,0,.38)";
  ctx.fillRect(0, 0, W, H);
}

function sourceSize(src) {
  return [src.videoWidth || src.naturalWidth || src.displayWidth || src.width, src.videoHeight || src.naturalHeight || src.displayHeight || src.height];
}

function drawMedia(ctx, W, H, src, clip, withBg) {
  const [sw, sh] = sourceSize(src);
  if (!sw || !sh) return null;
  const cover = Math.max(W / sw, H / sh);
  const contain = Math.min(W / sw, H / sh);
  if (clip.fit === "contain" && withBg) {
    if (clip.bg === "blur") {
      blurredBackground(ctx, W, H, src, sw, sh);
    } else {
      ctx.fillStyle = clip.bg === "white" ? "#fff" : "#000";
      ctx.fillRect(0, 0, W, H);
    }
  }
  const s = (clip.fit === "contain" ? contain : cover) * (clip.zoom || 1);
  const dw = sw * s, dh = sh * s;
  const dx = (W - dw) / 2 + (clip.x || 0) * W, dy = (H - dh) / 2 + (clip.y || 0) * H;
  ctx.drawImage(src, dx, dy, dw, dh);
  return { x: dx, y: dy, w: dw, h: dh };
}

function wrapLines(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split("\n")) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(""); continue; }
    let line = words[0];
    for (let i = 1; i < words.length; i++) {
      const test = line + " " + words[i];
      if (ctx.measureText(test).width <= maxW) line = test;
      else { out.push(line); line = words[i]; }
    }
    out.push(line);
  }
  return out;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Devuelve la caja ocupada por el texto (para seleccionarlo y arrastrarlo en la vista previa).
export function drawText(ctx, W, H, tx) {
  const short = Math.min(W, H);
  const size = Math.max(8, tx.size * short);
  ctx.font = `${tx.bold ? "800" : "500"} ${size}px ${FONTS[tx.font] || FONTS.sans}`;
  ctx.textBaseline = "middle";
  const lines = wrapLines(ctx, tx.text || " ", W * 0.86);
  const lh = size * 1.22;
  const widths = lines.map((l) => ctx.measureText(l).width);
  const blockW = Math.max(...widths, size * 0.5);
  const blockH = lh * lines.length;
  const cx = tx.x * W, cy = tx.y * H;
  const align = tx.align || "center";
  const left = align === "left" ? cx - blockW / 2 : align === "right" ? cx + blockW / 2 : cx;
  ctx.textAlign = align;
  const pad = size * 0.28;

  if (tx.style === "box") {
    ctx.fillStyle = tx.boxColor || "rgba(0,0,0,.6)";
    lines.forEach((l, i) => {
      const w = widths[i]; if (!l) return;
      const x = align === "left" ? left : align === "right" ? left - w : cx - w / 2;
      roundRect(ctx, x - pad, cy - blockH / 2 + i * lh - lh * 0.02, w + pad * 2, lh * 1.04, size * 0.2);
      ctx.fill();
    });
  }
  lines.forEach((l, i) => {
    const y = cy - blockH / 2 + lh * (i + 0.5);
    if (tx.style === "outline") {
      ctx.lineJoin = "round";
      ctx.lineWidth = size * 0.16;
      ctx.strokeStyle = tx.color === "#000000" ? "#fff" : "#000";
      ctx.strokeText(l, left, y);
    } else if (tx.style !== "box") {
      ctx.shadowColor = "rgba(0,0,0,.55)";
      ctx.shadowBlur = size * 0.18;
      ctx.shadowOffsetY = size * 0.04;
    }
    ctx.fillStyle = tx.color || "#fff";
    ctx.fillText(l, left, y);
    ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  });
  return { x: cx - blockW / 2 - pad, y: cy - blockH / 2 - pad, w: blockW + pad * 2, h: blockH + pad * 2 };
}


import { clipLen, totalDuration as td } from "./model.js";
import { cssFilterFor } from "./gl.js";
export const totalDuration = td;

function fadeMul(c, t, fi, fo) {
  const len = clipLen(c), into = t - c.start, left = c.start + len - t;
  let m = 1;
  if (fi > 0) m = Math.min(m, into / fi);
  if (fo > 0) m = Math.min(m, left / fo);
  return Math.max(0, Math.min(1, m));
}

function activeIn(tr, t) {
  const n = tr.clips.length;
  for (let i = 0; i < n; i++) {
    const c = tr.clips[i], e = c.start + clipLen(c);
    if (t >= c.start && (t < e || (tr.main && i === n - 1 && t <= e + 1e-6))) return c;
  }
  return null;
}

let filterOk = null;
function canFilter(ctx) {
  if (filterOk === null) { filterOk = "filter" in ctx; if (filterOk) { ctx.filter = "blur(1px)"; filterOk = ctx.filter === "blur(1px)"; ctx.filter = "none"; } }
  return filterOk;
}

/**
 * Dibuja el instante t: capas de vídeo/imagen de abajo arriba, después color y luz
 * (solo sobre lo que hay debajo) y por último los textos.
 * getSource(clip, track) devuelve el <video>/<img> listo, o null.
 * Devuelve false si falta la imagen de algún vídeo (para no parpadear); si no, las cajas para seleccionar.
 */
export function renderFrame(ctx, W, H, project, t, getSource, opts = {}) {
  const tracks = project.tracks;
  const visual = [];
  for (let i = tracks.length - 1; i >= 0; i--) {
    const tr = tracks[i];
    if (tr.kind !== "video" || tr.hidden) continue;
    const c = activeIn(tr, t);
    if (!c) continue;
    const src = getSource(c, tr);
    if (!src) { if (!opts.force) return false; continue; }
    visual.push({ c, tr, src });
  }

  ctx.save();
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  const boxes = [];
  const fx = { shift: 0, scan: 0, noise: 0, jitter: 0, flicker: 0, shakeX: 0, shakeY: 0 };
  for (const { c, tr, src } of visual) {
    const T = transitionState(c, t);
    let a = (c.opacity ?? 1);
    const draw = { ...c };
    for (const s of T) {
      const k = 1 - s.p; // 1 al empezar la transición, 0 al terminar
      if (s.type === "fade" || (!tr.main && (s.type === "black" || s.type === "white"))) a *= s.p;
      else if (s.type === "zoom") { draw.zoom = (draw.zoom || 1) * (1 + (s.side === "in" ? 0.35 : 0.25) * k); if (!tr.main) a *= s.p; }
      else if (s.type === "slide") draw.x = (draw.x || 0) + (s.side === "in" ? 1 : -1) * k * 1.05;
      else if (s.type === "glitch") { fx.jitter += 0.03 * k; fx.shift += 0.012 * k; fx.noise += 0.06 * k; }
    }
    if (a <= 0.001) continue;
    ctx.globalAlpha = a;
    ctx.globalCompositeOperation = c.blend || "source-over";
    const box = drawMedia(ctx, W, H, src, draw, tr.main);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
    // Pasar a negro / a blanco (pista principal: cubre toda la imagen de debajo)
    if (tr.main) for (const s of T) if (s.type === "black" || s.type === "white") {
      ctx.globalAlpha = 1 - s.p; ctx.fillStyle = s.type === "black" ? "#000" : "#fff"; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
    }
    if (box) boxes.push({ id: c.id, kind: "visual", box });
  }

  // Color y luz
  const adj = { bright: 0, contrast: 0, sat: 0, temp: 0, tint: 0, vignette: 0 };
  const colors = [];
  let anyAdj = false;
  for (const tr of tracks) {
    if (tr.kind !== "adjust" || tr.hidden) continue;
    const c = activeIn(tr, t);
    if (!c) continue;
    const k = fadeMul(c, t, c.fadeIn || 0, c.fadeOut || 0);
    if (k <= 0) continue;
    for (const key of Object.keys(adj)) { adj[key] += (c[key] || 0) * k; if (c[key]) anyAdj = true; }
    if (c.colorAmt > 0) colors.push({ c, k });
    if (c.fx && c.fx !== "none") addEffect(fx, adj, c.fx, (c.fxAmt ?? 0.7) * k, t);
  }
  const anyFx = fx.shift || fx.scan || fx.noise || fx.jitter || fx.flicker || fx.shakeX || fx.shakeY;
  if (anyFx && opts.adjuster && opts.adjuster.ok) {
    adj.vignette = Math.min(1, adj.vignette); adj.sat = Math.max(-1, adj.sat);
    opts.adjuster.apply(ctx, { ...adj, ...fx, time: t });
  } else if (anyAdj) {
    adj.vignette = Math.min(1, adj.vignette); adj.sat = Math.max(-1, adj.sat);
    if (opts.adjuster && opts.adjuster.ok) opts.adjuster.apply(ctx, adj);
    else if (canFilter(ctx)) { ctx.filter = cssFilterFor(adj); ctx.drawImage(ctx.canvas, 0, 0); ctx.filter = "none"; }
  }
  for (const { c, k } of colors) {
    ctx.globalCompositeOperation = c.colorBlend || "soft-light";
    ctx.globalAlpha = Math.min(1, c.colorAmt * k);
    ctx.fillStyle = c.color || "#6c5ce7";
    ctx.fillRect(0, 0, W, H);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";

  // Textos (la pista de arriba se dibuja la última)
  for (let i = tracks.length - 1; i >= 0; i--) {
    const tr = tracks[i];
    if (tr.kind !== "text" || tr.hidden) continue;
    const tx = activeIn(tr, t);
    if (!tx) continue;
    const fade = Math.min(1, (t - tx.start) / 0.25, (tx.start + tx.dur - t) / 0.25);
    ctx.globalAlpha = tx.fade === false || opts.noFade ? 1 : Math.max(0, fade);
    boxes.push({ id: tx.id, kind: "text", box: drawText(ctx, W, H, tx) });
    ctx.globalAlpha = 1;
  }

  if (opts.selectedIds && opts.selectedIds.size) {
    const lw = Math.max(2, W / 300);
    for (const b of boxes) {
      if (!opts.selectedIds.has(b.id)) continue;
      const bx = b.box;
      ctx.strokeStyle = "#8b7dff"; ctx.lineWidth = lw;
      ctx.setLineDash([W / 60, W / 90]);
      ctx.strokeRect(Math.max(lw, bx.x), Math.max(lw, bx.y), Math.min(W - 2 * lw, bx.w), Math.min(H - 2 * lw, bx.h));
      ctx.setLineDash([]);
      if (opts.handles) {
        const hs = handleSize(W, H);
        for (const p of handlePoints(bx, W, H)) {
          ctx.fillStyle = "#fff"; ctx.strokeStyle = "#6c5ce7"; ctx.lineWidth = lw;
          ctx.beginPath(); ctx.arc(p.x, p.y, hs / 2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
      }
    }
  }
  ctx.restore();
  return boxes;
}

export const handleSize = (W, H) => Math.max(14, Math.min(W, H) / 22);
/** Esquinas de la caja de transformación, siempre dentro del lienzo para poder tocarlas. */
export function handlePoints(bx, W, H) {
  const m = handleSize(W, H) * 0.7;
  const cx = (v) => Math.max(m, Math.min(W - m, v)), cy = (v) => Math.max(m, Math.min(H - m, v));
  return [
    { x: cx(bx.x), y: cy(bx.y) }, { x: cx(bx.x + bx.w), y: cy(bx.y) },
    { x: cx(bx.x), y: cy(bx.y + bx.h) }, { x: cx(bx.x + bx.w), y: cy(bx.y + bx.h) },
  ];
}

export const TRANSITIONS = [["none", "Ninguna"], ["fade", "Fundido"], ["black", "Negro"], ["white", "Blanco"], ["zoom", "Zoom"], ["slide", "Deslizar"], ["glitch", "Glitch"]];
export const EFFECTS = [["none", "Ninguno"], ["vhs", "VHS"], ["glitch", "Glitch"], ["grain", "Grano"], ["shake", "Temblor"], ["old", "Antiguo"], ["rgb", "RGB"]];

/** Transiciones activas de un clip en el instante t: [{ side, type, p }] con p de 0 (inicio) a 1 (fin). */
export function transitionState(c, t) {
  const out = [];
  const len = clipLen(c);
  const tIn = c.tIn || (c.vFadeIn > 0 ? "fade" : "none"), dIn = c.tIn ? c.tInDur : c.vFadeIn;
  const tOut = c.tOut || (c.vFadeOut > 0 ? "fade" : "none"), dOut = c.tOut ? c.tOutDur : c.vFadeOut;
  const into = t - c.start, left = c.start + len - t;
  if (tIn !== "none" && dIn > 0 && into < dIn) out.push({ side: "in", type: tIn, p: Math.max(0, Math.min(1, into / dIn)) });
  if (tOut !== "none" && dOut > 0 && left < dOut) out.push({ side: "out", type: tOut, p: Math.max(0, Math.min(1, left / dOut)) });
  return out;
}

function rnd(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

function addEffect(fx, adj, type, a, t) {
  if (a <= 0) return;
  if (type === "vhs") { fx.shift += 0.004 * a; fx.scan += 0.22 * a; fx.noise += 0.07 * a; fx.jitter += 0.0025 * a; adj.sat -= 0.2 * a; adj.contrast += 0.08 * a; }
  else if (type === "glitch") {
    const burst = rnd(Math.floor(t * 10)) > 0.55 ? 1 : 0.15;
    fx.jitter += 0.03 * a * burst; fx.shift += 0.012 * a * burst; fx.noise += 0.03 * a;
  }
  else if (type === "grain") fx.noise += 0.14 * a;
  else if (type === "shake") { const f = Math.floor(t * 24); fx.shakeX += (rnd(f) - 0.5) * 0.02 * a; fx.shakeY += (rnd(f + 99) - 0.5) * 0.02 * a; }
  else if (type === "old") { adj.sat -= 0.85 * a; adj.temp += 0.45 * a; adj.vignette += 0.45 * a; adj.contrast += 0.1 * a; fx.noise += 0.1 * a; fx.flicker += 0.08 * a; }
  else if (type === "rgb") fx.shift += 0.009 * a;
}
