/**
 * ViewFinder – main app
 *  1. Preset car → Commons category photos (only that model)
 *  2. CLIP (in a Web Worker) scores each photo for Front / Front 3/4 / Side / Rear 3/4 / Rear
 *     and filters out interior, detail and engine shots
 *  3. View preset → 3D primitive previews the angle; gallery shows matching + similar angles
 *  4. Lightbox: one-click corrections (view + visible side) → data/labels.json
 */

const MODELS = {
  b32: { id: 'Xenova/clip-vit-base-patch32', tag: 'b32' },
  b16: { id: 'Xenova/clip-vit-base-patch16', tag: 'b16' },
};
const MODEL = MODELS[new URLSearchParams(location.search).get('model')] || MODELS.b32;
const MODEL_TAG = MODEL.tag;
const INITIAL_PAGES = 4;   // 4 × 50 photos on car selection
const MORE_PAGES = 2;      // "load more" adds 2 × 50

const $ = id => document.getElementById(id);
const els = {
  carList: $('car-list'), viewButtons: $('view-buttons'), mirrorBtn: $('mirror-btn'), mirrorLabel: $('mirror-label'),
  hudView: $('hud-view'), hudSide: $('hud-side'), hudDeg: $('hud-deg'), hudCar: $('hud-car'),
  title: $('gallery-title'), aiStatus: $('ai-status'),
  exactGrid: $('exact-grid'), exactCount: $('exact-count'),
  similarGrid: $('similar-grid'), similarCount: $('similar-count'),
  unsortedBlock: $('unsorted-block'), unsortedGrid: $('unsorted-grid'), unsortedCount: $('unsorted-count'),
  stats: $('photo-stats'), moreBtn: $('more-btn'), debug: $('debug'),
  lb: $('lightbox'), lbImg: $('lb-img'), lbTitle: $('lb-title'), lbMeta: $('lb-meta'), lbLink: $('lb-link'),
  lbAi: $('lb-ai'), lbViews: $('lb-views'), lbSides: $('lb-sides'),
};

const state = {
  car: null,
  viewId: 'front34',
  side: 'R',               // which side of the car the 3D preview shows
  items: [],               // photos of the current car, in load order
  keys: new Set(),
  next: 0,                 // 0 while any category has more photos, null when all are exhausted
  sources: [],             // { category, next } per Commons category of the current car
  loading: false,
  embs: new Map(),         // key → CLIP image embedding (Float32Array), current car
  probs: new Map(),        // key → probabilities (ALL_CLASSES order), recomputed by rescore()
  probsDirty: true,
  labelsAll: {},           // carId → { key → { view, side } }
  pending: new Set(),      // keys waiting for the AI
  run: 0,                  // increments on car switch (drops stale async results)
};

const ai = { worker: null, ready: false, error: null, files: {}, textCacheKey: JSON.stringify(TEXT_CLASSES), scorer: null };

/**
 * Production scoring settings, chosen with the ?eval comparison (Golf VIII + Porsche 992):
 * cue prompts + per-car view calibration + balanced votes of labelled examples.
 * The cue class list has the same order as ALL_CLASSES, so probabilities line up.
 */
const SCORE_OPTS = {
  classIds: [...CUE_CLASSES.map(c => c.id), ...OTHER_CLASSES.map(c => c.id)],
  debias: true, knn: true, knnWeight: 1, k: 7, weak: 'loose', balanced: true,
};
const USER_LABEL_WEIGHT = 3;
const preview = new CarPreview($('viewport'));
const tiles = new Map();   // key → tile element (reused across re-renders)
let lightbox = null;       // { list, index }

/* =========================================================================
   AI worker
   ========================================================================= */

async function startAI() {
  try {
    ai.worker = new Worker('clip-worker.js', { type: 'module' });
  } catch (e) {
    ai.error = location.protocol === 'file:'
      ? 'The AI sorting needs the local server – start the site with start.bat.'
      : 'Could not start the AI worker: ' + e.message;
    renderStatus();
    return;
  }
  ai.worker.onerror = e => {
    ai.error = 'AI worker failed to load' + (location.protocol === 'file:' ? ' – start the site with start.bat.' : ` (${e.message || 'no internet?'})`);
    renderStatus();
  };
  ai.worker.onmessage = e => onWorkerMessage(e.data);

  const cached = await Store.load(`text-embeddings-${MODEL_TAG}.json`, null);
  const textCache = cached && cached.key === ai.textCacheKey ? cached.data : null;
  if (textCache) setTextEmbeds(textCache);
  ai.worker.postMessage({ type: 'init', modelId: MODEL.id, classes: TEXT_CLASSES, textCache });
}

function setTextEmbeds(data) {
  ai.scorer = new Scorer(TEXT_CLASSES, data.map(a => Float32Array.from(a)));
  state.probsDirty = true;
  scheduleRender();
  if (!state.loading && !state.pending.size) maybeEval();
}

function onWorkerMessage(m) {
  if (m.type === 'progress') {
    ai.files[m.file] = { loaded: m.loaded || 0, total: m.total || 0 };
    renderStatus();
  } else if (m.type === 'textCache') {
    setTextEmbeds(m.data);
    Store.save(`text-embeddings-${MODEL_TAG}.json`, { key: ai.textCacheKey, data: m.data });
  } else if (m.type === 'ready') {
    ai.ready = true;
    renderStatus();
  } else if (m.type === 'error') {
    ai.error = 'AI model failed: ' + m.message;
    renderStatus();
  } else if (m.type === 'result') {
    if (!state.pending.has(m.key)) return;   // from a previous car
    state.pending.delete(m.key);
    if (m.embedding) {
      state.embs.set(m.key, Float32Array.from(m.embedding));
      state.probsDirty = true;
      scheduleSaveScores();
    }
    scheduleRender();
    if (!state.pending.size) maybeEval();
  }
}

function queueForAI(items) {
  if (!ai.worker || ai.error) return;
  items.forEach(item => {
    if (state.embs.has(item.key) || state.pending.has(item.key)) return;
    state.pending.add(item.key);
    ai.worker.postMessage({ type: 'classify', key: item.key, url: item.thumb });
  });
}

let saveTimer = null;
function scheduleSaveScores() {
  clearTimeout(saveTimer);
  const car = state.car;
  const embs = state.embs;
  saveTimer = setTimeout(() => {
    const items = {};
    embs.forEach((e, k) => { items[k] = encodeEmbedding(e); });
    Store.save(`emb-${MODEL_TAG}-${car.id}.json`, { model: MODEL_TAG, items });
  }, 2500);
}

/** Labelled examples for the few-shot part: user corrections (strong) + file-name hints (weak). */
function buildExamples(weakMode, includeUser = true) {
  const ex = new Map();
  if (weakMode) {
    state.items.forEach(item => {
      let v = filenameView(item.title);
      if (weakMode === 'loose') v = v === 'front-ish' ? 'front34' : v === 'rear-ish' ? 'rear34' : v;
      if (VIEW_IDS.includes(v)) ex.set(item.key, { view: v, weight: 1 });
    });
  }
  if (includeUser) {
    Object.entries(labelsForCar()).forEach(([k, l]) => ex.set(k, { view: l.view, weight: USER_LABEL_WEIGHT }));
  }
  return ex;
}

/** Recomputes probabilities for all analysed photos (cheap: plain dot products). */
function rescore() {
  if (!state.probsDirty || !ai.scorer) return;
  const keys = state.items.map(i => i.key).filter(k => state.embs.has(k));
  state.probs = ai.scorer.score(keys, state.embs, buildExamples(SCORE_OPTS.weak), SCORE_OPTS);
  state.probsDirty = false;
}

/* =========================================================================
   Car & photos
   ========================================================================= */

async function selectCar(id) {
  const car = PRESET_CARS.find(c => c.id === id) || PRESET_CARS[0];
  const run = ++state.run;
  clearTimeout(saveTimer);
  if (ai.worker) ai.worker.postMessage({ type: 'clear' });

  Object.assign(state, { car, items: [], keys: new Set(), next: 0, sources: car.categories.map(c => ({ category: c, next: 0 })), srcTurn: 0, embs: new Map(), probs: new Map(), probsDirty: true, pending: new Set() });
  tiles.clear();
  [els.exactGrid, els.similarGrid, els.unsortedGrid].forEach(g => { g.innerHTML = ''; });
  try { localStorage.setItem('vf:lastCar', car.id); } catch (e) { /* ignore */ }

  renderCarChips();
  preview.setCar(car);
  els.hudCar.textContent = `${car.name} · ${car.years} · shown with the shared Trabant model, scaled to ${car.dims.length} m length`;
  applyView(false);

  const cache = await Store.load(`emb-${MODEL_TAG}-${car.id}.json`, null);
  if (run !== state.run) return;
  if (cache && cache.model === MODEL_TAG && cache.items) {
    Object.entries(cache.items).forEach(([k, b64]) => state.embs.set(k, decodeEmbedding(b64)));
  }
  const evalPages = parseInt(new URLSearchParams(location.search).get('pages'), 10);
  await loadPhotos(evalPages || INITIAL_PAGES);
}

async function loadPhotos(pages) {
  if (state.loading || state.next === null) return;
  const run = state.run;
  state.loading = true;
  els.moreBtn.disabled = true;
  renderStatus();
  try {
    for (let i = 0; i < pages && state.next !== null; i++) {
      // Take turns between the car's categories so every one is represented early
      const open = state.sources.filter(s => s.next !== null);
      const src = open[state.srcTurn++ % open.length];
      const { items, next } = await fetchCategoryPage(src.category, src.next);
      if (run !== state.run) return;
      src.next = next;
      state.next = state.sources.some(s => s.next !== null) ? 0 : null;
      const fresh = items.filter(it => !state.keys.has(it.key));
      fresh.forEach(it => { state.keys.add(it.key); state.items.push(it); });
      queueForAI(fresh);
      scheduleRender();
    }
  } catch (e) {
    if (run === state.run) els.stats.textContent = '⚠ ' + e.message;
  } finally {
    if (run === state.run) {
      state.loading = false;
      els.moreBtn.disabled = false;
      scheduleRender();
      if (!state.pending.size) maybeEval();
    }
  }
}

/* =========================================================================
   Classification & ranking
   ========================================================================= */

function labelsForCar() {
  return state.labelsAll[state.car.id] || (state.labelsAll[state.car.id] = {});
}

/** Final classification of a photo: the user's label wins over the AI. */
function classify(item) {
  const label = labelsForCar()[item.key];
  const probs = state.probs.get(item.key);
  let aiView = null, aiConf = 0;
  if (probs) {
    let best = 0;
    probs.forEach((p, i) => { if (p > probs[best]) best = i; });
    aiView = ALL_CLASSES[best].id;
    aiConf = probs[best];
  }
  if (label) return { view: label.view, side: label.side || null, labeled: true, aiView, aiConf, probs };
  if (!probs) return null;
  return { view: aiView, side: null, labeled: false, aiView, aiConf, probs };
}

function viewProb(c, viewId) {
  if (!c.probs) return 0;
  return c.probs[VIEW_IDS.indexOf(viewId)] || 0;
}

function rankForView(viewId) {
  const view = VIEWS.find(v => v.id === viewId);
  const exact = [], similar = [], unsorted = [];
  let hidden = 0;
  state.items.forEach(item => {
    const c = classify(item);
    if (!c) { unsorted.push({ item, c }); return; }
    if (c.view === viewId) exact.push({ item, c });
    else if (view.neighbors.includes(c.view)) similar.push({ item, c });
    else if (!VIEW_IDS.includes(c.view)) hidden++;
  });
  const sortKey = e => (e.c.labeled && e.c.view === viewId ? 2 : 0) + viewProb(e.c, viewId);
  exact.sort((a, b) => sortKey(b) - sortKey(a));
  similar.sort((a, b) => sortKey(b) - sortKey(a));
  return { exact, similar, unsorted, hidden };
}

/* =========================================================================
   Rendering
   ========================================================================= */

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => { renderQueued = false; renderGallery(); renderStatus(); }, 250);
}

/** Preset cars as an accordion list: the active car is open and shows its details. */
function renderCarChips() {
  els.carList.innerHTML = '';
  PRESET_CARS.forEach((car, i) => {
    const on = state.car && state.car.id === car.id;
    const li = document.createElement('li');
    li.className = on ? 'on' : '';
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-expanded', on);
    b.innerHTML = `<span class="num">[${String(i + 1).padStart(2, '0')}]</span><span class="name"></span><span class="sign">${on ? '—' : '+'}</span>`;
    b.querySelector('.name').textContent = car.name;
    b.addEventListener('click', () => { if (state.car.id !== car.id) selectCar(car.id); });
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${car.years} · ${car.dims.length} × ${car.dims.width} × ${car.dims.height} m · Commons: ${car.categories.map(c => `“${c}”`).join(", ")}`;
    li.append(b, meta);
    els.carList.appendChild(li);
  });
}

/** Line drawing for a view cell: top-down car (front up) and the camera's position around it. */
function viewIcon(azimuth, active) {
  const a = azimuth * Math.PI / 180;
  const cx = 60 + 44 * Math.sin(a);
  const cy = 60 - 44 * Math.cos(a);
  const ticks = [0, 45, 90, 135, 180, 225, 270, 315].map(d => {
    const r = d * Math.PI / 180;
    return `<line x1="${60 + 40 * Math.sin(r)}" y1="${60 - 40 * Math.cos(r)}" x2="${60 + 44 * Math.sin(r)}" y2="${60 - 44 * Math.cos(r)}"/>`;
  }).join('');
  return `<svg viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true">
    <circle cx="60" cy="60" r="44" stroke-dasharray="2 3"/>${ticks}
    <rect x="50" y="38" width="20" height="44" rx="3"/>
    <path d="M52 48 H68 M52 72 H68"/>
    <line x1="${cx}" y1="${cy}" x2="60" y2="60" stroke-dasharray="3 3"/>
    <rect x="${cx - 4}" y="${cy - 4}" width="8" height="8" fill="${active ? 'var(--accent)' : 'currentColor'}" stroke="none"/>
  </svg>`;
}

function renderViewButtons() {
  els.viewButtons.innerHTML = '';
  VIEWS.forEach((v, i) => {
    const on = v.id === state.viewId;
    const az = v.hasSide && state.side === 'L' ? -v.azimuth : v.azimuth;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'view-cell' + (on ? ' on' : '');
    b.title = `${v.label} (key ${i + 1})`;
    b.setAttribute('aria-pressed', on);
    b.innerHTML = `
      <span class="vc-head"><span class="label">${v.label}</span><span class="label idx">[0${i + 1}]</span></span>
      <span class="vc-body">${viewIcon(az, on)}<span class="vc-name">${Math.abs(az)}°</span></span>`;
    b.addEventListener('click', () => { state.viewId = v.id; applyView(true); });
    els.viewButtons.appendChild(b);
  });
}

/* ---------- Light / dark theme ---------- */

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function setTheme(theme, remember) {
  document.documentElement.setAttribute('data-theme', theme);
  if (remember) { try { localStorage.setItem('vf:theme', theme); } catch (e) { /* ignore */ } }
  document.querySelectorAll('[data-theme-choice]').forEach(b => {
    b.classList.toggle('on', b.dataset.themeChoice === theme);
    b.setAttribute('aria-pressed', b.dataset.themeChoice === theme);
  });
  preview.setTheme(theme);   // light page → black car, dark page → white car
}

document.querySelectorAll('[data-theme-choice]').forEach(b => {
  b.addEventListener('click', () => setTheme(b.dataset.themeChoice, true));
});
// Follow the system setting until the user picks one
if (window.matchMedia) {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
    let saved = null;
    try { saved = localStorage.getItem('vf:theme'); } catch (err) { /* ignore */ }
    if (!saved) setTheme(e.matches ? 'dark' : 'light', false);
  });
}

function applyView(animate) {
  const view = VIEWS.find(v => v.id === state.viewId);
  const az = view.hasSide && state.side === 'L' ? -view.azimuth : view.azimuth;
  preview.setAzimuth(az, animate);
  els.hudView.textContent = view.label;
  els.hudSide.textContent = view.hasSide ? (state.side === 'R' ? 'Right side' : 'Left side') : 'Centred';
  els.hudDeg.textContent = `[${Math.abs(az)}°]`;
  els.mirrorBtn.disabled = !view.hasSide;
  els.mirrorLabel.textContent = state.side === 'R' ? 'Right' : 'Left';
  els.title.textContent = `${view.label} — ${state.car.name}`;
  renderViewButtons();
  renderGallery();
}

function makeTile(item) {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = 'tile';
  tile.title = item.title;
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = item.title;
  img.src = item.thumb;
  img.addEventListener('error', () => { tile.hidden = true; });
  const badge = document.createElement('span');
  badge.className = 'badge';
  const flipTag = document.createElement('span');
  flipTag.className = 'flip-tag';
  flipTag.textContent = 'mirrored';
  tile.append(img, badge, flipTag);
  tile.addEventListener('click', () => openLightbox(tile._list, tile._list.indexOf(item)));
  return tile;
}

function fillGrid(grid, entries, list, emptyText) {
  const frag = document.createDocumentFragment();
  entries.forEach(({ item, c }) => {
    let tile = tiles.get(item.key);
    if (!tile) { tile = makeTile(item); tiles.set(item.key, tile); }
    tile._list = list;
    const view = VIEWS.find(v => v.id === state.viewId);
    const flip = !!(c && view.hasSide && c.side && c.side !== state.side);
    tile.classList.toggle('flip', flip);
    tile.querySelector('.flip-tag').hidden = !flip;
    const badge = tile.querySelector('.badge');
    if (!c) { badge.hidden = true; }
    else if (c.labeled) { badge.hidden = false; badge.className = 'badge ok'; badge.textContent = '✓ verified'; }
    else { badge.hidden = false; badge.className = 'badge'; badge.textContent = Math.round(viewProb(c, state.viewId) * 100) + '%'; }
    frag.appendChild(tile);
  });
  grid.replaceChildren(frag);
  if (!entries.length && emptyText) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = emptyText;
    grid.appendChild(e);
  }
}

function renderGallery() {
  if (!state.car) return;
  rescore();
  const { exact, similar, unsorted, hidden } = rankForView(state.viewId);
  const list = [...exact, ...similar, ...unsorted].map(e => e.item);
  const busy = state.loading || state.pending.size > 0;

  fillGrid(els.exactGrid, exact, list, busy ? 'Analysing photos…' : 'No photos for this angle yet – try loading more photos.');
  fillGrid(els.similarGrid, similar, list, busy ? '' : 'None.');
  els.exactCount.textContent = exact.length;
  els.similarCount.textContent = similar.length;

  // Without AI (error), show everything unsorted so the page stays useful
  const showUnsorted = !!ai.error && unsorted.length > 0;
  els.unsortedBlock.hidden = !showUnsorted;
  if (showUnsorted) {
    fillGrid(els.unsortedGrid, unsorted, list, '');
    els.unsortedCount.textContent = unsorted.length;
  }

  const labeled = Object.keys(labelsForCar()).length;
  els.stats.textContent = `${state.items.length} photos of this model loaded · ${hidden} interior, detail & distant shots hidden · ${labeled} verified by you`;
  els.moreBtn.hidden = state.next === null;
}

function renderStatus() {
  const el = els.aiStatus;
  el.className = 'ai-status';
  if (ai.error) {
    el.className = 'ai-status err';
    el.textContent = '⚠ ' + ai.error;
    return;
  }
  const allAnalysed = state.items.length > 0 && !state.loading && !state.pending.size
    && state.items.every(i => state.embs.has(i.key));
  if (!ai.ready && allAnalysed && ai.scorer) {
    el.textContent = `✓ ${state.items.length} photos analysed (from cache)`;
    return;
  }
  if (!ai.ready) {
    const files = Object.values(ai.files);
    const total = files.reduce((s, f) => s + f.total, 0);
    const loaded = files.reduce((s, f) => s + f.loaded, 0);
    const pct = total ? Math.round((loaded / total) * 100) : 0;
    el.innerHTML = `Loading AI model (first time ≈ 150 MB, then cached) <span class="bar"><i style="width:${pct}%"></i></span> ${pct}%`;
    return;
  }
  const n = state.items.length;
  if (state.pending.size) {
    const done = n - state.pending.size;
    el.innerHTML = `Analysing angles ${done} / ${n} <span class="bar"><i style="width:${n ? (done / n) * 100 : 0}%"></i></span>`;
  } else if (state.loading) {
    el.textContent = 'Loading photos…';
  } else {
    el.textContent = `✓ ${n} photos analysed`;
  }
}

/* =========================================================================
   Lightbox & corrections
   ========================================================================= */

function largeUrl(item) {
  if (item.width > 1600 && /\/\d+px-/.test(item.thumb)) return item.thumb.replace(/\/\d+px-/, '/1600px-');
  return item.url;
}

function openLightbox(list, index) {
  if (index < 0) return;
  lightbox = { list, index };
  els.lb.hidden = false;
  document.body.style.overflow = 'hidden';
  showLightboxItem();
}

function closeLightbox() {
  els.lb.hidden = true;
  els.lbImg.src = '';
  lightbox = null;
  document.body.style.overflow = '';
  renderGallery();
}

function stepLightbox(d) {
  if (!lightbox) return;
  const n = lightbox.list.length;
  lightbox.index = (lightbox.index + d + n) % n;
  showLightboxItem();
}

function showLightboxItem() {
  const item = lightbox.list[lightbox.index];
  const c = classify(item);
  const view = VIEWS.find(v => v.id === state.viewId);

  els.lbImg.src = item.thumb;
  const full = new Image();
  full.onload = () => { if (lightbox && lightbox.list[lightbox.index] === item) els.lbImg.src = full.src; };
  full.src = largeUrl(item);
  els.lbImg.classList.toggle('flip', !!(c && view.hasSide && c.side && c.side !== state.side));

  els.lbTitle.textContent = item.title;
  els.lbMeta.textContent = [item.license, item.author && `© ${item.author}`, `${item.width}×${item.height}`, `${lightbox.index + 1} / ${lightbox.list.length}`].filter(Boolean).join(' · ');
  els.lbLink.href = item.pageUrl;

  const aiName = c && c.aiView ? labelOf(c.aiView) : null;
  els.lbAi.textContent = c && c.labeled
    ? `${labelOf(c.view)}${c.side ? ` (${c.side === 'L' ? 'left' : 'right'} side)` : ''} – verified`
    : aiName ? `${aiName} (AI, ${Math.round(c.aiConf * 100)}% sure) – correct it if wrong:` : 'not analysed yet – set the angle:';

  // View buttons
  els.lbViews.innerHTML = '';
  [...VIEWS.map((v, i) => ({ id: v.id, label: `${i + 1} ${v.label}` })), { id: 'other', label: '0 Not exterior' }].forEach(opt => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = opt.label;
    if (c && c.labeled && c.view === opt.id) b.className = 'on';
    else if (c && !c.labeled && (c.aiView === opt.id || (opt.id === 'other' && c.aiView && !VIEW_IDS.includes(c.aiView)))) b.className = 'ai';
    b.addEventListener('click', () => setLabel(item, { view: opt.id }));
    els.lbViews.appendChild(b);
  });

  // Side buttons (only for views that show a side)
  els.lbSides.innerHTML = '';
  const labeledView = c && c.labeled ? VIEWS.find(v => v.id === c.view) : null;
  if (labeledView && labeledView.hasSide) {
    [['L', 'Left side visible'], ['R', 'Right side visible']].forEach(([s, text]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `${s} – ${text}`;
      if (c.side === s) b.className = 'on';
      b.addEventListener('click', () => setLabel(item, { side: s }));
      els.lbSides.appendChild(b);
    });
  }
}

function labelOf(id) {
  const v = VIEWS.find(x => x.id === id);
  return v ? v.label : 'not an exterior view';
}

let labelSaveTimer = null;
function setLabel(item, patch) {
  const labels = labelsForCar();
  const c = classify(item);
  const current = labels[item.key] || { view: c && c.aiView && VIEW_IDS.includes(c.aiView) ? c.aiView : state.viewId };
  const next = { ...current, ...patch };
  const v = VIEWS.find(x => x.id === next.view);
  if (!v || !v.hasSide) delete next.side;
  labels[item.key] = next;
  state.probsDirty = true;   // new example → other photos are rescored
  showLightboxItem();
  clearTimeout(labelSaveTimer);
  labelSaveTimer = setTimeout(async () => {
    const ok = await Store.save('labels.json', state.labelsAll);
    if (!ok) els.stats.textContent = '⚠ Corrections saved only in this browser (server not running).';
  }, 400);
}

/* =========================================================================
   Debug: weak accuracy check against angle words in file names (?eval)
   ========================================================================= */

function maybeEval() {
  if (!new URLSearchParams(location.search).has('eval')) return;
  if (!ai.scorer || state.evalDone === state.run || !state.items.length || state.loading || state.pending.size) return;
  state.evalDone = state.run;

  // Weak ground truth from file names: hemisphere for all hints, exact view where the name is specific
  const half = v => (v === 'front' || v === 'front34' || v === 'front-ish') ? 'F'
    : (v === 'rear' || v === 'rear34' || v === 'rear-ish') ? 'R' : v === 'side' ? 'S' : 'other';
  const keys = state.items.map(i => i.key).filter(k => state.embs.has(k));
  const truth = new Map();
  state.items.forEach(i => { const v = filenameView(i.title); if (v && state.embs.has(i.key)) truth.set(i.key, v); });

  const base = ALL_CLASSES.map(c => c.id);
  const cue = [...CUE_CLASSES.map(c => c.id), ...OTHER_CLASSES.map(c => c.id)];
  const variants = [
    ['text raw',                   { classIds: base, debias: false }],
    ['text view-debiased',         { classIds: base, debias: true }],
    ['cue raw',                    { classIds: cue,  debias: false }],
    ['cue view-debiased',          { classIds: cue,  debias: true }],
    ['examples only, loose',       { classIds: VIEW_IDS, textWeight: 0, knn: true, knnWeight: 1, weak: 'loose' }],
    ['examples balanced, loose',   { classIds: VIEW_IDS, textWeight: 0, knn: true, knnWeight: 1, weak: 'loose', balanced: true }],
    ['cue raw + ex bal loose',     { classIds: cue,  debias: false, knn: true, knnWeight: 1, weak: 'loose', balanced: true }],
    ['cue deb + ex bal loose',     { classIds: cue,  debias: true,  knn: true, knnWeight: 1, weak: 'loose', balanced: true }],
    ['cue deb + ex bal loose w2',  { classIds: cue,  debias: true,  knn: true, knnWeight: 2, weak: 'loose', balanced: true }],
    ['cue deb + ex bal strict',    { classIds: cue,  debias: true,  knn: true, knnWeight: 1, weak: 'strict', balanced: true }],
    ['text deb + ex bal loose',    { classIds: base, debias: true,  knn: true, knnWeight: 1, weak: 'loose', balanced: true }],
  ];

  const lines = [];
  const exCount = buildExamples('loose', false).size;
  lines.push(`EVAL ${state.car.name}: ${keys.length} photos analysed, ${truth.size} with an angle hint in the file name (${exCount} usable as examples, leave-one-out)`);
  lines.push('variant                     hemisphere   exact(specific names)   predicted counts');
  variants.forEach(([name, opts]) => {
    const o = { k: 7, ...opts };
    const probs = ai.scorer.score(keys, state.embs, o.knn ? buildExamples(o.weak, false) : new Map(), o);
    let hn = 0, hok = 0, en = 0, eok = 0;
    const counts = {};
    keys.forEach(k => {
      const p = probs.get(k);
      let best = 0;
      p.forEach((x, i) => { if (x > p[best]) best = i; });
      const pred = o.classIds[best].replace(/^cue:/, '');
      counts[pred] = (counts[pred] || 0) + 1;
      const t = truth.get(k);
      if (!t) return;
      hn++; if (half(pred) === half(t)) hok++;
      if (VIEW_IDS.includes(t)) { en++; if (pred === t) eok++; }
    });
    const pct = (a, b) => `${b ? Math.round(a / b * 100) : 0}%`.padStart(4);
    lines.push(`${name.padEnd(27)} ${pct(hok, hn)} (${hok}/${hn})   ${pct(eok, en)} (${eok}/${en})          ${Object.entries(counts).map(([a, b]) => `${a}:${b}`).join(' ')}`);
  });
  els.debug.hidden = false;
  els.debug.textContent = lines.join('\n');
  Store.save(`eval-${state.car.id}.json`, { text: els.debug.textContent });
}

/* =========================================================================
   Events & start
   ========================================================================= */

els.mirrorBtn.addEventListener('click', () => {
  state.side = state.side === 'R' ? 'L' : 'R';
  applyView(true);
});
els.moreBtn.addEventListener('click', () => loadPhotos(MORE_PAGES));
$('lb-close').addEventListener('click', closeLightbox);
$('lb-prev').addEventListener('click', () => stepLightbox(-1));
$('lb-next').addEventListener('click', () => stepLightbox(1));
els.lb.addEventListener('click', e => { if (e.target === els.lb) closeLightbox(); });

document.addEventListener('keydown', e => {
  if (e.target.matches && e.target.matches('input, textarea')) return;
  if (!els.lb.hidden) {
    const item = lightbox && lightbox.list[lightbox.index];
    if (e.key === 'Escape') closeLightbox();
    else if (e.key === 'ArrowLeft') stepLightbox(-1);
    else if (e.key === 'ArrowRight') stepLightbox(1);
    else if (item && /^[1-5]$/.test(e.key)) setLabel(item, { view: VIEWS[+e.key - 1].id });
    else if (item && e.key === '0') setLabel(item, { view: 'other' });
    else if (item && /^[lr]$/i.test(e.key)) {
      const c = classify(item);
      if (c && c.labeled && VIEWS.some(v => v.id === c.view && v.hasSide)) setLabel(item, { side: e.key.toUpperCase() });
    }
    return;
  }
  if (/^[1-5]$/.test(e.key)) { state.viewId = VIEWS[+e.key - 1].id; applyView(true); }
  else if (/^m$/i.test(e.key) && VIEWS.find(v => v.id === state.viewId).hasSide) { els.mirrorBtn.click(); }
});

(async function start() {
  const params = new URLSearchParams(location.search);
  if (params.get('theme') === 'light' || params.get('theme') === 'dark') setTheme(params.get('theme'), false);
  else setTheme(currentTheme(), false);
  if (params.get('view') && VIEW_IDS.includes(params.get('view'))) state.viewId = params.get('view');
  if (params.get('side') === 'L') state.side = 'L';
  let carId = params.get('car');
  if (!carId) { try { carId = localStorage.getItem('vf:lastCar'); } catch (e) { /* ignore */ } }

  state.labelsAll = await Store.load('labels.json', {});
  startAI();
  renderStatus();
  await selectCar(carId || PRESET_CARS[0].id);
})();

// Keep the pinned studio exactly below the sticky top bar
(function syncTopbarHeight() {
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  const set = () => document.documentElement.style.setProperty('--topbar-h', bar.offsetHeight + 'px');
  set();
  new ResizeObserver(set).observe(bar);
})();
