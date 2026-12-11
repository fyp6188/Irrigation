const os = require('os');
const fs = require('fs');
const path = require('path');
const { initializeApp, getApps } = require('firebase/app');
const {
  getFirestore,
  doc,
  setDoc,
  updateDoc,
  getDoc,
  serverTimestamp,
  deleteField,
} = require('firebase/firestore');
const { randomBytes } = require('crypto');
const firebaseConfig = require('./firebase-config');
const { isFirebaseConfigured } = require('./firebase-config');
const { readPowerStatus } = require('./power-status');

function readSystemName() {
  return String(os.hostname() || '').trim();
}

/** Friendly Windows label for extension list, e.g. "Windows 7". */
function readWindowsLabel() {
  if (process.platform !== 'win32') {
    return process.platform === 'darwin' ? 'macOS' : 'Linux';
  }
  const parts = String(os.release() || '')
    .split('.')
    .map((p) => parseInt(p, 10) || 0);
  const major = parts[0] || 0;
  const minor = parts[1] || 0;
  const build = parts[2] || 0;
  if (major === 6 && minor === 1) return 'Windows 7';
  if (major === 6 && minor === 2) return 'Windows 8';
  if (major === 6 && minor === 3) return 'Windows 8.1';
  if (major >= 10) {
    return build >= 22000 ? 'Windows 11' : 'Windows 10';
  }
  return 'Windows';
}

/** Hard cap: ≤50 Firestore writes per host per UTC day (incl. heartbeat). */
const MAX_WRITES_PER_HOST_PER_DAY = 50;
/** ~30 min → 48 heartbeats/day; leave room for register / stop / rare events. */
const HEARTBEAT_MS = Math.floor(86_400_000 / 48);
/** Mining no longer does separate timed writes — piggybacks on heartbeat. */

let userDataRoot = null;
let db = null;
let heartbeatTimer = null;
let lastHeartbeatOkAt = 0;
let lastMiningPublishAt = 0;
let lastMiningPublishKey = '';
/** @type {{ hostId: string, orgId: string, exitPublicIp: string, publicIp: string, port: number|null, name: string, appVersion?: string } | null} */
let active = null;
let tunnelConnected = true;
/** @type {{ sessionId: string, hostId: string } | null} */
let clientSession = null;
/** Advisory capacity published on register/heartbeat (local proxy is authority). */
let capacitySnapshot = { activeClients: 0, maxClients: 5, slotsFree: 5 };

function setCapacitySnapshot(snap) {
  const activeClients = Math.max(0, Number(snap?.activeClients) || 0);
  const maxClients = Math.max(1, Number(snap?.maxClients) || 5);
  capacitySnapshot = {
    activeClients,
    maxClients,
    slotsFree: Math.max(0, maxClients - activeClients),
  };
}

function capacityFields() {
  return {
    activeClients: capacitySnapshot.activeClients,
    maxClients: capacitySnapshot.maxClients,
    slotsFree: capacitySnapshot.slotsFree,
  };
}

function setUserDataPath(dir) {
  userDataRoot = dir || null;
}

function budgetFilePath() {
  if (!userDataRoot) return null;
  return path.join(userDataRoot, 'firestore-write-budget.json');
}

function utcDayKey() {
  return new Date().toISOString().slice(0, 10);
}

function loadBudget() {
  const file = budgetFilePath();
  const day = utcDayKey();
  if (!file) return { day, count: 0 };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && raw.day === day && Number.isFinite(Number(raw.count))) {
      return { day, count: Math.max(0, Math.floor(Number(raw.count))) };
    }
  } catch {
    // ignore
  }
  return { day, count: 0 };
}

function saveBudget(budget) {
  const file = budgetFilePath();
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ day: budget.day, count: budget.count }, null, 0),
      'utf8'
    );
  } catch (err) {
    console.warn('[registry] save write budget', err.message || err);
  }
}

/** Reserve one write. Caller must call releaseWriteSlot() if the RPC fails. */
function consumeWriteSlot(reason) {
  const budget = loadBudget();
  if (budget.day !== utcDayKey()) {
    budget.day = utcDayKey();
    budget.count = 0;
  }
  if (budget.count >= MAX_WRITES_PER_HOST_PER_DAY) {
    console.warn(
      `[registry] write budget exhausted (${MAX_WRITES_PER_HOST_PER_DAY}/day) — skip ${reason || 'write'}`
    );
    return false;
  }
  budget.count += 1;
  saveBudget(budget);
  return true;
}

/**
 * Critical writes (tunnel endpoint republish) may proceed even when daily budget
 * is exhausted so clients are not stranded on a stale/offline-looking host.
 */
function consumeWriteSlotCritical(reason) {
  if (consumeWriteSlot(reason)) return true;
  console.warn(
    `[registry] CRITICAL write allowed over budget (${reason || 'critical'}) — clients need live endpoint`
  );
  return true;
}

function releaseWriteSlot() {
  const budget = loadBudget();
  if (budget.day !== utcDayKey()) return;
  if (budget.count > 0) {
    budget.count -= 1;
    saveBudget(budget);
  }
}

function writesRemainingToday() {
  const budget = loadBudget();
  if (budget.day !== utcDayKey()) return MAX_WRITES_PER_HOST_PER_DAY;
  return Math.max(0, MAX_WRITES_PER_HOST_PER_DAY - budget.count);
}

function getDb() {
  if (!isFirebaseConfigured(firebaseConfig)) {
    throw new Error(
      'Firebase is not configured. Edit desktop/WindowsLegacy/firebase-config.js with your Firebase web app keys (see README).'
    );
  }
  if (!db) {
    const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
    db = getFirestore(app);
  }
  return db;
}

/** Flat fleet doc: systems/{hostId} */
function systemRef(hostId) {
  return doc(getDb(), 'systems', hostId);
}

function sessionRef(hostId, sessionId) {
  return doc(getDb(), 'systems', hostId, 'sessions', sessionId);
}

function powerFields(power) {
  const p = power || {
    hasBattery: false,
    batteryLevel: null,
    batteryCharging: true,
    powerLabel: 'Desktop',
  };
  const fields = {
    hasBattery: !!p.hasBattery,
    batteryCharging: !!p.batteryCharging,
    powerLabel: p.powerLabel || (p.hasBattery ? '' : 'Desktop'),
  };
  if (p.batteryLevel == null || Number.isNaN(Number(p.batteryLevel))) {
    fields.batteryLevel = deleteField();
  } else {
    fields.batteryLevel = Math.max(0, Math.min(100, Math.round(Number(p.batteryLevel))));
  }
  return fields;
}

/** @type {{ miningEnabled: boolean, miningState: string } | null} */
let miningSnapshot = null;
/** Optional () => { enabled, state } */
let miningProvider = null;

function setMiningProvider(fn) {
  miningProvider = typeof fn === 'function' ? fn : null;
}

function readMiningFields() {
  let src = miningSnapshot;
  if (miningProvider) {
    try {
      const s = miningProvider();
      if (s) {
        src = {
          miningEnabled: !!s.enabled,
          miningState: String(s.state || (s.enabled ? '…' : 'Off')),
          miningLastError: s.lastError ? String(s.lastError).slice(0, 200) : '',
          miningWalletTail: s.walletTail ? String(s.walletTail) : '',
          miningWallet: s.wallet ? String(s.wallet) : '',
          miningPool: s.pool ? String(s.pool) : '',
          miningPoolLabel: s.poolLabel ? String(s.poolLabel) : '',
          miningPoolUrl: s.poolUrl ? String(s.poolUrl) : '',
          miningWorker: s.worker ? String(s.worker) : '',
          miningHashrate: s.hashrate ? String(s.hashrate) : '',
        };
        miningSnapshot = src;
      }
    } catch {
      // keep last snapshot
    }
  }
  if (!src) {
    return {
      miningEnabled: false,
      miningState: 'Off',
      miningLastError: '',
      miningWalletTail: '',
      miningWallet: '',
      miningPool: '',
      miningPoolLabel: '',
      miningPoolUrl: '',
      miningWorker: '',
      miningHashrate: '',
    };
  }
  return {
    miningEnabled: !!src.miningEnabled,
    miningState: String(src.miningState || 'Off'),
    miningLastError: src.miningLastError ? String(src.miningLastError).slice(0, 200) : '',
    miningWalletTail: src.miningWalletTail ? String(src.miningWalletTail) : '',
    miningWallet: src.miningWallet ? String(src.miningWallet) : '',
    miningPool: src.miningPool ? String(src.miningPool) : '',
    miningPoolLabel: src.miningPoolLabel ? String(src.miningPoolLabel) : '',
    miningPoolUrl: src.miningPoolUrl ? String(src.miningPoolUrl) : '',
    miningWorker: src.miningWorker ? String(src.miningWorker) : '',
    miningHashrate: src.miningHashrate ? String(src.miningHashrate) : '',
  };
}

function miningStateKey(fields) {
  // Hashrate excluded — changes too often for the daily write budget.
  return [
    fields.miningEnabled ? '1' : '0',
    fields.miningState || '',
    fields.miningLastError || '',
    fields.miningPool || '',
    fields.miningWorker || '',
  ].join('|');
}

async function publishMiningStatus(status) {
  if (status) {
    miningSnapshot = {
      miningEnabled: !!status.enabled,
      miningState: String(status.state || (status.enabled ? '…' : 'Off')),
      miningLastError: status.lastError ? String(status.lastError).slice(0, 200) : '',
      miningWalletTail: status.walletTail ? String(status.walletTail) : '',
      miningWallet: status.wallet ? String(status.wallet) : '',
      miningPool: status.pool ? String(status.pool) : '',
      miningPoolLabel: status.poolLabel ? String(status.poolLabel) : '',
      miningPoolUrl: status.poolUrl ? String(status.poolUrl) : '',
      miningWorker: status.worker ? String(status.worker) : '',
      miningHashrate: status.hashrate ? String(status.hashrate) : '',
    };
  }
  // Mining fields ride the next heartbeat — no extra Firestore writes.
  if (!active) return;
  const fields = readMiningFields();
  lastMiningPublishKey = miningStateKey(fields);
}

async function registerHost({
  orgId,
  hostId,
  name,
  publicIp,
  port,
  token,
  exitPublicIp,
  tunnel,
  power,
  mining,
  appVersion,
  tunnelGen,
  endpointChangedAt,
}) {
  if (!hostId) throw new Error('hostId is required');

  tunnelConnected = true;

  const hostName = name || 'Irrigation Host';
  const now = Date.now();
  const version = String(appVersion || '').trim();
  const powerSnapshot = power || (await readPowerStatus());
  if (mining) {
    miningSnapshot = {
      miningEnabled: !!mining.enabled,
      miningState: String(mining.state || (mining.enabled ? '…' : 'Off')),
      miningLastError: mining.lastError ? String(mining.lastError).slice(0, 200) : '',
      miningWalletTail: mining.walletTail ? String(mining.walletTail) : '',
      miningWallet: mining.wallet ? String(mining.wallet) : '',
      miningPool: mining.pool ? String(mining.pool) : '',
      miningPoolLabel: mining.poolLabel ? String(mining.poolLabel) : '',
      miningPoolUrl: mining.poolUrl ? String(mining.poolUrl) : '',
      miningWorker: mining.worker ? String(mining.worker) : '',
      miningHashrate: mining.hashrate ? String(mining.hashrate) : '',
    };
  }
  const miningFields = readMiningFields();
  const resolvedOrgId = orgId && String(orgId).length >= 16 ? String(orgId) : '';

  const payload = {
    name: hostName,
    systemName: readSystemName(),
    windowsLabel: readWindowsLabel(),
    orgId: resolvedOrgId,
    publicIp: publicIp || '',
    port: Number(port),
    token: token || '',
    exitPublicIp: exitPublicIp || '',
    tunnel: !!tunnel,
    online: true,
    /** Marks Electron-22 / Win7–8.1 builds in the extension list */
    channel: 'legacy',
    desktopOs: 'win7-8-8.1',
    updatedAt: now,
    updatedAtServer: serverTimestamp(),
    ...powerFields(powerSnapshot),
    ...miningFields,
  };
  if (version) payload.appVersion = version;
  if (tunnelGen != null && Number.isFinite(Number(tunnelGen))) {
    payload.tunnelGen = Number(tunnelGen);
  }
  if (endpointChangedAt != null && Number.isFinite(Number(endpointChangedAt))) {
    payload.endpointChangedAt = Number(endpointChangedAt);
  }
  Object.assign(payload, capacityFields());

  const critical = endpointChangedAt != null || !active;
  const reserved = critical
    ? consumeWriteSlotCritical('registerHost')
    : consumeWriteSlot('registerHost');
  if (!reserved) {
    throw new Error(
      `Firebase write budget exhausted (${MAX_WRITES_PER_HOST_PER_DAY}/day on this host). Try again tomorrow UTC, or raise the limit.`
    );
  }

  try {
    await setDoc(systemRef(hostId), payload, { merge: true });
  } catch (err) {
    releaseWriteSlot();
    ensureHeartbeat();
    throw err;
  }

  active = {
    orgId: resolvedOrgId,
    hostId,
    exitPublicIp: exitPublicIp || '',
    publicIp: publicIp || '',
    port: Number(port) || null,
    name: hostName,
    appVersion: version || '',
  };

  lastMiningPublishKey = miningStateKey(miningFields);
  lastMiningPublishAt = now;
  lastHeartbeatOkAt = now;
  ensureHeartbeat();
  // Immediate second heartbeat skipped — register already refreshed updatedAt.

  return payload;
}

async function updateHostDisplayName(name) {
  const hostName = String(name || '').trim();
  if (!hostName) {
    throw new Error('Name is required');
  }
  if (!active) {
    return { ok: true, name: hostName, published: false };
  }
  if (!consumeWriteSlot('updateHostDisplayName')) {
    active.name = hostName;
    return { ok: true, name: hostName, published: false, budgetExhausted: true };
  }
  const now = Date.now();
  active.name = hostName;
  try {
    await updateDoc(systemRef(active.hostId), {
      name: hostName,
      updatedAt: now,
      updatedAtServer: serverTimestamp(),
    });
  } catch (err) {
    releaseWriteSlot();
    throw err;
  }
  return { ok: true, name: hostName, published: true };
}

function setTunnelConnected(connected) {
  tunnelConnected = !!connected;
}

async function markOffline() {
  if (!active) return;
  if (!consumeWriteSlot('markOffline')) return;
  const now = Date.now();
  try {
    await updateDoc(systemRef(active.hostId), {
      online: false,
      updatedAt: now,
      updatedAtServer: serverTimestamp(),
    });
  } catch (err) {
    releaseWriteSlot();
    throw err;
  }
}

async function heartbeat() {
  if (!active) return;
  if (!consumeWriteSlot('heartbeat')) return;
  const now = Date.now();
  const power = await readPowerStatus();
  const miningFields = readMiningFields();
  try {
    await updateDoc(systemRef(active.hostId), {
      online: true,
      tunnel: !!tunnelConnected,
      systemName: readSystemName(),
      windowsLabel: readWindowsLabel(),
      channel: 'legacy',
      name: active.name || undefined,
      orgId: active.orgId || '',
      appVersion: active.appVersion || '',
      updatedAt: now,
      updatedAtServer: serverTimestamp(),
      ...powerFields(power),
      ...miningFields,
      ...capacityFields(),
    });
  } catch (err) {
    releaseWriteSlot();
    throw err;
  }
  lastMiningPublishKey = miningStateKey(miningFields);
  lastMiningPublishAt = now;
  lastHeartbeatOkAt = Date.now();
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function ensureHeartbeat() {
  if (!active) return false;
  if (heartbeatTimer) return true;
  heartbeatTimer = setInterval(() => {
    heartbeat().catch((err) => console.error('[registry] heartbeat', err.message));
  }, HEARTBEAT_MS);
  return true;
}

function watchdogHeartbeat() {
  if (!active) return { ok: false, reason: 'inactive' };
  ensureHeartbeat();
  const age = lastHeartbeatOkAt ? Date.now() - lastHeartbeatOkAt : Infinity;
  if (age > HEARTBEAT_MS * 2.5) {
    heartbeat().catch((err) => console.error('[registry] watchdog heartbeat', err.message));
    return { ok: true, kicked: true, age };
  }
  return { ok: true, kicked: false, age: Number.isFinite(age) ? age : null };
}

async function unregister() {
  stopHeartbeat();
  tunnelConnected = true;
  clientSession = null;
  if (!active) return;
  const { hostId } = active;
  active = null;
  if (!consumeWriteSlot('unregister')) return;
  try {
    await Promise.race([
      updateDoc(systemRef(hostId), {
        online: false,
        tunnel: false,
        updatedAt: Date.now(),
        updatedAtServer: serverTimestamp(),
        token: '',
        activeClients: 0,
        maxClients: capacitySnapshot.maxClients || 5,
        slotsFree: capacitySnapshot.maxClients || 5,
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('unregister timeout')), 4000)
      ),
    ]);
  } catch (err) {
    releaseWriteSlot();
    console.error('[registry] unregister', err.message);
  }
}

/**
 * Session docs disabled (Spark budget). Local proxy enforces 5-client cap.
 * Kept as no-op API for older main.js call sites.
 */
async function noteClientConnect({ clientIp } = {}) {
  if (!active) return null;
  void clientIp;
  clientSession = {
    sessionId: 'local',
    hostId: active.hostId,
  };
  return clientSession;
}

async function noteClientDisconnect() {
  clientSession = null;
}

/**
 * Legacy uses a separate Firestore doc so Win10+ Irrigation-Setup never
 * gets downloaded onto Electron 22 / Win7 installs.
 * Also separate from Power FIR docs on shared Firebase.
 */
const DESKTOP_RELEASE_DOC = 'irrigationDesktopReleaseLegacy';

async function fetchConfigReleaseDoc(docId) {
  if (!isFirebaseConfigured(firebaseConfig)) {
    return null;
  }
  try {
    const snap = await getDoc(doc(getDb(), 'config', docId));
    if (!snap.exists()) return null;
    return snap.data() || null;
  } catch (err) {
    console.warn('[registry] fetchConfigReleaseDoc', docId, err.message || err);
    return null;
  }
}

async function fetchDesktopRelease() {
  return fetchConfigReleaseDoc(DESKTOP_RELEASE_DOC);
}

const SETUP_CACHE_MS = 5 * 60 * 60 * 1000;
const SETUP_DEFAULTS = {
  win10: {
    version: '1.0.1',
    setupUrl:
      'https://github.com/fyp6188/Irrigation/releases/download/win-v1.0.1/Irrigation-Setup-1.0.1.exe',
  },
  legacy: {
    version: '1.0.1',
    setupUrl:
      'https://github.com/fyp6188/Irrigation/releases/download/legacy-v1.0.1/Irrigation-Legacy-Setup-1.0.1-x64.exe',
  },
};

function setupCacheFile() {
  if (!userDataRoot) return null;
  return path.join(userDataRoot, 'setup-downloads-cache-irrigation.json');
}

function normalizeSetupEntry(raw, fallback) {
  const version = String(raw?.version || fallback.version || '')
    .trim()
    .replace(/^v/i, '');
  let setupUrl = String(raw?.setupUrl || '').trim();
  if (!setupUrl) setupUrl = fallback.setupUrl;
  return {
    version: version || fallback.version,
    setupUrl,
    enabled: raw?.enabled !== false,
    notes: raw?.notes ? String(raw.notes) : '',
  };
}

function readSetupCache() {
  const file = setupCacheFile();
  if (!file) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return raw;
  } catch {
    return null;
  }
}

function writeSetupCache(cache) {
  const file = setupCacheFile();
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cache), 'utf8');
  } catch (err) {
    console.warn('[registry] setup cache write', err.message || err);
  }
}

async function getSetupDownloads({ force = false } = {}) {
  const cached = readSetupCache();
  const age = cached?.fetchedAt ? Date.now() - Number(cached.fetchedAt) : Infinity;
  const fresh = !force && Number.isFinite(age) && age >= 0 && age < SETUP_CACHE_MS;
  if (fresh && cached?.win10?.setupUrl && cached?.legacy?.setupUrl) {
    return {
      ...cached,
      fromCache: true,
      cacheAgeMs: age,
      nextRefreshMs: Math.max(0, SETUP_CACHE_MS - age),
    };
  }

  const [win10Raw, legacyRaw] = await Promise.all([
    fetchConfigReleaseDoc('irrigationDesktopRelease'),
    fetchConfigReleaseDoc('irrigationDesktopReleaseLegacy'),
  ]);

  const next = {
    fetchedAt: Date.now(),
    win10: normalizeSetupEntry(win10Raw, SETUP_DEFAULTS.win10),
    legacy: normalizeSetupEntry(legacyRaw, SETUP_DEFAULTS.legacy),
    fromCache: false,
    cacheAgeMs: 0,
    nextRefreshMs: SETUP_CACHE_MS,
  };
  writeSetupCache(next);
  return next;
}

module.exports = {
  registerHost,
  updateHostDisplayName,
  heartbeat,
  markOffline,
  setTunnelConnected,
  setCapacitySnapshot,
  unregister,
  stopHeartbeat,
  ensureHeartbeat,
  watchdogHeartbeat,
  noteClientConnect,
  noteClientDisconnect,
  setMiningProvider,
  publishMiningStatus,
  fetchDesktopRelease,
  getSetupDownloads,
  setUserDataPath,
  writesRemainingToday,
  isFirebaseConfigured: () => isFirebaseConfigured(firebaseConfig),
  HEARTBEAT_MS,
  MAX_WRITES_PER_HOST_PER_DAY,
  SETUP_CACHE_MS,
};
