// Común a todas las páginas: idioma, instalar como app, modo sin conexión y hueco para el aviso de Netlify.
(() => {
  const d = document.documentElement;

  // ---------- idioma ----------
  const setLang = (l, save) => {
    d.setAttribute("data-lang", l); d.lang = l;
    if (save) try { localStorage.setItem("yv-lang", l); } catch {}
    const t = d.getAttribute("data-title-" + l); if (t) document.title = t;
  };
  let stored = null; try { stored = localStorage.getItem("yv-lang"); } catch {}
  setLang(d.getAttribute("data-lang") || stored || "es", d.hasAttribute("data-fixed-lang"));
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-set-lang]"); if (b) setLang(b.dataset.setLang, true); });
  const tr = (es, en) => (d.getAttribute("data-lang") === "en" ? en : es);

  // ---------- instalar como app ----------
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let deferred = null;
  const buttons = () => document.querySelectorAll(".install, [data-install]");
  const show = (on) => buttons().forEach((b) => (b.hidden = !on));
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e; show(true); });
  window.addEventListener("appinstalled", () => { deferred = null; show(false); });
  // El botón se ve siempre (salvo dentro de la app instalada): si el navegador no ofrece instalar directamente, explica cómo hacerlo.
  if (!standalone) show(true);

  function dialog(html) {
    const wrap = document.createElement("div");
    wrap.className = "yv-dialog";
    wrap.innerHTML = `<div role="dialog" aria-modal="true">${html}<button type="button" class="button">${tr("Entendido", "Got it")}</button></div>`;
    wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("button")) wrap.remove(); });
    document.body.append(wrap);
  }
  window.yvInstall = async () => {
    if (deferred) { deferred.prompt(); try { await deferred.userChoice; } catch {} deferred = null; show(false); return; }
    if (standalone) return dialog(`<h3>${tr("Ya la tienes instalada", "It's already installed")}</h3><p>${tr("Estás usando YOUNIVERSES como aplicación.", "You're using YOUNIVERSES as an app.")}</p>`);
    if (ios) return dialog(`<h3>${tr("Instalar en iPhone o iPad", "Install on iPhone or iPad")}</h3><ol>
      <li>${tr("Abre esta página en <b>Safari</b>.", "Open this page in <b>Safari</b>.")}</li>
      <li>${tr("Pulsa el botón <b>Compartir</b> (el cuadrado con la flecha hacia arriba).", "Tap the <b>Share</b> button (the square with an arrow).")}</li>
      <li>${tr("Elige <b>«Añadir a pantalla de inicio»</b>.", "Choose <b>\"Add to Home Screen\"</b>.")}</li></ol>`);
    dialog(`<h3>${tr("Instalar la app", "Install the app")}</h3><p>${tr("En Chrome, Edge o Brave: abre el menú del navegador (⋮) y elige <b>«Instalar YOUNIVERSES»</b> o <b>«Añadir a pantalla de inicio»</b>.", "In Chrome, Edge or Brave: open the browser menu (⋮) and choose <b>\"Install YOUNIVERSES\"</b> or <b>\"Add to Home screen\"</b>.")}</p>`);
  };
  document.addEventListener("click", (e) => { if (e.target.closest(".install, [data-install]")) window.yvInstall(); });

  // ---------- funcionar sin conexión ----------
  if ("serviceWorker" in navigator && location.protocol === "https:" && window.self === window.top) {
    addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  }

  // ---------- aviso «Powered by Netlify» (esquina inferior derecha) ----------
  // Si aparece, se reserva su altura abajo para que no tape nada; si el visitante lo oculta, se quita el hueco.
  let last = -1;
  const check = () => {
    let h = 0;
    for (const el of document.querySelectorAll("body > iframe, body > div, body > *")) {
      if (el.closest("header, main, footer, #app, .yv-dialog") || el.matches("script, style, link")) continue;
      const cs = getComputedStyle(el);
      if (cs.position !== "fixed" || cs.display === "none" || cs.visibility === "hidden") continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.height < 160 && r.right > innerWidth - 40 && r.bottom > innerHeight - 40 && !el.classList.contains("conv-toast") && !/toast|dialog|menu/i.test(el.id + " " + el.className)) h = Math.max(h, innerHeight - r.top);
    }
    h = h ? Math.round(h + 8) : 0;
    if (h !== last) { last = h; d.style.setProperty("--nf-badge", h + "px"); d.classList.toggle("has-nf-badge", !!h); }
  };
  let n = 0;
  const tick = () => { check(); n++; setTimeout(tick, n < 20 ? 1000 : 4000); };
  addEventListener("load", tick);
  addEventListener("resize", check);
})();

// ---------- modo claro / oscuro ----------
(() => {
  const set = (t) => {
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem("yv-theme", t); } catch {}
    const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = t === "dark" ? "#0E0F18" : "#6C5CE7";
  };
  if (document.documentElement.getAttribute("data-theme") === "dark") { const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = "#0E0F18"; }
  document.addEventListener("click", (e) => {
    if (!e.target.closest("[data-theme-toggle]")) return;
    set(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark");
  });
})();
