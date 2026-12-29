import { pipeline, env } from "./transformers.min.js";

env.allowLocalModels = false;
env.useBrowserCache = true; // model files are kept in the Cache API
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL("wasm/"); // bundled, no CDN
env.backends.onnx.logSeverityLevel = 3;

const DEFAULT_MODEL = "Xenova/whisper-base.en";

let current = null; // { name, promise }
let queue = Promise.resolve(); // one job at a time: never dispose a model mid-transcription

async function getTranscriber(name, reply) {
  if (current?.name !== name) {
    const previous = current;
    current = null;
    if (previous) await (await previous.promise).dispose().catch(() => {});

    reply("MODEL_LOADING_START");
    let last = 0;
    const promise = pipeline("automatic-speech-recognition", name, {
      quantized: true,
      progress_callback: (prog) => {
        const now = Date.now();
        if (prog.status === "progress" && now - last > 100) {
          reply("MODEL_PROGRESS", prog);
          last = now;
        }
      },
    });
    current = { name, promise };
    promise.catch(() => { current = null; }); // allow a retry
  }
  return current.promise;
}

// Audio arrives as base64 16-bit PCM (runtime messages are JSON-only).
function decodeAudio(base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return Float32Array.from(new Int16Array(bytes.buffer), (v) => v / 32768);
}

async function handle({ id, client, type, payload }) {
  const reply = (t, p) => chrome.runtime.sendMessage({ target: "background", id, client, type: t, payload: p });
  try {
    const transcriber = await getTranscriber(payload?.modelName || DEFAULT_MODEL, reply);
    if (type === "LOAD_MODEL") return reply("MODEL_LOADED");

    reply("TRANSCRIBE_START");
    // No language/task options: the offered models are all English-only.
    const result = await transcriber(decodeAudio(payload.audio), { chunk_length_s: 30, stride_length_s: 5 });
    reply("TRANSCRIBE_DONE", { text: result.text?.trim() ?? "" });
  } catch (e) {
    console.error("Offscreen:", e);
    reply("ERROR", { message: e.message });
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== "offscreen") return;
  queue = queue.then(() => handle(msg));
});
