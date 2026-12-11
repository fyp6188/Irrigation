/**
 * Packaged-only auto-update via Firestore config/desktopRelease + electron-updater
 * generic feed (GitHub Releases assets: latest.yml + Setup.exe).
 * Download complete → stop host → quitAndInstall (no user dialog).
 * Emits status snapshots for Home UI (current vs latest).
 */
const { app } = require('electron');
const registry = require('./registry');

let started = false;
let installing = false;
/** @type {null | (() => Promise<void> | void)} */
let beforeInstall = null;
/** @type {null | ((info: object) => void)} */
let onStatus = null;

/** @type {{
 *  current: string,
 *  latest: string,
 *  enabled: boolean,
 *  notes: string,
 *  phase: string,
 *  message: string,
 *  updateAvailable: boolean,
 *  packaged: boolean,
 * }} */
let snapshot = {
  current: '',
  latest: '',
  enabled: true,
  notes: '',
  phase: 'idle',
  message: '',
  updateAvailable: false,
  packaged: false,
};

function parseParts(v) {
  return String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .filter(Boolean)
    .map((p) => {
      const n = parseInt(p, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

/** @returns {number} 1 if a>b, -1 if a<b, 0 if equal */
function compareVersions(a, b) {
  const pa = parseParts(a);
  const pb = parseParts(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d > 0) return 1;
    if (d < 0) return -1;
  }
  return 0;
}

function normalizeFeedUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

function emit(partial) {
  snapshot = {
    ...snapshot,
    current: snapshot.current || (typeof app.getVersion === 'function' ? app.getVersion() : ''),
    packaged: !!app.isPackaged,
    ...partial,
  };
  snapshot.updateAvailable =
    !!snapshot.latest &&
    compareVersions(snapshot.latest, snapshot.current) > 0;
  if (typeof onStatus === 'function') {
    try {
      onStatus({ ...snapshot });
    } catch {
      // ignore
    }
  }
}

function getStatus() {
  return {
    ...snapshot,
    current: snapshot.current || (typeof app.getVersion === 'function' ? app.getVersion() : ''),
    packaged: !!app.isPackaged,
  };
}

function setStatusListener(fn) {
  onStatus = typeof fn === 'function' ? fn : null;
}

async function refreshReleaseInfo() {
  const current = app.getVersion();
  try {
    const release = await registry.fetchDesktopRelease();
    if (!release) {
      emit({
        current,
        latest: '',
        enabled: false,
        notes: '',
        phase: 'unknown',
        message: 'No release info yet',
      });
      return getStatus();
    }
    const latest = String(release.version || '').trim();
    const enabled = release.enabled !== false;
    const notes = release.notes ? String(release.notes) : '';
    const newer = latest && compareVersions(latest, current) > 0;
    emit({
      current,
      latest,
      enabled,
      notes,
      phase: !enabled
        ? 'disabled'
        : newer
          ? snapshot.phase === 'downloading' ||
            snapshot.phase === 'installing' ||
            snapshot.phase === 'available'
            ? snapshot.phase
            : 'update-available'
          : 'uptodate',
      message: !enabled
        ? 'Updates paused'
        : newer
          ? 'New version available'
          : 'You are up to date',
    });
  } catch (err) {
    emit({
      current,
      phase: 'error',
      message: err?.message || 'Could not check for updates',
    });
  }
  return getStatus();
}

async function applyDownloadedUpdate(autoUpdater, info) {
  if (installing) return;
  installing = true;
  const version = (info && info.version) || snapshot.latest || 'new';
  emit({
    phase: 'installing',
    latest: version,
    message: `Installing v${String(version).replace(/^v/i, '')} — restarting…`,
  });
  console.log(`[updater] auto-installing ${version}`);
  try {
    if (typeof beforeInstall === 'function') {
      await beforeInstall();
    }
  } catch (err) {
    console.warn('[updater] beforeInstall', err?.message || err);
  }
  autoUpdater.quitAndInstall(true, true);
}

const HOUR_MS = 60 * 60 * 1000;
let checkTimer = null;
let checking = false;
let autoUpdaterWired = false;

function wireAutoUpdater() {
  if (autoUpdaterWired || !app.isPackaged) return;
  autoUpdaterWired = true;
  const { autoUpdater } = require('electron-updater');

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;

  autoUpdater.on('error', (err) => {
    console.warn('[updater]', err?.message || err);
    emit({
      phase: 'error',
      message: err?.message || 'Update failed',
    });
  });

  autoUpdater.on('update-available', (info) => {
    console.log('[updater] available', info?.version);
    emit({
      phase: 'downloading',
      latest: info?.version || snapshot.latest,
      message: `Downloading v${String(info?.version || snapshot.latest || '').replace(/^v/i, '')}…`,
    });
  });

  autoUpdater.on('download-progress', (p) => {
    const pct = Math.max(0, Math.min(100, Math.round(Number(p?.percent) || 0)));
    emit({
      phase: 'downloading',
      message: `Downloading update… ${pct}%`,
    });
  });

  autoUpdater.on('update-not-available', () => {
    console.log('[updater] already up to date');
    emit({
      phase: 'uptodate',
      message: 'You are up to date',
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    console.log('[updater] downloaded', info?.version);
    emit({
      phase: 'installing',
      latest: info?.version || snapshot.latest,
      message: 'Update ready — installing & restarting…',
    });
    applyDownloadedUpdate(autoUpdater, info).catch((err) => {
      console.warn('[updater] install', err?.message || err);
      installing = false;
      emit({
        phase: 'error',
        message: err?.message || 'Install failed',
      });
    });
  });
}

/** Firestore gate + optional download. Safe to call every hour. */
async function checkForUpdate({ reason = 'manual' } = {}) {
  if (checking || installing) {
    return getStatus();
  }
  checking = true;
  emit({
    current: app.getVersion(),
    phase: 'checking',
    message: 'Checking for updates…',
    packaged: !!app.isPackaged,
  });

  try {
    await refreshReleaseInfo();

    if (!app.isPackaged) {
      console.log(`[updater] skip download (not packaged, ${reason})`);
      const st = getStatus();
      if (st.updateAvailable) {
        emit({
          phase: 'update-available',
          message: 'Update available — install Setup build to auto-update',
        });
      }
      return getStatus();
    }

    wireAutoUpdater();
    const { autoUpdater } = require('electron-updater');

    const release = await registry.fetchDesktopRelease();
    if (!release || release.enabled === false) {
      console.log('[updater] no release / disabled');
      emit({
        phase: 'disabled',
        message: 'Updates paused',
        enabled: false,
      });
      return getStatus();
    }

    const remoteVersion = String(release.version || '').trim();
    const localVersion = app.getVersion();
    emit({
      current: localVersion,
      latest: remoteVersion,
      enabled: true,
      notes: release.notes ? String(release.notes) : '',
    });

    if (!remoteVersion || compareVersions(remoteVersion, localVersion) <= 0) {
      console.log(
        `[updater] local ${localVersion} >= remote ${remoteVersion || '(none)'} (${reason})`
      );
      emit({
        phase: 'uptodate',
        message: 'You are up to date',
      });
      return getStatus();
    }

    const feedUrl = normalizeFeedUrl(release.feedUrl);
    if (!feedUrl || !/^https?:\/\//i.test(feedUrl)) {
      console.warn('[updater] invalid feedUrl');
      emit({
        phase: 'error',
        message: 'Invalid update feed URL',
      });
      return getStatus();
    }

    console.log(`[updater] checking feed ${feedUrl} (remote ${remoteVersion}, ${reason})`);
    emit({
      phase: 'downloading',
      message: `Update v${remoteVersion.replace(/^v/i, '')} available — downloading…`,
    });
    autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl });
    await autoUpdater.checkForUpdates();
  } catch (err) {
    console.warn('[updater] check', err?.message || err);
    emit({
      phase: 'error',
      message: err?.message || 'Update check failed',
    });
  } finally {
    checking = false;
  }
  return getStatus();
}

/**
 * @param {{ onBeforeQuitAndInstall?: () => Promise<void> | void }} [opts]
 */
async function start(opts = {}) {
  if (started) return;
  beforeInstall = opts.onBeforeQuitAndInstall || null;
  started = true;

  await checkForUpdate({ reason: 'startup' });

  if (checkTimer) clearInterval(checkTimer);
  checkTimer = setInterval(() => {
    checkForUpdate({ reason: 'hourly' }).catch((err) => {
      console.warn('[updater] hourly', err?.message || err);
    });
  }, HOUR_MS);
  if (typeof checkTimer.unref === 'function') checkTimer.unref();
}

module.exports = {
  start,
  checkForUpdate,
  compareVersions,
  getStatus,
  setStatusListener,
  refreshReleaseInfo,
};
