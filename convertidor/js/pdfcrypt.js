// Contraseñas de PDF (seguridad estándar de PDF), todo en el dispositivo.
// Abre: RC4 40/128 bits, AES-128 y AES-256 (revisiones 2 a 6). Protege: AES-256 (revisión 6).
const subtle = crypto.subtle;
const te = new TextEncoder();
const concat = (...arrs) => { const n = arrs.reduce((s, a) => s + a.length, 0); const o = new Uint8Array(n); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o; };
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ---------------------------------------------------------------- MD5 y RC4
const K = new Uint32Array(64).map((_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
export function md5(data) {
  const len = data.length, nblk = ((len + 8) >> 6) + 1;
  const buf = new Uint8Array(nblk * 64); buf.set(data); buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(buf.length - 8, (len * 8) >>> 0, true); dv.setUint32(buf.length - 4, Math.floor(len / 0x20000000), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);
  for (let off = 0; off < buf.length; off += 64) {
    for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const tmp = d; d = c; c = b;
      const x = (a + f + K[i] + M[g]) >>> 0, s = S[(i >> 4) * 4 + (i % 4)];
      b = (b + ((x << s) | (x >>> (32 - s)))) >>> 0; a = tmp;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((v, i) => out.setUint32(i * 4, v, true));
  return new Uint8Array(out.buffer);
}
function rc4(key, data) {
  const s = new Uint8Array(256).map((_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

// ---------------------------------------------------------------- AES (WebCrypto)
const aesKey = (raw, use) => subtle.importKey("raw", raw, "AES-CBC", false, [use]);
async function cbcEncrypt(key, iv, data) { return new Uint8Array(await subtle.encrypt({ name: "AES-CBC", iv }, await aesKey(key, "encrypt"), data)); }
async function cbcEncryptNoPad(key, iv, data) { return (await cbcEncrypt(key, iv, data)).subarray(0, data.length); }
async function cbcDecrypt(key, iv, data) {
  try { return new Uint8Array(await subtle.decrypt({ name: "AES-CBC", iv }, await aesKey(key, "decrypt"), data)); }
  catch { // relleno no válido: se descifra sin quitar el relleno
    const plain = await cbcDecryptNoPad(key, iv, data);
    return plain;
  }
}
async function cbcDecryptNoPad(key, iv, data) {
  if (!data.length || data.length % 16) return new Uint8Array(0);
  // WebCrypto exige relleno PKCS#7: se añade un bloque que, al descifrarse, es un relleno válido.
  const last = data.subarray(data.length - 16);
  const extra = (await cbcEncrypt(key, last, new Uint8Array(16).fill(16))).subarray(0, 16);
  return new Uint8Array(await subtle.decrypt({ name: "AES-CBC", iv }, await aesKey(key, "decrypt"), concat(data, extra)));
}

// ---------------------------------------------------------------- claves
const PAD = new Uint8Array([0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a]);
function padPw(pw) {
  // Contraseñas antiguas: Latin-1 (PDFDocEncoding aproximado), 32 bytes.
  const b = new Uint8Array([...pw].map((c) => { const k = c.charCodeAt(0); return k < 256 ? k : 63; })).subarray(0, 32);
  return concat(b, PAD.subarray(0, 32 - b.length));
}
const utf8pw = (pw) => te.encode(pw.normalize("NFKC")).subarray(0, 127);

async function hashR6(pw, salt, udata, rev) {
  let k = new Uint8Array(await subtle.digest("SHA-256", concat(pw, salt, udata)));
  if (rev === 5) return k;
  for (let round = 0; ; round++) {
    const k1 = concat(pw, k, udata);
    const rep = new Uint8Array(k1.length * 64);
    for (let i = 0; i < 64; i++) rep.set(k1, i * k1.length);
    const e = await cbcEncryptNoPad(k.subarray(0, 16), k.subarray(16, 32), rep);
    let sum = 0; for (let i = 0; i < 16; i++) sum += e[i];
    const alg = ["SHA-256", "SHA-384", "SHA-512"][sum % 3];
    k = new Uint8Array(await subtle.digest(alg, e));
    if (round >= 63 && e[e.length - 1] <= round - 31) break;
  }
  return k.subarray(0, 32);
}

const bytesOf = (o) => (o ? o.asBytes() : new Uint8Array(0));

/**
 * Prepara el descifrado a partir del diccionario /Encrypt (de pdf-lib) y del primer /ID.
 * Devuelve null si la contraseña no es correcta.
 */
export async function openSecurity(encDict, id0, password, L) {
  const { PDFName, PDFNumber, PDFBool, PDFDict } = L;
  const get = (k) => encDict.lookup(PDFName.of(k));
  const num = (k, d) => { const v = get(k); return v instanceof PDFNumber ? v.asNumber() : d; };
  const filter = get("Filter");
  if (!filter || filter.asString() !== "/Standard") throw new Error("Este PDF usa un tipo de protección que no es compatible (certificado o DRM).");
  const V = num("V", 0), R = num("R", 2);
  const O = bytesOf(get("O")), U = bytesOf(get("U")), P = num("P", -4);
  const em = get("EncryptMetadata"); const encryptMetadata = !(em instanceof PDFBool) || em.asBoolean();
  // filtros de cifrado
  let stm = "V2", str = "V2";
  if (V >= 4) {
    const cf = get("CF");
    const method = (name) => {
      if (!name || name.asString() === "/Identity") return "Identity";
      const f = cf instanceof PDFDict ? cf.lookup(name) : null;
      const m = f instanceof PDFDict ? f.lookup(PDFName.of("CFM")) : null;
      return m ? m.asString().slice(1) : "None";
    };
    stm = method(get("StmF")); str = method(get("StrF"));
  }
  let key;
  if (R >= 5) {
    const pw = utf8pw(password);
    const U48 = U.subarray(0, 48);
    if (eq(await hashR6(pw, O.subarray(32, 40), U48, R), O.subarray(0, 32))) key = await cbcDecryptNoPad(await hashR6(pw, O.subarray(40, 48), U48, R), new Uint8Array(16), bytesOf(get("OE")));
    else if (eq(await hashR6(pw, U.subarray(32, 40), new Uint8Array(0), R), U.subarray(0, 32))) key = await cbcDecryptNoPad(await hashR6(pw, U.subarray(40, 48), new Uint8Array(0), R), new Uint8Array(16), bytesOf(get("UE")));
    else return null;
  } else {
    const n = R === 2 ? 5 : Math.max(5, Math.min(16, num("Length", 40) / 8));
    const userKey = (pwPadded) => {
      const p = new Uint8Array(4); new DataView(p.buffer).setInt32(0, P, true);
      let k = md5(concat(pwPadded, O, p, id0, R >= 4 && !encryptMetadata ? new Uint8Array([255, 255, 255, 255]) : new Uint8Array(0)));
      if (R >= 3) for (let i = 0; i < 50; i++) k = md5(k.subarray(0, n));
      return k.subarray(0, n);
    };
    const checkUser = (k) => {
      if (R === 2) return eq(rc4(k, PAD), U.subarray(0, 32));
      let x = rc4(k, md5(concat(PAD, id0)));
      for (let i = 1; i <= 19; i++) x = rc4(k.map((b) => b ^ i), x);
      return eq(x, U.subarray(0, 16));
    };
    // 1) como contraseña de usuario
    let k = userKey(padPw(password));
    if (!checkUser(k)) {
      // 2) como contraseña de propietario: recupera la de usuario a partir de /O
      let ok = md5(padPw(password));
      if (R >= 3) for (let i = 0; i < 50; i++) ok = md5(ok);
      ok = ok.subarray(0, n);
      let up = O.subarray(0, 32);
      if (R === 2) up = rc4(ok, up);
      else for (let i = 19; i >= 0; i--) up = rc4(ok.map((b) => b ^ i), up);
      k = userKey(up);
      if (!checkUser(k)) return null;
    }
    key = k;
  }
  const objKey = (ref, aes) => {
    const k = concat(key, new Uint8Array([ref.objectNumber & 255, (ref.objectNumber >> 8) & 255, (ref.objectNumber >> 16) & 255, ref.generationNumber & 255, (ref.generationNumber >> 8) & 255]), aes ? te.encode("sAlT") : new Uint8Array(0));
    return md5(k).subarray(0, Math.min(key.length + 5, 16));
  };
  async function dec(method, ref, data) {
    if (method === "Identity" || method === "None") return data;
    if (method === "AESV3") return data.length < 16 ? new Uint8Array(0) : cbcDecrypt(key, data.subarray(0, 16), data.subarray(16));
    if (method === "AESV2") return data.length < 16 ? new Uint8Array(0) : cbcDecrypt(objKey(ref, true), data.subarray(0, 16), data.subarray(16));
    return rc4(objKey(ref, false), data);
  }
  return {
    encryptMetadata,
    decryptString: (ref, data) => dec(str, ref, data),
    decryptStream: (ref, data) => dec(stm, ref, data),
  };
}

/** Crea /Encrypt (AES-256, revisión 6) para una contraseña. Devuelve el diccionario y la función de cifrado. */
export async function makeSecurity(password, ownerPassword, L, context) {
  const { PDFName, PDFNumber, PDFHexString, PDFBool } = L;
  const hex = (b) => PDFHexString.of([...b].map((x) => x.toString(16).padStart(2, "0")).join(""));
  const fileKey = rand(32);
  const upw = utf8pw(password), opw = utf8pw(ownerPassword || password);
  const uvs = rand(8), uks = rand(8);
  const U = concat(await hashR6(upw, uvs, new Uint8Array(0), 6), uvs, uks);
  const UE = await cbcEncryptNoPad(await hashR6(upw, uks, new Uint8Array(0), 6), new Uint8Array(16), fileKey);
  const ovs = rand(8), oks = rand(8);
  const O = concat(await hashR6(opw, ovs, U, 6), ovs, oks);
  const OE = await cbcEncryptNoPad(await hashR6(opw, oks, U, 6), new Uint8Array(16), fileKey);
  const P = -4; // todos los permisos (imprimir, copiar, editar…)
  const perms = new Uint8Array(16); new DataView(perms.buffer).setInt32(0, P, true);
  perms.set([255, 255, 255, 255, 84, 97, 100, 98], 4); perms.set(rand(4), 12);
  const Perms = await cbcEncryptNoPad(fileKey, new Uint8Array(16), perms);
  const dict = context.obj({
    Filter: "Standard", V: 5, R: 6, Length: 256,
    CF: { StdCF: { AuthEvent: "DocOpen", CFM: "AESV3", Length: 32 } }, StmF: "StdCF", StrF: "StdCF",
    O: hex(O), U: hex(U), OE: hex(OE), UE: hex(UE), P: PDFNumber.of(P), Perms: hex(Perms), EncryptMetadata: PDFBool.True,
  });
  const enc = async (data) => { const iv = rand(16); return concat(iv, await cbcEncrypt(fileKey, iv, data)); };
  return { dict, encrypt: enc };
}

// ---------------------------------------------------------------- recorrer objetos de pdf-lib
/** Aplica fn a todas las cadenas de un objeto (en su sitio) y devuelve el objeto, quizá sustituido. */
export async function mapStrings(obj, fn, L) {
  const { PDFString, PDFHexString, PDFDict, PDFArray } = L;
  if (obj instanceof PDFString || obj instanceof PDFHexString) return PDFHexString.of(hexOf(await fn(obj.asBytes())));
  if (obj instanceof PDFDict) { for (const [k, v] of obj.entries()) { const n = await mapStrings(v, fn, L); if (n !== v) obj.set(k, n); } return obj; }
  if (obj instanceof PDFArray) { for (let i = 0; i < obj.size(); i++) { const v = obj.get(i); const n = await mapStrings(v, fn, L); if (n !== v) obj.set(i, n); } return obj; }
  return obj;
}
export const hexOf = (b) => { let s = ""; for (let i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16); return s; };
