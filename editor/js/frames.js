// Fotogramas exactos de un vídeo para la exportación rápida: se decodifican en orden con WebCodecs
// (cada fotograma una sola vez), en vez de buscar en el <video> en cada fotograma.
import { demuxVideo } from "./demux.js";

const chan = new MessageChannel(); const waiters = [];
chan.port1.onmessage = () => { const r = waiters.shift(); r && r(); };
const tick = () => new Promise((r) => { waiters.push(r); chan.port2.postMessage(0); });

export class FrameProvider {
  static async open(blob) {
    if (typeof VideoDecoder === "undefined") return null;
    const d = await demuxVideo(blob);
    if (!d || !d.samples) return null;
    const base = { codec: d.codec, codedWidth: d.width, codedHeight: d.height, ...(d.description ? { description: d.description } : {}), optimizeForLatency: false };
    // Primero por software: los decodificadores de la tarjeta gráfica tienen pocos fotogramas libres y en algunos equipos se quedan parados.
    let config = null;
    for (const c of [{ ...base, hardwareAcceleration: "prefer-software" }, base]) {
      try { if ((await VideoDecoder.isConfigSupported(c)).supported) { config = c; break; } } catch {}
    }
    if (!config) return null;
    // orden de decodificación ya es el del archivo; índice de fotogramas clave
    const p = new FrameProvider();
    Object.assign(p, { d, config, samples: d.samples, queue: [], cur: null, next: 0, flushed: false, err: null, dec: null, outWait: null });
    p.keyIdx = []; d.samples.forEach((s, i) => s.key && p.keyIdx.push(i));
    if (!p.keyIdx.length) return null;
    if (d.rotation) { p.canvas = document.createElement("canvas"); p.cctx = p.canvas.getContext("2d"); }
    return p;
  }

  makeDecoder() {
    if (this.dec) try { this.dec.close(); } catch {}
    this.dec = new VideoDecoder({
      output: (f) => { this.queue.push(f); this.queue.sort((a, b) => a.timestamp - b.timestamp); },
      error: (e) => { this.err = e || new Error("decoder"); },
    });
    this.dec.configure(this.config);
  }

  seekTo(us) {
    // último fotograma clave cuyo instante es anterior al buscado
    let k = this.keyIdx[0];
    for (const i of this.keyIdx) { if (this.samples[i].ts <= us) k = i; else break; }
    for (const f of this.queue) f.close();
    this.queue = [];
    if (this.cur) { this.cur.close(); this.cur = null; }
    this.next = k; this.flushed = false;
    this.makeDecoder();
  }

  async feed() {
    const s = this.samples[this.next++];
    const data = await this.d.reader.bytes(s.offset, s.size);
    this.dec.decode(new EncodedVideoChunk({ type: s.key ? "key" : "delta", timestamp: s.ts, duration: s.dur, data }));
  }

  /** Fotograma que se ve en el segundo `sec` del vídeo (VideoFrame, o un canvas si el vídeo va girado). */
  async frameAt(sec) {
    const us = Math.round(sec * 1e6) + 500;
    if (!this.dec || (this.cur && us < this.cur.timestamp - 1000) || (!this.cur && this.queue.length && us < this.queue[0].timestamp - 1000)) this.seekTo(us);
    else if (this.cur && us - this.cur.timestamp > 3e6) { // salto grande hacia delante
      const k = this.keyIdx.filter((i) => this.samples[i].ts <= us).pop();
      if (k != null && k >= this.next) this.seekTo(us);
    }
    for (let guard = 0; guard < 100000; guard++) {
      if (this.err) throw this.err;
      if (this.dead) throw new Error("descartado");
      while (this.queue.length && this.queue[0].timestamp <= us) { if (this.cur) this.cur.close(); this.cur = this.queue.shift(); }
      if (this.queue.length || this.flushed) break;
      if (this.next < this.samples.length) {
        await this.feed();
        if (this.dec.decodeQueueSize > 2) await tick();
        else if (this.queue.length === 0) await tick();
      } else { await this.dec.flush(); this.flushed = true; }
    }
    const f = this.cur || this.queue[0] || null;
    if (!f || !this.canvas) return f;
    // vídeo girado (móviles): se dibuja girado en un canvas
    const r = this.d.rotation, w = f.displayWidth, h = f.displayHeight, sw = r % 180 ? h : w, sh = r % 180 ? w : h;
    if (this.canvas.width !== sw || this.canvas.height !== sh) { this.canvas.width = sw; this.canvas.height = sh; }
    const x = this.cctx; x.save(); x.translate(sw / 2, sh / 2); x.rotate((r * Math.PI) / 180); x.drawImage(f, -w / 2, -h / 2, w, h); x.restore();
    return this.canvas;
  }

  close() {
    this.dead = true;
    for (const f of this.queue) f.close();
    this.queue = []; if (this.cur) this.cur.close(); this.cur = null;
    if (this.dec) try { this.dec.close(); } catch {}
  }
}
