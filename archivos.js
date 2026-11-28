// Dónde se guardan los archivos pesados: el ejemplo del editor y las herramientas de PDF.
// Si están en el repositorio de GitHub «youniverses-archivos», se descargan desde allí (gratis, a través de jsDelivr)
// y no gastan créditos de Netlify. Si GitHub falla o el usuario está vacío, se usan las copias de esta web.
export const GITHUB_USUARIO = "youniversesvideo";
export const REPO = "youniverses-archivos";
export const REMOTO = GITHUB_USUARIO ? `https://cdn.jsdelivr.net/gh/${GITHUB_USUARIO}/${REPO}@main/` : "";

/** Prueba primero con la dirección de GitHub y, si falla, con la de esta web. */
export async function conRespaldo(cargar, remoto, local) {
  if (remoto) {
    try { return await cargar(remoto); } catch (e) { console.warn("GitHub no respondió; uso la copia de esta web.", e); }
  }
  return cargar(local);
}
