/**
 * Data layer
 *  - Commons: photos of exactly one car model via `deepcat:"<category>"`
 *  - Store:   JSON files in data/ (saved by server.ps1), with localStorage as fallback
 */

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const COMMONS_PAGE = 50;     // API maximum for imageinfo per request
const MIN_WIDTH = 600;

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Retries network errors and 429/503 with backoff (Commons throttles bursts). */
async function fetchRetry(url, tries = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url);
      if (![429, 503].includes(res.status) || attempt >= tries) return res;
    } catch (e) {
      if (attempt >= tries) throw new Error('Wikimedia Commons is not reachable (no internet?)');
    }
    await sleep(800 * 2 ** (attempt - 1));
  }
}

function stripHtml(html) {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  return (doc.body.textContent || '').trim();
}

/**
 * One page of photos from a Commons category (incl. subcategories).
 * Returns { items, next } – next is the offset for the following page, or null.
 */
async function fetchCategoryPage(category, offset) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', origin: '*',
    generator: 'search', gsrnamespace: '6', gsrlimit: String(COMMONS_PAGE), gsroffset: String(offset),
    gsrsearch: `deepcat:"${category}" filetype:bitmap`,
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata',
    iiextmetadatafilter: 'LicenseShortName|Artist',
    iiurlwidth: '400',
  });
  const res = await fetchRetry(`${COMMONS_API}?${params}`);
  if (!res.ok) throw new Error(`Commons HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`Commons: ${data.error.info || data.error.code}`);

  const pages = Object.values((data.query && data.query.pages) || {}).sort((a, b) => a.index - b.index);
  const items = pages
    .filter(p => p.imageinfo && p.imageinfo[0])
    .map(p => {
      const ii = p.imageinfo[0];
      const meta = ii.extmetadata || {};
      return {
        key: p.title,
        title: p.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' '),
        thumb: ii.thumburl,
        url: ii.url,
        pageUrl: ii.descriptionurl,
        width: ii.width, height: ii.height, mime: ii.mime,
        license: (meta.LicenseShortName && meta.LicenseShortName.value) || '',
        author: stripHtml(meta.Artist && meta.Artist.value),
      };
    })
    .filter(i => i.thumb && /jpe?g|png|webp/i.test(i.mime) && i.width >= MIN_WIDTH && i.width >= i.height * 0.9);
    // ↑ portrait photos are almost never full exterior views

  const next = data.continue && data.continue.gsroffset != null ? data.continue.gsroffset : null;
  return { items, next };
}

const Store = {
  /** Loads data/<name>; falls back to localStorage (e.g. when opened without the server). */
  async load(name, fallback) {
    try {
      const res = await fetch(`data/${name}`, { cache: 'no-store' });
      if (res.ok) return await res.json();
    } catch (e) { /* no server */ }
    try {
      const s = localStorage.getItem('vf:' + name);
      if (s) return JSON.parse(s);
    } catch (e) { /* storage blocked */ }
    return fallback;
  },

  /** Saves to data/<name> through server.ps1, and to localStorage as a backup. */
  async save(name, obj) {
    const body = JSON.stringify(obj);
    try { localStorage.setItem('vf:' + name, body); } catch (e) { /* full/blocked */ }
    try {
      const res = await fetch(`api/save?file=${encodeURIComponent(name)}`, {
        method: 'POST', body, headers: { 'Content-Type': 'application/json' },
      });
      return res.ok;
    } catch (e) {
      return false;
    }
  },
};
