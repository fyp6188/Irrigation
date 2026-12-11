/**
 * Irrigation Tutorials — remote catalog (jsDelivr) + on-demand downloads in userData.
 * Videos never ship inside the Setup; app updates must not wipe this cache.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { URL, pathToFileURL } = require('url');

const CATALOG_REMOTE_URLS = [
  'https://cdn.jsdelivr.net/gh/fyp6188/Flag@main/Irrigation-tutorials.json',
  'https://cdn.jsdelivr.net/gh/fyp6188/Flag/Irrigation-tutorials.json',
];

const MAX_BYTES = 500 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const ALLOWED_HOST_PREFIXES = [
  'https://github.com/fyp6188/FIR/releases/download/',
  'https://github.com/fyp6188/Irrigation/releases/download/',
  'https://objects.githubusercontent.com/',
  /* GitHub release CDN (current redirect target) */
  'https://release-assets.githubusercontent.com/',
];

/** Extra CDN hostnames GitHub may use for release asset redirects. */
const ALLOWED_HOST_SUFFIXES = [
  '.githubusercontent.com',
];

let userDataRoot = null;
let catalogCache = null;
let onProgress = null;
/** @type {Map<string, number>} id → probed Content-Length */
const sizeProbeCache = new Map();
/** @type {Set<string>} */
const pausedIds = new Set();
/**
 * @type {Map<string, {
 *   abort: () => void,
 *   pause: () => void,
 *   bytesReceived: number,
 *   totalBytes: number,
 *   mode: 'pause' | 'stop' | null
 * }>}
 */
const activeDownloads = new Map();
/** Prevents double-start while download() is still awaiting catalog/size probe */
const startingIds = new Set();
const PROGRESS_THROTTLE_MS = 200;
/** @type {Map<string, { timer: ReturnType<typeof setTimeout> | null, last: object | null, lastSent: number }>} */
const progressThrottle = new Map();

function setUserDataPath(dir) {
  userDataRoot = dir || null;
}

function setProgressListener(fn) {
  onProgress = typeof fn === 'function' ? fn : null;
}

function bytesToMb(n) {
  const v = Number(n) || 0;
  return Math.round((v / (1024 * 1024)) * 10) / 10;
}

function progressFields(bytesReceived, totalBytes) {
  const received = Number(bytesReceived) || 0;
  const total = Number(totalBytes) || 0;
  const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
  return {
    bytesReceived: received,
    totalBytes: total,
    percent,
    receivedMb: bytesToMb(received),
    totalMb: bytesToMb(total),
  };
}

function flushProgress(id) {
  const entry = progressThrottle.get(id);
  if (!entry) return;
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (entry.last && onProgress) {
    try {
      onProgress(entry.last);
    } catch {
      // ignore
    }
    entry.lastSent = Date.now();
    entry.last = null;
  }
  progressThrottle.delete(id);
}

function emitProgress(payload) {
  if (!onProgress) return;
  const enriched = {
    ...payload,
    ...progressFields(payload.bytesReceived, payload.totalBytes),
  };
  const id = String(payload.id || '');
  const phase = String(payload.phase || '');
  const throttle = phase === 'downloading' || phase === 'verifying';

  if (!throttle) {
    flushProgress(id);
    try {
      onProgress(enriched);
    } catch {
      // ignore
    }
    return;
  }

  let entry = progressThrottle.get(id);
  if (!entry) {
    entry = { timer: null, last: null, lastSent: 0 };
    progressThrottle.set(id, entry);
  }
  entry.last = enriched;
  const now = Date.now();
  if (now - entry.lastSent >= PROGRESS_THROTTLE_MS) {
    entry.lastSent = now;
    entry.last = null;
    try {
      onProgress(enriched);
    } catch {
      // ignore
    }
    return;
  }
  if (!entry.timer) {
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (!entry.last || !onProgress) return;
      const next = entry.last;
      entry.last = null;
      entry.lastSent = Date.now();
      try {
        onProgress(next);
      } catch {
        // ignore
      }
    }, PROGRESS_THROTTLE_MS);
  }
}

function tutorialsRoot() {
  if (!userDataRoot) return null;
  return path.join(userDataRoot, 'tutorials');
}

function videosDir() {
  const root = tutorialsRoot();
  return root ? path.join(root, 'videos') : null;
}

function catalogCachePath() {
  const root = tutorialsRoot();
  return root ? path.join(root, 'catalog-cache.json') : null;
}

function indexPath() {
  const root = tutorialsRoot();
  return root ? path.join(root, 'index.json') : null;
}

function bundledCatalogPath() {
  return path.join(__dirname, 'data', 'Irrigation-tutorials.json');
}

function ensureDirs() {
  const root = tutorialsRoot();
  const vids = videosDir();
  if (!root || !vids) throw new Error('Tutorials userData path not set');
  fs.mkdirSync(vids, { recursive: true });
}

function coerceBool(value, defaultValue) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'no') return false;
  }
  return defaultValue;
}

function isUrlAllowed(url) {
  const href = String(url || '').trim();
  if (!/^https:\/\//i.test(href)) return false;
  const lower = href.toLowerCase();
  if (ALLOWED_HOST_PREFIXES.some((p) => lower.startsWith(p.toLowerCase()))) return true;
  try {
    const host = new URL(href).hostname.toLowerCase();
    return ALLOWED_HOST_SUFFIXES.some((suf) => host === suf.replace(/^\./, '') || host.endsWith(suf));
  } catch {
    return false;
  }
}

function normalizeFlags(raw) {
  const f = raw && typeof raw === 'object' ? raw : {};
  return {
    visible: coerceBool(f.visible, true),
    archived: coerceBool(f.archived, false),
    deleted: coerceBool(f.deleted, false),
    featured: coerceBool(f.featured, false),
    required: coerceBool(f.required, false),
  };
}

function normalizeHash(raw) {
  let h = String(raw || '').trim().toLowerCase();
  if (!h) return '';
  if (h.startsWith('sha256:')) h = h.slice(7);
  if (!/^[a-f0-9]{64}$/.test(h)) return '';
  return `sha256:${h}`;
}

function fileNameFromUrl(url) {
  try {
    const base = path.basename(new URL(url).pathname || '');
    return decodeURIComponent(base || '').slice(0, 200) || '';
  } catch {
    return '';
  }
}

function titleFromUrl(url) {
  const base = fileNameFromUrl(url).replace(/\.mp4$/i, '');
  return base.replace(/[_-]+/g, ' ').trim().slice(0, 200);
}

function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const url = String(raw.url || '').trim();
  if (!url || !isUrlAllowed(url)) return null;

  let id = String(raw.id || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .slice(0, 80);
  if (!id) {
    id = fileNameFromUrl(url)
      .replace(/\.mp4$/i, '')
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .slice(0, 80);
  }
  if (!id) return null;

  const title = String(raw.title || '').trim().slice(0, 200) || titleFromUrl(url) || id;
  const contentHash = normalizeHash(raw.contentHash);
  const sizeBytes = Math.max(0, Number(raw.sizeBytes) || 0);
  if (sizeBytes > MAX_BYTES) return null;
  return {
    id,
    title,
    titleUr: String(raw.titleUr || '').trim().slice(0, 200),
    description: String(raw.description || '').trim().slice(0, 500),
    url,
    fileName: fileNameFromUrl(url) || `${id}.mp4`,
    contentHash,
    sizeBytes,
    durationSec: Math.max(0, Number(raw.durationSec) || 0),
    sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : 100,
    flags: normalizeFlags(raw.flags),
  };
}

function normalizeCatalog(json) {
  const itemsIn = Array.isArray(json && json.items) ? json.items : [];
  const items = [];
  const seen = new Set();
  for (const raw of itemsIn) {
    const it = normalizeItem(raw);
    if (!it || seen.has(it.id)) continue;
    seen.add(it.id);
    items.push(it);
  }
  items.sort((a, b) => {
    if (!!b.flags.featured !== !!a.flags.featured) return b.flags.featured ? 1 : -1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.title.localeCompare(b.title);
  });
  return {
    catalogVersion: String((json && json.catalogVersion) || '').trim(),
    updatedAt: String((json && json.updatedAt) || '').trim(),
    items,
  };
}

function readJsonFile(file, fallback) {
  try {
    if (!file || !fs.existsSync(file)) return fallback;
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonFile(file, data) {
  ensureDirs();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readIndex() {
  const data = readJsonFile(indexPath(), {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function writeIndex(index) {
  writeJsonFile(indexPath(), index || {});
}

function videoFilePath(id) {
  const safe = String(id || '').replace(/[^a-zA-Z0-9._-]/g, '-');
  return path.join(videosDir(), `${safe}.mp4`);
}

function partFilePath(id) {
  return `${videoFilePath(id)}.part`;
}

function partSize(id) {
  try {
    const p = partFilePath(id);
    if (!fs.existsSync(p)) return 0;
    return fs.statSync(p).size || 0;
  } catch {
    return 0;
  }
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const parsed = new URL(url);
    const lib = parsed.protocol === 'http:' ? http : https;
    const req = lib.get(
      url,
      {
        headers: {
          'User-Agent': 'Irrigation-Tutorials',
          Accept: 'application/json',
        },
        timeout: FETCH_TIMEOUT_MS,
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          fetchJson(res.headers.location).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Catalog HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 2 * 1024 * 1024) {
            req.destroy();
            reject(new Error('Catalog too large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err);
          }
        });
        res.on('error', (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        });
      }
    );
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    req.on('timeout', () => {
      req.destroy();
      if (settled) return;
      settled = true;
      reject(new Error('Catalog fetch timed out'));
    });
  });
}

function probeContentLength(url) {
  return new Promise((resolve) => {
    if (!isUrlAllowed(url)) {
      resolve(0);
      return;
    }
    let settled = false;
    const finish = (n) => {
      if (settled) return;
      settled = true;
      resolve(Math.max(0, Number(n) || 0));
    };
    try {
      const parsed = new URL(url);
      const lib = parsed.protocol === 'http:' ? http : https;
      const req = lib.request(
        url,
        {
          method: 'HEAD',
          headers: { 'User-Agent': 'Irrigation-Tutorials' },
          timeout: 8000,
        },
        (res) => {
          if (
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location &&
            isUrlAllowed(res.headers.location)
          ) {
            res.resume();
            probeContentLength(res.headers.location).then(finish);
            return;
          }
          const len = Number(res.headers['content-length']) || 0;
          res.resume();
          finish(len);
        }
      );
      req.on('error', () => finish(0));
      req.on('timeout', () => {
        req.destroy();
        finish(0);
      });
      req.end();
    } catch {
      finish(0);
    }
  });
}

async function ensureSizeBytes(item) {
  if (item.sizeBytes > 0) return item.sizeBytes;
  if (sizeProbeCache.has(item.id)) return sizeProbeCache.get(item.id) || 0;
  const len = await probeContentLength(item.url);
  if (len > 0 && len <= MAX_BYTES) {
    sizeProbeCache.set(item.id, len);
    item.sizeBytes = len;
  }
  return item.sizeBytes || 0;
}

async function fetchBundledCatalog() {
  const json = readJsonFile(bundledCatalogPath(), null);
  if (!json) return null;
  return normalizeCatalog(json);
}

async function fetchRemoteCatalog() {
  let lastErr = null;
  for (const url of CATALOG_REMOTE_URLS) {
    try {
      const json = await fetchJson(url);
      return normalizeCatalog(json);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Catalog fetch failed');
}

function purgeDeletedAndOrphans(catalog) {
  ensureDirs();
  const index = readIndex();
  const keepIds = new Set();
  for (const it of catalog.items) {
    if (!it.flags.deleted) keepIds.add(it.id);
  }

  let changed = false;
  for (const id of Object.keys(index)) {
    const meta = catalog.items.find((x) => x.id === id);
    const shouldDelete = !meta || meta.flags.deleted || !keepIds.has(id);
    if (!shouldDelete) continue;
    const file = videoFilePath(id);
    const part = partFilePath(id);
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(part)) fs.unlinkSync(part);
    } catch {
      // ignore
    }
    delete index[id];
    changed = true;
  }

  try {
    const dir = videosDir();
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.mp4') || name.endsWith('.part')) continue;
      const id = name.replace(/\.mp4$/i, '');
      if (!keepIds.has(id)) {
        try {
          fs.unlinkSync(path.join(dir, name));
        } catch {
          // ignore
        }
        if (index[id]) {
          delete index[id];
          changed = true;
        }
      }
    }
  } catch {
    // ignore
  }

  if (changed) writeIndex(index);
}

async function fetchCatalog({ force } = {}) {
  ensureDirs();
  if (!force && catalogCache && Array.isArray(catalogCache.items)) {
    return catalogCache;
  }

  let catalog = null;
  let fromRemote = false;
  try {
    catalog = await fetchRemoteCatalog();
    fromRemote = true;
  } catch (err) {
    const disk = readJsonFile(catalogCachePath(), null);
    if (disk) {
      catalog = normalizeCatalog(disk);
    } else {
      catalog = (await fetchBundledCatalog()) || {
        catalogVersion: '',
        updatedAt: '',
        items: [],
      };
    }
    catalog._fetchError = err && err.message ? String(err.message) : String(err);
  }

  if (fromRemote) {
    try {
      writeJsonFile(catalogCachePath(), {
        catalogVersion: catalog.catalogVersion,
        updatedAt: catalog.updatedAt,
        items: catalog.items,
      });
    } catch {
      // ignore
    }
  }

  try {
    purgeDeletedAndOrphans(catalog);
  } catch (err) {
    console.warn('[tutorials] purge', err?.message || err);
  }

  catalogCache = catalog;
  return catalog;
}

function localStatusFor(item, index) {
  if (activeDownloads.has(item.id)) return 'downloading';
  if (pausedIds.has(item.id) || partSize(item.id) > 0) {
    const entry = index[item.id];
    const file = videoFilePath(item.id);
    let ready = false;
    try {
      ready = !!(entry && fs.existsSync(file));
    } catch {
      ready = false;
    }
    if (!ready && partSize(item.id) > 0) return 'paused';
  }
  const entry = index[item.id];
  const file = videoFilePath(item.id);
  let exists = false;
  try {
    exists = fs.existsSync(file);
  } catch {
    exists = false;
  }
  if (!exists || !entry) return 'missing';
  if (item.contentHash) {
    if (String(entry.contentHash || '') !== item.contentHash) return 'stale';
  } else if (String(entry.url || '') !== String(item.url || '')) {
    return 'stale';
  }
  return 'ready';
}

async function listForUi({ force } = {}) {
  const catalog = await fetchCatalog({ force: !!force });
  const index = readIndex();
  const rows = [];
  for (const item of catalog.items) {
    if (item.flags.deleted) continue;
    if (!item.flags.visible && !item.flags.archived) continue;
    await ensureSizeBytes(item);
    const status = localStatusFor(item, index);
    const dl = activeDownloads.get(item.id);
    const partial = partSize(item.id);
    const bytesReceived = dl
      ? dl.bytesReceived
      : status === 'paused'
        ? partial
        : status === 'ready'
          ? item.sizeBytes || (index[item.id] && index[item.id].sizeBytes) || 0
          : 0;
    const totalBytes = dl
      ? dl.totalBytes || item.sizeBytes || 0
      : item.sizeBytes || (index[item.id] && index[item.id].sizeBytes) || 0;
    const pf = progressFields(bytesReceived, totalBytes);
    rows.push({
      id: item.id,
      title: item.title,
      titleUr: item.titleUr,
      description: item.description,
      fileName: item.fileName,
      url: item.url,
      sizeBytes: item.sizeBytes || totalBytes || 0,
      sizeMb: bytesToMb(item.sizeBytes || totalBytes || 0),
      durationSec: item.durationSec,
      sortOrder: item.sortOrder,
      flags: { ...item.flags },
      status,
      contentHash: item.contentHash,
      bytesReceived: pf.bytesReceived,
      totalBytes: pf.totalBytes,
      percent: pf.percent,
      receivedMb: pf.receivedMb,
      totalMb: pf.totalMb,
    });
  }
  return {
    ok: true,
    catalogVersion: catalog.catalogVersion || '',
    updatedAt: catalog.updatedAt || '',
    fetchError: catalog._fetchError || '',
    items: rows,
  };
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(`sha256:${hash.digest('hex')}`));
  });
}

/**
 * Download or resume into destPath.
 * startAt > 0 ⇒ Range request + append write.
 * onAttach({ destroy }) lets pause/stop kill the socket immediately.
 */
function downloadToFile(
  url,
  destPath,
  { onData, shouldAbort, maxBytes, startAt = 0, onAttach } = {}
) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let received = Math.max(0, Number(startAt) || 0);
    let activeReq = null;
    let activeRes = null;
    let activeOut = null;

    const abortedError = () => Object.assign(new Error('Download aborted'), { code: 'ABORTED' });

    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const finishResolve = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const destroyIO = () => {
      try {
        if (activeRes && typeof activeRes.unpipe === 'function' && activeOut) {
          activeRes.unpipe(activeOut);
        }
      } catch {
        // ignore
      }
      try {
        if (activeReq) activeReq.destroy();
      } catch {
        // ignore
      }
      try {
        if (activeRes) activeRes.destroy();
      } catch {
        // ignore
      }
      try {
        if (activeOut) activeOut.destroy();
      } catch {
        // ignore
      }
    };

    /* Must settle promise — stream.destroy() alone often emits neither error nor finish */
    const requestAbort = () => {
      destroyIO();
      finishReject(abortedError());
    };

    if (typeof onAttach === 'function') {
      onAttach({ destroy: requestAbort });
    }

    if (shouldAbort && shouldAbort()) {
      requestAbort();
      return;
    }

    const parsed = new URL(url);
    const lib = parsed.protocol === 'http:' ? http : https;
    const headers = { 'User-Agent': 'Irrigation-Tutorials' };
    if (startAt > 0) headers.Range = `bytes=${startAt}-`;

    const req = lib.get(
      url,
      {
        headers,
        timeout: DOWNLOAD_TIMEOUT_MS,
      },
      (res) => {
        activeRes = res;
        res.on('error', (err) => {
          if (shouldAbort && shouldAbort()) {
            finishReject(abortedError());
            return;
          }
          finishReject(err);
        });
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          isUrlAllowed(res.headers.location)
        ) {
          res.resume();
          downloadToFile(res.headers.location, destPath, {
            onData,
            shouldAbort,
            maxBytes,
            startAt,
            onAttach,
          })
            .then(finishResolve)
            .catch(finishReject);
          return;
        }
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          !isUrlAllowed(res.headers.location)
        ) {
          res.resume();
          finishReject(new Error('Redirect host not allowed'));
          return;
        }

        const isPartial = res.statusCode === 206;
        const isOk = res.statusCode === 200;
        if (!isPartial && !isOk) {
          res.resume();
          finishReject(new Error(`Download failed HTTP ${res.statusCode}`));
          return;
        }

        /* Server ignored Range — restart from scratch */
        if (startAt > 0 && isOk) {
          res.resume();
          try {
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
          } catch {
            // ignore
          }
          downloadToFile(url, destPath, {
            onData,
            shouldAbort,
            maxBytes,
            startAt: 0,
            onAttach,
          })
            .then(finishResolve)
            .catch(finishReject);
          return;
        }

        if (shouldAbort && shouldAbort()) {
          res.resume();
          requestAbort();
          return;
        }

        let total = 0;
        if (isPartial) {
          const cr = String(res.headers['content-range'] || '');
          const m = cr.match(/\/(\d+)\s*$/);
          total = m ? Number(m[1]) || 0 : startAt + (Number(res.headers['content-length']) || 0);
        } else {
          total = Number(res.headers['content-length']) || 0;
        }
        if (total && maxBytes && total > maxBytes) {
          res.resume();
          finishReject(new Error('File exceeds size limit'));
          return;
        }

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        const out = fs.createWriteStream(destPath, startAt > 0 ? { flags: 'a' } : undefined);
        activeOut = out;
        if (onData) onData(received, total);

        res.on('data', (chunk) => {
          if (shouldAbort && shouldAbort()) {
            requestAbort();
            return;
          }
          received += chunk.length;
          if (maxBytes && received > maxBytes) {
            destroyIO();
            finishReject(new Error('File exceeds size limit'));
            return;
          }
          if (onData) onData(received, total);
        });
        res.pipe(out);
        out.on('finish', () => {
          out.close(() => {
            if (shouldAbort && shouldAbort()) {
              finishReject(abortedError());
              return;
            }
            finishResolve({ path: destPath, bytesReceived: received, totalBytes: total });
          });
        });
        out.on('error', (err) => {
          if (shouldAbort && shouldAbort()) {
            finishReject(abortedError());
            return;
          }
          finishReject(err);
        });
        out.on('close', () => {
          if (!settled && shouldAbort && shouldAbort()) {
            finishReject(abortedError());
          }
        });
      }
    );
    activeReq = req;
    req.on('error', (err) => {
      if (shouldAbort && shouldAbort()) {
        finishReject(abortedError());
        return;
      }
      finishReject(err);
    });
    req.on('timeout', () => {
      destroyIO();
      finishReject(new Error('Download timed out'));
    });
  });
}

async function download(id, { resume = false } = {}) {
  const safeId = String(id || '').trim();
  if (!safeId) return { ok: false, error: 'Missing id' };
  if (activeDownloads.has(safeId) || startingIds.has(safeId)) {
    return { ok: false, error: 'Already downloading' };
  }
  startingIds.add(safeId);
  try {
    return await downloadInner(safeId, { resume });
  } finally {
    startingIds.delete(safeId);
  }
}

async function downloadInner(id, { resume = false } = {}) {
  const catalog = await fetchCatalog({ force: false });
  const item = catalog.items.find((x) => x.id === id);
  if (!item || item.flags.deleted) {
    return { ok: false, error: 'Tutorial not found' };
  }
  if (!item.flags.visible && !item.flags.archived) {
    return { ok: false, error: 'Tutorial not available' };
  }
  if (!isUrlAllowed(item.url)) {
    return { ok: false, error: 'URL not allowed' };
  }
  if (activeDownloads.has(id)) {
    return { ok: false, error: 'Already downloading' };
  }

  ensureDirs();
  await ensureSizeBytes(item);
  const part = partFilePath(id);
  const finalPath = videoFilePath(id);
  let startAt = 0;
  if (resume) {
    startAt = partSize(id);
  } else {
    try {
      if (fs.existsSync(part)) fs.unlinkSync(part);
    } catch {
      // ignore
    }
    startAt = 0;
  }

  pausedIds.delete(id);
  let abortMode = null; // 'pause' | 'stop'
  let destroyActive = null;
  let resolveDone = null;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const handle = {
    abort: () => {
      abortMode = abortMode || 'stop';
      if (typeof destroyActive === 'function') destroyActive();
    },
    pause: () => {
      abortMode = 'pause';
      if (typeof destroyActive === 'function') destroyActive();
    },
    bytesReceived: startAt,
    totalBytes: item.sizeBytes || 0,
    mode: null,
    done,
  };
  activeDownloads.set(id, handle);
  emitProgress({
    id,
    phase: 'downloading',
    bytesReceived: startAt,
    totalBytes: handle.totalBytes,
  });

  try {
    const result = await downloadToFile(item.url, part, {
      startAt,
      maxBytes: item.sizeBytes > 0 ? Math.min(Math.max(item.sizeBytes * 2, item.sizeBytes + 1024), MAX_BYTES) : MAX_BYTES,
      shouldAbort: () => !!abortMode,
      onAttach: ({ destroy }) => {
        destroyActive = destroy;
      },
      onData: (received, total) => {
        handle.bytesReceived = received;
        handle.totalBytes = total || handle.totalBytes || item.sizeBytes || 0;
        if (handle.totalBytes > 0) {
          sizeProbeCache.set(id, handle.totalBytes);
          item.sizeBytes = handle.totalBytes;
        }
        emitProgress({
          id,
          phase: 'downloading',
          bytesReceived: received,
          totalBytes: handle.totalBytes,
        });
      },
    });

    if (abortMode === 'pause') {
      pausedIds.add(id);
      emitProgress({
        id,
        phase: 'paused',
        bytesReceived: handle.bytesReceived,
        totalBytes: handle.totalBytes,
      });
      return { ok: true, id, status: 'paused', paused: true };
    }
    if (abortMode === 'stop') {
      try {
        if (fs.existsSync(part)) fs.unlinkSync(part);
      } catch {
        // ignore
      }
      pausedIds.delete(id);
      emitProgress({
        id,
        phase: 'stopped',
        bytesReceived: 0,
        totalBytes: handle.totalBytes,
      });
      return { ok: true, id, status: 'missing', stopped: true };
    }

    if (result.bytesReceived > MAX_BYTES) {
      throw new Error('File exceeds size limit');
    }
    if (item.sizeBytes > 0 && result.bytesReceived > 0) {
      const delta = Math.abs(result.bytesReceived - item.sizeBytes);
      if (item.sizeBytes >= 1024 && delta > item.sizeBytes * 0.25 && delta > 5 * 1024 * 1024) {
        throw new Error('Downloaded size does not match catalog');
      }
    }

    emitProgress({
      id,
      phase: 'verifying',
      bytesReceived: result.bytesReceived,
      totalBytes: handle.totalBytes || result.totalBytes,
    });

    const hash = await sha256File(part);
    if (item.contentHash && hash !== item.contentHash) {
      throw new Error('Hash mismatch — file may be corrupt or replaced');
    }

    try {
      if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    } catch {
      // ignore
    }
    fs.renameSync(part, finalPath);
    pausedIds.delete(id);

    const index = readIndex();
    index[id] = {
      contentHash: hash,
      url: item.url,
      fileName: item.fileName,
      file: path.join('videos', `${id}.mp4`),
      sizeBytes: result.bytesReceived || item.sizeBytes || 0,
      downloadedAt: Date.now(),
    };
    writeIndex(index);

    emitProgress({
      id,
      phase: 'ready',
      bytesReceived: result.bytesReceived,
      totalBytes: handle.totalBytes || result.bytesReceived,
    });
    return { ok: true, id, status: 'ready' };
  } catch (err) {
    const aborted = err && (err.code === 'ABORTED' || /abort/i.test(String(err.message || '')));
    if (aborted && abortMode === 'pause') {
      pausedIds.add(id);
      emitProgress({
        id,
        phase: 'paused',
        bytesReceived: handle.bytesReceived,
        totalBytes: handle.totalBytes,
      });
      return { ok: true, id, status: 'paused', paused: true };
    }
    if (aborted && abortMode === 'stop') {
      try {
        if (fs.existsSync(part)) fs.unlinkSync(part);
      } catch {
        // ignore
      }
      pausedIds.delete(id);
      emitProgress({
        id,
        phase: 'stopped',
        bytesReceived: 0,
        totalBytes: handle.totalBytes,
      });
      return { ok: true, id, status: 'missing', stopped: true };
    }
    /* Unexpected error: keep .part so user can resume */
    if (partSize(id) > 0) pausedIds.add(id);
    emitProgress({
      id,
      phase: 'error',
      error: err && err.message ? String(err.message) : String(err),
      bytesReceived: handle.bytesReceived,
      totalBytes: handle.totalBytes,
    });
    return {
      ok: false,
      error: err && err.message ? String(err.message) : String(err),
      status: partSize(id) > 0 ? 'paused' : 'missing',
    };
  } finally {
    activeDownloads.delete(id);
    if (typeof resolveDone === 'function') resolveDone();
  }
}

async function waitDownloadDone(handle, ms = 10000) {
  if (!handle || !handle.done) return;
  let timer = null;
  try {
    await Promise.race([
      handle.done,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Download abort timed out')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function pauseDownload(id) {
  const safeId = String(id || '').trim();
  const handle = activeDownloads.get(safeId);
  if (!handle) return { ok: false, error: 'Not downloading' };
  handle.mode = 'pause';
  handle.pause();
  try {
    await waitDownloadDone(handle);
  } catch {
    activeDownloads.delete(safeId);
  }
  return { ok: true };
}

async function stopDownload(id) {
  const safeId = String(id || '').trim();
  const handle = activeDownloads.get(safeId);
  if (handle) {
    handle.mode = 'stop';
    handle.abort();
    try {
      await waitDownloadDone(handle);
    } catch {
      activeDownloads.delete(safeId);
    }
    return { ok: true };
  }
  /* Not active — clear partial */
  try {
    const part = partFilePath(safeId);
    if (fs.existsSync(part)) fs.unlinkSync(part);
  } catch {
    // ignore
  }
  pausedIds.delete(safeId);
  emitProgress({ id: safeId, phase: 'stopped', bytesReceived: 0, totalBytes: 0 });
  return { ok: true, cleared: true };
}

function cancelDownload(id) {
  return stopDownload(id);
}

async function resumeDownload(id) {
  const safeId = String(id || '').trim();
  const existing = activeDownloads.get(safeId);
  if (existing) {
    /* Clear a stuck/hung transfer before starting again */
    existing.mode = 'pause';
    existing.pause();
    try {
      await waitDownloadDone(existing);
    } catch {
      activeDownloads.delete(safeId);
    }
  }
  return download(safeId, { resume: true });
}

function getFileUrl(id) {
  const catalog = catalogCache || readJsonFile(catalogCachePath(), null);
  const normalized = catalog ? normalizeCatalog(catalog) : { items: [] };
  const item = normalized.items.find((x) => x.id === id);
  if (item && item.flags.deleted) {
    return { ok: false, error: 'Deleted' };
  }
  const index = readIndex();
  const entry = index[id];
  const file = videoFilePath(id);
  if (!entry || !fs.existsSync(file)) {
    return { ok: false, error: 'Not downloaded' };
  }
  if (item && item.contentHash && entry.contentHash !== item.contentHash) {
    return { ok: false, error: 'Stale — re-download required', stale: true };
  }
  if (item && !item.contentHash && String(entry.url || '') !== String(item.url || '')) {
    return { ok: false, error: 'Stale — re-download required', stale: true };
  }
  return {
    ok: true,
    url: pathToFileURL(file).href,
    path: file,
    fileName: (item && item.fileName) || (entry && entry.fileName) || path.basename(file),
    remoteUrl: (item && item.url) || entry.url || '',
  };
}

function getLocalPath(id) {
  const info = getFileUrl(id);
  if (!info.ok) return info;
  return { ok: true, path: info.path, fileName: info.fileName, remoteUrl: info.remoteUrl };
}

function exportVideo(id, destPath) {
  const info = getLocalPath(id);
  if (!info.ok) return info;
  const dest = String(destPath || '').trim();
  if (!dest) return { ok: false, error: 'Missing destination' };
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(info.path, dest);
    return { ok: true, path: dest, fileName: info.fileName };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

async function deleteLocal(id) {
  const safeId = String(id || '').trim();
  if (!safeId) return { ok: false, error: 'Missing id' };
  if (activeDownloads.has(safeId) || startingIds.has(safeId)) {
    await stopDownload(safeId);
  }
  ensureDirs();
  const file = videoFilePath(safeId);
  const part = partFilePath(safeId);
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
  try {
    if (fs.existsSync(part)) fs.unlinkSync(part);
  } catch {
    // ignore
  }
  pausedIds.delete(safeId);
  const index = readIndex();
  if (index[safeId]) {
    delete index[safeId];
    writeIndex(index);
  }
  emitProgress({ id: safeId, phase: 'removed', bytesReceived: 0, totalBytes: 0 });
  return { ok: true };
}

module.exports = {
  CATALOG_REMOTE_URLS,
  setUserDataPath,
  setProgressListener,
  fetchCatalog,
  listForUi,
  download,
  resumeDownload,
  pauseDownload,
  stopDownload,
  cancelDownload,
  getFileUrl,
  getLocalPath,
  exportVideo,
  deleteLocal,
};
