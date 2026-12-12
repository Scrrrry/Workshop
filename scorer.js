/**
 * Viewpoint scoring from CLIP image embeddings.
 *
 * Two signals are combined:
 *  1. Text (zero-shot): similarity to the view prompts, calibrated per car by subtracting
 *     each class's mean score over all photos (removes CLIP's bias towards e.g. "side").
 *  2. Examples (few-shot): nearest labelled photos of the same car in embedding space.
 *     Labels come from the user's corrections (strong) and from angle words in Commons
 *     file names such as "front left" / "rear right" (weak, automatic).
 */

const EMB_SCALE = 400;   // int8 quantisation scale for storing embeddings

function encodeEmbedding(arr) {
  const bytes = new Uint8Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    bytes[i] = (Math.max(-127, Math.min(127, Math.round(arr[i] * EMB_SCALE))) + 256) % 256;
  }
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function decodeEmbedding(b64) {
  const s = atob(b64);
  const out = new Float32Array(s.length);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const b = s.charCodeAt(i);
    out[i] = (b > 127 ? b - 256 : b) / EMB_SCALE;
    n += out[i] * out[i];
  }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

function dot(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
}

/** Angle hint from a Commons file name (many photographers name files "… front left.jpg"). */
function filenameView(title) {
  const s = title.toLowerCase().replace(/[_()]/g, ' ');
  const F = '(front|vorne|avant)';
  const R = '(rear|back|heck|hinten|arrière)';
  const LR = '(left|right|links|rechts|gauche|droite|three[- ]quarters?|3/4)';
  if (new RegExp(`\\b${F}[ ,-]*${LR}\\b|\\b(left|right)[ ,-]*front\\b|\\bfront[ ,-]*(left|right)[ ,-]*side\\b`).test(s)) return 'front34';
  if (new RegExp(`\\b${R}[ ,-]*${LR}\\b|\\b(left|right)[ ,-]*(rear|back)\\b`).test(s)) return 'rear34';
  const hasF = new RegExp(`\\b${F}\\b|frontansicht|front view`).test(s);
  const hasR = new RegExp(`\\b${R}\\b|heckansicht|rear view`).test(s);
  const hasS = /\b(side|profile|seitenansicht|side view)\b/.test(s);
  if (hasS && !hasF && !hasR) return 'side';
  if (hasF && !hasR && !hasS) return 'front-ish';
  if (hasR && !hasF && !hasS) return 'rear-ish';
  return null;
}

class Scorer {
  /**
   * @param classes   [{id}] text classes in the order of textEmbeds
   * @param textEmbeds Float32Array[] (normalized)
   */
  constructor(classes, textEmbeds) {
    this.classes = classes;
    this.textEmbeds = textEmbeds;
    this.classIndex = Object.fromEntries(classes.map((c, i) => [c.id, i]));
  }

  /**
   * Scores all photos.
   * @param keys     photo keys (only those with embeddings)
   * @param embs     Map key → Float32Array
   * @param examples Map key → { view, weight }  labelled photos (user + file names)
   * @param opts     { classIds, debias, knn, knnWeight, exclude: key to leave out }
   * @returns Map key → probabilities over opts.classIds
   */
  score(keys, embs, examples, opts) {
    const ids = opts.classIds;
    const idx = ids.map(id => this.classIndex[id]);
    const tw = opts.textWeight === undefined ? 1 : opts.textWeight;
    const T = keys.map(k => idx.map(i => tw * 100 * dot(embs.get(k), this.textEmbeds[i])));

    const base = id => id.replace(/^cue:/, '');   // "cue:front" votes as "front"
    const isView = ids.map(id => VIEW_IDS.includes(base(id)));

    // Calibration among the 5 views only, using photos that are exteriors:
    // subtract each view's mean score so no view is favoured just because of the prompt wording.
    if (opts.debias && keys.length >= 20) {
      const exterior = T.filter(row => {
        let best = 0;
        row.forEach((x, c) => { if (x > row[best]) best = c; });
        return isView[best];
      });
      if (exterior.length >= 10) {
        const mean = ids.map((_, c) => isView[c] ? exterior.reduce((s, row) => s + row[c], 0) / exterior.length : 0);
        const shift = Math.max(...mean.filter((_, c) => isView[c]));   // keep views comparable to non-view classes
        T.forEach(row => row.forEach((_, c) => { if (isView[c]) row[c] += shift - mean[c]; }));
      }
    }

    const viewIds = ids.map(base).filter(id => VIEW_IDS.includes(id));
    const exKeys = [...examples.keys()].filter(k => embs.has(k) && viewIds.includes(examples.get(k).view));
    const classCount = Object.fromEntries(viewIds.map(v => [v, 0]));
    exKeys.forEach(x => { classCount[examples.get(x).view]++; });
    const out = new Map();

    keys.forEach((k, r) => {
      const logits = T[r].slice();
      if (opts.knn && exKeys.length >= 5) {
        // weighted vote of the K most similar labelled photos (never the photo itself)
        const e = embs.get(k);
        const sims = exKeys.filter(x => x !== k).map(x => ({ x, s: dot(e, embs.get(x)) }));
        sims.sort((a, b) => b.s - a.s);
        const top = sims.slice(0, opts.k || 7);
        const vote = Object.fromEntries(viewIds.map(v => [v, 0]));
        let total = 0;
        top.forEach(({ x, s }) => {
          const ex = examples.get(x);
          // balanced: a view with many examples doesn't win just by numbers
          const w = Math.exp(s * 20) * ex.weight / (opts.balanced ? Math.sqrt(classCount[ex.view]) : 1);
          vote[ex.view] += w;
          total += w;
        });
        if (total > 0) {
          // Views without any examples get a neutral (uniform) share instead of a penalty
          const present = viewIds.filter(v => classCount[v] > 0);
          const share = v => classCount[v] > 0
            ? (vote[v] / total) * (present.length / viewIds.length)
            : 1 / viewIds.length;
          ids.forEach((id, c) => {
            const v = base(id);
            if (vote[v] !== undefined) logits[c] += opts.knnWeight * Math.log(share(v) + 0.02);
          });
        }
      }
      const max = Math.max(...logits);
      const exps = logits.map(l => Math.exp(l - max));
      const sum = exps.reduce((a, b) => a + b, 0);
      out.set(k, exps.map(x => x / sum));
    });
    return out;
  }
}
