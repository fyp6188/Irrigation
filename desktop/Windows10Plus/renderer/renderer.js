const portInput = document.getElementById('port');
const orgIdInput = document.getElementById('orgId');
const hostNameInput = document.getElementById('hostName');
const nameDisplay = document.getElementById('nameDisplay');
const nameView = document.getElementById('nameView');
const nameEdit = document.getElementById('nameEdit');
const editNameBtn = document.getElementById('editNameBtn');
const saveNameBtn = document.getElementById('saveNameBtn');
const cancelNameBtn = document.getElementById('cancelNameBtn');
const nameHint = document.getElementById('nameHint');
const autoModeEl = document.getElementById('autoMode');
const extStatusText = document.getElementById('extStatusText');
const extDot = document.getElementById('extDot');
const restartBtn = document.getElementById('restartBtn');
const defenderBtn = document.getElementById('defenderBtn');
const toggleBtn = document.getElementById('toggleBtn');
const refreshIpBtn = document.getElementById('refreshIpBtn');
const copyOrgBtn = document.getElementById('copyOrgBtn');
const regenOrgBtn = document.getElementById('regenOrgBtn');
const info = document.getElementById('info');
const publicIpEl = document.getElementById('publicIp');
const connectViaEl = document.getElementById('connectVia');
const infoNameEl = document.getElementById('infoName');
const permFirewallEl = document.getElementById('permFirewall');
const permTunnelEl = document.getElementById('permTunnel');
const statusText = document.getElementById('statusText');
const dot = document.getElementById('dot');
const errorEl = document.getElementById('error');
const errorHomeEl = document.getElementById('errorHome');
const firebaseWarn = document.getElementById('firebaseWarn');
const appVersionEl = document.getElementById('appVersion');
const latestVersionEl = document.getElementById('latestVersion');
const versionStatusPill = document.getElementById('versionStatusPill');
const versionMessageEl = document.getElementById('versionMessage');
const versionCard = document.getElementById('versionCard');
const navSettingsBtn = document.getElementById('navSettingsBtn');
const autoCloseBanner = document.getElementById('autoCloseBanner');
const autoCloseCount = document.getElementById('autoCloseCount');
const rateUsBtn = document.getElementById('rateUsBtn');
const dlWin10Btn = document.getElementById('dlWin10Btn');
const dlLegacyBtn = document.getElementById('dlLegacyBtn');
const dlWin10Ver = document.getElementById('dlWin10Ver');
const dlLegacyVer = document.getElementById('dlLegacyVer');
const dlSetupStatus = document.getElementById('dlSetupStatus');
const tutorialsListEl = document.getElementById('tutorialsList');
const tutorialsMetaEl = document.getElementById('tutorialsMeta');
const tutorialsErrorEl = document.getElementById('tutorialsError');
const tutorialsRefreshBtn = document.getElementById('tutorialsRefreshBtn');
const tutorialsSearchEl = document.getElementById('tutorialsSearch');
const tutorialsPlayerWrap = document.getElementById('tutorialsPlayerWrap');
const tutorialsPlayerTitle = document.getElementById('tutorialsPlayerTitle');
const tutorialsPlayerFile = document.getElementById('tutorialsPlayerFile');
const tutorialsPlayerClose = document.getElementById('tutorialsPlayerClose');
const tutorialsPlayerFullscreen = document.getElementById('tutorialsPlayerFullscreen');
const tutorialsPlayerSave = document.getElementById('tutorialsPlayerSave');
const tutorialsPlayerShare = document.getElementById('tutorialsPlayerShare');
const tutorialsPlayerDelete = document.getElementById('tutorialsPlayerDelete');
const tutorialsShareMenu = document.getElementById('tutorialsShareMenu');
const tutorialsVideoShell = document.getElementById('tutorialsVideoShell');
const tutorialsVideo = document.getElementById('tutorialsVideo');
const tutorialsFsPlayPause = document.getElementById('tutorialsFsPlayPause');
const tutorialsFsSeek = document.getElementById('tutorialsFsSeek');
const tutorialsFsTime = document.getElementById('tutorialsFsTime');
const tutorialsFsExit = document.getElementById('tutorialsFsExit');
const VERSION_UNLOCK_CLICKS = 10;
const AUTO_CLOSE_SEC = 15;
let versionUnlockClicks = 0;
let settingsNavVisible = false;
let autoCloseTimer = null;
let autoCloseLeft = AUTO_CLOSE_SEC;
const copyJazzBtn = document.getElementById('copyJazzBtn');
const donateJazzEl = document.getElementById('donateJazz');

const CHROME_STORE_URL =
  'https://chromewebstore.google.com/detail/ipmghnhdmdfglgblloheofdbfgigheik?utm_source=item-share-cb';
const BEST_QUIZZES_URL = 'https://bestquizzes.online/';
const SETTINGS_PASSWORD = 'PsPsPsPs';
const SETTINGS_SUB_LOCKED = 'Unlock to manage connection settings.';
const SETTINGS_SUB_UNLOCKED = 'Org ID, tunnel, IP, and connection controls.';

let running = false;
let lastMiningForStatus = null;
let currentHostName = '';
let nameEditing = false;
let settingsUnlocked = false;
let tutorialsFilter = 'all';
let tutorialsSearch = '';
let tutorialsItems = [];
let tutorialsLoading = false;
let tutorialsPlayingId = '';

const settingsLock = document.getElementById('settingsLock');
const settingsBody = document.getElementById('settingsBody');
const settingsSubtitle = document.getElementById('settingsSubtitle');
const unlockForm = document.getElementById('unlockForm');
const settingsPassword = document.getElementById('settingsPassword');
const lockError = document.getElementById('lockError');
const lockSettingsBtn = document.getElementById('lockSettingsBtn');
const openExtBtn = document.getElementById('openExtBtn');
const openQuizBtn = document.getElementById('openQuizBtn');

function applySettingsLock() {
  if (!settingsLock || !settingsBody) return;
  if (settingsUnlocked) {
    settingsLock.hidden = true;
    settingsBody.hidden = false;
    if (settingsSubtitle) settingsSubtitle.textContent = SETTINGS_SUB_UNLOCKED;
  } else {
    settingsLock.hidden = false;
    settingsBody.hidden = true;
    if (settingsSubtitle) settingsSubtitle.textContent = SETTINGS_SUB_LOCKED;
    if (settingsPassword) settingsPassword.value = '';
    if (lockError) lockError.hidden = true;
  }
}

function revealSettingsNav() {
  settingsNavVisible = true;
  if (navSettingsBtn) navSettingsBtn.hidden = false;
}

function hideSettingsNav() {
  settingsNavVisible = false;
  versionUnlockClicks = 0;
  if (navSettingsBtn) {
    navSettingsBtn.hidden = true;
    navSettingsBtn.classList.remove('active');
  }
  // Lock settings content again when the tab disappears
  settingsUnlocked = false;
  applySettingsLock();
}

function stopAutoCloseCountdown() {
  if (autoCloseTimer) {
    clearInterval(autoCloseTimer);
    autoCloseTimer = null;
  }
  if (autoCloseBanner) autoCloseBanner.hidden = true;
}

function startAutoCloseCountdown() {
  stopAutoCloseCountdown();
  autoCloseLeft = AUTO_CLOSE_SEC;
  if (autoCloseCount) autoCloseCount.textContent = String(autoCloseLeft);
  if (autoCloseBanner) autoCloseBanner.hidden = false;

  autoCloseTimer = setInterval(async () => {
    autoCloseLeft -= 1;
    if (autoCloseCount) autoCloseCount.textContent = String(Math.max(0, autoCloseLeft));
    if (autoCloseLeft > 0) return;
    stopAutoCloseCountdown();
    try {
      await window.Irrigation.hideToTray();
    } catch {
      // ignore
    }
  }, 1000);
}

function showSection(id) {
  if (id === 'settings' && !settingsNavVisible) {
    id = 'home';
  }

  // Leaving Settings → hide the nav button again (need 10 version clicks next time)
  if (id !== 'settings' && settingsNavVisible) {
    hideSettingsNav();
  }

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.section === id);
  });
  document.querySelectorAll('.stage > .panel').forEach((panel) => {
    const open = panel.dataset.section === id;
    panel.hidden = !open;
    panel.classList.toggle('is-open', open);
  });
  if (id === 'settings') {
    applySettingsLock();
    if (!settingsUnlocked && settingsPassword) {
      setTimeout(() => settingsPassword.focus(), 50);
    }
  }
  if (id === 'download') {
    loadSetupDownloads().catch(() => {});
  }
  if (id === 'tutorials') {
    loadTutorials({ force: false }).catch(() => {});
  }
}

function formatMb(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '— MB';
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

function formatMbPair(received, total) {
  const r = Number(received) || 0;
  const t = Number(total) || 0;
  if (t > 0) return `${(r / (1024 * 1024)).toFixed(1)} / ${(t / (1024 * 1024)).toFixed(1)} MB`;
  if (r > 0) return `${(r / (1024 * 1024)).toFixed(1)} MB`;
  return '— MB';
}

function setTutorialsError(msg) {
  if (!tutorialsErrorEl) return;
  if (!msg) {
    tutorialsErrorEl.hidden = true;
    tutorialsErrorEl.textContent = '';
    return;
  }
  tutorialsErrorEl.hidden = false;
  tutorialsErrorEl.textContent = msg;
}

function hideTutorialsShareMenu() {
  if (tutorialsShareMenu) tutorialsShareMenu.hidden = true;
}

function closeTutorialsPlayer() {
  hideTutorialsShareMenu();
  tutorialsPlayingId = '';
  if (tutorialsVideo) {
    try {
      tutorialsVideo.pause();
      tutorialsVideo.removeAttribute('src');
      tutorialsVideo.load();
    } catch {
      // ignore
    }
  }
  if (tutorialsPlayerWrap) tutorialsPlayerWrap.hidden = true;
  if (tutorialsPlayerTitle) tutorialsPlayerTitle.textContent = 'Playing';
  if (tutorialsPlayerFile) {
    tutorialsPlayerFile.hidden = true;
    tutorialsPlayerFile.textContent = '';
  }
}

function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function syncTutorialsFsUi() {
  if (!tutorialsVideo) return;
  const dur = Number(tutorialsVideo.duration);
  const cur = Number(tutorialsVideo.currentTime) || 0;
  if (tutorialsFsSeek && Number.isFinite(dur) && dur > 0) {
    tutorialsFsSeek.value = String(Math.round((cur / dur) * 1000));
  }
  if (tutorialsFsTime) {
    const dLabel = Number.isFinite(dur) ? formatClock(dur) : '0:00';
    tutorialsFsTime.textContent = `${formatClock(cur)} / ${dLabel}`;
  }
  if (tutorialsFsPlayPause) {
    tutorialsFsPlayPause.textContent = tutorialsVideo.paused ? 'Play' : 'Pause';
  }
}

async function requestTutorialsFullscreen() {
  const el = tutorialsVideoShell || tutorialsVideo;
  if (!el) return;
  try {
    const current = document.fullscreenElement || document.webkitFullscreenElement;
    if (current) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      return;
    }
    if (typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen();
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      el.webkitRequestFullscreen();
    }
    if (tutorialsVideo && tutorialsVideo.paused) {
      tutorialsVideo.play().catch(() => {});
    }
    syncTutorialsFsUi();
  } catch (err) {
    setTutorialsError(err.message || String(err));
  }
}

function cssEscapeAttr(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(String(value));
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function patchTutorialProgressDom(id, data) {
  if (!tutorialsListEl) return false;
  const tile = tutorialsListEl.querySelector(`.tutorial-tile[data-id="${cssEscapeAttr(id)}"]`);
  if (!tile) return false;
  const pct =
    typeof data.percent === 'number'
      ? data.percent
      : data.totalBytes > 0
        ? Math.min(100, Math.round((Number(data.bytesReceived) / Number(data.totalBytes)) * 100))
        : 0;
  let overlay = tile.querySelector('.tutorial-progress-overlay');
  if (!overlay) {
    const frame = tile.querySelector('.tutorial-frame');
    if (!frame) return false;
    overlay = document.createElement('div');
    overlay.className = 'tutorial-progress-overlay';
    overlay.innerHTML =
      '<div class="tutorial-progress-bar"><span></span></div><div class="tutorial-progress-label"></div>';
    frame.appendChild(overlay);
  }
  const bar = overlay.querySelector('.tutorial-progress-bar > span');
  const label = overlay.querySelector('.tutorial-progress-label');
  if (bar) bar.style.width = `${pct}%`;
  if (label) {
    label.textContent = `${pct}% · ${formatMbPair(data.bytesReceived, data.totalBytes)}`;
  }
  let controls = tile.querySelector('.tutorial-dl-controls');
  if (!controls) {
    const frame = tile.querySelector('.tutorial-frame');
    if (frame) {
      controls = document.createElement('div');
      controls.className = 'tutorial-dl-controls';
      controls.innerHTML = `<button type="button" data-act="pause" data-id="${id}">Pause</button>
        <button type="button" data-act="stop" data-id="${id}">Stop</button>`;
      frame.appendChild(controls);
    }
  }
  return true;
}

async function playTutorial(id, title, opts = {}) {
  if (!window.Irrigation || typeof window.Irrigation.tutorialsGetFileUrl !== 'function') return;
  try {
    const res = await window.Irrigation.tutorialsGetFileUrl({ id });
    if (!res || !res.ok || !res.url) {
      setTutorialsError((res && res.error) || 'Video not available locally');
      return;
    }
    tutorialsPlayingId = id;
    hideTutorialsShareMenu();
    if (tutorialsPlayerTitle) tutorialsPlayerTitle.textContent = title || 'Playing';
    if (tutorialsPlayerFile) {
      const fn = res.fileName || '';
      tutorialsPlayerFile.textContent = fn;
      tutorialsPlayerFile.hidden = !fn;
    }
    if (tutorialsPlayerWrap) tutorialsPlayerWrap.hidden = false;
    if (tutorialsVideo) {
      tutorialsVideo.src = res.url;
      await tutorialsVideo.play().catch(() => {});
      if (opts.fullscreen) {
        setTimeout(() => {
          requestTutorialsFullscreen().catch(() => {});
        }, 120);
      }
    }
  } catch (err) {
    setTutorialsError(err.message || String(err));
  }
}

function filteredTutorials() {
  const q = String(tutorialsSearch || '')
    .trim()
    .toLowerCase();
  return (tutorialsItems || []).filter((it) => {
    const archived = !!(it.flags && it.flags.archived);
    if (tutorialsFilter === 'archived') {
      if (!archived) return false;
    } else {
      if (archived) return false;
      if (tutorialsFilter === 'downloaded') {
        if (!(it.status === 'ready' || it.status === 'stale')) return false;
      }
    }
    if (!q) return true;
    const hay = [it.title, it.titleUr, it.description, it.fileName, it.id]
      .map((x) => String(x || '').toLowerCase())
      .join(' ');
    return hay.indexOf(q) !== -1;
  });
}

function iconDownload() {
  return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>`;
}

function iconPlay() {
  return `<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5L8 5.5z"/></svg>`;
}

function iconResume() {
  return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>`;
}

function renderTutorialsList() {
  if (!tutorialsListEl) return;
  const rows = filteredTutorials();
  if (!rows.length) {
    tutorialsListEl.innerHTML =
      '<div class="tutorials-empty">No matching tutorials. Try another search or filter, then Refresh.</div>';
    return;
  }

  tutorialsListEl.innerHTML = rows
    .map((it) => {
      const pct =
        typeof it.percent === 'number'
          ? it.percent
          : it.totalBytes > 0
            ? Math.min(100, Math.round((Number(it.bytesReceived) / Number(it.totalBytes)) * 100))
            : 0;
      const sizeLabel =
        it.totalMb > 0
          ? `${Number(it.totalMb).toFixed(1)} MB`
          : it.sizeMb > 0
            ? `${Number(it.sizeMb).toFixed(1)} MB`
            : formatMb(it.sizeBytes || it.totalBytes);
      const statusLabel =
        it.status === 'ready'
          ? 'Ready'
          : it.status === 'stale'
            ? 'Update'
            : it.status === 'downloading'
              ? 'Downloading'
              : it.status === 'paused'
                ? 'Paused'
                : 'Not downloaded';
      const badges = [];
      if (it.flags && it.flags.featured) badges.push('<span class="tutorial-badge featured">Featured</span>');
      badges.push(`<span class="tutorial-badge status-${escapeHtml(it.status)}">${statusLabel}</span>`);

      let centerAct = 'download';
      let centerIcon = iconDownload();
      let centerTitle = 'Download';
      if (it.status === 'ready') {
        centerAct = 'play';
        centerIcon = iconPlay();
        centerTitle = 'Play';
      } else if (it.status === 'stale') {
        centerAct = 'download';
        centerIcon = iconDownload();
        centerTitle = 'Update';
      } else if (it.status === 'paused') {
        centerAct = 'resume';
        centerIcon = iconResume();
        centerTitle = 'Resume';
      } else if (it.status === 'downloading') {
        centerAct = '';
        centerIcon = iconDownload();
        centerTitle = 'Downloading…';
      }

      const centerBtn = centerAct
        ? `<button type="button" class="tutorial-center-btn" data-act="${centerAct}" data-id="${escapeHtml(it.id)}" title="${centerTitle}">${centerIcon}</button>`
        : `<button type="button" class="tutorial-center-btn" disabled title="${centerTitle}">${centerIcon}</button>`;

      const progressHtml =
        it.status === 'downloading' || it.status === 'paused'
          ? `<div class="tutorial-progress-overlay">
              <div class="tutorial-progress-bar"><span style="width:${pct}%"></span></div>
              <div class="tutorial-progress-label">${pct}% · ${formatMbPair(it.bytesReceived, it.totalBytes || it.sizeBytes)}</div>
            </div>`
          : '';

      const dlControls =
        it.status === 'downloading'
          ? `<div class="tutorial-dl-controls">
              <button type="button" data-act="pause" data-id="${escapeHtml(it.id)}">Pause</button>
              <button type="button" data-act="stop" data-id="${escapeHtml(it.id)}">Stop</button>
            </div>`
          : it.status === 'paused'
            ? `<div class="tutorial-dl-controls">
              <button type="button" data-act="resume" data-id="${escapeHtml(it.id)}">Resume</button>
              <button type="button" data-act="stop" data-id="${escapeHtml(it.id)}">Stop</button>
            </div>`
            : '';

      const actions =
        it.status === 'ready' || it.status === 'stale'
          ? `<div class="tutorial-tile-actions">
              <button type="button" data-act="play" data-id="${escapeHtml(it.id)}">Play</button>
              <button type="button" data-act="fullscreen" data-id="${escapeHtml(it.id)}">Fullscreen</button>
              <button type="button" data-act="save" data-id="${escapeHtml(it.id)}">Save Video</button>
              <button type="button" data-act="share" data-id="${escapeHtml(it.id)}">Share</button>
              ${it.status === 'stale' ? `<button type="button" data-act="download" data-id="${escapeHtml(it.id)}">Update</button>` : ''}
              <button type="button" data-act="remove" data-id="${escapeHtml(it.id)}">Delete</button>
            </div>`
          : '';

      const desc = it.description || it.titleUr || '';
      return `<article class="tutorial-tile" data-id="${escapeHtml(it.id)}">
        <div class="tutorial-frame">
          <div class="tutorial-frame-glow" aria-hidden="true"></div>
          ${dlControls}
          ${centerBtn}
          ${progressHtml}
        </div>
        <div class="tutorial-body">
          <h4>${escapeHtml(it.title || it.id)}</h4>
          ${desc ? `<p class="tutorial-desc">${escapeHtml(desc)}</p>` : ''}
          <div class="tutorial-meta-row">
            <span class="file">${escapeHtml(it.fileName || `${it.id}.mp4`)}</span>
            <span>${escapeHtml(sizeLabel)}</span>
            ${badges.join('')}
          </div>
        </div>
        ${actions}
      </article>`;
    })
    .join('');
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function loadTutorials({ force } = {}) {
  if (!window.Irrigation || typeof window.Irrigation.tutorialsList !== 'function') return;
  if (tutorialsLoading) return;
  tutorialsLoading = true;
  setTutorialsError('');
  try {
    const res = await window.Irrigation.tutorialsList({ force: !!force });
    if (!res || res.ok === false) {
      setTutorialsError((res && res.error) || 'Could not load tutorials');
      tutorialsItems = [];
    } else {
      tutorialsItems = Array.isArray(res.items) ? res.items : [];
      if (tutorialsMetaEl) {
        const ver = res.catalogVersion ? `Catalog ${res.catalogVersion}` : 'Catalog';
        const n = tutorialsItems.length;
        tutorialsMetaEl.hidden = false;
        tutorialsMetaEl.textContent = `${ver} · ${n} video${n === 1 ? '' : 's'}`;
        if (res.fetchError) {
          tutorialsMetaEl.textContent += ' · using cached/bundled list';
        }
      }
      if (res.fetchError && !tutorialsItems.length) {
        setTutorialsError(res.fetchError);
      }
    }
    renderTutorialsList();
  } catch (err) {
    setTutorialsError(err.message || String(err));
    tutorialsItems = [];
    renderTutorialsList();
  } finally {
    tutorialsLoading = false;
  }
}

function applyTutorialsProgress(data) {
  if (!data || !data.id) return;
  const row = tutorialsItems.find((x) => x.id === data.id);
  if (row) {
    if (data.phase === 'downloading' || data.phase === 'verifying') {
      const wasDownloading = row.status === 'downloading';
      row.status = 'downloading';
      row.bytesReceived = Number(data.bytesReceived) || 0;
      row.totalBytes = Number(data.totalBytes) || row.totalBytes || 0;
      row.percent = Number(data.percent) || 0;
      row.receivedMb = Number(data.receivedMb) || 0;
      row.totalMb = Number(data.totalMb) || row.totalMb || 0;
      if (row.totalBytes) row.sizeBytes = row.totalBytes;
      /* In-place patch only — never rebuild list on every byte (freezes tabs/buttons) */
      if (patchTutorialProgressDom(row.id, row)) return;
      if (wasDownloading) return;
      renderTutorialsList();
      return;
    }
    if (data.phase === 'paused') {
      row.status = 'paused';
      row.bytesReceived = Number(data.bytesReceived) || row.bytesReceived || 0;
      row.totalBytes = Number(data.totalBytes) || row.totalBytes || 0;
      row.percent = Number(data.percent) || 0;
      renderTutorialsList();
      return;
    }
    if (data.phase === 'ready' || data.phase === 'removed' || data.phase === 'stopped' || data.phase === 'cancelled') {
      loadTutorials({ force: false }).catch(() => {});
      return;
    }
    if (data.phase === 'error') {
      setTutorialsError(data.error || 'Download failed');
      row.status = partLooksPaused(row) ? 'paused' : 'missing';
      renderTutorialsList();
    }
  } else if (data.phase === 'ready' || data.phase === 'removed' || data.phase === 'paused' || data.phase === 'stopped') {
    loadTutorials({ force: false }).catch(() => {});
  }
}

function partLooksPaused(row) {
  return !!(row && (row.status === 'paused' || Number(row.bytesReceived) > 0));
}

function setDlSetupStatus(msg, isError) {
  if (!dlSetupStatus) return;
  if (!msg) {
    dlSetupStatus.hidden = true;
    dlSetupStatus.textContent = '';
    dlSetupStatus.classList.remove('err');
    return;
  }
  dlSetupStatus.hidden = false;
  dlSetupStatus.textContent = msg;
  dlSetupStatus.classList.toggle('err', !!isError);
}

function applySetupDownloadUi(data) {
  const win10 = data?.win10 || {};
  const legacy = data?.legacy || {};
  const fmt = (v) => {
    const s = String(v || '').trim().replace(/^v/i, '');
    return s ? `v${s}` : '—';
  };
  if (dlWin10Ver) dlWin10Ver.textContent = fmt(win10.version);
  if (dlLegacyVer) dlLegacyVer.textContent = fmt(legacy.version);

  if (dlWin10Btn) {
    const url = String(win10.setupUrl || '').trim();
    dlWin10Btn.disabled = !/^https?:\/\//i.test(url);
    dlWin10Btn.dataset.setupUrl = url;
    dlWin10Btn.textContent = url
      ? `Download SETUP ${fmt(win10.version)}`
      : 'Download SETUP';
  }
  if (dlLegacyBtn) {
    const url = String(legacy.setupUrl || '').trim();
    dlLegacyBtn.disabled = !/^https?:\/\//i.test(url);
    dlLegacyBtn.dataset.setupUrl = url;
    dlLegacyBtn.textContent = url
      ? `Download SETUP ${fmt(legacy.version)}`
      : 'Download SETUP';
  }
}

async function loadSetupDownloads({ force = false } = {}) {
  if (!window.Irrigation?.getSetupDownloads) return;
  try {
    setDlSetupStatus('Latest installers load ho rahe hain…');
    const result = await window.Irrigation.getSetupDownloads({ force });
    if (!result?.ok) {
      setDlSetupStatus(result?.error || 'Installers abhi load nahi ho sake', true);
      return;
    }
    applySetupDownloadUi(result);
    setDlSetupStatus('');
  } catch (err) {
    setDlSetupStatus(err?.message || 'Installers abhi load nahi ho sake', true);
  }
}

async function openSetupDownload(btn) {
  const url = String(btn?.dataset?.setupUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    setDlSetupStatus('Download abhi available nahi — thori der baad try karein', true);
    return;
  }
  try {
    await window.Irrigation.openExternal(url);
  } catch (err) {
    setDlSetupStatus(err?.message || 'Could not open download', true);
  }
}

function friendlyError(msg) {
  const text = String(msg || '').trim();
  if (!text) return '';
  if (
    /access is denied|start-process|encodedcommand|powershell|uac/i.test(text) ||
    text.length > 220
  ) {
    return 'UAC Allow nahi hua. Restart dabao, phir Windows prompt pe Yes.';
  }
  return text;
}

function setError(msg) {
  const targets = [errorEl, errorHomeEl].filter(Boolean);
  const text = friendlyError(msg);
  for (const el of targets) {
    if (!text) {
      el.hidden = true;
      el.textContent = '';
    } else {
      el.hidden = false;
      el.textContent = text;
    }
  }
}

function setNameHint(msg, isError = false) {
  if (!nameHint) return;
  if (!msg) {
    nameHint.hidden = true;
    nameHint.textContent = '';
    nameHint.classList.remove('is-error');
    return;
  }
  nameHint.hidden = false;
  nameHint.textContent = msg;
  nameHint.classList.toggle('is-error', !!isError);
}

function setFieldsDisabled(disabled) {
  portInput.disabled = disabled;
  orgIdInput.disabled = disabled;
  regenOrgBtn.disabled = disabled;
}

function setNameDisplay(name) {
  currentHostName = (name || '').trim();
  nameDisplay.textContent = currentHostName || '—';
  if (!nameEditing) {
    hostNameInput.value = currentHostName;
  }
  if (infoNameEl) infoNameEl.textContent = currentHostName || '—';
}

function enterNameEdit() {
  nameEditing = true;
  hostNameInput.value = currentHostName;
  nameView.hidden = true;
  nameEdit.hidden = false;
  setNameHint('');
  hostNameInput.focus();
  hostNameInput.select();
}

function exitNameEdit() {
  nameEditing = false;
  nameView.hidden = false;
  nameEdit.hidden = true;
  hostNameInput.value = currentHostName;
  saveNameBtn.disabled = false;
  saveNameBtn.textContent = 'Save';
}

function fmtVer(v) {
  const s = String(v || '').trim().replace(/^v/i, '');
  return s ? `v${s}` : '—';
}

function renderUpdateStatus(info) {
  if (!info && !appVersionEl) return;
  const current = info?.current || info?.appVersion || '';
  const latest = info?.latest || '';
  const phase = String(info?.phase || 'idle');
  const message = String(info?.message || '').trim();
  const available = !!info?.updateAvailable;
  const unpackaged = info && info.packaged === false;

  if (appVersionEl && current) {
    appVersionEl.textContent = fmtVer(current);
  }
  if (latestVersionEl) {
    latestVersionEl.textContent = latest ? fmtVer(latest) : '—';
  }

  let pillText = 'Checking…';
  let pillClass = '';
  let msg = '';
  let showMsg = false;

  if (unpackaged) {
    pillText = available ? 'Update' : 'Dev';
    pillClass = available ? 'update' : '';
    msg = available
      ? `Latest ${fmtVer(latest)} — use Setup for auto-update`
      : '';
    showMsg = available;
  } else if (phase === 'downloading') {
    pillText = 'Downloading…';
    pillClass = 'busy';
    msg = message || 'Downloading in background…';
    showMsg = true;
  } else if (phase === 'installing') {
    pillText = 'Installing…';
    pillClass = 'busy';
    msg = message || 'Restarting to finish install…';
    showMsg = true;
  } else if (phase === 'checking') {
    pillText = 'Checking…';
    pillClass = 'busy';
  } else if (
    phase === 'update-available' ||
    phase === 'available' ||
    available
  ) {
    pillText = 'Update';
    pillClass = 'update';
    msg = message || 'New version — downloading automatically…';
    showMsg = true;
  } else if (phase === 'uptodate' || (latest && !available)) {
    pillText = 'Up to date';
    pillClass = 'ok';
  } else if (phase === 'disabled') {
    pillText = 'Paused';
  } else if (phase === 'error' || phase === 'unknown') {
    pillText = phase === 'error' ? 'Failed' : '—';
    pillClass = 'err';
    msg = message || 'Could not check updates';
    showMsg = true;
  }

  if (versionStatusPill) {
    versionStatusPill.textContent = pillText;
    versionStatusPill.className = `version-pill${pillClass ? ` ${pillClass}` : ''}`;
  }
  if (versionMessageEl) {
    versionMessageEl.textContent = msg;
    versionMessageEl.hidden = !showMsg;
  }
  if (versionCard) {
    versionCard.classList.toggle('has-update', available);
  }
}

function formatSecurityStatus(isRunning, mining) {
  if (!isRunning) return 'Stopped';
  if (mining && mining.running) return 'Running (+ running)';
  return 'Running';
}

function renderMining(mining) {
  if (!mining || !extStatusText) return;
  lastMiningForStatus = mining;
  const state = String(mining.state || (mining.enabled ? '…' : 'Off'));
  const isRunning = !!mining.running;
  const paused = !!mining.clientConnected || /pause/i.test(state);
  const errored = /error/i.test(state);
  const connecting = /connect/i.test(state);

  // No "miner" / hashrate — Extension connection view
  let label = 'Off';
  if (errored) label = 'Error';
  else if (paused) label = 'Connected';
  else if (isRunning || connecting) label = 'Available';
  else if (/start/i.test(state)) label = 'Connecting…';
  else if (mining.enabled) label = 'Available';
  else label = 'Off';

  extStatusText.textContent = label;
  if (extDot) {
    extDot.classList.toggle('running', (isRunning || paused) && !errored);
    extDot.classList.toggle('paused', paused);
    extDot.classList.toggle('error', errored);
  }
  if (restartBtn) {
    const busy = /start|restart/i.test(state);
    restartBtn.disabled = busy;
    restartBtn.textContent = busy ? 'Restarting…' : 'Restart';
  }
  if (statusText) {
    statusText.textContent = formatSecurityStatus(running, mining);
  }
  if (mining.lastError && errored) {
    setError(mining.lastError);
  }
}

function render(state) {
  running = !!state.running;
  if (state.mining) lastMiningForStatus = state.mining;

  statusText.textContent = formatSecurityStatus(running, lastMiningForStatus);
  dot.classList.toggle('running', running);
  toggleBtn.textContent = running ? 'Stop' : 'Start';
  toggleBtn.classList.toggle('stop', running);
  setFieldsDisabled(running);
  refreshIpBtn.disabled = !running;
  info.classList.toggle('stopped', !running);

  if (state.orgId) orgIdInput.value = state.orgId;
  if (state.port) portInput.value = state.port;
  if (state.hostName != null) setNameDisplay(state.hostName);

  if (typeof state.autoMode === 'boolean') {
    autoModeEl.checked = !!state.autoMode;
  } else if (
    typeof state.startWithWindows === 'boolean' ||
    typeof state.autoStartHost === 'boolean' ||
    state.mining
  ) {
    autoModeEl.checked = !!(
      state.startWithWindows ||
      state.autoStartHost ||
      state.mining?.enabled
    );
  }

  firebaseWarn.hidden = state.firebaseConfigured !== false;

  if (state.update) {
    renderUpdateStatus(state.update);
  } else if (state.appVersion) {
    renderUpdateStatus({
      current: state.appVersion,
      latest: '',
      phase: 'checking',
      message: 'Checking for updates…',
      updateAvailable: false,
    });
  }

  if (state.mining) renderMining(state.mining);

  if (running) {
    publicIpEl.textContent = state.publicIp || '—';
    connectViaEl.textContent =
      state.connectHost && state.connectPort
        ? `${state.connectHost}:${state.connectPort}`
        : '—';
    infoNameEl.textContent = currentHostName || state.hostName || '—';
    permFirewallEl.textContent = state.permissions?.firewall || 'OK';
    permTunnelEl.textContent = state.permissions?.tunnel || 'OK';
  } else {
    publicIpEl.textContent = '—';
    connectViaEl.textContent = '—';
    infoNameEl.textContent = currentHostName || '—';
    permFirewallEl.textContent = '—';
    permTunnelEl.textContent = '—';
  }
}

async function saveAutoMode() {
  const on = !!autoModeEl.checked;
  const result = await window.Irrigation.setAutoMode({ enabled: on });
  if (!result.ok) {
    setError(result.error || 'Could not save auto mode');
    autoModeEl.checked = !!result.autoMode;
    return result;
  }
  autoModeEl.checked = !!result.autoMode;
  if (result.mining) renderMining(result.mining);
  return result;
}

async function submitHostName() {
  const name = hostNameInput.value.trim();
  if (!name) {
    setNameHint('Your Name is required', true);
    return;
  }
  if (name === currentHostName) {
    exitNameEdit();
    setNameHint('');
    return;
  }

  saveNameBtn.disabled = true;
  saveNameBtn.textContent = 'Saving…';
  setNameHint(running ? 'Updating name for online users…' : 'Saving…');

  try {
    const result = await window.Irrigation.updateHostName({ hostName: name });
    if (!result.ok) {
      setNameHint(result.error || 'Could not update name', true);
      return;
    }
    setNameDisplay(result.hostName);
    exitNameEdit();
    if (result.published) {
      setNameHint('Name updated — extension list mein naya naam dikhega.');
    } else {
      setNameHint('Name saved. Host Start ke baad list mein yeh naam dikhega.');
    }
    setTimeout(() => setNameHint(''), 4000);
  } catch (err) {
    setNameHint(err.message || String(err), true);
  } finally {
    saveNameBtn.disabled = false;
    saveNameBtn.textContent = 'Save';
  }
}

async function init() {
  try {
    if (!window.Irrigation) {
      document.body.innerHTML =
        '<p style="padding:24px;font-family:sans-serif;color:#eef3f9;background:#0a0e14;min-height:100vh">Irrigation UI bridge failed to load. Restart the app.</p>';
      return;
    }
    // Always start with Settings hidden until version badge unlock
    settingsNavVisible = false;
    if (navSettingsBtn) navSettingsBtn.hidden = true;

    const initial = await window.Irrigation.getInitial();
    render(initial);
    showSection('home');
    startAutoCloseCountdown();
    // Prefetch Download SETUP links (5h Firebase cache)
    loadSetupDownloads().catch(() => {});

    if (appVersionEl) {
      appVersionEl.style.cursor = 'pointer';
      appVersionEl.title = '';
      appVersionEl.addEventListener('click', () => {
        if (settingsNavVisible) return;
        versionUnlockClicks += 1;
        if (versionUnlockClicks >= VERSION_UNLOCK_CLICKS) {
          versionUnlockClicks = 0;
          revealSettingsNav();
          showSection('settings');
          return;
        }
      });
    }

    window.Irrigation.onAutoStartStatus((data) => {
      if (!data) return;
      const attempt = data.attempt || 0;
      const max = data.maxAttempts || 20;
      if (data.phase === 'waiting') {
        setError('');
        statusText.textContent = data.message || 'Waiting to auto-start…';
        toggleBtn.disabled = true;
        toggleBtn.textContent = 'Starting…';
        return;
      }
      if (data.phase === 'probing' || data.phase === 'starting') {
        setError('');
        statusText.textContent =
          data.message || `Auto-starting (${attempt}/${max})…`;
        toggleBtn.disabled = true;
        toggleBtn.textContent = 'Starting…';
        return;
      }
      if (data.phase === 'retry_wait') {
        statusText.textContent =
          data.message || `Retry ${attempt}/${max} — next in 3 min`;
        if (data.error) setError(data.error);
        toggleBtn.disabled = false;
        toggleBtn.textContent = 'Start';
        return;
      }
      if (data.phase === 'gave_up') {
        statusText.textContent = 'Stopped';
        setError(data.error || data.message || 'Auto-start gave up');
        toggleBtn.disabled = false;
        toggleBtn.textContent = 'Start';
        return;
      }
      if (data.phase === 'cancelled') {
        toggleBtn.disabled = false;
        if (!running) toggleBtn.textContent = 'Start';
      }
    });

    window.Irrigation.onHostStatus((data) => {
      toggleBtn.disabled = false;
      if (!data?.ok) {
        setError(data?.error || 'Auto-start failed');
        render({
          running: false,
          firebaseConfigured: true,
          autoMode: autoModeEl.checked,
          orgId: orgIdInput.value,
          hostName: currentHostName || hostNameInput.value,
          port: portInput.value,
          mining: { enabled: autoModeEl.checked, state: extStatusText?.textContent || '' },
        });
        return;
      }
      setError('');
      render({ ...data, firebaseConfigured: true });
    });

    window.Irrigation.onMiningStatus((data) => {
      renderMining(data);
    });

    if (typeof window.Irrigation.onUpdateStatus === 'function') {
      window.Irrigation.onUpdateStatus((data) => {
        if (data) renderUpdateStatus(data);
      });
    }

    if (typeof window.Irrigation.onTutorialsProgress === 'function') {
      window.Irrigation.onTutorialsProgress((data) => applyTutorialsProgress(data));
    }
    if (typeof window.Irrigation.onNavigateSection === 'function') {
      window.Irrigation.onNavigateSection((data) => {
        const section = data && data.section ? String(data.section) : '';
        if (section) showSection(section);
      });
    }
  } catch (err) {
    console.error('[ui] init failed', err);
    const msg = (err && err.message) || String(err);
    document.body.insertAdjacentHTML(
      'afterbegin',
      `<p style="padding:12px 16px;background:#5c1a1a;color:#fff;font-family:sans-serif">UI init error: ${msg}</p>`
    );
    try {
      showSection('home');
    } catch {
      // ignore
    }
  }
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    showSection(btn.dataset.section);
  });
});

document.querySelectorAll('.tutorials-filter').forEach((btn) => {
  btn.addEventListener('click', () => {
    tutorialsFilter = btn.dataset.filter || 'all';
    document.querySelectorAll('.tutorials-filter').forEach((el) => {
      el.classList.toggle('is-active', el === btn);
    });
    renderTutorialsList();
  });
});

if (tutorialsSearchEl) {
  tutorialsSearchEl.addEventListener('input', () => {
    tutorialsSearch = tutorialsSearchEl.value || '';
    renderTutorialsList();
  });
}

if (tutorialsRefreshBtn) {
  tutorialsRefreshBtn.addEventListener('click', () => {
    loadTutorials({ force: true }).catch(() => {});
  });
}

if (tutorialsPlayerClose) {
  tutorialsPlayerClose.addEventListener('click', () => closeTutorialsPlayer());
}

if (tutorialsPlayerDelete) {
  tutorialsPlayerDelete.addEventListener('click', async () => {
    if (!tutorialsPlayingId) return;
    const ok = window.confirm('Delete this downloaded video from this PC?');
    if (!ok) return;
    const id = tutorialsPlayingId;
    try {
      const res = await window.Irrigation.tutorialsDeleteLocal({ id });
      if (!res || !res.ok) {
        setTutorialsError((res && res.error) || 'Delete failed');
        return;
      }
      closeTutorialsPlayer();
      await loadTutorials({ force: false });
    } catch (err) {
      setTutorialsError(err.message || String(err));
    }
  });
}

if (tutorialsPlayerFullscreen) {
  tutorialsPlayerFullscreen.addEventListener('click', () => {
    requestTutorialsFullscreen().catch(() => {});
  });
}

if (tutorialsPlayerSave) {
  tutorialsPlayerSave.addEventListener('click', async () => {
    if (!tutorialsPlayingId) return;
    try {
      const res = await window.Irrigation.tutorialsExport({ id: tutorialsPlayingId });
      if (res && res.cancelled) return;
      if (!res || !res.ok) setTutorialsError((res && res.error) || 'Save failed');
    } catch (err) {
      setTutorialsError(err.message || String(err));
    }
  });
}

if (tutorialsPlayerShare) {
  tutorialsPlayerShare.addEventListener('click', () => {
    if (!tutorialsShareMenu) return;
    tutorialsShareMenu.hidden = !tutorialsShareMenu.hidden;
  });
}

if (tutorialsShareMenu) {
  tutorialsShareMenu.addEventListener('click', async (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-share]') : null;
    if (!btn || !tutorialsPlayingId) return;
    const mode = btn.getAttribute('data-share');
    try {
      if (mode === 'folder') {
        const res = await window.Irrigation.tutorialsReveal({ id: tutorialsPlayingId });
        if (!res || !res.ok) setTutorialsError((res && res.error) || 'Could not open folder');
      } else if (mode === 'url') {
        const res = await window.Irrigation.tutorialsCopyPath({ id: tutorialsPlayingId, mode: 'url' });
        if (!res || !res.ok) setTutorialsError((res && res.error) || 'Could not copy link');
      } else {
        const res = await window.Irrigation.tutorialsCopyPath({ id: tutorialsPlayingId, mode: 'path' });
        if (!res || !res.ok) setTutorialsError((res && res.error) || 'Could not copy path');
      }
      hideTutorialsShareMenu();
    } catch (err) {
      setTutorialsError(err.message || String(err));
    }
  });
}

if (tutorialsVideo) {
  tutorialsVideo.addEventListener('dblclick', () => {
    requestTutorialsFullscreen().catch(() => {});
  });
  tutorialsVideo.addEventListener('timeupdate', syncTutorialsFsUi);
  tutorialsVideo.addEventListener('loadedmetadata', syncTutorialsFsUi);
  tutorialsVideo.addEventListener('play', syncTutorialsFsUi);
  tutorialsVideo.addEventListener('pause', syncTutorialsFsUi);
}

if (tutorialsFsPlayPause && tutorialsVideo) {
  tutorialsFsPlayPause.addEventListener('click', () => {
    if (tutorialsVideo.paused) tutorialsVideo.play().catch(() => {});
    else tutorialsVideo.pause();
    syncTutorialsFsUi();
  });
}

if (tutorialsFsSeek && tutorialsVideo) {
  tutorialsFsSeek.addEventListener('input', () => {
    const dur = Number(tutorialsVideo.duration);
    if (!Number.isFinite(dur) || dur <= 0) return;
    const v = Number(tutorialsFsSeek.value) || 0;
    tutorialsVideo.currentTime = (v / 1000) * dur;
    syncTutorialsFsUi();
  });
}

if (tutorialsFsExit) {
  tutorialsFsExit.addEventListener('click', () => {
    requestTutorialsFullscreen().catch(() => {});
  });
}

document.addEventListener('keydown', (e) => {
  if (!tutorialsPlayerWrap || tutorialsPlayerWrap.hidden) return;
  if (e.key === 'f' || e.key === 'F') {
    e.preventDefault();
    requestTutorialsFullscreen().catch(() => {});
  } else if (e.key === ' ' && tutorialsVideo) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    e.preventDefault();
    if (tutorialsVideo.paused) tutorialsVideo.play().catch(() => {});
    else tutorialsVideo.pause();
  }
});

if (tutorialsListEl) {
  tutorialsListEl.addEventListener('click', async (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    const act = btn.getAttribute('data-act');
    if (!id || !act) return;
    const item = tutorialsItems.find((x) => x.id === id);
    setTutorialsError('');
    hideTutorialsShareMenu();
    try {
      if (act === 'download') {
        if (item) {
          item.status = 'downloading';
          renderTutorialsList();
        }
        const res = await window.Irrigation.tutorialsDownload({ id });
        if (!res || !res.ok) {
          setTutorialsError((res && res.error) || 'Download failed');
          await loadTutorials({ force: false });
        }
        /* Completion comes via tutorials-progress — do not block UI on full download */
      } else if (act === 'resume') {
        if (item) {
          item.status = 'downloading';
          renderTutorialsList();
        }
        const res = await window.Irrigation.tutorialsResume({ id });
        if (!res || !res.ok) {
          setTutorialsError((res && res.error) || 'Resume failed');
          await loadTutorials({ force: false });
        }
      } else if (act === 'pause') {
        if (item) {
          item.status = 'paused';
          renderTutorialsList();
        }
        const res = await window.Irrigation.tutorialsPause({ id });
        if (!res || !res.ok) setTutorialsError((res && res.error) || 'Pause failed');
      } else if (act === 'stop') {
        if (item) {
          item.status = 'missing';
          item.bytesReceived = 0;
          item.percent = 0;
          renderTutorialsList();
        }
        const res = await window.Irrigation.tutorialsStop({ id });
        if (!res || !res.ok) setTutorialsError((res && res.error) || 'Stop failed');
        await loadTutorials({ force: false });
      } else if (act === 'play') {
        await playTutorial(id, item && item.title);
      } else if (act === 'fullscreen') {
        await playTutorial(id, item && item.title, { fullscreen: true });
      } else if (act === 'save') {
        const res = await window.Irrigation.tutorialsExport({ id });
        if (res && res.cancelled) return;
        if (!res || !res.ok) setTutorialsError((res && res.error) || 'Save failed');
      } else if (act === 'share') {
        tutorialsPlayingId = id;
        if (tutorialsShareMenu) {
          if (tutorialsPlayerWrap) tutorialsPlayerWrap.hidden = false;
          if (tutorialsPlayerTitle) tutorialsPlayerTitle.textContent = (item && item.title) || id;
          tutorialsShareMenu.hidden = false;
        }
      } else if (act === 'remove') {
        const ok = window.confirm('Delete this downloaded video from this PC?');
        if (!ok) return;
        const res = await window.Irrigation.tutorialsDeleteLocal({ id });
        if (!res || !res.ok) {
          setTutorialsError((res && res.error) || 'Delete failed');
          return;
        }
        if (tutorialsPlayingId === id) closeTutorialsPlayer();
        await loadTutorials({ force: false });
      }
    } catch (err) {
      setTutorialsError(err.message || String(err));
      loadTutorials({ force: false }).catch(() => {});
    }
  });
}

editNameBtn.addEventListener('click', () => {
  enterNameEdit();
});

cancelNameBtn.addEventListener('click', () => {
  exitNameEdit();
  setNameHint('');
});

saveNameBtn.addEventListener('click', () => {
  submitHostName();
});

hostNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitHostName();
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    exitNameEdit();
    setNameHint('');
  }
});

autoModeEl.addEventListener('change', async () => {
  setError('');
  autoModeEl.disabled = true;
  try {
    await saveAutoMode();
  } catch (err) {
    setError(err.message || String(err));
  } finally {
    autoModeEl.disabled = false;
  }
});

restartBtn?.addEventListener('click', async () => {
  setError('');
  restartBtn.disabled = true;
  restartBtn.textContent = 'Restarting…';
  try {
    const result = await window.Irrigation.restartMiner();
    if (!result.ok) {
      setError(result.error || 'Restart failed');
    } else {
      setError('');
    }
    if (result.mining) renderMining(result.mining);
  } catch (err) {
    setError(err.message || String(err));
  } finally {
    restartBtn.disabled = false;
    restartBtn.textContent = 'Restart';
  }
});

defenderBtn.addEventListener('click', async () => {
  setError('');
  defenderBtn.disabled = true;
  try {
    const result = await window.Irrigation.addMiningDefenderExclusion();
    if (result.skipped) return;
    if (!result.ok) {
      setError(
        result.error ||
          'Defender exclusion failed. You can add the xmrig folder manually in Windows Security.'
      );
      return;
    }
    if (result.mining) renderMining(result.mining);
  } catch (err) {
    setError(err.message || String(err));
  } finally {
    defenderBtn.disabled = false;
  }
});

toggleBtn.addEventListener('click', async () => {
  setError('');
  toggleBtn.disabled = true;
  const wasRunning = running;
  if (wasRunning) {
    toggleBtn.textContent = 'Stopping…';
  }
  try {
    if (wasRunning) {
      const result = await window.Irrigation.stop();
      if (!result.ok) {
        setError(result.error || 'Failed to stop');
        render({
          running: true,
          firebaseConfigured: true,
          autoMode: autoModeEl.checked,
          hostName: currentHostName,
        });
        return;
      }
      render({ ...result, firebaseConfigured: true });
    } else {
      const port = Number(portInput.value);
      const orgId = orgIdInput.value.trim();
      const hostName = (currentHostName || hostNameInput.value).trim();
      if (!port || port < 1 || port > 65535) {
        setError('Enter a valid port (1–65535)');
        return;
      }
      if (orgId.length < 16) {
        setError('Org ID issue — Settings unlock karke check karein');
        return;
      }
      if (!hostName) {
        setError('Your Name is required — Home pe Edit karke set karein');
        showSection('home');
        enterNameEdit();
        return;
      }
      toggleBtn.textContent = 'Starting…';
      await window.Irrigation.saveSettings({ orgId, hostName, port });
      await saveAutoMode();
      const result = await window.Irrigation.start({
        port,
        orgId,
        hostName,
        withMining: !!autoModeEl.checked,
      });
      if (!result.ok) {
        setError(result.error || 'Failed to start');
        return;
      }
      if (result.warning) setError(result.warning);
      else setError('');
      render({ ...result, firebaseConfigured: true });
    }
  } catch (err) {
    setError(err.message || String(err));
  } finally {
    toggleBtn.disabled = false;
    if (!running) {
      toggleBtn.textContent = 'Start';
      toggleBtn.classList.remove('stop');
    }
  }
});

refreshIpBtn.addEventListener('click', async () => {
  setError('');
  const result = await window.Irrigation.refreshIp();
  publicIpEl.textContent = result.publicIp || 'unknown';
});

copyOrgBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(orgIdInput.value.trim());
    copyOrgBtn.textContent = 'Copied';
    setTimeout(() => {
      copyOrgBtn.textContent = 'Copy';
    }, 1200);
  } catch {
    setError('Could not copy Org ID');
  }
});

regenOrgBtn.addEventListener('click', async () => {
  setError('');
  const result = await window.Irrigation.regenerateOrgId();
  if (!result.ok) {
    setError(result.error || 'Could not regenerate Org ID');
    return;
  }
  orgIdInput.value = result.orgId;
});

copyJazzBtn?.addEventListener('click', async () => {
  const num = (donateJazzEl?.textContent || '').replace(/[^\d]/g, '');
  try {
    await navigator.clipboard.writeText(num || donateJazzEl.textContent.trim());
    copyJazzBtn.textContent = 'Copied';
    setTimeout(() => {
      copyJazzBtn.textContent = 'Copy';
    }, 1200);
  } catch {
    setError('Could not copy JazzCash number');
    showSection('donation');
  }
});

unlockForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  const entered = (settingsPassword?.value || '').trim();
  if (entered === SETTINGS_PASSWORD) {
    settingsUnlocked = true;
    if (lockError) lockError.hidden = true;
    applySettingsLock();
    return;
  }
  settingsUnlocked = false;
  if (lockError) lockError.hidden = false;
  if (settingsPassword) {
    settingsPassword.value = '';
    settingsPassword.focus();
  }
});

lockSettingsBtn?.addEventListener('click', () => {
  settingsUnlocked = false;
  applySettingsLock();
  if (settingsPassword) settingsPassword.focus();
});

const homeNoteToggle = document.getElementById('homeNoteToggle');
const homeNoteBody = document.getElementById('homeNoteBody');
const homeNoteLess = document.getElementById('homeNoteLess');
const homeNoteArticle = document.getElementById('homeNoteArticle');
const homeNoteLine = document.getElementById('homeNoteLine');

const HOME_NOTE_PREVIEW =
  'A simple local check so companion browser extensions can tell whether Irrigation is Running or Off on this PC.';

const HOME_NOTE_PARAS = [
  'Security for extensions is about clarity. Browser tools do important work on your computer, and people make decisions from what a popup shows. If an extension says a related desktop service is available, that claim should match reality on this machine. Irrigation’s Security server exists so companion products can confirm a real local host is online before they treat the path as ready.',
  'Extensions are powerful, but they cannot invent ground truth about another app. Without a local status check, a popup might look confident while the desktop service is closed, stopped, or never started. That false confidence is a security problem of its own: users proceed as if protection is in place when it is not. A short, honest Running or Off signal reduces that gap.',
  'The idea is intentionally modest. This is not a replacement for Chrome’s permission screens, store reviews, or your own judgment about which extensions to install. Those layers still matter. Irrigation adds a practical companion signal: once you already trust tools like FIR Search+ on this PC, those tools can verify that Irrigation’s Security server is actually present here.',
  'Local scope is part of the design. The status is meant for extensions installed on the same computer. It is a same-machine convenience so related products can cooperate without merging into one codebase. Irrigation stays the desktop Security server; the browser extension stays the everyday UI. The handshake between them should be simple, fast, and easy to understand.',
  'Honest labels protect users better than vague marketing. Running should mean the Security server was started on this PC and is answering locally. Off should mean the service is stopped, the app is closed, or the check could not complete. Precise words let people act: start the service, restart, wait, or pause work until the status is healthy again.',
  'Security for extensions also includes fail-soft behavior. If a companion popup cannot reach the local status check in time, it should show Off and continue with the rest of its own features. Blocking an entire product because a status light timed out creates frustration and encourages people to ignore warnings. Soft failure to Off is safer than inventing a “probably fine” state.',
  'Keep the Security server on while you use FIR Search+ or similar extensions on this computer. Home shows Security server status and Connection to Extension together so you can see the basics at a glance. Restart is there when you want a clean local refresh after a long idle period, a confusing status, or a Windows update that left things looking stale.',
  'Home stays simple for everyday use. Advanced connection options live under Settings when you need them—Start, Stop, identity details, or Security server auto on. That split keeps the dashboard calm while still giving you full control whenever you choose to open those options.',
  'Performance stays light. Companion popups can ask for status when they open, and optionally refresh every few seconds while the popup remains visible, without heavy background chatter. Irrigation does not need to push messages into other products. Extensions pull when their UI needs an answer. Low coupling makes the ecosystem easier to maintain and harder to break with unrelated updates.',
  'Naming is part of security communication. “Security server” tells users what this service is for: a trustworthy local foundation for extension-assisted work. “Connection to Extension” describes whether that local relationship looks available. Together they tell a short story without forcing everyone to read a long article. The long article is behind Read more for people who want depth.',
  'Ecosystem products should cooperate without oversharing. A status check should not become a hidden telemetry channel by default. Companion extensions should keep the result local unless they have a clear, disclosed reason to send it elsewhere. Users deserve to know when a security indicator is only for their machine and when anything leaves that machine.',
  'When something looks wrong, start simple. Confirm Security server shows Running on Home. Use Restart if Connection to Extension looks stuck. After sleep, reboot, or a long break, open Irrigation once so the local status is fresh. Most “extension says Off” moments are resolved by starting the Security server.',
  'Security for extensions is also about expectations. Someone installs FIR Search+, launches Irrigation, starts the Security server, and expects a clear green signal. The one-line summary under this heading covers that expectation. Read more opens this longer explanation for power users and anyone curious why a popup still says Off. Show less returns Home to a calm, compact view.',
  'In short, treat this feature as a seatbelt indicator for your local extension stack—not a full audit of the internet, and not a substitute for careful extension permissions. Keep the Security server running while you rely on companion tools, trust clear Running and Off labels, and use Restart when you need the local relationship refreshed. That is practical security: visible, local, and easy to act on.',
  'Good security writing avoids scare tactics. The point is not to frighten people into clicking Restart every minute. The point is to give companion extensions and their users a shared, calm vocabulary. When status is green, work continues. When status is Off, the next step is obvious. Over time that habit builds trust across Irrigation, FIR Search+, and whatever other tools join the same local security story on your PC.',
];

function ensureHomeNoteArticle() {
  if (!homeNoteArticle || homeNoteArticle.dataset.ready === '1') return;
  homeNoteArticle.innerHTML = HOME_NOTE_PARAS.map((t) => `<p>${t}</p>`).join('');
  homeNoteArticle.dataset.ready = '1';
}

function setHomeNoteOpen(open) {
  if (!homeNoteBody || !homeNoteToggle) return;
  if (open) ensureHomeNoteArticle();
  homeNoteBody.hidden = !open;
  if (homeNoteLine) homeNoteLine.hidden = open;
  homeNoteToggle.hidden = open;
  homeNoteToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  homeNoteToggle.textContent = 'Read more';
}

if (homeNoteLine) homeNoteLine.textContent = HOME_NOTE_PREVIEW;

homeNoteToggle?.addEventListener('click', () => setHomeNoteOpen(true));
homeNoteLess?.addEventListener('click', () => setHomeNoteOpen(false));

openExtBtn?.addEventListener('click', async () => {
  try {
    await window.Irrigation.openExternal(CHROME_STORE_URL);
  } catch (err) {
    setError(err.message || 'Could not open Chrome Web Store');
    showSection('apps');
  }
});

openQuizBtn?.addEventListener('click', async () => {
  try {
    await window.Irrigation.openExternal(BEST_QUIZZES_URL);
  } catch (err) {
    setError(err.message || 'Could not open Best Quizzes');
    showSection('apps');
  }
});

rateUsBtn?.addEventListener('click', async () => {
  try {
    await window.Irrigation.openExternal(CHROME_STORE_URL);
  } catch (err) {
    setError(err.message || 'Could not open Chrome Web Store');
    showSection('rate');
  }
});

dlWin10Btn?.addEventListener('click', () => openSetupDownload(dlWin10Btn));
dlLegacyBtn?.addEventListener('click', () => openSetupDownload(dlLegacyBtn));

init();
