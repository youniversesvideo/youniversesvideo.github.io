// Trabajador que ejecuta ffmpeg (compilado a WebAssembly) dentro del navegador.
let core = null;
self.onmessage = async (e) => {
  const { id, cmd } = e.data;
  try {
    if (cmd === "load") {
      if (!core) {
        importScripts(e.data.coreURL);
        core = await self.createFFmpegCore({ mainScriptUrlOrBlob: e.data.coreURL + "#" + btoa(JSON.stringify({ wasmURL: e.data.wasmURL })) });
        core.setLogger((d) => self.postMessage({ type: "log", data: d }));
        core.setProgress((d) => self.postMessage({ type: "progress", data: d }));
      }
      self.postMessage({ id, ok: true });
    } else if (cmd === "exec") {
      for (const f of e.data.files) core.FS.writeFile(f.name, f.data);
      if (core.setTimeout) core.setTimeout(-1);
      core.exec(...e.data.args);
      const ret = core.ret;
      if (core.reset) core.reset();
      let out = null;
      try { out = core.FS.readFile(e.data.output); } catch {}
      for (const f of e.data.files) { try { core.FS.unlink(f.name); } catch {} }
      try { core.FS.unlink(e.data.output); } catch {}
      self.postMessage({ id, ok: ret === 0 && !!out && out.length > 0, ret, out }, out ? [out.buffer] : []);
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
