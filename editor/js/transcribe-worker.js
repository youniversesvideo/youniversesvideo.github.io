// Reconocimiento de voz en el propio dispositivo con Whisper (transformers.js).
// El modelo se descarga una vez desde Hugging Face y el navegador lo guarda en caché;
// el audio nunca sale del dispositivo.
let lib = null, asr = null, current = "";

self.onmessage = async (e) => {
  const { audio, model, language } = e.data;
  try {
    if (!lib) {
      lib = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1");
      lib.env.allowLocalModels = false;
    }
    if (!asr || current !== model) {
      self.postMessage({ type: "status", text: "Descargando el modelo de voz (solo la primera vez)…" });
      const files = {};
      asr = await lib.pipeline("automatic-speech-recognition", model, {
        progress_callback: (p) => {
          if (p.status === "progress" && p.total) {
            files[p.file] = { loaded: p.loaded, total: p.total };
            const all = Object.values(files);
            const loaded = all.reduce((a, f) => a + f.loaded, 0), total = all.reduce((a, f) => a + f.total, 0);
            self.postMessage({ type: "download", loaded, total });
          }
        },
      });
      current = model;
    }
    self.postMessage({ type: "status", text: "Escuchando y transcribiendo…" });
    const opts = { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true, task: "transcribe", no_repeat_ngram_size: 4 };
    if (language) opts.language = language;
    let out;
    try { out = await asr(audio, opts); }
    catch (e) { delete opts.no_repeat_ngram_size; out = await asr(audio, opts); } // por si la versión no admite esa opción
    self.postMessage({ type: "done", text: out.text, chunks: out.chunks || [] });
  } catch (err) {
    self.postMessage({ type: "error", message: String((err && err.message) || err) });
  }
};
