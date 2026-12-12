/**
 * CLIP viewpoint classifier – runs in a Web Worker so the page stays responsive.
 * Uses transformers.js (ONNX Runtime, WebAssembly) with the quantized
 * openai/clip-vit-base-patch32 model. The model is downloaded once from Hugging Face
 * and then served from the browser cache.
 *
 * Messages in:
 *   { type: 'init', modelId, classes: [{id, prompts}], textCache?: number[][] }
 *   { type: 'classify', key, url }
 *   { type: 'clear' }                       – drop pending jobs (e.g. car switched)
 * Messages out:
 *   { type: 'progress', file, loaded, total }
 *   { type: 'textCache', data }             – class embeddings, for caching by the page
 *   { type: 'ready' } | { type: 'error', message }
 *   { type: 'result', key, embedding } | { type: 'result', key, error }
 */
import {
  AutoProcessor, AutoTokenizer, CLIPVisionModelWithProjection, CLIPTextModelWithProjection, RawImage, env,
} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.0.2/dist/transformers.min.js';

env.allowLocalModels = false;
let MODEL_ID = 'Xenova/clip-vit-base-patch32';   // overridden by the init message


let processor = null;
let vision = null;
let classEmbeds = null;   // Float32Array per class (normalized mean of prompt embeddings)
let queue = [];
let busy = false;

const progress = p => {
  if (p.status === 'progress') postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
};

function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

async function init(modelId, classes, textCache) {
  if (modelId) MODEL_ID = modelId;
  const visionReady = Promise.all([
    AutoProcessor.from_pretrained(MODEL_ID, { progress_callback: progress }),
    CLIPVisionModelWithProjection.from_pretrained(MODEL_ID, { progress_callback: progress }),
  ]);

  if (textCache && textCache.length === classes.length) {
    classEmbeds = textCache.map(a => Float32Array.from(a));
  } else {
    // Text model is only needed once: class embeddings are cached by the page afterwards.
    const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID, { progress_callback: progress });
    const textModel = await CLIPTextModelWithProjection.from_pretrained(MODEL_ID, { progress_callback: progress });
    classEmbeds = [];
    for (const c of classes) {
      const inputs = tokenizer(c.prompts, { padding: true, truncation: true });
      const { text_embeds } = await textModel(inputs);
      const dim = text_embeds.dims[1];
      const mean = new Float32Array(dim);
      for (let r = 0; r < c.prompts.length; r++) {
        const row = normalize(text_embeds.data.subarray(r * dim, (r + 1) * dim));
        for (let i = 0; i < dim; i++) mean[i] += row[i];
      }
      classEmbeds.push(normalize(mean));
    }
    if (textModel.dispose) await textModel.dispose();
    postMessage({ type: 'textCache', data: classEmbeds.map(a => Array.from(a, x => Math.round(x * 1e5) / 1e5)) });
  }

  [processor, vision] = await visionReady;
  postMessage({ type: 'ready' });
  pump();
}

/** Normalized CLIP image embedding (scoring against text/examples happens in the page). */
async function embedImage(url) {
  const image = await RawImage.fromURL(url);
  const inputs = await processor(image);
  const { image_embeds } = await vision(inputs);
  return normalize(image_embeds.data);
}

async function pump() {
  if (busy || !vision) return;
  busy = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      postMessage({ type: 'result', key: job.key, embedding: Array.from(await embedImage(job.url)) });
    } catch (err) {
      postMessage({ type: 'result', key: job.key, error: String(err && err.message || err) });
    }
  }
  busy = false;
}

self.onmessage = async e => {
  const m = e.data;
  if (m.type === 'init') {
    try { await init(m.modelId, m.classes, m.textCache); }
    catch (err) { postMessage({ type: 'error', message: String(err && err.message || err) }); }
  } else if (m.type === 'classify') {
    queue.push(m);
    pump();
  } else if (m.type === 'clear') {
    queue = [];
  }
};
