// Autoguardado en el propio navegador (IndexedDB). Nada sale del dispositivo.
const DB = "youniverses-editor";
let dbp = null;

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("media", { keyPath: "id" });
        db.createObjectStore("meta");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function putMedia(rec) {
  return tx("media", "readwrite", (s) => s.put(rec));
}

export async function allMedia() {
  const db = await open();
  return reqP(db.transaction("media").objectStore("media").getAll());
}

export async function saveProject(project) {
  return tx("meta", "readwrite", (s) => s.put(project, "project"));
}

export async function loadProject() {
  const db = await open();
  return reqP(db.transaction("meta").objectStore("meta").get("project"));
}

export async function clearAll() {
  await tx("media", "readwrite", (s) => s.clear());
  await tx("meta", "readwrite", (s) => s.clear());
}

export async function requestPersist() {
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
}
