// Corrección de color y luz con WebGL (rápido en móvil y compatible con Safari).
const VS = `attribute vec2 p; varying vec2 uv;
void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
const FS = `precision mediump float;
varying vec2 uv; uniform sampler2D tex;
uniform float bright, contrast, sat, temp, tint, vignette; uniform vec2 aspect;
uniform float time, shift, scan, noise, jitter, flicker; uniform vec2 shake, res;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main(){
  vec2 st = uv + shake;
  if (jitter > 0.0) {
    float tick = floor(time * 15.0);
    float band = floor(st.y * 22.0 + tick * 3.0);
    float r = hash(vec2(band, tick));
    if (r > 0.72) st.x += (r - 0.86) * jitter * 9.0;
    st.x += sin(st.y * 70.0 + time * 9.0) * jitter * 0.12;
  }
  vec3 c;
  c.r = texture2D(tex, st + vec2(shift, 0.0)).r;
  c.g = texture2D(tex, st).g;
  c.b = texture2D(tex, st - vec2(shift, 0.0)).b;
  c += bright;
  c = (c - 0.5) * (1.0 + contrast) + 0.5;
  float g = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(g), c, 1.0 + sat);
  c.r += temp * 0.12; c.b -= temp * 0.12;
  c.g -= tint * 0.08; c.r += tint * 0.04; c.b += tint * 0.04;
  vec2 d = (uv - 0.5) * aspect;
  c *= 1.0 - vignette * smoothstep(0.35, 0.95, length(d) * 1.35);
  if (scan > 0.0) c *= 1.0 - scan * (0.5 + 0.5 * sin(uv.y * res.y * 1.6));
  if (noise > 0.0) c += (hash(uv * res + fract(time * 7.13) * 100.0) - 0.5) * noise;
  if (flicker > 0.0) c *= 1.0 - flicker * hash(vec2(floor(time * 24.0), 3.0));
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

export class Adjuster {
  constructor() {
    this.canvas = document.createElement("canvas");
    const gl = this.canvas.getContext("webgl", { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false })
      || this.canvas.getContext("experimental-webgl");
    this.gl = gl;
    if (!gl) return;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { this.gl = null; return; }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.u = {};
    for (const n of ["bright", "contrast", "sat", "temp", "tint", "vignette", "aspect", "time", "shift", "scan", "noise", "jitter", "flicker", "shake", "res"]) this.u[n] = gl.getUniformLocation(prog, n);
  }

  get ok() { return !!this.gl; }

  /** Aplica los ajustes a todo el contenido actual de `ctx` (in situ). */
  apply(ctx, a) {
    const gl = this.gl;
    const src = ctx.canvas, W = src.width, H = src.height;
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    gl.viewport(0, 0, W, H);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.uniform1f(this.u.bright, a.bright);
    gl.uniform1f(this.u.contrast, a.contrast);
    gl.uniform1f(this.u.sat, a.sat);
    gl.uniform1f(this.u.temp, a.temp);
    gl.uniform1f(this.u.tint, a.tint);
    gl.uniform1f(this.u.vignette, a.vignette);
    const m = Math.max(W, H);
    gl.uniform2f(this.u.aspect, W / m, H / m);
    gl.uniform1f(this.u.time, a.time || 0);
    gl.uniform1f(this.u.shift, a.shift || 0);
    gl.uniform1f(this.u.scan, a.scan || 0);
    gl.uniform1f(this.u.noise, a.noise || 0);
    gl.uniform1f(this.u.jitter, a.jitter || 0);
    gl.uniform1f(this.u.flicker, a.flicker || 0);
    gl.uniform2f(this.u.shake, a.shakeX || 0, a.shakeY || 0);
    gl.uniform2f(this.u.res, W, H);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    ctx.save();
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(this.canvas, 0, 0);
    ctx.restore();
  }
}

/** Alternativa sin WebGL: filtros de canvas cuando existen (no hay viñeta ni temperatura exactas). */
export function cssFilterFor(a) {
  return `brightness(${(1 + a.bright).toFixed(3)}) contrast(${(1 + a.contrast).toFixed(3)}) saturate(${Math.max(0, 1 + a.sat).toFixed(3)})`
    + (a.temp > 0.05 ? ` sepia(${Math.min(0.6, a.temp * 0.6).toFixed(2)})` : "");
}
