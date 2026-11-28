// Recorrido «Primera vez»: resalta cada parte del editor y la explica en una frase o dos.
const isTouch = () => matchMedia("(pointer: coarse)").matches;

export function tourSteps({ desktop }) {
  const tap = isTouch() ? "Toca" : "Haz clic en";
  return [
    { title: "Bienvenido a YOUNIVERSES", text: "Te enseño lo básico en un minuto. Todo se hace en tu dispositivo: tus vídeos no se suben a ningún sitio." },
    { sel: "#formats", title: "1 · Elige el formato", text: "9:16 para Shorts, Reels y TikTok; 16:9 para YouTube; 1:1 cuadrado. Puedes cambiarlo cuando quieras." },
    { sel: '[data-act="add"]', title: "2 · Añade vídeos y fotos", text: "Van a la pista principal ★, uno detrás de otro, y entran encajados en el marco." },
    { sel: "#timeline", title: "3 · La línea de tiempo", text: `Desliza para moverte: la línea blanca marca lo que ves. ${tap} un clip para seleccionarlo y arrastra sus bordes para recortarlo; se imantan a la línea blanca.` },
    { sel: '[data-act="layer"]', group: ['[data-act="layer"]', '[data-act="text"]', '[data-act="color"]', '[data-act="music"]'], title: "4 · Capas",
      text: "Capa pone un vídeo o una foto encima. Texto va siempre arriba. Efectos tiñe y aplica efectos (VHS, glitch…) a lo que tiene debajo. Audio va abajo, mezclado con el sonido de los vídeos." },
    { sel: "#stage", title: "5 · Encuadra en la vista previa", text: isTouch() ? "Arrastra para mover. Tira de las esquinas o pellizca con dos dedos para agrandar o reducir." : "Arrastra para mover. Tira de las esquinas o usa la rueda del ratón para agrandar o reducir." },
    { sel: "#timeline", title: "6 · Varios a la vez", text: isTouch()
      ? "Mantén pulsado un clip y toca otros para seleccionarlos juntos. Así puedes borrarlos o cambiar sus ajustes de una vez."
      : "Arrastra con el clic pulsado en una zona vacía, o usa Ctrl+clic, para seleccionar varios clips. Así puedes borrarlos o cambiar sus ajustes de una vez." },
    { sel: desktop ? "#panel" : '[data-act="settings"]', title: "7 · Ajustes", text: "Volumen, silencio y fundidos del sonido, opacidad, estilos de texto, color y luz… Todo lo del clip seleccionado está aquí." },
    { sel: "#btn-export", title: "8 · Exporta", text: "Crea un MP4 de hasta 1080p en tu dispositivo. Tarda lo que dura el vídeo: mantén la pantalla abierta." },
    { title: "¡Listo!", text: "Abre el proyecto de ejemplo para ver todo esto montado (es el vídeo explicativo de la web) o empieza el tuyo desde cero.", final: true },
  ];
}

export function runTour(steps, { onExample, onEnd } = {}) {
  let i = 0;
  const root = document.createElement("div");
  root.className = "tour";
  root.innerHTML = `<div class="tour-spot"></div><div class="tour-bubble" role="dialog" aria-live="polite">
    <div class="tour-top"><div class="tour-dots"></div><select class="tour-pick" aria-label="Ir a un paso"></select></div>
    <h3></h3><p></p><div class="tour-btns"></div></div>`;
  document.body.append(root);
  const spot = root.querySelector(".tour-spot"), bubble = root.querySelector(".tour-bubble");
  // Selector para saltar a cualquier paso.
  const pick = root.querySelector(".tour-pick");
  pick.innerHTML = `<option value="" disabled>Ir a un paso…</option>` + steps.map((s, k) => `<option value="${k}">${s.title.replace(/</g, "&lt;")}</option>`).join("");
  pick.addEventListener("change", () => { i = +pick.value; show(); });

  const end = () => { root.remove(); window.removeEventListener("resize", place); onEnd && onEnd(); };
  const btn = (label, cls, fn) => { const b = document.createElement("button"); b.textContent = label; b.className = cls; b.onclick = fn; return b; };

  function rectOf(step) {
    const sels = step.group || (step.sel ? [step.sel] : []);
    const rs = sels.map((s) => document.querySelector(s)).filter((el) => el && el.offsetParent !== null).map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.height);
    if (!rs.length) return null;
    const x1 = Math.min(...rs.map((r) => r.left)), y1 = Math.min(...rs.map((r) => r.top));
    const x2 = Math.max(...rs.map((r) => r.right)), y2 = Math.max(...rs.map((r) => r.bottom));
    return { left: x1, top: y1, width: x2 - x1, height: y2 - y1 };
  }

  function place() {
    const step = steps[i];
    const r = rectOf(step);
    const vw = window.innerWidth, vh = window.innerHeight, pad = 6;
    if (r) {
      Object.assign(spot.style, { display: "block", left: r.left - pad + "px", top: r.top - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px" });
    } else spot.style.display = "none";
    root.classList.toggle("dim", !r);
    const bw = Math.min(340, vw - 24);
    bubble.style.width = bw + "px";
    const bh = bubble.offsetHeight;
    let top, left;
    if (!r) { top = (vh - bh) / 2; left = (vw - bw) / 2; }
    else {
      const below = r.top + r.height + 14, above = r.top - bh - 14;
      top = below + bh < vh - 8 ? below : above > 8 ? above : Math.max(8, (vh - bh) / 2);
      left = Math.min(Math.max(12, r.left + r.width / 2 - bw / 2), vw - bw - 12);
    }
    bubble.style.top = top + "px"; bubble.style.left = left + "px";
  }

  function show() {
    const step = steps[i];
    bubble.querySelector("h3").textContent = step.title;
    bubble.querySelector("p").textContent = step.text;
    const dots = bubble.querySelector(".tour-dots");
    dots.innerHTML = steps.map((s, k) => `<button class="${k === i ? "on" : ""}" data-k="${k}" title="${s.title.replace(/"/g, "&quot;")}" aria-label="Paso: ${s.title.replace(/"/g, "&quot;")}"></button>`).join("");
    dots.querySelectorAll("button").forEach((b) => (b.onclick = () => { i = +b.dataset.k; show(); }));
    pick.value = String(i);
    const btns = bubble.querySelector(".tour-btns");
    btns.textContent = "";
    if (step.final) {
      btns.append(btn("Empezar desde cero", "ghost", end), btn("Abrir el ejemplo", "primary", () => { end(); onExample && onExample(); }));
    } else {
      btns.append(btn(i === 0 ? "Ahora no" : "Saltar", "link", end));
      if (i > 0) btns.append(btn("Atrás", "ghost", () => { i--; show(); }));
      btns.append(btn(i === 0 ? "Empezar" : "Siguiente", "primary", () => { i++; show(); }));
    }
    requestAnimationFrame(place);
  }
  window.addEventListener("resize", place);
  root.addEventListener("click", (e) => { if (e.target === root) { /* no se cierra por accidente */ } });
  show();
  return end;
}
