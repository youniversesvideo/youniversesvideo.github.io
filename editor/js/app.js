// YOUNIVERSES · Editor de vídeo por capas en el navegador
import { fixWebmDuration } from "./webmfix.js";
import { REMOTO } from "../../archivos.js";
import { FORMATS, renderFrame, handlePoints, handleSize, TRANSITIONS, EFFECTS } from "./render.js";
import { media, loadMedia, unloadAll, kindOf, Engine, onMediaChange } from "./engine.js";
import { exportProject, exportSupport, outputSize } from "./export.js";
import { exportFast, fastExportSupport } from "./export-fast.js";
import { Adjuster } from "./gl.js";
import * as store from "./store.js";
import { tourSteps, runTour } from "./tour.js";
import { mixdown, toWav, toMono16k, soundingClips } from "./audio.js";
import {
  blankProject, normalize, migrate, totalDuration, clipLen, clipEnd, activeClip, findClip, baseTrack,
  trackFor, moveToNeighbor, newAdjust, applyPreset, ADJUST_PRESETS, BLENDS, TRACK_NAMES, uid,
} from "./model.js";

// ---------- utilidades ----------
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = (t) => {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(1).padStart(4, "0")}`;
};
const FPS = 30;
const timeEl = document.getElementById("time"); // el reloj (se sustituye por un campo mientras se escribe)
/** mm:ss:ff (minutos, segundos y fotograma a 30 por segundo) */
const fmtF = (t) => {
  const fr = Math.max(0, Math.round((t || 0) * FPS));
  const m = Math.floor(fr / (60 * FPS)), s = Math.floor(fr / FPS) % 60, f = fr % FPS;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
};
/** Entiende «1:23:15» (m:s:f), «1:23» o «1:23.5» (m:s), «83.5» (segundos) y «45f» (fotogramas). */
function parseTime(str) {
  const v = String(str).trim().replace(",", ".");
  if (!v) return null;
  let m;
  if ((m = /^(\d+)\s*f$/i.exec(v))) return +m[1] / FPS;
  const parts = v.split(/[:'"]/).map((x) => x.trim());
  if (parts.some((x) => x === "" || isNaN(+x))) return null;
  if (parts.length === 3) return +parts[0] * 60 + +parts[1] + Math.min(+parts[2], FPS - 1) / FPS;
  if (parts.length === 2) return +parts[0] * 60 + +parts[1];
  if (parts.length === 1) return +parts[0];
  return null;
}
const snapFrame = (t) => Math.round(t * FPS) / FPS;
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
const isDesktop = () => matchMedia("(min-width: 900px) and (min-height: 560px)").matches;

// ---------- estado ----------
let project = blankProject();
let selected = null; // { id } cuando hay exactamente un clip seleccionado
let sel = new Set(); // ids seleccionados (uno o varios)
let pps = 40; // píxeles por segundo
let undoStack = [], redoStack = [], lastSnap = JSON.stringify(project);
let exporting = false;

const engine = new Engine(() => project, onTick);
const previewAdjuster = new Adjuster();

function commit() {
  normalize(project);
  const snap = JSON.stringify(project);
  if (snap === lastSnap) return;
  undoStack.push(lastSnap);
  if (undoStack.length > 80) undoStack.shift();
  redoStack = [];
  lastSnap = snap;
  autosave();
  engine.prepare();
  updateButtons();
}
function restoreSnap(snap) {
  project = JSON.parse(snap);
  lastSnap = snap;
  sel = new Set([...sel].filter((id) => findClip(project, id)));
  selected = sel.size === 1 ? { id: [...sel][0] } : null;
  autosave();
  engine.seek(Math.min(engine.time, totalDuration(project)));
  renderAll();
}
function undo() { if (!undoStack.length) return; redoStack.push(lastSnap); restoreSnap(undoStack.pop()); }
function redo() { if (!redoStack.length) return; undoStack.push(lastSnap); restoreSnap(redoStack.pop()); }

let saveTimer, saveWarned = false;
function autosave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.saveProject(project).catch(() => {}), 500);
}

function findSel() { return selected ? findClip(project, selected.id) : null; }
function selClips() { return [...sel].map((id) => findClip(project, id)).filter(Boolean); }
function setSelection(ids, openPanel = false) {
  sel = new Set(ids);
  if (!sel.size) multiMode = false;
  selected = sel.size === 1 ? { id: [...sel][0] } : null;
  renderTimeline();
  renderPanel();
  requestDraw();
  updateButtons();
  if (openPanel && sel.size) showPanel(true);
  if (!sel.size && !isDesktop()) showPanel(false);
}
function toggleInSelection(id) {
  const n = new Set(sel);
  n.has(id) ? n.delete(id) : n.add(id);
  setSelection(n);
}
function select(id, openPanel = false) {
  return setSelection(id ? [id] : [], openPanel);
}

// ---------- vista previa ----------
const canvas = $("#preview");
const pctx = canvas.getContext("2d", { alpha: false });
let boxes = [];
let drawQueued = false;

function layoutPreview() {
  const stage = $("#stage");
  const f = FORMATS[project.format];
  const pad = 20;
  const aw = stage.clientWidth - pad, ah = stage.clientHeight - pad;
  if (aw <= 0 || ah <= 0) return;
  const s = Math.min(aw / f.w, ah / f.h);
  const cw = Math.floor(f.w * s), ch = Math.floor(f.h * s);
  const wrap = $("#canvas-wrap");
  wrap.style.width = cw + "px"; wrap.style.height = ch + "px";
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const k = Math.min(1, 1280 / Math.max(f.w, f.h), (cw * dpr) / f.w);
  const iw = Math.round(f.w * k), ih = Math.round(f.h * k);
  if (canvas.width !== iw || canvas.height !== ih) { canvas.width = iw; canvas.height = ih; }
  requestDraw();
}

function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; drawPreview(); });
}
let lastPreviewDraw = 0;
function drawPreview() {
  if (exporting && performance.now() - lastPreviewDraw < 150) return;
  lastPreviewDraw = performance.now();
  const r = renderFrame(pctx, canvas.width, canvas.height, project, engine.time, (c, tr) => engine.sourceFor(c, tr),
    { selectedIds: exporting || engine.playing ? null : sel, handles: sel.size === 1, noFade: !engine.playing, adjuster: previewAdjuster });
  if (r !== false) boxes = r;
  $("#empty").hidden = totalDuration(project) > 0;
}
onMediaChange(() => { if (!engine.playing) engine.sync(false); requestDraw(); });

function onTick(t, forceUi, noScroll) {
  requestDraw();
  timeEl.textContent = fmtF(t);
  if ((engine.playing || forceUi) && !noScroll) setScroll(t * pps);
  markerBtnState();
  if (forceUi) updateButtons();
  $("#btn-play").textContent = engine.playing ? "❚❚" : "▶";
}

// ---------- línea de tiempo ----------
const tl = $("#tl-scroll"), inner = $("#tl-inner");
let expectedScroll = -1;
function setScroll(x) {
  expectedScroll = Math.round(x);
  tl.scrollLeft = x;
}
tl.addEventListener("scroll", () => {
  if (!tl.clientWidth || $("#app").classList.contains("sheet")) return; // la línea de tiempo está oculta
  if (Math.abs(tl.scrollLeft - expectedScroll) <= 1) return;
  expectedScroll = -1;
  if (engine.playing) engine.pause();
  engine.seek(tl.scrollLeft / pps);
  timeEl.textContent = fmtF(engine.time);
  updateButtons();
}, { passive: true });

function tickStep() {
  for (const s of [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]) if (s * pps >= 64) return s;
  return 600;
}

const ICON = { text: "T", adjust: "✦", video: "▣", audio: "♪" };

function clipLabel(c, tr) {
  if (c.kind === "text") return "T  " + (c.text || "").replace(/\n/g, " ");
  if (c.kind === "adjust") {
    const parts = [ADJUST_PRESETS[c.preset]?.label, c.fx && c.fx !== "none" ? EFFECTS.find(([k]) => k === c.fx)?.[1] : null].filter((x) => x && x !== "Ninguno");
    return "✦  " + (parts.join(" + ") || "Color y efectos");
  }
  const m = media.get(c.mediaId);
  if (c.kind === "audio") return (c.muted ? "🔇 " : "♪  ") + (m ? m.name : "Audio");
  return (c.kind === "video" && c.muted ? "🔇 " : "") + fmt(clipLen(c)).replace(/^00:/, "") + "s";
}

function renderTimeline() {
  const vw = tl.clientWidth;
  const P = vw / 2;
  const dur = totalDuration(project);
  inner.style.width = Math.ceil(dur * pps + vw) + "px";

  const ruler = $("#ruler");
  ruler.textContent = "";
  inner.querySelectorAll(".mk-line").forEach((x) => x.remove());
  const step = tickStep();
  for (let t = 0; t <= dur + step; t += step) {
    ruler.append(h("span", { style: `left:${P + t * pps}px` }, `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`));
    for (let k = 1; k < 4; k++) ruler.append(h("i", { style: `left:${P + (t + (step * k) / 4) * pps}px` }));
  }

  const rows = $("#tracks");
  rows.textContent = "";
  for (const tr of project.tracks) {
    const row = h("div", { class: `track ${tr.kind}${tr.main ? " main" : ""}${tr.hidden ? " off" : ""}` });
    row.dataset.track = tr.id;
    const head = h("div", { class: "th" }, h("span", { class: "ti", title: tr.main ? "Pista principal" : TRACK_NAMES[tr.kind] }, tr.main ? "★" : ICON[tr.kind]));
    if (tr.kind !== "audio") head.append(h("button", { class: "tb" + (tr.hidden ? " on" : ""), "data-tr-act": "hide", "data-tr": tr.id, title: tr.hidden ? "Mostrar capa" : "Ocultar capa" }, tr.hidden ? "◌" : "◉"));
    if (tr.kind === "audio" || tr.kind === "video") head.append(h("button", { class: "tb" + (tr.muted ? " on" : ""), "data-tr-act": "mute", "data-tr": tr.id, title: tr.muted ? "Activar sonido" : "Silenciar pista" }, tr.muted ? "🔇" : "🔊"));
    if (tr.kind === "audio" || tr.kind === "video") head.append(h("button", { class: "tb rec", "data-tr-act": "rec", "data-tr": tr.id, title: tr.kind === "audio" ? "Grabar con el micrófono en esta pista" : "Grabar con la cámara en esta pista" }, "●"));
    row.append(head);
    for (const c of tr.clips) {
      const isSel = sel.has(c.id);
      const m = media.get(c.mediaId);
      const bg = (c.kind === "video" || c.kind === "image") && m && m.thumb ? `background-image:url(${m.thumb});` : "";
      const el = h("div", { class: "clip" + (isSel ? " sel" : "") + (isSel && sel.size > 1 ? " multi" : ""), style: `left:${P + c.start * pps}px;width:${Math.max(4, clipLen(c) * pps)}px;${bg}` },
        h("span", { class: "label" }, clipLabel(c, tr)), h("span", { class: "h l" }), h("span", { class: "h r" }));
      el.dataset.id = c.id;
      row.append(el);
    }
    rows.append(row);
  }

  $("#total").textContent = "/ " + fmtF(dur);
  // marcadores
  for (const mk of project.markers || []) {
    ruler.append(h("b", { class: "mk", style: `left:${P + mk.t * pps}px`, "data-mk": mk.id, title: `Marcador · ${fmtF(mk.t)} (clic derecho para quitarlo)` }));
    inner.querySelectorAll(`.mk-line[data-mk="${mk.id}"]`).forEach((x) => x.remove());
    inner.append(h("div", { class: "mk-line", "data-mk": mk.id, style: `left:${P + mk.t * pps}px` }));
  }
  setScroll(engine.time * pps);
}

// Botones de cada pista: ocultar capa / silenciar.
$("#tracks").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tr-act]"); if (!b) return;
  e.stopPropagation();
  const tr = project.tracks.find((x) => x.id === b.dataset.tr); if (!tr) return;
  if (b.dataset.trAct === "rec") { openRecorder(tr.kind === "audio" ? "mic" : "cam", tr); return; }
  if (b.dataset.trAct === "hide") tr.hidden = !tr.hidden; else tr.muted = !tr.muted;
  commit(); renderTimeline(); requestDraw(); engine.sync(engine.playing);
});

// ---------- interacción con la línea de tiempo ----------
// · Toca un clip para seleccionarlo; con Mayús/Ctrl (o mantén pulsado en el móvil) añades más.
// · Con el ratón, arrastra en una zona vacía para seleccionar varios clips con un rectángulo.
// · Arrastra un clip seleccionado para moverlo (todos los seleccionados se mueven juntos).
// · Arrastra las asas finas de los extremos para recortar; se imantan a la línea blanca y a otros clips.
let drag = null, longTimer = 0, lastTap = { id: null, t: 0 };
let multiMode = false; // en el móvil, tras mantener pulsado, cada toque añade o quita clips
const SNAP_PX = 10;
const tip = $("#tl-tip");
function showTip(text) { tip.textContent = text; tip.hidden = false; }
function nodeOf(id) { return inner.querySelector(`.clip[data-id="${id}"]`); }

function snapTargets(exceptId) {
  const ts = [0, drag ? drag.t0Time : engine.time];
  for (const tr of project.tracks) for (const c of tr.clips) if (c.id !== exceptId) ts.push(c.start, clipEnd(c));
  for (const mk of project.markers || []) ts.push(mk.t);
  return ts;
}
function snapDelta(origEdge, d, exceptId) {
  const edge = origEdge + d;
  let best = null;
  for (const t of snapTargets(exceptId)) if (Math.abs(t - edge) * pps < SNAP_PX && (best === null || Math.abs(t - edge) < Math.abs(best - edge))) best = t;
  if (best !== null) {
    if (!drag.snapped) { drag.snapped = true; try { navigator.vibrate && navigator.vibrate(8); } catch {} }
    return best - origEdge;
  }
  drag.snapped = false;
  return d;
}

inner.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".th")) return;
  const clipNode = e.target.closest(".clip");
  const handle = e.target.closest(".h");
  drag = { x: e.clientX, y: e.clientY, moved: false, clipNode, mode: "tap", pointerId: e.pointerId,
    mouse: e.pointerType === "mouse", add: e.shiftKey || e.ctrlKey || e.metaKey, t0Time: engine.time };
  if (!clipNode) {
    if (drag.mouse && e.button === 0) {
      drag.mode = "marquee";
      drag.base = drag.add ? new Set(sel) : new Set();
      drag.box = h("div", { class: "marquee" });
      inner.append(drag.box);
      inner.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
    return;
  }
  const f = findClip(project, clipNode.dataset.id);
  if (!f) return;
  const isSel = sel.has(f.clip.id);
  Object.assign(drag, { f, c: f.clip, orig: { ...f.clip }, mainStart: f.track.main ? f.clip.start : null });
  if (handle && isSel && sel.size === 1) drag.mode = handle.classList.contains("l") ? "l" : "r";
  else if (isSel && !drag.add) {
    const group = selClips().filter((x) => !x.track.main);
    if (group.length && !f.track.main) { drag.mode = "move"; drag.group = group.map((x) => ({ c: x.clip, os: x.clip.start, track: x.track })); }
  }
  if (drag.mode === "tap" && !drag.mouse) {
    clearTimeout(longTimer);
    longTimer = setTimeout(() => {
      if (!drag || drag.moved || drag.mode !== "tap") return;
      drag.longPressed = true;
      multiMode = true;
      try { navigator.vibrate && navigator.vibrate(15); } catch {}
      if (!sel.has(f.clip.id)) toggleInSelection(f.clip.id);
      toast(`${sel.size} seleccionado${sel.size > 1 ? "s" : ""} · toca otros clips para añadirlos`, 2200);
    }, 450);
  }
  if (drag.mode !== "tap") {
    e.preventDefault();
    clipNode.setPointerCapture(e.pointerId);
    if (engine.playing) engine.pause();
  }
});

inner.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  if (Math.abs(e.clientX - drag.x) > 6 || Math.abs(e.clientY - drag.y) > 6) { drag.moved = true; clearTimeout(longTimer); }
  if (!drag.moved) return;

  if (drag.mode === "marquee") {
    const r = inner.getBoundingClientRect();
    const x1 = Math.min(drag.x, e.clientX), x2 = Math.max(drag.x, e.clientX), y1 = Math.min(drag.y, e.clientY), y2 = Math.max(drag.y, e.clientY);
    Object.assign(drag.box.style, { left: x1 - r.left + "px", top: y1 - r.top + "px", width: x2 - x1 + "px", height: y2 - y1 + "px" });
    drag.hits = new Set(drag.base);
    for (const n of inner.querySelectorAll(".clip")) {
      const b = n.getBoundingClientRect();
      const hit = b.right > x1 && b.left < x2 && b.bottom > y1 && b.top < y2;
      if (hit) drag.hits.add(n.dataset.id);
      n.classList.toggle("sel", drag.hits.has(n.dataset.id));
      n.classList.toggle("multi", drag.hits.has(n.dataset.id));
    }
    // Desplaza la línea de tiempo si el rectángulo llega al borde.
    const tb = tl.getBoundingClientRect();
    if (e.clientX > tb.right - 30) tl.scrollLeft += 12; else if (e.clientX < tb.left + 80) tl.scrollLeft -= 12;
    return;
  }
  if (drag.mode === "tap") return;

  let d = (e.clientX - drag.x) / pps;
  const { c, orig: o } = drag;
  const main = drag.f.track.main;
  const m = media.get(c.mediaId);
  const hasMediaTime = c.kind === "video" || c.kind === "audio";
  const olen = clipLen(o);

  if (drag.mode === "move") {
    const minStart = Math.min(...drag.group.map((g) => g.os));
    d = Math.max(d, -minStart);
    if (drag.group.length === 1) {
      const dl = snapDelta(o.start, d, c.id), dr = snapDelta(o.start + olen, d, c.id);
      d = Math.abs(dl - d) <= Math.abs(dr - d) ? dl : dr;
      d = Math.max(d, -minStart);
    }
    for (const g of drag.group) {
      g.c.start = g.os + d;
      const n = nodeOf(g.c.id);
      if (n) n.style.left = tl.clientWidth / 2 + g.c.start * pps + "px";
    }
    showTip(`${drag.group.length > 1 ? drag.group.length + " clips · " : ""}empieza ${fmt(c.start)}`);
    if (drag.group.length === 1) {
      const row = document.elementFromPoint(e.clientX, e.clientY)?.closest(".track");
      inner.querySelectorAll(".track.drop").forEach((r) => r.classList.remove("drop"));
      const tr = row && project.tracks.find((x) => x.id === row.dataset.track);
      drag.targetTrack = tr && tr.kind === drag.f.track.kind && !tr.main && tr !== drag.f.track ? tr : null;
      if (drag.targetTrack) row.classList.add("drop");
    }
    requestDraw();
    return;
  }

  // Recorte
  if (drag.mode === "l") {
    if (!main) d = snapDelta(o.start, d, c.id);
    if (hasMediaTime) {
      const lo = main ? -o.in : -Math.min(o.in, o.start);
      const dd = clamp(d, lo, o.out - o.in - 0.1);
      c.in = o.in + dd;
      if (!main) c.start = o.start + dd;
    } else {
      const dd = clamp(d, main ? -Infinity : -o.start, o.dur - 0.1);
      c.dur = o.dur - dd;
      if (!main) c.start = o.start + dd;
    }
  } else {
    const edge0 = (main ? drag.mainStart : o.start) + olen;
    d = snapDelta(edge0, d, c.id);
    if (hasMediaTime) c.out = clamp(o.out + d, o.in + 0.1, m ? m.duration : o.out);
    else c.dur = Math.max(0.1, o.dur + d);
  }
  const n = drag.clipNode;
  n.style.left = tl.clientWidth / 2 + (main ? drag.mainStart : c.start) * pps + "px";
  n.style.width = Math.max(4, clipLen(c) * pps) + "px";
  showTip(`${drag.mode === "l" ? "Inicio" : "Final"} ${hasMediaTime ? fmt(drag.mode === "l" ? c.in : c.out) : fmt(clipLen(c))} · dura ${clipLen(c).toFixed(2)} s${drag.snapped ? " · ◆" : ""}`);
  // La vista previa muestra el fotograma del corte sin mover la línea de tiempo.
  if (c.kind === "video" || c.kind === "image") {
    const s0 = main ? drag.mainStart : c.start;
    engine.seek(drag.mode === "l" ? s0 + 0.001 : s0 + clipLen(c) - 0.03, { scroll: false });
  }
  requestDraw();
});

function endDrag(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  clearTimeout(longTimer);
  const d = drag; drag = null;
  tip.hidden = true;
  inner.querySelectorAll(".track.drop").forEach((r) => r.classList.remove("drop"));
  if (d.mode === "marquee") {
    d.box.remove();
    if (d.moved) setSelection(d.hits || d.base);
    else { if (!d.add && sel.size) setSelection([]); seekFromEvent(e); }
    return;
  }
  if (d.mode !== "tap") {
    if (d.moved) {
      if (d.mode === "move") {
        const single = d.group.length === 1;
        for (const g of d.group) {
          const c = g.c;
          let target = single && d.targetTrack ? d.targetTrack : g.track;
          const clash = target.clips.some((x) => x !== c && x.start < clipEnd(c) - 1e-6 && clipEnd(x) > c.start + 1e-6);
          if (clash) target = trackFor(project, g.track.kind, c.start, clipLen(c), c.id);
          if (target !== g.track) { g.track.clips = g.track.clips.filter((x) => x !== c); target.clips.push(c); }
        }
      } else {
        engine.seek(d.t0Time, { scroll: false });
        if (!d.f.track.main) {
          const c = d.c, tr = d.f.track;
          if (tr.clips.some((x) => x !== c && x.start < clipEnd(c) - 1e-6 && clipEnd(x) > c.start + 1e-6)) {
            const target = trackFor(project, tr.kind, c.start, clipLen(c), c.id);
            tr.clips = tr.clips.filter((x) => x !== c); target.clips.push(c);
          }
        }
      }
      commit(); renderTimeline(); renderPanel();
    }
    return;
  }
  if (e.type === "pointercancel" || d.moved || d.longPressed) return;
  if (d.clipNode) {
    const id = d.clipNode.dataset.id;
    if (d.add || (!d.mouse && (sel.size > 1 || multiMode))) { toggleInSelection(id); return; }
    const now = performance.now();
    const dbl = lastTap.id === id && now - lastTap.t < 350;
    lastTap = { id, t: now };
    select(id, dbl);
  } else { if (sel.size) setSelection([]); seekFromEvent(e); }
}
/** Lleva el cursor al punto de la línea de tiempo donde se ha hecho clic (o al marcador tocado). */
function seekFromEvent(e) {
  if (e.type === "pointercancel") return;
  const mkEl = e.target.closest && e.target.closest(".mk");
  const mk = mkEl && (project.markers || []).find((m) => m.id === mkEl.dataset.mk);
  let t;
  if (mk) t = mk.t;
  else {
    const x = e.clientX - inner.getBoundingClientRect().left - tl.clientWidth / 2;
    t = snapFrame(clamp(x / pps, 0, totalDuration(project)));
  }
  if (engine.playing) engine.pause();
  engine.seek(t);
  updateButtons();
}
// clic derecho en un marcador: quitarlo
$("#ruler").addEventListener("contextmenu", (e) => {
  const mkEl = e.target.closest(".mk"); if (!mkEl) return;
  e.preventDefault();
  project.markers = (project.markers || []).filter((m) => m.id !== mkEl.dataset.mk);
  commit(); renderTimeline(); toast("Marcador quitado.");
});
inner.addEventListener("pointerup", endDrag);
inner.addEventListener("pointercancel", endDrag);
tl.addEventListener("wheel", (e) => {
  if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(e.deltaY < 0 ? 1.25 : 0.8); }
  else if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && tl.scrollHeight <= tl.clientHeight + 2) { e.preventDefault(); tl.scrollLeft += e.deltaY; }
}, { passive: false });

function zoom(k) {
  pps = clamp(pps * k, 6, 1200);
  renderTimeline();
}
function fitZoom() {
  const dur = totalDuration(project);
  if (dur > 0) pps = clamp((tl.clientWidth * 0.8) / dur, 6, 160);
}

// ---------- interacción con la vista previa ----------
// Arrastra para mover, tira de las esquinas (o pellizca, o usa la rueda) para cambiar el tamaño.
const pointers = new Map();
let pv = null;
function canvasPoint(e) {
  const rect = canvas.getBoundingClientRect();
  const k = canvas.width / rect.width;
  return { x: (e.clientX - rect.left) * k, y: (e.clientY - rect.top) * k, k, rect };
}
const insideBox = (b, p) => p.x >= b.box.x && p.x <= b.box.x + b.box.w && p.y >= b.box.y && p.y <= b.box.y + b.box.h;
function cornerAt(p) {
  if (sel.size !== 1) return null;
  const b = boxes.find((x) => sel.has(x.id));
  if (!b) return null;
  const r = handleSize(canvas.width, canvas.height) * 1.3;
  return handlePoints(b.box, canvas.width, canvas.height).find((q) => Math.hypot(q.x - p.x, q.y - p.y) <= r) ? b : null;
}
const targetOf = (c) => ({ c, ox: c.x || 0, oy: c.y || 0, oz: c.kind === "text" ? c.size : c.zoom || 1 });
function scaleTargets(k) {
  for (const t of pv.targets) {
    if (t.c.kind === "text") t.c.size = clamp(t.oz * k, 0.02, 0.3);
    else t.c.zoom = clamp(t.oz * k, 0.05, 6);
  }
}

canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (engine.playing) engine.pause();
  const p = canvasPoint(e);
  if (pointers.size === 1) {
    const corner = cornerAt(p);
    if (corner) {
      const f = findClip(project, corner.id);
      const cx = corner.box.x + corner.box.w / 2, cy = corner.box.y + corner.box.h / 2;
      pv = { mode: "scale", targets: [targetOf(f.clip)], cx, cy, d0: Math.max(4, Math.hypot(p.x - cx, p.y - cy)), moved: false };
      return;
    }
    const hit = boxes.find((b) => sel.has(b.id) && insideBox(b, p)) || [...boxes].reverse().find((b) => insideBox(b, p));
    const f = hit && findClip(project, hit.id);
    if (!f) { if (sel.size) setSelection([]); pv = null; return; }
    let targets;
    if (sel.has(f.clip.id) && sel.size > 1) {
      targets = selClips().map((x) => x.clip).filter((c) => c.kind !== "audio" && c.kind !== "adjust").map(targetOf);
    } else {
      if (!(sel.size === 1 && sel.has(f.clip.id))) select(f.clip.id);
      targets = [targetOf(f.clip)];
    }
    pv = { mode: "move", targets, x: e.clientX, y: e.clientY, w: p.rect.width, h: p.rect.height, moved: false };
  } else if (pointers.size === 2 && pv) {
    const [a, b] = [...pointers.values()];
    pv.mode = "pinch";
    pv.dist0 = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    pv.targets.forEach((t) => { t.oz = t.c.kind === "text" ? t.c.size : t.c.zoom || 1; });
  }
});
canvas.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId)) {
    // Cursor orientativo con ratón.
    if (e.pointerType === "mouse") { const p = canvasPoint(e); canvas.style.cursor = cornerAt(p) ? "nwse-resize" : boxes.some((b) => insideBox(b, p)) ? "move" : "default"; }
    return;
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!pv) return;
  if (pv.mode === "pinch" && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    scaleTargets(Math.hypot(a.x - b.x, a.y - b.y) / pv.dist0);
    pv.moved = true;
  } else if (pv.mode === "scale") {
    const p = canvasPoint(e);
    scaleTargets(Math.max(4, Math.hypot(p.x - pv.cx, p.y - pv.cy)) / pv.d0);
    pv.moved = true;
  } else if (pv.mode === "move") {
    const dx = (e.clientX - pv.x) / pv.w, dy = (e.clientY - pv.y) / pv.h;
    if (Math.abs(dx) + Math.abs(dy) > 0.004) pv.moved = true;
    for (const t of pv.targets) {
      if (t.c.kind === "text") {
        let nx = clamp(t.ox + dx, 0.02, 0.98);
        if (pv.targets.length === 1 && Math.abs(nx - 0.5) < 0.02) nx = 0.5; // se ajusta al centro
        t.c.x = nx; t.c.y = clamp(t.oy + dy, 0.02, 0.98);
      } else {
        t.c.x = clamp(t.ox + dx, -2, 2); t.c.y = clamp(t.oy + dy, -2, 2);
        if (pv.targets.length === 1) { if (Math.abs(t.c.x) < 0.015) t.c.x = 0; if (Math.abs(t.c.y) < 0.015) t.c.y = 0; }
      }
    }
  }
  requestDraw();
});
function endPv(e) {
  pointers.delete(e.pointerId);
  if (pointers.size === 0 && pv) {
    if (pv.moved) { commit(); renderPanel(); }
    pv = null;
  } else if (pv && pointers.size === 1 && pv.mode === "pinch") {
    const q = [...pointers.values()][0];
    pv.mode = "move"; pv.x = q.x; pv.y = q.y;
    pv.targets.forEach((t) => { t.ox = t.c.x || 0; t.oy = t.c.y || 0; });
  }
}
canvas.addEventListener("pointerup", endPv);
canvas.addEventListener("pointercancel", endPv);
canvas.addEventListener("dblclick", () => sel.size && showPanel(true));
let wheelTimer = 0;
canvas.addEventListener("wheel", (e) => {
  const targets = selClips().map((x) => x.clip).filter((c) => c.kind !== "audio" && c.kind !== "adjust");
  if (!targets.length) return;
  e.preventDefault();
  const k = Math.exp(-e.deltaY * 0.0015);
  for (const c of targets) {
    if (c.kind === "text") c.size = clamp(c.size * k, 0.02, 0.3);
    else c.zoom = clamp((c.zoom || 1) * k, 0.05, 6);
  }
  requestDraw();
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { commit(); renderPanel(); }, 350);
}, { passive: false });

// ---------- importar archivos ----------
const inputs = { main: "#file-media", layer: "#file-layer", music: "#file-music" };
function pick(target) { $(inputs[target]).click(); }
for (const [target, sel] of Object.entries(inputs)) {
  $(sel).addEventListener("change", (e) => { addFiles([...e.target.files], target); e.target.value = ""; });
}

async function importOne(file, knownDuration) {
  const kind = kindOf(file);
  if (!kind) { toast(`«${file.name}» no es un formato compatible.`); return null; }
  const id = uid();
  let rec;
  try { rec = await loadMedia({ id, name: file.name, kind, blob: file, duration: knownDuration }); }
  catch { toast(`Este navegador no puede abrir «${file.name}».`, 4000); return null; }
  project.media.push({ id, name: file.name, kind });
  store.putMedia({ id, name: file.name, kind, blob: file }).catch(() => {
    if (!saveWarned) { saveWarned = true; toast("Sin espacio para guardar una copia: si recargas la página perderás el proyecto.", 5000); }
  });
  return rec;
}

const visualDefaults = (kind) => ({ kind, zoom: 1, x: 0, y: 0, opacity: 1, blend: "source-over", vFadeIn: 0, vFadeOut: 0, volume: 1, muted: false, aFadeIn: 0, aFadeOut: 0 });

async function addFiles(files, target) {
  if (!files.length) return;
  toast(files.length > 1 ? `Cargando ${files.length} archivos…` : "Cargando…", 60000);
  store.requestPersist();
  const t = engine.time;
  const base = baseTrack(project);
  const cur = activeClip(base, t);
  let insertAt = cur ? base.clips.indexOf(cur) + 1 : base.clips.length;
  let layerStart = t;
  let first = null, added = 0;
  const wasEmpty = totalDuration(project) === 0;
  for (const file of files) {
    let kind = kindOf(file);
    const asAudio = target === "music" || kind === "audio";
    const rec = await importOne(file);
    if (!rec) continue;
    kind = rec.kind;
    let clip;
    if (asAudio) {
      const dur = totalDuration(project);
      const start = dur > 0 ? clamp(t, 0, Math.max(0, dur - 0.5)) : 0;
      const room = dur > 0 ? Math.max(1, dur - start) : rec.duration;
      clip = { id: uid(), kind: "audio", mediaId: rec.id, start, in: 0, out: Math.min(rec.duration, room), volume: 0.8, muted: false, fadeIn: 0, fadeOut: 1.5 };
      trackFor(project, "audio", clip.start, clipLen(clip)).clips.push(clip);
    } else if (target === "layer") {
      clip = { id: uid(), mediaId: rec.id, ...visualDefaults(kind), start: layerStart, fit: "contain", bg: "none", zoom: 0.55 };
      if (kind === "image") clip.dur = 3; else { clip.in = 0; clip.out = rec.duration; }
      trackFor(project, "video", clip.start, clipLen(clip)).clips.push(clip);
      layerStart += clipLen(clip);
    } else {
      const fm = FORMATS[project.format];
      const ratio = rec.w && rec.h ? (rec.w / rec.h) / (fm.w / fm.h) : 1;
      // Siempre encajado dentro del marco; el usuario lo agranda o lo mueve si quiere.
      clip = { id: uid(), mediaId: rec.id, ...visualDefaults(kind), start: 0, fit: "contain", bg: ratio > 0.97 && ratio < 1.03 ? "black" : "blur" };
      if (kind === "image") clip.dur = 3; else { clip.in = 0; clip.out = rec.duration; }
      base.clips.splice(insertAt++, 0, clip);
    }
    first = first || clip;
    added++;
  }
  $("#toast").hidden = true;
  if (!added) return;
  normalize(project);
  if (wasEmpty) fitZoom();
  commit();
  if (first.kind !== "audio") engine.seek(first.start);
  select(first.id);
  renderAll();
}

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) addFiles(files, "main");
});

// ---------- acciones ----------
function placeNew(kind, clip) {
  trackFor(project, kind, clip.start, clipLen(clip)).clips.push(clip);
  commit();
  renderTimeline();
  select(clip.id, true);
}

function addText() {
  const dur = totalDuration(project);
  const start = clamp(engine.time, 0, Math.max(0, dur - 0.5));
  placeNew("text", {
    id: uid(), kind: "text", text: window.yvTr ? window.yvTr("Tu texto") : "Tu texto", start, dur: dur ? clamp(dur - start, 1, 3) : 3,
    size: project.format === "16:9" ? 0.09 : 0.075, color: "#ffffff", style: "outline", font: "sans", bold: true,
    x: 0.5, y: project.format === "9:16" ? 0.7 : 0.78, align: "center", fade: true,
  });
  setTimeout(() => { const ta = $("#panel-body textarea"); if (ta) { ta.focus(); ta.select(); } }, 250);
}

function addAdjust() {
  const dur = totalDuration(project);
  if (!dur) { toast("Añade primero un vídeo o una foto."); return; }
  const start = clamp(engine.time, 0, Math.max(0, dur - 0.5));
  placeNew("adjust", newAdjust(start, Math.max(1, dur - start), "warm"));
}

function splitClip(f, t) {
  const c = f.clip, b = { ...c, id: uid(), start: t };
  if (c.kind === "video" || c.kind === "audio") {
    const cut = c.in + (t - c.start);
    c.out = cut; b.in = cut;
    if (c.kind === "audio") { c.fadeOut = 0; b.fadeIn = 0; } else { c.aFadeOut = 0; b.aFadeIn = 0; c.vFadeOut = 0; b.vFadeIn = 0; }
  } else {
    b.dur = clipEnd(c) - t; c.dur = t - c.start;
  }
  f.track.clips.splice(f.track.clips.indexOf(c) + 1, 0, b);
  return b.id;
}
const contains = (c, t) => t > c.start + 0.05 && t < clipEnd(c) - 0.05;

function splitAtPlayhead() {
  const t = engine.time;
  let targets = selClips().filter((f) => contains(f.clip, t));
  if (!targets.length) {
    const base = baseTrack(project);
    const c = activeClip(base, t);
    if (c && contains(c, t)) targets = [{ clip: c, track: base }];
  }
  if (!targets.length) { toast("Coloca la línea blanca dentro de un clip para dividirlo."); return; }
  const news = targets.map((f) => splitClip(f, t));
  sel = new Set(news); selected = news.length === 1 ? { id: news[0] } : null;
  commit();
  renderAll();
  if (news.length > 1) toast(`${news.length} clips divididos.`);
}

function deleteSelected() {
  const list = selClips();
  if (!list.length) { toast("Toca un clip para seleccionarlo."); return; }
  for (const f of list) f.track.clips = f.track.clips.filter((c) => c !== f.clip);
  sel = new Set(); selected = null;
  commit();
  engine.seek(Math.min(engine.time, totalDuration(project)));
  showPanel(false);
  renderAll();
  if (list.length > 1) toast(`${list.length} clips eliminados.`);
}

function duplicateSelected() {
  if (sel.size > 1) {
    const ids = [];
    for (const f of selClips()) {
      const copy = { ...f.clip, id: uid(), start: clipEnd(f.clip) };
      if (f.track.main) f.track.clips.splice(f.track.clips.indexOf(f.clip) + 1, 0, copy);
      else trackFor(project, f.track.kind, copy.start, clipLen(copy)).clips.push(copy);
      ids.push(copy.id);
    }
    commit(); setSelection(ids); renderAll(); toast(`${ids.length} clips duplicados.`);
    return;
  }
  const f = findSel();
  if (!f) return;
  const copy = { ...f.clip, id: uid(), start: clipEnd(f.clip) };
  if (f.track.main) f.track.clips.splice(f.index + 1, 0, copy);
  else trackFor(project, f.track.kind, copy.start, clipLen(copy)).clips.push(copy);
  sel = new Set([copy.id]); selected = { id: copy.id };
  commit();
  renderAll();
}

function moveMain(dir) {
  const f = findSel();
  if (!f || !f.track.main) return;
  const arr = f.track.clips, i = f.index, j = i + dir;
  if (j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  commit();
  engine.seek(f.clip.start);
  renderAll();
}

function layerMove(dir) {
  const f = findSel();
  if (!f) return;
  const audio = f.track.kind === "audio";
  if (f.track.main) {
    if (dir > 0) { toast("La pista principal ya es la más baja de vídeo."); return; }
    // de la pista principal a una capa de encima, en el mismo instante
    const c = f.clip, start = c.start, len = clipLen(c);
    f.track.clips = f.track.clips.filter((x) => x !== c);
    normalize(project);
    const target = trackFor(project, "video", start, len, c.id);
    target.clips.push({ ...c, start });
    commit(); renderAll(); toast("Pasado a una capa encima de la pista principal.");
    return;
  }
  if (moveToNeighbor(project, f.clip.id, dir)) { commit(); renderAll(); toast(dir < 0 ? (audio ? "Subido a la pista de arriba." : "Subido a la capa de arriba.") : (audio ? "Bajado a la pista de abajo." : "Bajado a la capa de abajo.")); }
  else toast(dir < 0 ? (audio ? "Ya está en la pista de audio más alta." : "Ya está en la capa más alta.") : (audio ? "Ya está en la pista de audio más baja." : "Ya está en la capa más baja."));
}

$("#tools").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  const act = b.dataset.act;
  if (act === "add") pick("main");
  else if (act === "layer") chooseSource("layer");
  else if (act === "music") chooseSource("music");
  else if (act === "text") addText();
  else if (act === "color") addAdjust();
  else if (act === "split") splitAtPlayhead();
  else if (act === "dup") { if (sel.size) duplicateSelected(); else toast("Toca un clip para duplicarlo."); }
  else if (act === "delete") deleteSelected();
  else if (act === "settings") { if (sel.size) showPanel(true); else toast("Toca un clip para ver sus ajustes."); }
});
$("#btn-empty-add").addEventListener("click", () => pick("main"));
$("#btn-tour").addEventListener("click", startTour);
if ($("#menu-screen") && !canRecordScreen()) $("#menu-screen").hidden = true;
$("#btn-play").addEventListener("click", () => (engine.playing ? engine.pause() : engine.play()));
$("#btn-undo").addEventListener("click", undo);
$("#btn-redo").addEventListener("click", redo);
$("#btn-zoom-in").addEventListener("click", () => zoom(1.5));
// ---------- controles de reproducción, marcadores y reloj ----------
const goTo = (t) => { if (engine.playing) engine.pause(); engine.seek(snapFrame(clamp(t, 0, totalDuration(project)))); updateButtons(); };
$("#btn-start").addEventListener("click", () => goTo(0));
$("#btn-end").addEventListener("click", () => goTo(totalDuration(project)));
$("#btn-prev").addEventListener("click", () => goTo(snapFrame(engine.time) - 1 / FPS));
$("#btn-next").addEventListener("click", () => goTo(snapFrame(engine.time) + 1 / FPS));
function markerAt(t) { return (project.markers || []).find((m) => Math.abs(m.t - t) < 0.5 / FPS); }
function markerBtnState() { const b = $("#btn-marker"); if (b) b.classList.toggle("on", !!markerAt(snapFrame(engine.time))); }
function toggleMarker() {
  if (!totalDuration(project)) return;
  const t = snapFrame(engine.time);
  project.markers = project.markers || [];
  const ex = markerAt(t);
  if (ex) { project.markers = project.markers.filter((m) => m !== ex); toast("Marcador quitado."); }
  else { project.markers.push({ id: uid(), t }); project.markers.sort((a, b) => a.t - b.t); toast("Marcador añadido."); }
  commit(); renderTimeline(); markerBtnState();
}
function jumpMarker(dir) {
  const t = engine.time, list = project.markers || [];
  const m = dir > 0 ? list.find((x) => x.t > t + 0.5 / FPS) : [...list].reverse().find((x) => x.t < t - 0.5 / FPS);
  if (m) goTo(m.t);
}
$("#btn-marker").addEventListener("click", toggleMarker);
// reloj: escribir un instante exacto
timeEl.addEventListener("click", () => {
  const btn = timeEl;
  if (engine.playing) engine.pause();
  const inp = h("input", { class: "time-edit", value: fmtF(engine.time), inputmode: "decimal", "aria-label": "Ir a un instante exacto", title: "mm:ss:ff · también 1:30, 12.5 o 45f" });
  let done = false;
  const finish = (ok) => {
    if (done) return; done = true;
    if (ok) { const t = parseTime(inp.value); if (t == null) toast("No entiendo ese tiempo. Escribe minutos:segundos:fotogramas, por ejemplo 00:12:15."); else goTo(t); }
    inp.replaceWith(btn); btn.textContent = fmtF(engine.time);
  };
  inp.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false); });
  inp.addEventListener("blur", () => finish(true));
  btn.replaceWith(inp); inp.focus(); inp.select();
});
// pellizcar con dos dedos en las pistas para acercar o alejar
{
  let pinch = null;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  tl.addEventListener("touchstart", (e) => { if (e.touches.length === 2) pinch = { d: dist(e.touches) }; }, { passive: true });
  tl.addEventListener("touchmove", (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const d = dist(e.touches);
    if (Math.abs(d / pinch.d - 1) > 0.06) { zoom(d / pinch.d); pinch.d = d; }
  }, { passive: false });
  tl.addEventListener("touchend", () => { pinch = null; });
}
$("#btn-zoom-out").addEventListener("click", () => zoom(1 / 1.5));

$("#formats").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-format]"); if (!b) return;
  project.format = b.dataset.format;
  commit();
  renderFormats();
  layoutPreview();
});
function renderFormats() {
  for (const b of $("#formats").children) b.setAttribute("aria-checked", b.dataset.format === project.format);
}

function updateButtons() {
  $("#btn-undo").disabled = !undoStack.length;
  $("#btn-redo").disabled = !redoStack.length;
  const has = totalDuration(project) > 0;
  $("#btn-play").disabled = !has;
  $("#btn-export").disabled = !has;
  const tools = $("#tools");
  tools.querySelector('[data-act="delete"]').disabled = !sel.size;
  tools.querySelector('[data-act="dup"]').disabled = !sel.size;
  tools.querySelector('[data-act="settings"]').disabled = !sel.size;
  tools.querySelector('[data-act="color"]').disabled = !has;
  tools.querySelector('[data-act="split"]').disabled = !has;
}

window.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select")) return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.code === "Space") { e.preventDefault(); engine.playing ? engine.pause() : engine.play(); }
  else if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
  else if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); duplicateSelected(); }
  else if (mod && e.key.toLowerCase() === "a") { e.preventDefault(); setSelection(project.tracks.flatMap((t) => t.clips.map((c) => c.id))); }
  else if (e.key === "Delete" || e.key === "Backspace") deleteSelected();
  else if (e.key.toLowerCase() === "s" && !mod) splitAtPlayhead();
  else if (e.key.toLowerCase() === "t" && !mod) addText();
  else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); layerMove(e.key === "ArrowUp" ? -1 : 1); }
  else if (e.key === "ArrowLeft") goTo(snapFrame(engine.time) - (e.shiftKey ? 1 : 1 / FPS));
  else if (e.key === "ArrowRight") goTo(snapFrame(engine.time) + (e.shiftKey ? 1 : 1 / FPS));
  else if (e.key === "Home") { e.preventDefault(); goTo(0); }
  else if (e.key === "End") { e.preventDefault(); goTo(totalDuration(project)); }
  else if (e.key.toLowerCase() === "m" && !mod) toggleMarker();
  else if (e.key === "[") jumpMarker(-1);
  else if (e.key === "]") jumpMarker(1);
  else if (e.key === "Escape") select(null);
});

// ---------- barra de separación: más espacio para la imagen o para las pistas ----------
const splitter = $("#splitter");
const appEl = $("#app");
const defaultTl = () => (matchMedia("(max-height: 560px) and (orientation: landscape)").matches ? 140 : isDesktop() ? 220 : 196);
function tlLimits() {
  const fixed = appEl.clientHeight - $("#timeline").clientHeight; // lo que ocupan las demás filas
  return { min: 70, max: Math.max(120, appEl.clientHeight - (fixed - $("#stage").clientHeight) - 120) };
}
function setTlHeight(px, save = true) {
  const { min, max } = tlLimits();
  const v = Math.round(clamp(px, min, max));
  appEl.style.setProperty("--tl-h", v + "px");
  if (save) try { localStorage.setItem("yv-tl-h", String(v)); } catch {}
  layoutPreview(); renderTimeline();
}
try { const saved = +localStorage.getItem("yv-tl-h"); if (saved) appEl.style.setProperty("--tl-h", saved + "px"); } catch {}
let split = null;
splitter.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  splitter.setPointerCapture(e.pointerId);
  split = { y: e.clientY, h: $("#timeline").clientHeight };
  splitter.classList.add("drag");
});
splitter.addEventListener("pointermove", (e) => {
  if (!split) return;
  setTlHeight(split.h - (e.clientY - split.y), false);
});
const endSplit = () => {
  if (!split) return;
  split = null; splitter.classList.remove("drag");
  setTlHeight($("#timeline").clientHeight);
};
splitter.addEventListener("pointerup", endSplit);
splitter.addEventListener("pointercancel", endSplit);
splitter.addEventListener("dblclick", () => { try { localStorage.removeItem("yv-tl-h"); } catch {} setTlHeight(defaultTl(), false); });
splitter.addEventListener("keydown", (e) => {
  if (e.key === "ArrowUp") { e.preventDefault(); setTlHeight($("#timeline").clientHeight + 24); }
  if (e.key === "ArrowDown") { e.preventDefault(); setTlHeight($("#timeline").clientHeight - 24); }
});

// ---------- panel de ajustes ----------
function showPanel(open) {
  $("#panel").classList.toggle("open", !!open);
  const landscapePhone = matchMedia("(max-height: 520px) and (orientation: landscape)").matches;
  $("#app").classList.toggle("sheet", !!open && !isDesktop() && !landscapePhone);
  layoutPreview();
  if (!open) renderTimeline();
}
$("#panel-close").addEventListener("click", () => showPanel(false));

function slider(label, value, min, max, step, show, onInput) {
  const out = h("span", {}, show(value));
  const inp = h("input", { type: "range", min, max, step, value,
    oninput: () => { const v = parseFloat(inp.value); out.textContent = show(v); onInput(v); requestDraw(); },
    onchange: () => { commit(); renderTimeline(); } });
  return h("div", { class: "field" }, h("label", {}, label, out), inp);
}
function chips(label, options, value, onPick) {
  const wrap = h("div", { class: "chips" });
  for (const [v, l] of options) {
    wrap.append(h("button", { class: v === value ? "on" : "", "data-v": v, onclick: () => {
      for (const b of wrap.children) b.classList.toggle("on", b.dataset.v === v);
      onPick(v); commit(); requestDraw(); renderTimeline();
    } }, l));
  }
  return h("div", { class: "field" }, label ? h("div", { class: "lbl" }, label) : null, wrap);
}
function toggle(label, value, onSet) {
  const inp = h("input", { type: "checkbox", checked: !!value, onchange: () => { onSet(inp.checked); commit(); requestDraw(); renderTimeline(); } });
  return h("div", { class: "field" }, h("label", { class: "toggle" }, inp, label));
}
function numField(label, value, min, step, onSet) {
  const inp = h("input", { type: "number", min, step, value: (+value).toFixed(1), onchange: () => { onSet(Math.max(min, parseFloat(inp.value) || min)); commit(); renderAll(); } });
  return h("div", { class: "field" }, h("label", {}, label), inp);
}
function colorField(label, value, onSet) {
  const colors = ["#ffffff", "#000000", "#ffd400", "#ff4d4d", "#6c5ce7", "#2fd3a0", "#3ba3ff", "#ff7ac6", "#d9a066", "#1b2a6b"];
  const sw = h("div", { class: "swatches" });
  const picker = h("input", { type: "color", value, oninput: () => { onSet(picker.value); requestDraw(); }, onchange: () => { commit(); renderPanel(); } });
  for (const c of colors) sw.append(h("button", { class: c === value ? "on" : "", style: `background:${c}`, "aria-label": c,
    onclick: () => { onSet(c); commit(); renderPanel(); requestDraw(); } }));
  sw.append(picker);
  return h("div", { class: "field" }, h("div", { class: "lbl" }, label), sw);
}
const section = (t) => h("h3", { class: "sec" }, t);
let soundToo = true; // las transiciones también funden el audio del vídeo
const actions = (...btns) => h("div", { class: "actions" }, ...btns);
const pct = (v) => Math.round(v * 100) + "%";
const secs = (v) => (v > 0 ? v.toFixed(1) + " s" : "No");
const signed = (v) => (v > 0 ? "+" : "") + Math.round(v * 100);
const syncAudio = () => engine.sync(engine.playing);

function renderPanel() {
  const body = $("#panel-body");
  body.textContent = "";
  const f = findSel();
  const title = $("#panel-title");
  if (sel.size > 1) { renderMultiPanel(); return; }
  if (!f) {
    title.textContent = "Proyecto";
    const o = outputSize(project.format, "1080");
    body.append(
      h("p", { class: "hint" }, `Formato ${project.format} · ${o.W}×${o.H} · ${fmt(totalDuration(project))}`),
      section("Cómo se apilan las capas"),
      h("ul", { class: "hint layers-help" },
        h("li", {}, h("b", {}, "T Textos"), " — siempre encima de todo."),
        h("li", {}, h("b", {}, "✦ Color y efectos"), " — tiñe, corrige y aplica efectos (VHS, glitch…) a lo que tiene debajo."),
        h("li", {}, h("b", {}, "▣ Vídeo e imagen"), " — las capas de arriba se superponen a las de abajo. ★ es la pista principal."),
        h("li", {}, h("b", {}, "♪ Audio"), " — música y sonidos, mezclados con el sonido de los vídeos.")),
      h("p", { class: "hint" }, "Toca un clip para editarlo. Arrastra un clip seleccionado arriba o abajo para cambiarlo de capa. Con ◉ ocultas una capa y con 🔊 la silencias."),
    );
    return;
  }
  panelFor(f.clip, f.track, false, [f.clip]);
}

const CAT = (c) => (c.kind === "video" || c.kind === "image" ? "visual" : c.kind);
const CAT_NAME = { visual: "vídeos y fotos", text: "textos", adjust: "capas de color y luz", audio: "audios" };

function renderMultiPanel() {
  const body = $("#panel-body"), title = $("#panel-title");
  body.textContent = "";
  const list = selClips();
  const cats = new Set(list.map((f) => CAT(f.clip)));
  if (cats.size === 1) {
    const clips = list.map((f) => f.clip);
    // Un «clip» que reparte cada cambio entre todos los seleccionados.
    const s = new Proxy({}, {
      get: (_, k) => clips[0][k],
      set: (_, k, v) => { for (const c of clips) c[k] = v; return true; },
    });
    panelFor(s, { main: list.every((f) => f.track.main) }, true, clips);
    return;
  }
  title.textContent = `${list.length} elementos`;
  const count = {};
  for (const f of list) count[CAT(f.clip)] = (count[CAT(f.clip)] || 0) + 1;
  body.append(
    h("p", { class: "hint" }, Object.entries(count).map(([k, n]) => `${n} ${CAT_NAME[k]}`).join(" · ")),
    h("p", { class: "hint" }, "Son de tipos distintos. Si seleccionas solo textos, solo audios o solo vídeos y fotos, podrás cambiar sus ajustes a la vez."),
    actions(h("button", { onclick: () => setSelection([]) }, "Quitar selección"), h("button", { class: "danger", onclick: deleteSelected }, `Eliminar ${list.length}`)),
  );
}

function panelFor(s, tr, multi, clips) {
  const body = $("#panel-body"), title = $("#panel-title");
  const n = clips.length;
  const kinds = new Set(clips.map((c) => c.kind));
  const only = (k) => kinds.size === 1 && kinds.has(k);
  const pre = multi ? `${n} × ` : "";
  const isAudio = s.kind === "audio";
  const layerBtns = multi ? [] : tr.main
    ? [h("button", { onclick: () => moveMain(-1) }, "◀ Antes"), h("button", { onclick: () => moveMain(1) }, "Después ▶"), h("button", { onclick: () => layerMove(-1) }, "▲ Pasar a una capa")]
    : [h("button", { onclick: () => layerMove(-1) }, isAudio ? "▲ Pista de arriba" : "▲ Capa de arriba"), h("button", { onclick: () => layerMove(1) }, isAudio ? "▼ Pista de abajo" : "▼ Capa de abajo")];
  const common = multi
    ? [h("button", { onclick: () => setSelection([]) }, "Quitar selección"), h("button", { class: "danger", onclick: deleteSelected }, `Eliminar ${n}`)]
    : [h("button", { onclick: duplicateSelected }, "Duplicar"), h("button", { class: "danger", onclick: deleteSelected }, "Eliminar")];

  if (s.kind === "video" || s.kind === "image") {
    const m = media.get(s.mediaId);
    title.textContent = pre + (only("image") ? "Foto" : only("video") ? "Vídeo" : "Vídeos y fotos") + (multi ? "" : tr.main ? " · pista principal" : " · capa");
    body.append(h("p", { class: "hint" }, multi ? "Los cambios se aplican a todos los seleccionados." : (m ? m.name : "") + " · " + fmt(clipLen(s))));
    if (only("image")) body.append(numField("Duración (segundos)", s.dur, 0.2, 0.1, (v) => (s.dur = v)));
    if (!tr.main && !multi) body.append(numField("Empieza en el segundo", s.start, 0, 0.1, (v) => (s.start = v)));

    if (!tr.main) {
      body.append(section("Capa: opacidad y fusión"));
      body.append(slider("Opacidad", s.opacity ?? 1, 0, 1, 0.01, pct, (v) => (s.opacity = v)));
      body.append(chips("Fusión con lo de debajo", BLENDS, s.blend || "source-over", (v) => (s.blend = v)));
      body.append(h("p", { class: "hint" }, "Para overlays (polvo, luces, grano, partículas…) ponlos en una capa encima: con fondo negro usa «Pantalla» o «Sumar luz»; con fondo blanco, «Multiplicar». Gasta mucho menos que los efectos."));
      body.append(actions(h("button", { onclick: () => {
        const apply = (c) => { c.blend = "screen"; c.opacity = 0.85; c.fit = "cover"; c.zoom = 1; c.x = 0; c.y = 0; };
        if (multi) selClips().forEach((f) => !f.track.main && apply(f.clip)); else apply(s);
        commit(); renderPanel(); requestDraw(); toast("Listo: a pantalla completa y en modo «Pantalla».");
      } }, "✨ Usar como overlay")));
    }
    body.append(section("Imagen"));
    body.append(chips("Encaje", [["cover", "Rellenar"], ["contain", "Ajustar"]], s.fit, (v) => { s.fit = v; renderPanel(); }));
    if (tr.main && s.fit === "contain") body.append(chips("Fondo", [["blur", "Desenfocado"], ["black", "Negro"], ["white", "Blanco"]], s.bg || "blur", (v) => (s.bg = v)));
    body.append(slider("Tamaño", s.zoom || 1, 0.1, 4, 0.01, pct, (v) => (s.zoom = v)));
    body.append(h("div", { class: "row2" },
      slider("Horizontal", s.x || 0, -1.5, 1.5, 0.01, pct, (v) => (s.x = v)),
      slider("Vertical", s.y || 0, -1.5, 1.5, 0.01, pct, (v) => (s.y = v))));
    if (tr.main) body.append(slider("Opacidad", s.opacity ?? 1, 0, 1, 0.01, pct, (v) => (s.opacity = v)));

    body.append(section("Transiciones"));
    const tIn = s.tIn || (s.vFadeIn > 0 ? "fade" : "none"), tOut = s.tOut || (s.vFadeOut > 0 ? "fade" : "none");
    const nameIn = { black: "Desde negro", white: "Desde blanco" }, nameOut = { black: "A negro", white: "A blanco" };
    body.append(chips("Entrada", TRANSITIONS.map(([k, l]) => [k, nameIn[k] || l]), tIn, (v) => {
      s.tIn = v; s.vFadeIn = 0; if (!(s.tInDur > 0)) s.tInDur = 0.6;
      if (soundToo && s.kind === "video") s.aFadeIn = v === "none" ? 0 : s.tInDur;
      renderPanel();
    }));
    if (tIn !== "none") body.append(slider("Duración de la entrada", s.tInDur || 0.6, 0.1, 3, 0.1, secs, (v) => { s.tInDur = v; if (soundToo && s.kind === "video") s.aFadeIn = v; }));
    body.append(chips("Salida", TRANSITIONS.map(([k, l]) => [k, nameOut[k] || l]), tOut, (v) => {
      s.tOut = v; s.vFadeOut = 0; if (!(s.tOutDur > 0)) s.tOutDur = 0.6;
      if (soundToo && s.kind === "video") s.aFadeOut = v === "none" ? 0 : s.tOutDur;
      // En la pista principal, el clip siguiente entra con la misma transición (p. ej. a negro → desde negro).
      if (!multi && tr.main) {
        const next = tr.clips[tr.clips.indexOf(clips[0]) + 1];
        if (next && ["black", "white", "zoom", "glitch", "fade"].includes(v) && (!next.tIn || next.tIn === "none" || next.tIn === tOut)) {
          next.tIn = v; next.tInDur = s.tOutDur; next.vFadeIn = 0;
          if (soundToo && next.kind === "video") next.aFadeIn = s.tOutDur;
        }
      }
      renderPanel();
    }));
    if (tOut !== "none") body.append(slider("Duración de la salida", s.tOutDur || 0.6, 0.1, 3, 0.1, secs, (v) => { s.tOutDur = v; if (soundToo && s.kind === "video") s.aFadeOut = v; }));
    if (only("video")) body.append(toggle("Fundir también el sonido con la transición", soundToo, (v) => { soundToo = v; }));

    if (only("video")) {
      body.append(section(multi ? "Sonido de los vídeos" : "Sonido del vídeo"));
      if (!multi) body.append(actions(h("button", { onclick: () => openTranscribe("clip") }, "💬 Transcribir a texto")));
      body.append(toggle(multi ? "Silenciar su sonido" : "Silenciar el sonido de este clip", s.muted, (v) => { s.muted = v; syncAudio(); }));
      body.append(slider("Volumen", s.volume ?? 1, 0, 2, 0.05, pct, (v) => { s.volume = v; syncAudio(); }));
      body.append(h("div", { class: "row2" },
        slider("Fundido de entrada", s.aFadeIn || 0, 0, 5, 0.1, secs, (v) => (s.aFadeIn = v)),
        slider("Fundido de salida", s.aFadeOut || 0, 0, 5, 0.1, secs, (v) => (s.aFadeOut = v))));
    }
    body.append(actions(...layerBtns,
      h("button", { onclick: () => { s.zoom = tr.main ? 1 : 0.55; s.x = 0; s.y = 0; commit(); renderPanel(); requestDraw(); } }, "Centrar"),
      ...common));
  } else if (s.kind === "text") {
    title.textContent = pre + (multi ? "Textos" : "Texto");
    if (multi) body.append(h("p", { class: "hint" }, "Los cambios de estilo se aplican a todos los textos seleccionados."));
    else {
      const ta = h("textarea", { value: s.text, oninput: () => { s.text = ta.value; requestDraw(); }, onchange: () => { commit(); renderTimeline(); } });
      body.append(h("div", { class: "field" }, h("label", {}, "Texto"), ta));
    }
    body.append(slider("Tamaño", s.size, 0.02, 0.3, 0.005, (v) => Math.round(v * 1000) / 10, (v) => (s.size = v)));
    body.append(colorField("Color", s.color, (v) => (s.color = v)));
    body.append(chips("Estilo", [["outline", "Contorno"], ["box", "Caja"], ["shadow", "Sombra"]], s.style, (v) => (s.style = v)));
    body.append(chips("Fuente", [["sans", "Moderna"], ["display", "Impacto"], ["serif", "Clásica"], ["round", "Redonda"], ["mono", "Máquina"]], s.font, (v) => (s.font = v)));
    body.append(chips("Alineación", [["left", "Izquierda"], ["center", "Centro"], ["right", "Derecha"]], s.align || "center", (v) => (s.align = v)));
    body.append(toggle("Negrita", s.bold, (v) => (s.bold = v)));
    body.append(toggle("Aparecer y desaparecer suavemente", s.fade !== false, (v) => (s.fade = v)));
    body.append(h("div", { class: "row2" },
      slider("Horizontal", s.x, 0.02, 0.98, 0.01, pct, (v) => (s.x = v)),
      slider("Vertical", s.y, 0.02, 0.98, 0.01, pct, (v) => (s.y = v))));
    body.append(multi ? numField("Duran (s)", s.dur, 0.2, 0.1, (v) => (s.dur = v))
      : h("div", { class: "row2" }, numField("Empieza (s)", s.start, 0, 0.1, (v) => (s.start = v)), numField("Dura (s)", s.dur, 0.2, 0.1, (v) => (s.dur = v))));
    body.append(actions(...layerBtns, ...common));
  } else if (s.kind === "adjust") {
    title.textContent = pre + "Color, luz y efectos";
    body.append(h("p", { class: "hint" }, "Afecta a todas las capas de vídeo e imagen que tiene debajo, no a los textos."));
    body.append(chips("Estilo", Object.entries(ADJUST_PRESETS).map(([k, v]) => [k, v.label]), s.preset, (v) => { applyPreset(s, v); renderPanel(); }));
    body.append(section("Luz"));
    body.append(slider("Brillo", s.bright, -0.5, 0.5, 0.01, signed, (v) => (s.bright = v)));
    body.append(slider("Contraste", s.contrast, -0.6, 1, 0.01, signed, (v) => (s.contrast = v)));
    body.append(slider("Viñeta", s.vignette, 0, 1, 0.01, pct, (v) => (s.vignette = v)));
    body.append(section("Color"));
    body.append(slider("Saturación", s.sat, -1, 1, 0.01, signed, (v) => (s.sat = v)));
    body.append(slider("Temperatura", s.temp, -1, 1, 0.01, signed, (v) => (s.temp = v)));
    body.append(slider("Tinte", s.tint, -1, 1, 0.01, signed, (v) => (s.tint = v)));
    body.append(section("Efecto"));
    body.append(chips("", EFFECTS, s.fx || "none", (v) => { s.fx = v; if (s.fxAmt == null) s.fxAmt = 0.7; renderPanel(); }));
    if (s.fx && s.fx !== "none") body.append(slider("Intensidad del efecto", s.fxAmt ?? 0.7, 0, 1, 0.01, pct, (v) => (s.fxAmt = v)));
    body.append(section("Capa de color"));
    body.append(colorField("Color", s.color, (v) => (s.color = v)));
    body.append(slider("Intensidad", s.colorAmt, 0, 1, 0.01, pct, (v) => (s.colorAmt = v)));
    body.append(chips("Fusión", BLENDS.filter(([k]) => k !== "source-over").concat([["source-over", "Normal"]]), s.colorBlend, (v) => (s.colorBlend = v)));
    body.append(section("Tiempo"));
    body.append(h("div", { class: "row2" },
      slider("Entra en", s.fadeIn || 0, 0, 3, 0.1, secs, (v) => (s.fadeIn = v)),
      slider("Sale en", s.fadeOut || 0, 0, 3, 0.1, secs, (v) => (s.fadeOut = v))));
    body.append(multi ? numField("Duran (s)", s.dur, 0.2, 0.1, (v) => (s.dur = v))
      : h("div", { class: "row2" }, numField("Empieza (s)", s.start, 0, 0.1, (v) => (s.start = v)), numField("Dura (s)", s.dur, 0.2, 0.1, (v) => (s.dur = v))));
    body.append(actions(...layerBtns, ...common));
  } else {
    const m = media.get(s.mediaId);
    title.textContent = pre + "Audio";
    body.append(h("p", { class: "hint" }, multi ? "Los cambios se aplican a todos los audios seleccionados." : (m ? m.name : "") + " · " + fmt(clipLen(s))));
    if (!multi) body.append(actions(h("button", { onclick: () => openTranscribe("clip") }, "💬 Transcribir a texto")));
    body.append(toggle(multi ? "Silenciarlos" : "Silenciar este audio", s.muted, (v) => { s.muted = v; syncAudio(); }));
    body.append(slider("Volumen", s.volume ?? 1, 0, 2, 0.05, pct, (v) => { s.volume = v; syncAudio(); }));
    body.append(h("div", { class: "row2" },
      slider("Fundido de entrada", s.fadeIn || 0, 0, 5, 0.1, secs, (v) => (s.fadeIn = v)),
      slider("Fundido de salida", s.fadeOut || 0, 0, 5, 0.1, secs, (v) => (s.fadeOut = v))));
    if (!multi) body.append(numField("Empieza en el segundo", s.start, 0, 0.1, (v) => (s.start = v)));
    body.append(section("Mezcla con los vídeos"));
    const videos = project.tracks.filter((x) => x.kind === "video").flatMap((x) => x.clips).filter((c) => c.kind === "video");
    if (videos.length) {
      const avg = videos.reduce((a, c) => a + (c.muted ? 0 : c.volume ?? 1), 0) / videos.length;
      body.append(slider("Sonido original de los vídeos", avg, 0, 2, 0.05, pct, (v) => { videos.forEach((c) => { c.volume = v; c.muted = v === 0; }); syncAudio(); }));
      body.append(actions(
        h("button", { onclick: () => { videos.forEach((c) => (c.muted = true)); commit(); renderAll(); syncAudio(); } }, "Silenciar vídeos"),
        h("button", { onclick: () => { videos.forEach((c) => { c.muted = false; c.volume = 1; }); commit(); renderAll(); syncAudio(); } }, "Restaurar vídeos")));
    } else body.append(h("p", { class: "hint" }, "Aún no hay vídeos con sonido."));
    body.append(actions(...layerBtns, ...common));
  }
}

// ---------- menú y diálogos ----------
const menu = $("#menu");
$("#btn-menu").addEventListener("click", (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; });
document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target)) menu.hidden = true; });
menu.addEventListener("click", (e) => {
  const b = e.target.closest("[data-menu]"); if (!b) return;
  menu.hidden = true;
  if (b.dataset.menu === "new") confirmNew();
  if (b.dataset.menu === "help") showHelp();
  if (b.dataset.menu === "tour") startTour();
  if (b.dataset.menu === "video") showVideoTutorial();
  if (b.dataset.menu === "transcribe") openTranscribe("all");
  if (b.dataset.menu === "screen") openRecorder("screen", baseTrack(project));
  if (b.dataset.menu === "frame") captureFrame();
  if (b.dataset.menu === "example") askExample();
});

function dialog(...content) {
  const d = $("#dialog");
  d.textContent = "";
  d.append(...content.filter((x) => x != null && x !== false));
  $("#modal").hidden = false;
}
function closeDialog() { $("#modal").hidden = true; }

function confirmNew() {
  dialog(h("h2", {}, "¿Empezar un proyecto nuevo?"),
    h("p", {}, "Se borrará el proyecto actual y sus archivos de la memoria del navegador. Tus archivos originales no se tocan."),
    h("div", { class: "btns" },
      h("button", { class: "ghost", onclick: closeDialog }, "Cancelar"),
      h("button", { class: "primary", onclick: async () => {
        closeDialog(); engine.pause(); unloadAll(); await store.clearAll().catch(() => {});
        project = blankProject(); undoStack = []; redoStack = []; lastSnap = JSON.stringify(project); selected = null; sel = new Set();
        engine.time = 0; renderAll(); layoutPreview();
      } }, "Empezar de nuevo")));
}

function showHelp() {
  dialog(h("h2", {}, "Cómo funciona"),
    h("ul", {},
      h("li", {}, "Elige el formato arriba: 9:16 (Shorts, Reels, TikTok), 16:9 (YouTube) o 1:1."),
      h("li", {}, "«Añadir» mete vídeos y fotos en la pista principal ★, uno detrás de otro."),
      h("li", {}, "«Capa» pone un vídeo o una foto encima de lo que hay, como imagen dentro de imagen o superposición."),
      h("li", {}, "«Color» añade una capa de color y luz que tiñe y corrige lo que tiene debajo."),
      h("li", {}, "«Audio» añade música o sonidos debajo; cada vídeo conserva su sonido con volumen, silencio y fundidos."),
      h("li", {}, "Toca un clip para seleccionarlo; arrastra sus bordes finos para recortarlo (se imantan a la línea blanca) y arrástralo para moverlo o cambiarlo de capa."),
      h("li", {}, "Varios a la vez: arrastra con el clic en una zona vacía o usa Ctrl+clic; en el móvil, mantén pulsado un clip y toca otros. Si son del mismo tipo, puedes cambiar sus ajustes juntos."),
      h("li", {}, "En la vista previa: arrastra para colocar; tira de las esquinas, pellizca o usa la rueda para cambiar el tamaño."),
      h("li", {}, "Arrastra la barra que separa la vista previa de la línea de tiempo para dar más espacio a la imagen o a las pistas (doble clic para restablecer)."),
      h("li", {}, "El proyecto se guarda solo en este navegador. Nada se sube a internet.")),
    h("p", {}, "Atajos: ", h("kbd", {}, "Espacio"), " reproducir · ", h("kbd", {}, "S"), " dividir · ", h("kbd", {}, "T"), " texto · ",
      h("kbd", {}, "Ctrl+D"), " duplicar · ", h("kbd", {}, "Ctrl+A"), " seleccionar todo · ", h("kbd", {}, "Supr"), " eliminar · ", h("kbd", {}, "Ctrl+Z"), " deshacer · ", h("kbd", {}, "← →"), " fotograma a fotograma · ", h("kbd", {}, "Inicio"), " ", h("kbd", {}, "Fin"), " ir al principio o al final · ", h("kbd", {}, "M"), " marcador · ", h("kbd", {}, "[ ]"), " marcador anterior o siguiente · ", h("kbd", {}, "Alt+↑ ↓"), " subir o bajar de pista."),
    h("p", {}, "Toca el reloj para escribir un instante exacto (minutos:segundos:fotogramas) y toca la línea de tiempo para ir a ese punto."),
    h("div", { class: "btns" },
      h("button", { class: "ghost", onclick: () => { closeDialog(); askExample(); } }, "Proyecto de ejemplo"),
      h("button", { class: "ghost", onclick: () => { closeDialog(); showVideoTutorial(); } }, "Videotutorial"),
      h("button", { class: "ghost", onclick: () => { closeDialog(); startTour(); } }, "Guía paso a paso"),
      h("button", { class: "primary", onclick: closeDialog }, "Entendido")));
}

// ---------- tutorial y proyecto de ejemplo ----------
function showVideoTutorial() {
  engine.pause();
  const local = new URL("ejemplo/videotutorial.mp4", location.href).href;
  const v = h("video", { src: REMOTO ? REMOTO + "ejemplo/videotutorial.mp4" : local, controls: true, autoplay: true, playsInline: true, class: "vt" });
  v.addEventListener("error", () => { if (v.src !== local) { v.src = local; v.play().catch(() => {}); } });
  dialog(h("h2", {}, "Videotutorial"),
    h("p", {}, "Cómo usar el editor en menos de 30 segundos."),
    v,
    h("div", { class: "btns" },
      h("button", { class: "ghost", onclick: () => { v.pause(); closeDialog(); askExample(); } }, "Abrir como proyecto"),
      h("button", { class: "ghost", onclick: () => { v.pause(); closeDialog(); startTour(); } }, "Guía paso a paso"),
      h("button", { class: "primary", onclick: () => { v.pause(); closeDialog(); } }, "Cerrar")));
}

function startTour() {
  engine.pause();
  setSelection([]);
  showPanel(false);
  runTour(tourSteps({ desktop: isDesktop() }), {
    onExample: () => askExample(),
    onEnd: () => { try { localStorage.setItem("yv-tour", "1"); } catch {} },
  });
}

function askExample() {
  if (totalDuration(project) > 0) {
    dialog(h("h2", {}, "¿Abrir el proyecto de ejemplo?"),
      h("p", {}, "Es el vídeo explicativo de la web, montado con capas de vídeo, textos, color y música para que veas cómo está hecho. Sustituirá a tu proyecto actual."),
      h("div", { class: "btns" }, h("button", { class: "ghost", onclick: closeDialog }, "Cancelar"),
        h("button", { class: "primary", onclick: () => { closeDialog(); loadExample(); } }, "Abrir ejemplo")));
  } else loadExample();
}

async function loadExample() {
  const bar = h("div");
  dialog(h("h2", {}, "Cargando el ejemplo…"), h("div", { class: "progress" }, bar), h("p", {}, "Son unos pocos megas; solo la primera vez."));
  try {
    // primero desde GitHub (no gasta de la web); si falla, desde esta web
    const localBase = new URL("ejemplo/", location.href);
    let base = localBase, spec = null;
    if (REMOTO) try {
      const r = await fetch(REMOTO + "ejemplo/proyecto.json");
      if (r.ok) { spec = await r.json(); base = new URL(REMOTO + "ejemplo/"); }
    } catch {}
    if (!spec) spec = await (await fetch(new URL("proyecto.json", localBase))).json();
    engine.pause(); unloadAll(); await store.clearAll().catch(() => {});
    project = blankProject(); project.format = spec.format;
    undoStack = []; redoStack = []; sel = new Set(); selected = null;
    const ids = {};
    const keys = Object.keys(spec.files);
    for (let i = 0; i < keys.length; i++) {
      const name = spec.files[keys[i]];
      let res = await fetch(new URL(name, base)).catch(() => null);
      if ((!res || !res.ok) && base !== localBase) res = await fetch(new URL(name, localBase));
      if (!res.ok) throw new Error(`No se pudo descargar ${name}`);
      const blob = await res.blob();
      const rec = await importOne(new File([blob], name, { type: blob.type }));
      if (!rec) throw new Error(`No se pudo abrir ${name}`);
      ids[keys[i]] = rec.id;
      bar.style.width = Math.round(((i + 1) / keys.length) * 100) + "%";
    }
    project.tracks = spec.tracks.map((tr) => ({ ...tr, id: uid(), clips: tr.clips.map((c) => ({ ...c, id: uid(), ...(c.media ? { mediaId: ids[c.media] } : {}) })) }));
    normalize(project);
    lastSnap = JSON.stringify(project);
    autosave();
    engine.prepare();
    fitZoom();
    closeDialog();
    renderAll(); layoutPreview();
    engine.seek(0);
    toast("Ejemplo cargado: dale a ▶ para verlo y toca cualquier clip para ver cómo está hecho.", 4500);
  } catch (e) {
    dialog(h("h2", {}, "No se pudo cargar el ejemplo"), h("p", {}, String(e.message || e)),
      h("div", { class: "btns" }, h("button", { class: "primary", onclick: closeDialog }, "Cerrar")));
  }
}

// ---------- exportar ----------
// Dentro de claude.ai la página no puede descargar archivos directamente: usa su capacidad «downloads».
let claudeDownloads = null;
try {
  if (window.claude && typeof window.claude.use === "function")
    window.claude.use("downloads").then((d) => (claudeDownloads = d)).catch(() => {});
} catch {}

$("#btn-export").addEventListener("click", () => {
  if (!totalDuration(project)) return;
  engine.pause();
  const sup = exportSupport();
  let kind = sup ? "video" : "audio", quality = "1080", fast = null;
  const dur = totalDuration(project);
  const info = h("p", {});
  const qWrap = h("div");
  const refresh = () => {
    qWrap.textContent = "";
    if (kind !== "audio") qWrap.append(chips("Calidad", [["1080", "1080p · máxima"], ["720", "720p · más ligero"]], quality, (v) => (quality = v)));
    info.textContent = kind === "audio"
      ? "Se mezcla todo el sonido en un archivo WAV. Tarda solo unos segundos."
      : fast ? "Se creará un MP4 en tu dispositivo con la exportación rápida: suele tardar menos de lo que dura el vídeo y puedes usar otras pestañas mientras tanto."
      : `Se creará un ${sup.ext.toUpperCase()} en tu dispositivo. Tardará unos ${fmt(dur)} (lo que dura el vídeo). Deja esta pestaña a la vista: si cambias de pestaña, se pausa y sigue al volver.`;
  };
  fastExportSupport(...Object.values(outputSize(project.format, "1080"))).then((f) => { fast = f; refresh(); }).catch(() => {});
  const types = [["video", "Vídeo con sonido"], ["mute", "Vídeo sin sonido"], ["black", "Sonido con vídeo en negro"], ["audio", "Solo audio (WAV)"]].filter(([k]) => sup || k === "audio");
  refresh();
  dialog(h("h2", {}, "Exportar"),
    chips("Qué quieres exportar", types, kind, (v) => { kind = v; refresh(); }),
    qWrap, info,
    !sup ? h("p", {}, "Este navegador no permite grabar vídeo; sí puedes exportar el audio.") : null,
    h("div", { class: "btns" },
      h("button", { class: "ghost", onclick: closeDialog }, "Cancelar"),
      h("button", { class: "primary", onclick: () => { engine.unlock(); kind === "audio" ? runAudioExport() : runExport(quality, kind); } }, "Exportar")));
});

async function runAudioExport() {
  dialog(h("h2", {}, "Mezclando el audio…"), h("div", { class: "progress indet" }, h("div")), h("p", {}, "Un momento."));
  try {
    const buf = await mixdown(project, media);
    if (!buf) throw new Error("Este navegador no permite mezclar audio.");
    const blob = toWav(buf);
    showResult({ blob, ext: "wav", mime: "audio/wav", audioOnly: true, duration: buf.duration });
  } catch (e) {
    dialog(h("h2", {}, "No se pudo exportar el audio"), h("p", {}, String(e.message || e)),
      h("div", { class: "btns" }, h("button", { class: "primary", onclick: closeDialog }, "Cerrar")));
  }
}

async function runExport(quality, kind = "video") {
  const bar = h("div");
  const label = h("p", {}, "Preparando…");
  const ctrl = new AbortController();
  dialog(h("h2", {}, "Exportando…"), h("div", { class: "progress" }, bar), label,
    h("div", { class: "btns" }, h("button", { class: "ghost", onclick: () => ctrl.abort() }, "Cancelar")));
  let wake = null;
  try { wake = await navigator.wakeLock?.request("screen"); } catch {}
  exporting = true;
  select(null);
  let result = null, error = null;
  // vigilante: si la exportación rápida deja de avanzar (algunos navegadores o archivos la bloquean), se cancela y se usa la normal
  let lastTick = Date.now(), stage = "prep";
  const onProgress = (p, st) => { lastTick = Date.now(); stage = st; bar.style.width = Math.round(p * 100) + "%"; label.textContent = st === "audio" ? "Mezclando el sonido…" : st === "mux" ? "Guardando el MP4…" : `${Math.round(p * 100)} %`; };
  const cancelled = new Promise((res) => ctrl.signal.addEventListener("abort", () => res("cancel"), { once: true }));
  const log = []; // lo que ha pasado, para poder contarlo si algo falla
  /** Ejecuta una exportación vigilada: si deja de avanzar o se cancela, se suelta enseguida. */
  const watched = async (start, limits) => {
    lastTick = Date.now(); stage = "prep";
    let iv;
    const watchdog = new Promise((res) => { iv = setInterval(() => {
      const limit = limits[stage] || limits.def;
      if (Date.now() - lastTick > limit) res("stall");
    }, 1000); });
    const run = start(); run.catch(() => {});
    try { return await Promise.race([run, watchdog, cancelled]); } finally { clearInterval(iv); }
  };
  const resetEngine = () => {
    engine.visualOnly = false; engine.skipMedia = null; engine.onWaiting = null; engine.onEnded = null;
    try { engine.pause(); } catch {}
    try { const a = engine.ensureAudio(); engine.master.disconnect(); engine.master.connect(a.destination); } catch {}
  };
  try {
    // 1) exportación rápida (con la tarjeta gráfica y, si se atasca, por software)
    for (const software of [false, true]) {
      if (result || ctrl.signal.aborted) break;
      const f = await Promise.race([fastExportSupport(...Object.values(outputSize(project.format, quality)), software).catch(() => null), cancelled]);
      if (!f || f === "cancel") { log.push((software ? "rápida-sw" : "rápida") + ": no disponible"); continue; }
      const fastCtrl = new AbortController();
      const r = await watched(() => exportFast({ engine, project, media, quality, software, signal: fastCtrl.signal, visual: kind !== "black", audio: kind !== "mute", onProgress }),
        { audio: 90000, mux: 90000, def: 20000 }).catch((e) => { log.push((software ? "rápida-sw" : "rápida") + ": " + (e.message || e)); return null; });
      if (r === "stall" || r === "cancel") {
        fastCtrl.abort(); resetEngine();
        if (r === "stall") {
          log.push((software ? "rápida-sw" : "rápida") + ": atascada en " + stage);
          console.warn("La exportación rápida se atascó en la fase:", stage);
          bar.style.width = "0%"; label.textContent = software ? "Pruebo con la exportación normal…" : "Reintentando de otra forma…";
        }
      } else if (r) result = r;
    }
  } catch (e) { console.warn("Exportación rápida no disponible, se usa la normal:", e); log.push("rápida: " + (e.message || e)); result = null; }
  try {
    // 2) exportación normal (en tiempo real), también vigilada
    if (!result && !ctrl.signal.aborted) {
      stage = "normal";
      const r = await watched(() => exportProject({ engine, project, quality, signal: ctrl.signal, visual: kind !== "black", audio: kind !== "mute",
        onProgress: (p) => { lastTick = Date.now(); bar.style.width = Math.round(p * 100) + "%"; label.textContent = `${Math.round(p * 100)} %`; },
        onPause: (paused) => { lastTick = Date.now() + 3600e3; if (paused) label.textContent = "En pausa: vuelve a esta pestaña para continuar."; else lastTick = Date.now(); } }),
        { def: 25000 });
      if (r === "stall") { resetEngine(); log.push("normal: no avanza"); throw new Error("La exportación no avanza en este navegador."); }
      if (r === "cancel") resetEngine(); else result = r;
    }
  } catch (e) { error = e; }
  if (ctrl.signal.aborted) { result = null; error = null; }
  if (error) error.details = log;
  exporting = false;
  try { wake && wake.release(); } catch {}
  engine.seek(0);
  if (error) {
    const ua = navigator.userAgentData ? navigator.userAgentData.brands.filter((b) => !/Not/.test(b.brand)).map((b) => b.brand + " " + b.version).join(", ") + " · " + (navigator.userAgentData.platform || "") : navigator.userAgent;
    dialog(h("h2", {}, "No se pudo exportar"), h("p", {}, String(error.message || error)),
      h("p", { class: "hint" }, "Prueba a recargar la página y exportar otra vez, o con la calidad 720p. Si sigue fallando, mándanos una captura de este mensaje."),
      h("pre", { class: "diag" }, [ua, ...(error.details || [])].join("\n")),
      h("div", { class: "btns" }, h("button", { class: "primary", onclick: closeDialog }, "Cerrar")));
    return;
  }
  if (!result) { closeDialog(); return; }
  showResult(result);
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "").replace(/(\d{8})(\d{4})/, "$1-$2");

/** Botones para guardar un archivo, según lo que permita el navegador (o claude.ai). */
function saveButtons(name, blob, mime, ext, what = "archivo") {
  const list = [];
  const file = new File([blob], name, { type: mime });
  if (claudeDownloads) {
    list.push(h("button", { class: "primary", onclick: async () => {
      try { await claudeDownloads.save({ filename: name, data: blob }); toast("Guardado."); }
      catch (e) { if (e && e.code !== "declined") toast("No se pudo guardar: " + (e.message || e.code), 4000); }
    } }, `Guardar ${what}`));
    return list;
  }
  if (window.showSaveFilePicker) {
    list.push(h("button", { class: "primary", onclick: async () => {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: what, accept: { [mime]: ["." + ext] } }] });
        const w = await handle.createWritable(); await w.write(blob); await w.close();
        toast("Guardado en tu PC.");
      } catch (e) { if (e.name !== "AbortError") toast("No se pudo guardar: " + e.message, 4000); }
    } }, "Guardar en el PC…"));
  }
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    list.push(h("button", { class: window.showSaveFilePicker ? "ghost" : "primary", onclick: async () => {
      try { await navigator.share({ files: [file], title: name }); } catch {}
    } }, "Compartir / Guardar"));
  }
  const url = URL.createObjectURL(blob);
  list.push(h("a", { class: "ghost", href: url, download: name, style: "text-decoration:none;color:inherit" }, "Descargar"));
  return list;
}

function showResult({ blob, ext, mime, width, height, audioOnly, duration }) {
  const name = `youniverses-${stamp()}.${ext}`;
  const url = URL.createObjectURL(blob);
  const mb = (blob.size / 1048576).toFixed(1);
  const what = audioOnly ? "audio" : "vídeo";
  dialog(h("h2", {}, audioOnly ? "¡Audio listo!" : "¡Vídeo listo!"),
    h("p", {}, audioOnly ? `${name} · ${fmt(duration)} · ${mb} MB` : `${name} · ${width}×${height} · ${mb} MB`),
    audioOnly ? h("audio", { src: url, controls: true, style: "width:100%;margin-top:.6rem" }) : h("video", { src: url, controls: true, playsInline: true }),
    ext === "webm" ? h("p", {}, "Tu navegador solo graba en WebM. YouTube lo acepta; si necesitas MP4, exporta desde Chrome, Edge o Safari.") : null,
    h("div", { class: "btns" }, ...saveButtons(name, blob, mime, ext, what),
      h("button", { class: "ghost", onclick: () => { closeDialog(); URL.revokeObjectURL(url); } }, "Cerrar")));
}

// ---------- grabar con micrófono o cámara ----------
function chooseSource(target) {
  const cam = target === "layer";
  dialog(h("h2", {}, cam ? "Añadir una capa" : "Añadir audio"),
    h("div", { class: "choice" },
      h("button", { onclick: () => { closeDialog(); pick(target); } }, h("b", {}, cam ? "🖼  Elegir vídeo o foto" : "🎵  Elegir archivo de audio"), h("span", {}, "De tu dispositivo")),
      h("button", { onclick: () => { closeDialog(); openRecorder(cam ? "cam" : "mic", null); } }, h("b", {}, cam ? "🎥  Grabar con la cámara" : "🎙  Grabar con el micrófono"), h("span", {}, cam ? "Se añade encima, donde está la línea blanca" : "Se añade donde está la línea blanca")),
      cam && canRecordScreen() ? h("button", { onclick: () => { closeDialog(); openRecorder("screen", null); } }, h("b", {}, "🖥  Grabar la pantalla"), h("span", {}, "Una pantalla, ventana o pestaña, con su sonido y tu voz")) : null),
    h("div", { class: "btns" }, h("button", { class: "ghost", onclick: closeDialog }, "Cancelar")));
}

function recMime(video) {
  // H.264 primero: el móvil lo graba y lo reproduce con el chip de vídeo (sin tirones). VP8 antes que VP9 por ligereza.
  const list = video
    ? ["video/mp4;codecs=avc1.42E01F,mp4a.40.2", "video/mp4;codecs=avc1,mp4a.40.2", "video/mp4", "video/webm;codecs=h264,opus", "video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"]
    : ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
  for (const m of list) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {} }
  return "";
}

function isBrave() { return !!(navigator.brave && navigator.brave.isBrave); }
function canRecordScreen() { return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !matchMedia("(pointer: coarse)").matches; }

/** Explica por qué no se pudo usar la cámara, el micrófono o la pantalla, y cómo arreglarlo. */
function mediaErrorDialog(kind, e, retry) {
  const name = (e && e.name) || "Error";
  const what = kind === "cam" ? "la cámara" : kind === "screen" ? "la pantalla" : "el micrófono";
  const inFrame = window.self !== window.top;
  const tips = [];
  if (inFrame) tips.push("Esta vista está dentro de otra página y no puede pedir permisos. Abre el editor directamente en youniversesvideo.netlify.app/editor.");
  else if (name === "NotAllowedError" || name === "SecurityError") {
    if (kind === "screen") tips.push("Has cancelado la selección o el navegador no tiene permiso para grabar la pantalla.", "En Mac: Ajustes del Sistema → Privacidad y seguridad → Grabación de pantalla → activa tu navegador y reinícialo.");
    else {
      tips.push(`El permiso para usar ${what} está bloqueado.`);
      if (isBrave()) tips.push("En Brave: pulsa el icono de ajustes a la izquierda de la dirección web → «Configuración del sitio» → permite Cámara y Micrófono, y recarga la página. Si sigue sin ir, revisa brave://settings/content/camera y brave://settings/content/microphone.");
      else tips.push("Pulsa el candado o el icono de ajustes a la izquierda de la dirección web, permite Cámara y Micrófono y recarga la página.");
      tips.push("Comprueba también que el sistema deja usarlos al navegador. En Windows: Configuración → Privacidad y seguridad → Cámara / Micrófono → «Permitir que las aplicaciones de escritorio accedan». En Mac: Ajustes del Sistema → Privacidad y seguridad → Cámara / Micrófono.");
    }
  } else if (name === "NotReadableError" || name === "AbortError" || name === "TrackStartError") tips.push(`${what[0].toUpperCase() + what.slice(1)} está ocupada por otra aplicación (Zoom, Teams, OBS, otra pestaña…) o el sistema no la deja usar. Ciérrala y vuelve a intentarlo.`);
  else if (name === "NotFoundError" || name === "DevicesNotFoundError") tips.push(`No se ha encontrado ${what}. Comprueba que está conectada y activada.`);
  else tips.push(`No se pudo usar ${what}.`);
  dialog(h("h2", {}, kind === "cam" ? "No se puede usar la cámara" : kind === "screen" ? "No se puede grabar la pantalla" : "No se puede usar el micrófono"),
    ...tips.map((t) => h("p", {}, t)),
    h("p", { class: "hint" }, `Detalle técnico: ${name}${e && e.message ? " · " + e.message : ""}`),
    h("div", { class: "btns" }, h("button", { class: "ghost", onclick: closeDialog }, "Cerrar"), retry ? h("button", { class: "primary", onclick: () => { closeDialog(); retry(); } }, "Reintentar") : null));
}

/** Pide la cámara o el micrófono probando opciones cada vez más sencillas. */
async function getMedia(kind, facing) {
  const voice = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const tries = kind === "cam"
    ? [{ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } }, audio: voice },
       { video: { facingMode: facing }, audio: true }, { video: true, audio: true }, { video: true, audio: false }]
    : [{ audio: voice }, { audio: true }];
  let last;
  for (const c of tries) {
    try { return await navigator.mediaDevices.getUserMedia(c); }
    catch (e) { last = e; if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) break; }
  }
  throw last;
}

/** kind: "mic", "cam" o "screen". track: pista donde colocarlo (o null para elegir sola). */
async function openRecorder(kind, track) {
  engine.pause();
  const video = kind !== "mic", screen = kind === "screen";
  if (!navigator.mediaDevices || typeof MediaRecorder === "undefined" || (screen ? !navigator.mediaDevices.getDisplayMedia : !navigator.mediaDevices.getUserMedia)) {
    dialog(h("h2", {}, "No disponible"), h("p", {}, screen
      ? "Este navegador no permite grabar la pantalla (en móviles y tabletas no está disponible). Usa la grabación de pantalla de tu teléfono y añade el vídeo."
      : "Este navegador no permite grabar. Prueba con Chrome, Edge, Firefox o Safari actualizados."),
      h("div", { class: "btns" }, h("button", { class: "primary", onclick: closeDialog }, "Vale")));
    return;
  }
  let facing = "user", stream = null, extra = [], rec = null, chunks = [], t0 = 0, timer = 0, startAt = engine.time, playAlong = totalDuration(project) > 0, withMic = true;
  const time = h("div", { class: "rec-time" }, "00:00.0");
  const meter = h("div", { class: "rec-meter" }, h("i"));
  const preview = video ? h("video", { class: "rec-video", autoplay: true, muted: true, playsInline: true }) : null;
  const recBtn = h("button", { class: "rec-btn", "aria-label": "Grabar" });
  const flip = kind === "cam" ? h("button", { class: "ghost", onclick: () => { facing = facing === "user" ? "environment" : "user"; start(); } }, "↺ Cambiar cámara") : null;
  const along = kind === "mic" && totalDuration(project) > 0 ? toggle("Reproducir el proyecto mientras grabo (usa auriculares para que no se oiga en la grabación)", playAlong, (v) => (playAlong = v)) : null;
  const micToggle = screen ? toggle("Grabar también mi voz con el micrófono", withMic, (v) => (withMic = v)) : null;
  const choose = screen ? h("button", { class: "primary", onclick: () => start() }, "Elegir qué grabar") : null;
  const status = h("p", { class: "hint" }, screen ? "Elige una pantalla, una ventana o una pestaña. Si es una pestaña, marca «Compartir audio» para grabar también su sonido."
    : video ? "Pulsa el botón rojo para empezar." : "Pulsa el botón rojo para empezar a grabar tu voz.");
  if (screen) recBtn.hidden = true;
  let ac = null, raf = 0;

  const stop = () => {
    cancelAnimationFrame(raf); clearInterval(timer);
    for (const s of [stream, ...extra]) if (s) s.getTracks().forEach((t) => t.stop());
    extra = [];
    if (ac) ac.close().catch(() => {});
    ac = null;
  };
  async function start() {
    stop();
    try {
      if (screen) {
        const disp = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30, max: 30 }, width: { max: 1920 }, height: { max: 1080 } }, audio: true, selfBrowserSurface: "exclude", surfaceSwitching: "include", systemAudio: "include" });
        extra.push(disp);
        let mic = null;
        if (withMic) { try { mic = await getMedia("mic"); extra.push(mic); } catch {} }
        // Mezcla el sonido de la pantalla y el del micrófono en una sola pista.
        const auds = [disp, mic].filter((s) => s && s.getAudioTracks().length);
        ac = new (window.AudioContext || window.webkitAudioContext)();
        const dest = ac.createMediaStreamDestination();
        for (const s of auds) ac.createMediaStreamSource(s).connect(dest);
        stream = new MediaStream([...disp.getVideoTracks(), ...(auds.length ? dest.stream.getAudioTracks() : [])]);
        disp.getVideoTracks()[0].addEventListener("ended", () => { if (rec && rec.state === "recording") rec.stop(); });
        if (choose) choose.hidden = true;
        if (micToggle) micToggle.hidden = true;
        recBtn.hidden = false;
        status.textContent = auds.length ? "Listo. Pulsa el botón rojo para empezar." : "Listo (sin sonido). Pulsa el botón rojo para empezar.";
      } else stream = await getMedia(kind, facing);
    } catch (e) {
      stop();
      if (screen && e && e.name === "NotAllowedError" && !/system|permission denied by system/i.test(e.message || "")) { status.textContent = "No se ha elegido nada. Pulsa «Elegir qué grabar» para intentarlo de nuevo."; return; }
      mediaErrorDialog(kind, e, () => openRecorder(kind, track));
      return;
    }
    if (preview) { preview.srcObject = stream; preview.classList.toggle("mirror", kind === "cam" && facing === "user"); preview.play().catch(() => {}); }
    // Medidor de nivel del sonido
    try {
      if (stream.getAudioTracks().length) {
        const mctx = ac || new (window.AudioContext || window.webkitAudioContext)();
        if (!ac) ac = mctx;
        const an = mctx.createAnalyser(); an.fftSize = 512;
        mctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(an);
        const data = new Uint8Array(an.fftSize);
        const loop = () => { an.getByteTimeDomainData(data); let m = 0; for (const v of data) m = Math.max(m, Math.abs(v - 128)); meter.firstChild.style.width = Math.min(100, m / 1.28) + "%"; raf = requestAnimationFrame(loop); };
        loop();
      }
    } catch {}
  }
  const finish = async (blob, dur) => {
    stop();
    closeDialog();
    toast("Preparando la grabación…", 20000);
    blob = await fixWebmDuration(blob, dur * 1000);
    const ext = (blob.type.includes("mp4") ? "mp4" : blob.type.includes("ogg") ? "ogg" : "webm");
    const prefix = screen ? "pantalla" : video ? "camara" : "microfono";
    const name = `${prefix}-${stamp()}.${video ? ext : ext === "mp4" ? "m4a" : ext}`;
    const recd = await importOne(new File([blob], name, { type: blob.type }), dur);
    if (!recd) return;
    let clip;
    if (video) {
      clip = { id: uid(), mediaId: recd.id, ...visualDefaults("video"), start: startAt, in: 0, out: recd.duration || dur, fit: "contain", bg: screen ? "black" : "blur", muted: false };
      if (track && track.main) {
        const base = baseTrack(project), cur = activeClip(base, startAt);
        let at = base.clips.length;
        if (cur) { at = base.clips.indexOf(cur) + 1; if (startAt > cur.start + 0.05 && startAt < clipEnd(cur) - 0.05) splitClip({ clip: cur, track: base }, startAt); }
        base.clips.splice(at, 0, clip);
      } else {
        clip.bg = "none"; clip.zoom = 0.5;
        const fits = track && track.clips.every((x) => clipEnd(x) <= clip.start || x.start >= clip.start + clipLen(clip));
        (fits ? track : trackFor(project, "video", clip.start, clipLen(clip))).clips.push(clip);
      }
    } else {
      clip = { id: uid(), kind: "audio", mediaId: recd.id, start: startAt, in: 0, out: recd.duration || dur, volume: 1, muted: false, fadeIn: 0, fadeOut: 0 };
      const fits = track && track.clips.every((x) => clipEnd(x) <= clip.start || x.start >= clip.start + clipLen(clip));
      (fits ? track : trackFor(project, "audio", clip.start, clipLen(clip))).clips.push(clip);
    }
    normalize(project);
    commit();
    select(clip.id);
    renderAll();
    toast(screen ? "Pantalla grabada y añadida." : video ? "Vídeo grabado y añadido." : "Audio grabado y añadido.");
  };
  recBtn.onclick = () => {
    if (!stream) return;
    if (!rec) {
      const mime = recMime(video && stream.getVideoTracks().length > 0);
      const opts = { ...(mime ? { mimeType: mime } : {}), ...(video ? { videoBitsPerSecond: screen ? 6_000_000 : 4_000_000 } : {}), audioBitsPerSecond: 128_000 };
      try { rec = new MediaRecorder(stream, opts); } catch { try { rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); } catch { rec = new MediaRecorder(stream); } }
      chunks = [];
      rec.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
      rec.onstop = () => { const dur = (performance.now() - t0) / 1000; if (engine.playing) engine.pause(); finish(new Blob(chunks, { type: rec.mimeType || mime || (video ? "video/webm" : "audio/webm") }), dur); };
      startAt = engine.time;
      if (playAlong && kind === "mic") { engine.unlock(); engine.play(); }
      rec.start(1000);
      t0 = performance.now();
      timer = setInterval(() => (time.textContent = fmt((performance.now() - t0) / 1000)), 100);
      recBtn.classList.add("on"); recBtn.setAttribute("aria-label", "Parar");
      status.textContent = screen ? "Grabando… pulsa de nuevo para parar (o «Dejar de compartir» en el navegador)." : "Grabando… pulsa de nuevo para parar.";
      if (flip) flip.disabled = true;
    } else if (rec.state === "recording") rec.stop();
  };
  dialog(h("h2", {}, screen ? "Grabar la pantalla" : video ? "Grabar con la cámara" : "Grabar con el micrófono"),
    preview, micToggle, choose, meter, time, recBtn, status, along,
    h("div", { class: "btns" }, flip, h("button", { class: "ghost", onclick: () => { if (rec && rec.state === "recording") { rec.onstop = null; rec.stop(); } stop(); closeDialog(); } }, "Cancelar")));
  if (!screen) start();
}

// ---------- transcribir a subtítulos o texto en pantalla ----------
const LANGS = [["", "Detectar"], ["spanish", "Español"], ["english", "Inglés"], ["portuguese", "Portugués"], ["french", "Francés"], ["italian", "Italiano"], ["german", "Alemán"], ["catalan", "Catalán"]];
let tWorker = null;

// ---- preparación de la voz y limpieza del resultado ----
const FRAME = 0.02; // 20 ms
/** Filtro de graves (quita zumbidos), nivel uniforme y mapa de dónde hay voz. */
function prepareSpeech(pcm, sr = 16000) {
  const out = new Float32Array(pcm.length);
  // paso alto de 1.er orden a ~90 Hz
  const rc = 1 / (2 * Math.PI * 90), dt = 1 / sr, k = rc / (rc + dt);
  let py = 0, px = 0;
  for (let i = 0; i < pcm.length; i++) { const y = k * (py + pcm[i] - px); px = pcm[i]; py = y; out[i] = y; }
  // energía por tramos de 20 ms
  const n = Math.floor(out.length / (sr * FRAME)), fl = Math.floor(sr * FRAME);
  const en = new Float32Array(n);
  for (let f = 0; f < n; f++) { let e = 0; for (let i = f * fl; i < (f + 1) * fl; i++) e += out[i] * out[i]; en[f] = Math.sqrt(e / fl); }
  const sorted = Array.from(en).sort((a, b) => a - b);
  const noise = sorted[Math.floor(n * 0.1)] || 1e-5, loud = sorted[Math.floor(n * 0.95)] || 0.1;
  const thr = Math.max(noise * 2.5, loud * 0.08, 0.004);
  const voiced = new Uint8Array(n);
  for (let f = 0; f < n; f++) voiced[f] = en[f] > thr ? 1 : 0;
  // rellena huecos cortos (pausas entre palabras) y quita chispazos sueltos
  for (let f = 1; f < n; f++) if (!voiced[f]) { let g = f; while (g < n && !voiced[g]) g++; if (g < n && g - f <= 12 && voiced[f - 1]) voiced.fill(1, f, g); f = g; }
  // nivel: la voz a unos −20 dBFS, sin pasar de −1 dBFS en los picos
  let sum = 0, cnt = 0, peak = 0;
  for (let f = 0; f < n; f++) if (voiced[f]) { sum += en[f] * en[f]; cnt++; }
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const rms = cnt ? Math.sqrt(sum / cnt) : 0.05;
  const gain = Math.min(0.1 / (rms || 1e-4), 0.89 / (peak || 1), 30);
  for (let i = 0; i < out.length; i++) out[i] *= gain;
  return { pcm: out, voiced };
}

// Frases que Whisper «se inventa» en silencios o con música.
const HALLUCINATIONS = [/amara\.org/i, /subt[ií]tulos? (realizados|hechos|creados)? ?(por|de) /i, /^\W*(gracias por ver|thanks? (you )?for watching|suscr[ií]bete|please subscribe|like and subscribe)\W*$/i,
  /^\W*(\[|\()?(m[uú]sica|music|aplausos|applause|risas|silencio|sil[eê]ncio)(\]|\))?\W*$/i, /^[\s♪♫.…-]*$/, /^\W*(subtitles by|transcription by|transcripci[oó]n (por|de))/i];

/** Une el resultado en rótulos: limpia inventos y repeticiones y ajusta los tiempos a donde de verdad se habla. */
function buildSegments(chunks, maxChars, offset, end, voiced) {
  const n = voiced ? voiced.length : 0;
  const speechIn = (a, b) => { if (!n) return b - a; let c = 0; for (let f = Math.max(0, Math.floor(a / FRAME)); f < Math.min(n, Math.ceil(b / FRAME)); f++) c += voiced[f]; return c * FRAME; };
  const items = [];
  let prevText = "";
  chunks.forEach((ch, i) => {
    let text = (ch.text || "").replace(/\s+/g, " ").trim();
    if (!text || HALLUCINATIONS.some((r) => r.test(text))) return;
    // repeticiones en bucle dentro del mismo trozo («hola hola hola hola…»)
    text = text.replace(/\b(\S+(?:\s+\S+){0,3})(?:\s+\1\b){2,}/gi, "$1");
    if (text.toLowerCase() === prevText.toLowerCase()) return;
    let [s, e] = ch.timestamp || [0, null];
    if (e == null || e <= s) e = chunks[i + 1]?.timestamp?.[0] ?? Math.min(end - offset, s + Math.max(1.5, text.length / 14));
    // sin voz en ese tramo: casi seguro que es un invento
    if (n && speechIn(s, e) < Math.min(0.25, (e - s) * 0.15)) return;
    // recorta silencios al principio y al final
    if (n) {
      let a = Math.floor(s / FRAME), b = Math.min(n - 1, Math.ceil(e / FRAME));
      while (a < b && !voiced[a]) a++;
      while (b > a && !voiced[b]) b--;
      if (b > a) { s = Math.max(s, a * FRAME - 0.1); e = Math.min(e, (b + 1) * FRAME + 0.15); }
    }
    prevText = text;
    items.push({ text, s, e });
  });
  const out = [];
  for (const it of items) {
    // frases por signos de puntuación y luego por longitud
    const sentences = it.text.match(/[^.!?¿¡;:]+[.!?;:]*|[¿¡][^?!]+[?!]?/g) || [it.text];
    const lines = [];
    for (const snt of sentences.map((x) => x.trim()).filter(Boolean)) {
      let cur = "";
      for (const w of snt.split(/\s+/)) { if ((cur + " " + w).trim().length > maxChars && cur) { lines.push(cur); cur = w; } else cur = (cur + " " + w).trim(); }
      if (cur) { if (lines.length && cur.length < 12 && (lines[lines.length - 1] + " " + cur).length <= maxChars * 1.25) lines[lines.length - 1] += " " + cur; else lines.push(cur); }
    }
    // reparte el tiempo según los caracteres, pero contando solo los ratos con voz
    const total = lines.reduce((a, l) => a + l.length, 0) || 1;
    const frames = [];
    if (n) for (let f = Math.floor(it.s / FRAME); f < Math.min(n, Math.ceil(it.e / FRAME)); f++) if (voiced[f]) frames.push(f);
    const timeAt = (frac) => {
      if (frames.length < 5) return it.s + (it.e - it.s) * frac;
      const k = Math.min(frames.length - 1, Math.floor(frac * frames.length));
      return frac >= 1 ? it.e : frames[k] * FRAME;
    };
    let acc = 0;
    lines.forEach((l, k) => {
      const a = k === 0 ? it.s : timeAt(acc / total);
      acc += l.length;
      const b = k === lines.length - 1 ? it.e : timeAt(acc / total);
      out.push({ text: l, start: offset + a, dur: Math.max(0.6, b - a - 0.02) });
    });
  }
  // que no se pisen
  for (let i = 0; i < out.length - 1; i++) if (out[i].start + out[i].dur > out[i + 1].start) out[i].dur = Math.max(0.3, out[i + 1].start - out[i].start - 0.02);
  return out;
}

function openTranscribe(scope) {
  engine.pause();
  const f = findSel();
  const target = scope === "clip" && f && (f.clip.kind === "video" || f.clip.kind === "audio") ? f.clip : null;
  const sounding = soundingClips(project);
  if (!sounding.length && !target) {
    dialog(h("h2", {}, "No hay sonido que transcribir"), h("p", {}, "Añade un vídeo con voz o un audio (y comprueba que no esté silenciado)."),
      h("div", { class: "btns" }, h("button", { class: "primary", onclick: closeDialog }, "Vale")));
    return;
  }
  let lang = "spanish", style = "subs", model = matchMedia("(pointer: coarse)").matches || (navigator.deviceMemory && navigator.deviceMemory < 6) ? "Xenova/whisper-base" : "Xenova/whisper-small";
  dialog(h("h2", {}, target ? "Transcribir este clip" : "Transcribir el proyecto"),
    h("p", {}, "Convierte la voz en textos sincronizados. Se hace en tu dispositivo: el audio no se envía a ningún sitio. La primera vez se descarga el modelo de voz; después funciona sin conexión."),
    chips("Idioma", LANGS, lang, (v) => (lang = v)),
    chips("Cómo mostrarlo", [["subs", "Subtítulos abajo"], ["big", "Texto grande en pantalla"]], style, (v) => (style = v)),
    chips("Modelo", [["Xenova/whisper-tiny", "Muy rápido · 40 MB"], ["Xenova/whisper-base", "Equilibrado · 80 MB"], ["Xenova/whisper-small", "Máxima precisión · 250 MB"]], model, (v) => (model = v)),
    h("p", { class: "hint" }, "Consejo: elige el idioma en vez de «Detectar» y, si hay música, baja su volumen antes de transcribir. «Máxima precisión» es más lento; en móviles puede tardar bastante."),
    h("div", { class: "btns" }, h("button", { class: "ghost", onclick: closeDialog }, "Cancelar"),
      h("button", { class: "primary", onclick: () => runTranscribe(target, lang, style, model) }, "Transcribir")));
}

async function runTranscribe(target, lang, style, model) {
  const bar = h("div"), label = h("p", {}, "Preparando el audio…");
  let cancelled = false;
  dialog(h("h2", {}, "Transcribiendo…"), h("div", { class: "progress indet" }, bar), label,
    h("div", { class: "btns" }, h("button", { class: "ghost", onclick: () => { cancelled = true; if (tWorker) { tWorker.terminate(); tWorker = null; } closeDialog(); } }, "Cancelar")));
  try {
    const from = target ? target.start : 0, to = target ? clipEnd(target) : totalDuration(project);
    const buf = await mixdown(project, media, { from, to, onlyIds: target ? new Set([target.id]) : null, sampleRate: 48000, channels: 1 });
    if (!buf) throw new Error("Este navegador no permite procesar el audio.");
    const prep = prepareSpeech(await toMono16k(buf));
    const pcm = prep.pcm;
    if (!prep.voiced.some((v) => v)) throw new Error("No se oye ninguna voz en ese audio (¿está silenciado o muy bajo?).");
    if (cancelled) return;
    if (!tWorker) tWorker = new Worker(new URL("./transcribe-worker.js", import.meta.url), { type: "module" });
    const result = await new Promise((resolve, reject) => {
      tWorker.onmessage = (e) => {
        const m = e.data;
        if (m.type === "status") label.textContent = m.text;
        else if (m.type === "download") { bar.parentNode.classList.remove("indet"); bar.style.width = Math.round((m.loaded / m.total) * 100) + "%"; label.textContent = `Descargando el modelo de voz… ${(m.loaded / 1048576).toFixed(0)} de ${(m.total / 1048576).toFixed(0)} MB (solo la primera vez)`; if (m.loaded >= m.total) bar.parentNode.classList.add("indet"); }
        else if (m.type === "done") resolve(m);
        else if (m.type === "error") reject(new Error(m.message));
      };
      tWorker.onerror = (e) => reject(new Error(e.message || "No se pudo cargar el reconocimiento de voz."));
      tWorker.postMessage({ audio: pcm, model, language: lang || null }, [pcm.buffer]);
    });
    if (cancelled) return;
    const big = style === "big";
    const segs = buildSegments(result.chunks, big ? 22 : 40, from, to, prep.voiced);
    if (!segs.length) throw new Error("No se ha reconocido ninguna voz en ese audio.");
    const ids = [];
    for (const sg of segs) {
      const clip = { id: uid(), kind: "text", text: sg.text, start: sg.start, dur: sg.dur, fade: false, align: "center", x: 0.5,
        ...(big ? { size: project.format === "16:9" ? 0.1 : 0.085, color: "#ffffff", style: "outline", font: "display", bold: true, y: 0.5 }
                : { size: project.format === "16:9" ? 0.05 : 0.042, color: "#ffffff", style: "box", font: "sans", bold: true, y: project.format === "16:9" ? 0.88 : 0.82 }) };
      trackFor(project, "text", clip.start, clip.dur).clips.push(clip);
      ids.push(clip.id);
    }
    normalize(project);
    commit();
    closeDialog();
    setSelection(ids);
    renderAll();
    toast(`${segs.length} textos creados. Están seleccionados: cambia su estilo a la vez en Ajustes.`, 5000);
  } catch (e) {
    if (cancelled) return;
    const msg = String(e.message || e);
    const net = /fetch|network|Failed to|import|CSP|Content Security/i.test(msg);
    if (!net && window.yvReport) window.yvReport(e, "transcribir");
    dialog(h("h2", {}, "No se pudo transcribir"),
      h("p", {}, net ? "No se pudo descargar el modelo de voz. Necesitas conexión a internet la primera vez (dentro de claude.ai no está disponible: ábrelo en youniversesvideo.netlify.app/editor)." : msg),
      h("div", { class: "btns" }, h("button", { class: "primary", onclick: closeDialog }, "Cerrar")));
  }
}

// ---------- capturar fotograma ----------
async function captureFrame() {
  if (!totalDuration(project)) return;
  engine.pause();
  const { W, H } = outputSize(project.format, "1080");
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d", { alpha: false });
  const adj = new Adjuster();
  // Espera a que los vídeos estén colocados en este instante (si no, saldría negro).
  engine.sync(false);
  for (let i = 0; i < 60; i++) {
    if (engine.activeReady() && renderFrame(ctx, W, H, project, engine.time, (cl, tr) => engine.sourceFor(cl, tr), { adjuster: adj, noFade: false }) !== false) break;
    await new Promise((r) => setTimeout(r, 50));
    engine.sync(false);
  }
  renderFrame(ctx, W, H, project, engine.time, (cl, tr) => engine.sourceFor(cl, tr), { adjuster: adj, force: true, noFade: false });
  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  const name = `fotograma-${stamp()}-${fmt(engine.time).replace(/[:.]/g, "")}.png`;
  const url = URL.createObjectURL(blob);
  const addAs = async (where) => {
    closeDialog();
    const rec = await importOne(new File([blob], name, { type: "image/png" }));
    if (!rec) return;
    const t = engine.time;
    const clip = { id: uid(), mediaId: rec.id, ...visualDefaults("image"), dur: 2, fit: "contain", bg: "black", start: t };
    if (where === "main") {
      // Congela la imagen: corta el clip principal por aquí y mete el fotograma en medio.
      const base = baseTrack(project);
      const cur = activeClip(base, t);
      let at = base.clips.length;
      if (cur) {
        at = base.clips.indexOf(cur) + 1;
        if (t > cur.start + 0.05 && t < clipEnd(cur) - 0.05) splitClip({ clip: cur, track: base }, t);
      }
      base.clips.splice(at, 0, clip);
    } else {
      clip.fit = "contain"; clip.bg = "none"; clip.zoom = 0.6;
      trackFor(project, "video", t, 2).clips.push(clip);
    }
    normalize(project);
    commit();
    select(clip.id);
    renderAll();
    toast(where === "main" ? "Fotograma insertado en la pista principal (2 s)." : "Fotograma añadido como capa.");
  };
  dialog(h("h2", {}, "Fotograma capturado"),
    h("p", {}, `${W}×${H} · en ${fmt(engine.time)}`),
    h("img", { src: url, alt: "Fotograma", class: "frame-prev" }),
    h("div", { class: "btns" },
      ...saveButtons(name, blob, "image/png", "png", "imagen"),
      h("button", { class: "ghost", onclick: () => addAs("main") }, "Insertar en la pista principal"),
      h("button", { class: "ghost", onclick: () => addAs("layer") }, "Añadir como capa"),
      h("button", { class: "ghost", onclick: () => { closeDialog(); URL.revokeObjectURL(url); } }, "Cerrar")));
}
$("#btn-frame").addEventListener("click", captureFrame);

// ---------- arranque ----------
function renderAll() {
  renderFormats();
  renderTimeline();
  renderPanel();
  updateButtons();
  requestDraw();
}

new ResizeObserver(() => { layoutPreview(); renderTimeline(); }).observe(document.body);
window.addEventListener("orientationchange", () => setTimeout(() => { layoutPreview(); renderTimeline(); }, 300));

async function boot() {
  renderAll();
  layoutPreview();
  try {
    let saved = await store.loadProject();
    if (saved) {
      saved = migrate(saved);
      if (saved.media && saved.media.length) {
        toast("Recuperando tu proyecto…", 60000);
        const blobs = new Map((await store.allMedia()).map((r) => [r.id, r]));
        const ok = new Set();
        for (const m of saved.media) {
          const r = blobs.get(m.id);
          if (!r) continue;
          try { await loadMedia(r); ok.add(m.id); } catch {}
        }
        saved.media = saved.media.filter((m) => ok.has(m.id));
        for (const tr of saved.tracks) tr.clips = tr.clips.filter((c) => !c.mediaId || ok.has(c.mediaId));
      }
      project = normalize(saved);
    }
    lastSnap = JSON.stringify(project);
    $("#toast").hidden = true;
    fitZoom();
  } catch (e) { console.warn(e); }
  engine.prepare();
  renderAll();
  layoutPreview();
  engine.seek(0);
  deepLink();
}
boot();

// Enlaces directos desde las páginas de cada función: ?formato=9:16, ?abrir=transcribir, ?grabar=pantalla|camara|micro
function deepLink() {
  const q = new URLSearchParams(location.search);
  if (![...q.keys()].length) return;
  const f = q.get("formato");
  if (f && FORMATS[f] && totalDuration(project) === 0) { project.format = f; commit(); renderAll(); layoutPreview(); }
  const g = q.get("grabar");
  if (g) openRecorder(g === "pantalla" ? (canRecordScreen() ? "screen" : "screen") : g === "micro" ? "mic" : "cam", g === "micro" ? null : baseTrack(project));
  if (q.get("abrir") === "transcribir") {
    if (soundingClips(project).length) openTranscribe("all");
    else toast(window.yvTr ? window.yvTr("Añade un vídeo con voz y luego usa ⋯ → «Transcribir a subtítulos».") : "Añade un vídeo con voz y luego usa ⋯ → «Transcribir a subtítulos».", 6000);
  }
  history.replaceState(null, "", location.pathname + location.hash); // que no se repita al recargar
}

// Para pruebas automáticas.
window.__yv = {
  get project() { return project; }, engine, addFiles, startTour, loadExample, splitAtPlayhead, addText, addAdjust, select, commit, renderAll,
  exportProject: (q, o = {}) => exportProject({ engine, project, quality: q, ...o }),
  mixdown: () => mixdown(project, media), splitClip, captureFrame, openRecorder, openTranscribe,
};
