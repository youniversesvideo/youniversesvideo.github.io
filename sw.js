// Service worker de YOUNIVERSES: permite instalar la web como app y abrirla sin conexión.
// Estrategia: siempre primero la red (así nunca se queda una versión vieja) y, si no hay conexión, la copia guardada.
const CACHE = "yv-202611241155";
const SHELL = ["/", "/estilos.css", "/site.js", "/img/logo.svg", "/img/simbolo-animado.svg", "/favicon.svg", "/editor/", "/convertidor/", "/manifest.webmanifest"];
const SKIP = /\.(mp4|webm|mov|mp3|wav|zip)$/i; // archivos grandes: no se guardan

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || SKIP.test(url.pathname) || req.headers.has("range")) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && res.type === "basic") { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}); }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: req.mode === "navigate" });
      if (hit) return hit;
      if (req.mode === "navigate") { const home = await caches.match("/"); if (home) return home; }
      throw err;
    }
  })());
});
