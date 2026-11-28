// Las grabaciones WebM del navegador no llevan la duración en la cabecera: algunos reproductores
// no saben cuánto duran y buscar dentro de ellas es lento. Aquí se añade el dato «Duration».

function readVint(b, p) {
  const first = b[p];
  if (!first) return null;
  let len = 1, mask = 0x80;
  while (len <= 8 && !(first & mask)) { len++; mask >>= 1; }
  if (len > 8) return null;
  let v = first & (mask - 1), unknown = v === mask - 1;
  for (let i = 1; i < len; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 255) unknown = false; }
  return { value: v, len, unknown };
}
function readId(b, p) {
  const first = b[p];
  let len = 1, mask = 0x80;
  while (len <= 4 && !(first & mask)) { len++; mask >>= 1; }
  if (len > 4) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + b[p + i];
  return { id, len };
}

/** Devuelve el mismo vídeo con la duración escrita (o el original si no hace falta o no se puede). */
export async function fixWebmDuration(blob, durationMs) {
  try {
    if (!/webm|matroska/i.test(blob.type) || !(durationMs > 0)) return blob;
    const head = new Uint8Array(await blob.slice(0, Math.min(blob.size, 256 * 1024)).arrayBuffer());
    let p = 0;
    // cabecera EBML
    let id = readId(head, p); if (!id || id.id !== 0x1a45dfa3) return blob;
    let sz = readVint(head, p + id.len); p += id.len + sz.len + sz.value;
    id = readId(head, p); if (!id || id.id !== 0x18538067) return blob; // Segment
    const segSize = readVint(head, p + id.len);
    const segSizePos = p + id.len;
    p += id.len + segSize.len;
    while (p < head.length - 12) {
      const cid = readId(head, p); if (!cid) return blob;
      const csz = readVint(head, p + cid.len); if (!csz) return blob;
      if (cid.id === 0x114d9b74) return blob; // SeekHead: habría que recalcular posiciones; mejor no tocar
      if (cid.id === 0x1f43b675) return blob; // Cluster antes de Info: raro
      if (cid.id === 0x1549a966) { // Info
        const start = p, dataStart = p + cid.len + csz.len, end = dataStart + csz.value;
        if (csz.unknown || end > head.length) return blob;
        let q = dataStart, scale = 1e6;
        while (q < end) {
          const e = readId(head, q), s = readVint(head, q + e.len);
          const v = q + e.len + s.len;
          if (e.id === 0x4489) { // ya hay duración
            const dv = new DataView(head.buffer, v, s.value);
            const val = s.value === 8 ? dv.getFloat64(0) : dv.getFloat32(0);
            if (val > 0) return blob;
          }
          if (e.id === 0x2ad7b1) { scale = 0; for (let i = 0; i < s.value; i++) scale = scale * 256 + head[v + i]; }
          q = v + s.value;
        }
        // nuevo Info = el anterior (sin Duration vacía) + Duration
        const kids = [];
        q = dataStart;
        while (q < end) {
          const e = readId(head, q), s = readVint(head, q + e.len);
          const next = q + e.len + s.len + s.value;
          if (e.id !== 0x4489) kids.push(head.subarray(q, next));
          q = next;
        }
        const dur = new Uint8Array(11);
        dur.set([0x44, 0x89, 0x88]);
        new DataView(dur.buffer).setFloat64(3, (durationMs * 1e6) / scale);
        const bodyLen = kids.reduce((a, k) => a + k.length, 0) + dur.length;
        const info = new Uint8Array(4 + 8 + bodyLen);
        info.set([0x15, 0x49, 0xa9, 0x66]);
        info[4] = 0x01; let n = bodyLen; for (let i = 11; i >= 5; i--) { info[i] = n & 255; n = Math.floor(n / 256); }
        let o = 12; for (const k of kids) { info.set(k, o); o += k.length; } info.set(dur, o);
        const before = head.slice(0, start);
        if (!segSize.unknown) { // tamaño del segmento conocido: se actualiza
          let v = segSize.value + info.length - (end - start);
          for (let i = segSize.len - 1; i >= 1; i--) { before[segSizePos + i] = v & 255; v = Math.floor(v / 256); }
          before[segSizePos] = (before[segSizePos] & ~((0x100 >> segSize.len) - 1)) | (v & ((0x100 >> segSize.len) - 1));
        }
        return new Blob([before, info, blob.slice(end)], { type: blob.type });
      }
      if (csz.unknown) return blob;
      p += cid.len + csz.len + csz.value;
    }
  } catch {}
  return blob;
}
