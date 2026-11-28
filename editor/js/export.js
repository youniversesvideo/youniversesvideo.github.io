// Exportación en el propio dispositivo: el proyecto se reproduce sobre un canvas y se graba
// con MediaRecorder (vídeo del canvas + mezcla de audio de Web Audio). Nada se sube a internet.
import { FORMATS, renderFrame, totalDuration } from "./render.js";
import { Adjuster } from "./gl.js";

const CANDIDATES = [
  ["video/mp4;codecs=avc1.640028,mp4a.40.2", "mp4"],
  ["video/mp4;codecs=avc1.4d0028,mp4a.40.2", "mp4"],
  ["video/mp4;codecs=avc1.42E01F,mp4a.40.2", "mp4"],
  ["video/mp4;codecs=avc1,mp4a", "mp4"],
  ["video/mp4", "mp4"],
  ["video/webm;codecs=vp9,opus", "webm"],
  ["video/webm;codecs=vp8,opus", "webm"],
  ["video/webm", "webm"],
];

export function exportSupport() {
  if (typeof MediaRecorder === "undefined" || !HTMLCanvasElement.prototype.captureStream) return null;
  for (const [mime, ext] of CANDIDATES) {
    try { if (MediaRecorder.isTypeSupported(mime)) return { mime, ext }; } catch {}
  }
  return null;
}

export function outputSize(format, quality) {
  const f = FORMATS[format];
  const k = quality === "720" ? 720 / 1080 : 1;
  const even = (n) => Math.round((n * k) / 2) * 2;
  return { W: even(f.w), H: even(f.h) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Exporta el proyecto. Debe llamarse justo después de engine.unlock() (dentro del toque del usuario).
 * Devuelve { blob, ext, mime }.
 */
export async function exportProject({ engine, project, quality = "1080", onProgress = () => {}, onPause = () => {}, signal, visual = true, audio = true }) {
  const sup = exportSupport();
  if (!sup) throw new Error("Este navegador no permite exportar vídeo. Prueba con Chrome, Edge o Safari actualizados.");
  const dur = totalDuration(project);
  if (!dur) throw new Error("El proyecto está vacío.");

  const { W, H } = outputSize(project.format, quality);
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false });
  const adjuster = new Adjuster();
  const src = (c, tr) => engine.sourceFor(c, tr);
  const draw1 = visual ? (t) => renderFrame(ctx, W, H, project, t, src, { adjuster }) : () => { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H); };
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);

  const actx = engine.ensureAudio();
  for (const el of engine.allEls()) engine.gainFor(el);
  const dest = actx.createMediaStreamDestination();
  engine.master.disconnect();
  engine.master.connect(dest); // durante la exportación no suena por los altavoces

  // Fotogramas a ritmo fijo de 30 por segundo, pedidos a mano para que las marcas de tiempo sean limpias.
  let stream = canvas.captureStream(0);
  let vtrack = stream.getVideoTracks()[0];
  const manual = vtrack && typeof vtrack.requestFrame === "function";
  if (!manual) { stream.getTracks().forEach((t) => t.stop()); stream = canvas.captureStream(30); vtrack = stream.getVideoTracks()[0]; }
  if (audio) for (const tr of dest.stream.getAudioTracks()) stream.addTrack(tr);
  const pixels = W * H;
  const rec = new MediaRecorder(stream, {
    mimeType: sup.mime,
    videoBitsPerSecond: pixels >= 1920 * 1080 ? 12_000_000 : 6_000_000,
    audioBitsPerSecond: 192_000,
  });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((r) => { rec.onstop = r; });

  const restore = () => {
    try { engine.master.disconnect(); } catch {}
    engine.master.connect(actx.destination);
    stream.getTracks().forEach((t) => t.stop());
    engine.onEnded = null;
    engine.onWaiting = null;
    document.removeEventListener("visibilitychange", onVis);
  };

  // Coloca todo al principio y espera a que el primer fotograma esté listo.
  engine.pause();
  engine.seek(0);
  for (let i = 0; i < 60; i++) {
    if (draw1(0) !== false) break;
    await sleep(50);
  }
  await sleep(150);

  let aborted = false, raf = 0, lastFrame = 0;
  const draw = (now) => {
    if (!manual || now - lastFrame >= 1000 / 30 - 2) {
      lastFrame = now;
      draw1(engine.time);
      if (manual) vtrack.requestFrame();
      onProgress(Math.min(1, engine.time / dur));
    }
    if (engine.playing) raf = requestAnimationFrame(draw);
  };

  const finished = new Promise((resolve) => { engine.onEnded = resolve; });
  const onAbort = () => { aborted = true; engine.pause(); resolve_(); };
  let resolve_ = () => {};
  const abortP = new Promise((r) => { resolve_ = r; });
  if (signal) signal.addEventListener("abort", onAbort, { once: true });

  // Mientras algún vídeo carga, la grabación se pausa: el resultado sale fluido y sincronizado.
  engine.onWaiting = (w) => { try { if (w && rec.state === "recording") rec.pause(); else if (!w && rec.state === "paused") rec.resume(); } catch {} };
  // Si la pestaña deja de verse, el navegador congela el dibujo: se pausa todo y se sigue al volver.
  let hiddenPause = false;
  const onVis = () => {
    if (document.hidden && engine.playing) {
      hiddenPause = true; engine.pause();
      try { if (rec.state === "recording") rec.pause(); } catch {}
      onPause(true);
    } else if (!document.hidden && hiddenPause) {
      hiddenPause = false; onPause(false);
      setTimeout(() => { if (!aborted) { engine.play(); raf = requestAnimationFrame(draw); } }, 250);
    }
  };
  document.addEventListener("visibilitychange", onVis);
  rec.start(1000);
  rec.pause();
  await sleep(60);
  engine.play();
  raf = requestAnimationFrame(draw);
  await Promise.race([finished, abortP]);
  cancelAnimationFrame(raf);
  if (!aborted) {
    draw1(dur - 0.001);
    if (manual) vtrack.requestFrame();
    await sleep(300);
  }
  if (rec.state === "paused") rec.resume();
  rec.stop();
  await stopped;
  restore();
  if (aborted) return null;
  onProgress(1);
  const type = sup.mime.split(";")[0];
  return { blob: new Blob(chunks, { type }), ext: sup.ext, mime: type, width: W, height: H };
}
