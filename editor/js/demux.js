// Lectura de los fotogramas comprimidos de un vídeo (MP4/MOV, también fragmentado, y WebM/MKV)
// para decodificarlos en orden con WebCodecs. Devuelve la configuración del decodificador y la lista de muestras.

class Reader {
  constructor(blob, win = 4 << 20) { this.blob = blob; this.win = win; this.start = 0; this.buf = new Uint8Array(0); }
  get size() { return this.blob.size; }
  async load(pos, n) {
    if (pos >= this.start && pos + n <= this.start + this.buf.length) return;
    const len = Math.min(this.size - pos, Math.max(n, this.win));
    this.buf = new Uint8Array(await this.blob.slice(pos, pos + len).arrayBuffer());
    this.start = pos;
  }
  async bytes(pos, n) { await this.load(pos, n); const o = pos - this.start; return this.buf.subarray(o, o + n); }
}
const be = (b, o, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[o + i]; return v; };
const s32 = (b, o) => { const v = be(b, o, 4); return v > 0x7fffffff ? v - 0x100000000 : v; };
const typeAt = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const hex2 = (n) => n.toString(16).padStart(2, "0");

// ---------------------------------------------------------------- MP4 / MOV
function* boxes(b, start, end) {
  let p = start;
  while (p + 8 <= end) {
    let size = be(b, p, 4), hdr = 8;
    const type = typeAt(b, p + 4);
    if (size === 1) { size = be(b, p + 8, 8); hdr = 16; } else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) return;
    yield { type, start: p, data: p + hdr, end: p + size };
    p += size;
  }
}
const child = (b, box, type) => { for (const c of boxes(b, box.data, box.end)) if (c.type === type) return c; return null; };
const path = (b, box, ...types) => { let x = box; for (const t of types) { x = x && child(b, x, t); } return x; };

function codecFromEntry(b, entry) {
  const type = entry.type;
  // las entradas visuales tienen 78 bytes de cabecera antes de sus cajas hijas
  const kids = { data: entry.data + 78, end: entry.end };
  const find = (t) => { for (const c of boxes(b, kids.data, kids.end)) if (c.type === t) return c; return null; };
  if (type === "avc1" || type === "avc3") {
    const c = find("avcC"); if (!c) return null;
    const d = b.slice(c.data, c.end);
    return { codec: `avc1.${hex2(d[1])}${hex2(d[2])}${hex2(d[3])}`, description: d };
  }
  if (type === "hvc1" || type === "hev1") {
    const c = find("hvcC"); if (!c) return null;
    const d = b.slice(c.data, c.end);
    const space = d[1] >> 6, tier = (d[1] >> 5) & 1, prof = d[1] & 31;
    let compat = be(d, 2, 4), rev = 0; for (let i = 0; i < 32; i++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
    const cons = Array.from(d.subarray(6, 12)); while (cons.length && cons[cons.length - 1] === 0) cons.pop();
    const codec = `${type}.${["", "A", "B", "C"][space]}${prof}.${(rev >>> 0).toString(16)}.${tier ? "H" : "L"}${d[12]}${cons.length ? "." + cons.map((x) => x.toString(16)).join(".") : ""}`;
    return { codec, description: d };
  }
  if (type === "vp09") {
    const c = find("vpcC"); if (!c) return { codec: "vp09.00.10.08" };
    const d = b.subarray(c.data + 4, c.end); // caja «full»
    return { codec: `vp09.${String(d[0]).padStart(2, "0")}.${String(d[1]).padStart(2, "0")}.${String(d[2] >> 4).padStart(2, "0")}` };
  }
  if (type === "av01") {
    const c = find("av1C"); if (!c) return { codec: "av01.0.08M.08" };
    const d = b.slice(c.data, c.end);
    const prof = d[1] >> 5, lvl = d[1] & 31, tierB = d[2] >> 7, hb = (d[2] >> 6) & 1, tb = (d[2] >> 5) & 1;
    return { codec: `av01.${prof}.${String(lvl).padStart(2, "0")}${tierB ? "H" : "M"}.${hb ? (tb ? "12" : "10") : "08"}`, description: d };
  }
  return null;
}

async function demuxMP4(blob) {
  const r = new Reader(blob);
  // busca «moov» (puede estar al final) y las cajas «moof» si es fragmentado
  let p = 0, moov = null; const moofs = [];
  while (p + 8 <= r.size) {
    const h = await r.bytes(p, 16);
    let size = be(h, 0, 4); const type = typeAt(h, 4);
    if (size === 1) size = be(h, 8, 8); else if (size === 0) size = r.size - p;
    if (size < 8) break;
    if (type === "moov") moov = { pos: p, size };
    else if (type === "moof") moofs.push({ pos: p, size });
    p += size;
  }
  if (!moov) return null;
  const mb = (await r.bytes(moov.pos, moov.size)).slice();
  const root = { data: 8, end: mb.length };
  const mvhd = child(mb, root, "mvhd");
  const movieTs = mvhd ? (mb[mvhd.data] === 1 ? be(mb, mvhd.data + 20, 4) : be(mb, mvhd.data + 12, 4)) : 1000;
  for (const trak of boxes(mb, root.data, root.end)) {
    if (trak.type !== "trak") continue;
    const hdlr = path(mb, trak, "mdia", "hdlr");
    if (!hdlr || typeAt(mb, hdlr.data + 8) !== "vide") continue;
    const tkhd = child(mb, trak, "tkhd");
    const tv = mb[tkhd.data];
    const trackId = be(mb, tkhd.data + (tv === 1 ? 20 : 12), 4);
    const mOff = tkhd.data + (tv === 1 ? 48 : 40);
    const a = s32(mb, mOff), bb = s32(mb, mOff + 4);
    const rotation = ((Math.round(Math.atan2(bb, a) * 180 / Math.PI) % 360) + 360) % 360;
    const mdhd = path(mb, trak, "mdia", "mdhd");
    const ts = mb[mdhd.data] === 1 ? be(mb, mdhd.data + 20, 4) : be(mb, mdhd.data + 12, 4);
    const stbl = path(mb, trak, "mdia", "minf", "stbl");
    const stsd = child(mb, stbl, "stsd");
    const entry = boxes(mb, stsd.data + 8, stsd.end).next().value;
    const conf = codecFromEntry(mb, entry);
    if (!conf) return { unsupported: entry && entry.type };
    const width = be(mb, entry.data + 24, 2), height = be(mb, entry.data + 26, 2);
    // desplazamiento de la lista de edición: alinea el tiempo con el de <video>
    let shift = 0;
    const elst = path(mb, trak, "edts", "elst");
    if (elst) {
      const v = mb[elst.data], n = be(mb, elst.data + 4, 4); let q = elst.data + 8, empty = 0;
      for (let i = 0; i < n; i++) {
        const segDur = v === 1 ? be(mb, q, 8) : be(mb, q, 4), mediaTime = v === 1 ? be(mb, q + 8, 8) : s32(mb, q + 4);
        q += v === 1 ? 20 : 12;
        if (mediaTime === -1 || mediaTime === 0xffffffff) { empty += segDur / movieTs; continue; }
        shift = mediaTime / ts - empty; break;
      }
    }
    let samples = [];
    const stsz = child(mb, stbl, "stsz");
    const count = stsz ? be(mb, stsz.data + 8, 4) : 0;
    if (count) {
      const fixed = be(mb, stsz.data + 4, 4);
      const sizes = []; for (let i = 0; i < count; i++) sizes.push(fixed || be(mb, stsz.data + 12 + i * 4, 4));
      const stco = child(mb, stbl, "stco"), co64 = child(mb, stbl, "co64");
      const offs = []; if (stco) { const n = be(mb, stco.data + 4, 4); for (let i = 0; i < n; i++) offs.push(be(mb, stco.data + 8 + i * 4, 4)); }
      else if (co64) { const n = be(mb, co64.data + 4, 4); for (let i = 0; i < n; i++) offs.push(be(mb, co64.data + 8 + i * 8, 8)); }
      const stsc = child(mb, stbl, "stsc"); const sc = [];
      { const n = be(mb, stsc.data + 4, 4); for (let i = 0; i < n; i++) sc.push([be(mb, stsc.data + 8 + i * 12, 4), be(mb, stsc.data + 12 + i * 12, 4)]); }
      const stts = child(mb, stbl, "stts"); const dts = [];
      { const n = be(mb, stts.data + 4, 4); let t = 0; for (let i = 0; i < n; i++) { const c = be(mb, stts.data + 8 + i * 8, 4), d = be(mb, stts.data + 12 + i * 8, 4); for (let k = 0; k < c; k++) { dts.push(t); t += d; } } }
      const ctts = child(mb, stbl, "ctts"); const co = new Array(count).fill(0);
      if (ctts) { const v = mb[ctts.data], n = be(mb, ctts.data + 4, 4); let k = 0; for (let i = 0; i < n; i++) { const c = be(mb, ctts.data + 8 + i * 8, 4), o = v === 1 ? s32(mb, ctts.data + 12 + i * 8) : be(mb, ctts.data + 12 + i * 8, 4); for (let j = 0; j < c && k < count; j++) co[k++] = o; } }
      const stss = child(mb, stbl, "stss"); let keys = null;
      if (stss) { keys = new Set(); const n = be(mb, stss.data + 4, 4); for (let i = 0; i < n; i++) keys.add(be(mb, stss.data + 8 + i * 4, 4) - 1); }
      let si = 0;
      for (let ci = 0; ci < offs.length && si < count; ci++) {
        let run = sc[0][1]; for (const [first, per] of sc) if (ci + 1 >= first) run = per;
        let off = offs[ci];
        for (let k = 0; k < run && si < count; k++, si++) {
          samples.push({ offset: off, size: sizes[si], ts: Math.round(((dts[si] + co[si]) / ts - shift) * 1e6), dur: Math.round(((dts[si + 1] ?? dts[si] + (dts[1] || 1)) - dts[si]) / ts * 1e6), key: keys ? keys.has(si) : true });
          off += sizes[si];
        }
      }
    } else if (moofs.length) {
      // MP4 fragmentado (por ejemplo, grabaciones del navegador)
      let defDur = 0, defSize = 0, defFlags = 0;
      const trex = path(mb, root, "mvex"); if (trex) for (const t of boxes(mb, trex.data, trex.end)) if (t.type === "trex" && be(mb, t.data + 4, 4) === trackId) { defDur = be(mb, t.data + 12, 4); defSize = be(mb, t.data + 16, 4); defFlags = be(mb, t.data + 20, 4); }
      for (const mf of moofs) {
        const fb = (await r.bytes(mf.pos, mf.size)).slice();
        for (const traf of boxes(fb, 8, fb.length)) {
          if (traf.type !== "traf") continue;
          const tfhd = child(fb, traf, "tfhd"); const fl = be(fb, tfhd.data, 4) & 0xffffff;
          if (be(fb, tfhd.data + 4, 4) !== trackId) continue;
          let q = tfhd.data + 8, base = mf.pos, dDur = defDur, dSize = defSize, dFlags = defFlags;
          if (fl & 1) { base = be(fb, q, 8); q += 8; } if (fl & 2) q += 4; if (fl & 8) { dDur = be(fb, q, 4); q += 4; } if (fl & 0x10) { dSize = be(fb, q, 4); q += 4; } if (fl & 0x20) { dFlags = be(fb, q, 4); q += 4; }
          const tfdt = child(fb, traf, "tfdt"); let t = tfdt ? (fb[tfdt.data] === 1 ? be(fb, tfdt.data + 4, 8) : be(fb, tfdt.data + 4, 4)) : 0;
          for (const trun of boxes(fb, traf.data, traf.end)) {
            if (trun.type !== "trun") continue;
            const v = fb[trun.data], f = be(fb, trun.data, 4) & 0xffffff, n = be(fb, trun.data + 4, 4);
            let x = trun.data + 8, dataOff = base;
            if (f & 1) { dataOff = base + s32(fb, x); x += 4; }
            let firstFlags = null; if (f & 4) { firstFlags = be(fb, x, 4); x += 4; }
            for (let i = 0; i < n; i++) {
              const d = f & 0x100 ? be(fb, (x += 4) - 4, 4) : dDur;
              const sz = f & 0x200 ? be(fb, (x += 4) - 4, 4) : dSize;
              const sf = f & 0x400 ? be(fb, (x += 4) - 4, 4) : i === 0 && firstFlags != null ? firstFlags : dFlags;
              const c = f & 0x800 ? (v === 1 ? s32(fb, (x += 4) - 4) : be(fb, (x += 4) - 4, 4)) : 0;
              samples.push({ offset: dataOff, size: sz, ts: Math.round(((t + c) / ts - shift) * 1e6), dur: Math.round(d / ts * 1e6), key: !(sf & 0x10000) });
              dataOff += sz; t += d;
            }
          }
        }
      }
    }
    if (!samples.length) return null;
    return { ...conf, width, height, rotation, samples, reader: r };
  }
  return null;
}

// ---------------------------------------------------------------- WebM / MKV
function vint(b, o) {
  const f = b[o]; let len = 1, m = 0x80;
  while (len <= 8 && !(f & m)) { len++; m >>= 1; }
  let v = f & (m - 1), unknown = v === m - 1;
  for (let i = 1; i < len; i++) { v = v * 256 + b[o + i]; if (b[o + i] !== 255) unknown = false; }
  return { v, len, unknown };
}
function eid(b, o) { const f = b[o]; let len = 1, m = 0x80; while (len <= 4 && !(f & m)) { len++; m >>= 1; } return { id: be(b, o, len), len }; }

async function demuxWebM(blob) {
  const r = new Reader(blob, 8 << 20);
  const head = async (pos) => { const h = await r.bytes(pos, 12); const i = eid(h, 0), s = vint(h, i.len); return { id: i.id, size: s.unknown ? -1 : s.v, hdr: i.len + s.len }; };
  let p = 0;
  const e0 = await head(0); if (e0.id !== 0x1a45dfa3) return null;
  p = e0.hdr + e0.size;
  const seg = await head(p); if (seg.id !== 0x18538067) return null;
  const segEnd = seg.size < 0 ? r.size : p + seg.hdr + seg.size;
  p += seg.hdr;
  let scale = 1e6, track = null; const samples = [];
  const CLUSTER = 0x1f43b675, TOP = new Set([0x1f43b675, 0x1c53bb6b, 0x1254c367, 0x1549a966, 0x1654ae6b, 0x114d9b74, 0x1043a770, 0x1941a469]);
  while (p < segEnd - 4) {
    const e = await head(p);
    const dataStart = p + e.hdr;
    if (e.id === 0x1549a966) { // Info
      const b = await r.bytes(dataStart, e.size); let q = 0;
      while (q < e.size) { const i = eid(b, q), s = vint(b, q + i.len); if (i.id === 0x2ad7b1) scale = be(b, q + i.len + s.len, s.v); q += i.len + s.len + s.v; }
    } else if (e.id === 0x1654ae6b) { // Tracks
      const b = await r.bytes(dataStart, e.size); let q = 0;
      while (q < e.size) {
        const i = eid(b, q), s = vint(b, q + i.len), d = q + i.len + s.len;
        if (i.id === 0xae) { // TrackEntry
          const t = {}; let k = d;
          while (k < d + s.v) {
            const ii = eid(b, k), ss = vint(b, k + ii.len), dd = k + ii.len + ss.len;
            if (ii.id === 0xd7) t.num = be(b, dd, ss.v);
            else if (ii.id === 0x83) t.type = be(b, dd, ss.v);
            else if (ii.id === 0x86) t.codec = new TextDecoder().decode(b.subarray(dd, dd + ss.v)).replace(/\0+$/, "");
            else if (ii.id === 0x63a2) t.priv = b.slice(dd, dd + ss.v);
            else if (ii.id === 0xe0) { let z = dd; while (z < dd + ss.v) { const a = eid(b, z), c = vint(b, z + a.len); if (a.id === 0xb0) t.w = be(b, z + a.len + c.len, c.v); if (a.id === 0xba) t.h = be(b, z + a.len + c.len, c.v); z += a.len + c.len + c.v; } }
            k = dd + ss.v;
          }
          if (t.type === 1 && !track) track = t;
        }
        q = d + s.v;
      }
    } else if (e.id === CLUSTER) {
      if (!track) return null;
      let q = dataStart, ctc = 0;
      const end = e.size < 0 ? segEnd : dataStart + e.size;
      while (q < end - 2) {
        const c = await head(q);
        if (e.size < 0 && TOP.has(c.id)) break; // grupo de tamaño desconocido: termina en el siguiente elemento principal
        const cd = q + c.hdr;
        if (c.id === 0xe7) { const b = await r.bytes(cd, c.size); ctc = be(b, 0, c.size); }
        else if (c.id === 0xa3 || c.id === 0xa0) {
          let bp = cd, bsz = c.size, key = null;
          if (c.id === 0xa0) { // BlockGroup
            const gb = await r.bytes(cd, c.size); let z = 0; key = true;
            while (z < c.size) { const a = eid(gb, z), s = vint(gb, z + a.len); if (a.id === 0xa1) { bp = cd + z + a.len + s.len; bsz = s.v; } if (a.id === 0xfb) key = false; z += a.len + s.len + s.v; }
          }
          const bh = await r.bytes(bp, 4 + 8);
          const tn = vint(bh, 0);
          if (tn.v === track.num) {
            const rel = (bh[tn.len] << 8 | bh[tn.len + 1]) << 16 >> 16, flags = bh[tn.len + 2];
            if (!(flags & 0x06)) { // sin «lacing»
              const hl = tn.len + 3;
              samples.push({ offset: bp + hl, size: bsz - hl, ts: Math.round(((ctc + rel) * scale) / 1e3), key: key ?? !!(flags & 0x80) });
            }
          }
        }
        if (c.size < 0) break;
        q = cd + c.size;
      }
      p = q; continue;
    }
    if (e.size < 0) break;
    p = dataStart + e.size;
  }
  if (!track || !samples.length) return null;
  let conf;
  if (track.codec === "V_VP8") conf = { codec: "vp8" };
  else if (track.codec === "V_VP9") conf = { codec: "vp09.00.10.08" };
  else if (track.codec === "V_AV1") conf = { codec: "av01.0.08M.08", description: track.priv };
  else if (track.codec === "V_MPEG4/ISO/AVC" && track.priv) conf = { codec: `avc1.${hex2(track.priv[1])}${hex2(track.priv[2])}${hex2(track.priv[3])}`, description: track.priv };
  else return { unsupported: track.codec };
  samples.forEach((s, i) => { const n = samples[i + 1]; s.dur = n && n.ts > s.ts ? n.ts - s.ts : 33333; });
  return { ...conf, width: track.w, height: track.h, rotation: 0, samples, reader: r };
}

/** Abre un vídeo para decodificarlo con WebCodecs, o devuelve null si no se puede. */
export async function demuxVideo(blob) {
  const h = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  try {
    if (be(h, 0, 4) === 0x1a45dfa3) return await demuxWebM(blob);
    if (typeAt(h, 4) === "ftyp" || ["moov", "mdat", "free", "wide", "skip"].includes(typeAt(h, 4))) return await demuxMP4(blob);
  } catch (e) { console.warn("demux", e); }
  return null;
}
