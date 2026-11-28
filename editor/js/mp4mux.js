// Escritor de MP4 mínimo: vídeo H.264 + audio AAC u Opus, con el índice («moov») al principio
// para que el archivo empiece a reproducirse enseguida. Todo en memoria, en el dispositivo.

const enc = new TextEncoder();
function u8(...a) { return new Uint8Array(a); }
function u16(v) { return u8((v >> 8) & 255, v & 255); }
function u32(v) { return u8((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); }
function i32(v) { return u32(v >>> 0); }
function str(s) { return enc.encode(s); }
function cat(parts) {
  let n = 0; for (const p of parts) n += p.length;
  const o = new Uint8Array(n); let k = 0;
  for (const p of parts) { o.set(p, k); k += p.length; }
  return o;
}
function box(type, ...parts) { const body = cat(parts.flat(Infinity)); return cat([u32(body.length + 8), str(type), body]); }
function full(type, version, flags, ...parts) { return box(type, u8(version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...parts); }
const MATRIX = [u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)];
const zeros = (n) => new Uint8Array(n);

function runs(values) {
  const out = [];
  for (const v of values) { const last = out[out.length - 1]; if (last && last[1] === v) last[0]++; else out.push([1, v]); }
  return out;
}

function stbl(entry, durs, sizes, chunkOffset, keys, ctts) {
  const st = runs(durs);
  const parts = [
    full("stsd", 0, 0, u32(1), entry),
    full("stts", 0, 0, u32(st.length), st.map(([c, d]) => [u32(c), u32(d)])),
  ];
  if (keys) parts.push(full("stss", 0, 0, u32(keys.length), keys.map((k) => u32(k))));
  if (ctts) { const r = runs(ctts); parts.push(full("ctts", 1, 0, u32(r.length), r.map(([c, o]) => [u32(c), i32(o)]))); }
  parts.push(full("stsc", 0, 0, u32(1), u32(1), u32(sizes.length), u32(1)));
  parts.push(full("stsz", 0, 0, u32(0), u32(sizes.length), sizes.map((s) => u32(s))));
  parts.push(full("stco", 0, 0, u32(1), u32(chunkOffset)));
  return box("stbl", ...parts);
}

function trak({ id, handler, mediaTimescale, mediaDuration, movieDuration, w = 0, h = 0, audio, minfHeader, stblBox }) {
  return box("trak",
    full("tkhd", 0, 3, u32(0), u32(0), u32(id), u32(0), u32(movieDuration), zeros(8), u16(0), u16(0), u16(audio ? 0x0100 : 0), u16(0), MATRIX, u32(w << 16), u32(h << 16)),
    box("mdia",
      full("mdhd", 0, 0, u32(0), u32(0), u32(mediaTimescale), u32(mediaDuration), u16(0x55c4), u16(0)),
      full("hdlr", 0, 0, u32(0), str(handler), zeros(12), str(handler === "vide" ? "VideoHandler" : "SoundHandler"), u8(0)),
      box("minf", minfHeader, box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))), stblBox)));
}

function esds(asc, bitrate) {
  const len = (n) => u8(n); // descriptores cortos (< 128 bytes)
  const dsi = cat([u8(0x05), len(asc.length), asc]);
  const dcd = cat([u8(0x04), len(13 + dsi.length), u8(0x40, 0x15, 0, 0, 0), u32(bitrate), u32(bitrate), dsi]);
  const sl = u8(0x06, 1, 0x02);
  const es = cat([u8(0x03), len(3 + dcd.length + sl.length), u16(0), u8(0), dcd, sl]);
  return full("esds", 0, 0, es);
}

/**
 * video: { width, height, description (avcC), samples: [{ data, pts (µs), key }] } — en orden de decodificación
 * audio: { codec: "aac" | "opus", sampleRate, channels, description, bitrate, samples: [{ data, duration (muestras) }] } (opcional)
 * fps: fotogramas por segundo
 */
export function muxMP4({ video, audio, fps = 30 }) {
  const vts = fps * 1000, frameDur = 1000; // escala de tiempo del vídeo
  const vs = video.samples;
  const vDurs = vs.map(() => frameDur);
  const vSizes = vs.map((s) => s.data.length);
  const keys = []; vs.forEach((s, i) => s.key && keys.push(i + 1));
  // desfase de composición si el codificador reordena fotogramas (B-frames)
  const cto = vs.map((s, i) => Math.round((s.pts / 1e6) * vts) - i * frameDur);
  const needCtts = cto.some((o) => o !== 0);
  const vMediaDur = vs.length * frameDur;
  const movieDur = Math.round((vs.length / fps) * 1000);

  const avc1 = box("avc1", zeros(6), u16(1), zeros(16), u16(video.width), u16(video.height), u32(0x00480000), u32(0x00480000), u32(0), u16(1), zeros(32), u16(0x18), u16(0xffff),
    box("avcC", video.description));

  let aBox = null, aSizes = [], aDurs = [], aMediaDur = 0;
  if (audio && audio.samples.length) {
    aSizes = audio.samples.map((s) => s.data.length);
    aDurs = audio.samples.map((s) => s.duration);
    aMediaDur = aDurs.reduce((a, b) => a + b, 0);
    const head = [zeros(6), u16(1), zeros(8), u16(audio.channels), u16(16), u16(0), u16(0), u32(audio.sampleRate << 16)];
    if (audio.codec === "aac") aBox = box("mp4a", ...head, esds(audio.description, audio.bitrate || 192000));
    else {
      // dOps (Opus en MP4): parte de la cabecera OpusHead que da el codificador
      let preSkip = 312;
      const d = audio.description;
      if (d && d.length >= 12 && String.fromCharCode(...d.subarray(0, 8)) === "OpusHead") preSkip = d[10] | (d[11] << 8);
      aBox = box("Opus", ...head, box("dOps", u8(0, audio.channels), u16(preSkip), u32(audio.sampleRate), u16(0), u8(0)));
    }
  }

  const vData = vs.map((s) => s.data), aData = audio ? audio.samples.map((s) => s.data) : [];
  const vBytes = vSizes.reduce((a, b) => a + b, 0), aBytes = aSizes.reduce((a, b) => a + b, 0);

  const ftyp = box("ftyp", str("isom"), u32(512), str("isom"), str("iso2"), str("avc1"), str("mp41"));
  const build = (vOff, aOff) => {
    const traks = [trak({ id: 1, handler: "vide", mediaTimescale: vts, mediaDuration: vMediaDur, movieDuration: movieDur, w: video.width, h: video.height,
      minfHeader: full("vmhd", 0, 1, zeros(8)), stblBox: stbl(avc1, vDurs, vSizes, vOff, keys, needCtts ? cto : null) })];
    if (aBox) traks.push(trak({ id: 2, handler: "soun", mediaTimescale: audio.sampleRate, mediaDuration: aMediaDur, movieDuration: Math.round((aMediaDur / audio.sampleRate) * 1000), audio: true,
      minfHeader: full("smhd", 0, 0, u32(0)), stblBox: stbl(aBox, aDurs, aSizes, aOff, null, null) }));
    return box("moov", full("mvhd", 0, 0, u32(0), u32(0), u32(1000), u32(movieDur), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(aBox ? 3 : 2)), ...traks);
  };
  const total = vBytes + aBytes;
  if (total + 1e6 > 0xffffffff) throw new Error("El vídeo es demasiado grande (más de 4 GB). Exporta en 720p o divídelo en partes.");
  const moovSize = build(0, 0).length;
  const mdatHeader = cat([u32(total + 8), str("mdat")]);
  const vOff = ftyp.length + moovSize + mdatHeader.length;
  const moov = build(vOff, vOff + vBytes);
  return new Blob([ftyp, moov, mdatHeader, ...vData, ...aData], { type: "video/mp4" });
}
