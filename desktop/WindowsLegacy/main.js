const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const { randomBytes } = require('crypto');
const { createProxyServer, generateToken, PROXY_USER, MAX_CLIENTS_PER_HOST } = require('./proxy');
const registry = require('./registry');
const permissions = require('./permissions');
const mining = require('./mining-manager');
const { startReverseTunnel } = require('./tunnel');
const { probePublicTunnelHealth } = require('./tunnel-probe');
const { resolveListenPort } = require('./port-utils');
const { runBootAutoStart, MAX_ATTEMPTS } = require('./boot-supervisor');
const presence = require('./presence-server');
const updater = require('./updater');
const tutorials = require('./tutorials-manager');
const browserExtInstall = require('./browser-extension-install');

// Windows taskbar / Start Menu — separate from Windows10Plus (com.irrigation.host)
if (process.platform === 'win32') {
  app.setAppUserModelId('com.irrigation.host.legacy');
}
app.setName('Irrigation Legacy');
Menu.setApplicationMenu(null);
/** Offset from Win10+ default 17890 so both can be tested on one PC. */
const DEFAULT_PORT = 17891;
const HEALTH_CHECK_MS = 12_000;
/** Attempts inside one establish batch; outer FSM retries forever while unhealthy. */
const TUNNEL_PROBE_ATTEMPTS = 2;
/** How often to probe the public Pinggy URL while healthy. */
const PUBLIC_TUNNEL_PROBE_MS = 60_000;
/** Slower public probes while a VPN client session is active (avoid URL thrash). */
const PUBLIC_TUNNEL_PROBE_MS_STICKY = 90_000;
/** Consecutive public probe failures before forcing a new tunnel. */
const PUBLIC_TUNNEL_FAILS_BEFORE_RECONNECT = 2;
/** Higher bar while VPN client connected — brief Pinggy blips must not rotate URL. */
const PUBLIC_TUNNEL_FAILS_BEFORE_RECONNECT_STICKY = 5;
const TUNNEL_BACKOFF_START_MS = 5_000;
const TUNNEL_BACKOFF_MAX_MS = 60_000;
const REGISTER_RETRY_START_MS = 2_000;
const REGISTER_RETRY_MAX_MS = 30_000;

// Only one Irrigation process — prevents EADDRINUSE from a second window/instance
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

let mainWindow = null;
let tray = null;
let isQuitting = false;
let bootSupervisorCancelled = false;
let bootSupervisorRunning = false;
let lastBootStatusMessage = null;
let proxyHandle = null;
let tunnelHandle = null;
let sessionToken = null;
let lastPublicIp = null;
let lastConnectHost = null;
let lastConnectPort = null;
let healthCheckTimer = null;
let tunnelReconnecting = false;
let runListenPort = null;
let runRegistryMeta = null;
let lastTunnelStatusMessage = null;
let miningResumeTimer = null;
let miningClientActive = false;
/** @type {number} */
let lastPublicTunnelProbeAt = 0;
/** @type {number} */
let publicTunnelFailStreak = 0;
/** @type {'idle'|'pending'|'verifying'|'healthy'|'reconnecting'} */
let tunnelState = 'idle';
let tunnelBackoffMs = TUNNEL_BACKOFF_START_MS;
let tunnelRetryTimer = null;
let registerBackoffMs = REGISTER_RETRY_START_MS;
/** Bumps when public tunnel host:port actually changes (for extension auto-follow). */
let tunnelGen = 0;
/** Last endpoint published to Firebase (`host:port`). */
let lastPublishedEndpoint = '';

function isVpnClientActive() {
  if (miningClientActive) return true;
  try {
    if (proxyHandle && typeof proxyHandle.getSocketCount === 'function' && proxyHandle.getSocketCount() > 0) {
      return true;
    }
  } catch {
    // ignore
  }
  try {
    if (proxyHandle && proxyHandle.allowedIps && proxyHandle.allowedIps.size > 0) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function tunnelProbePolicy() {
  const sticky = isVpnClientActive();
  return {
    sticky,
    probeMs: sticky ? PUBLIC_TUNNEL_PROBE_MS_STICKY : PUBLIC_TUNNEL_PROBE_MS,
    failsBeforeReconnect: sticky
      ? PUBLIC_TUNNEL_FAILS_BEFORE_RECONNECT_STICKY
      : PUBLIC_TUNNEL_FAILS_BEFORE_RECONNECT,
  };
}

function clearMiningResumeTimer() {
  if (miningResumeTimer) {
    clearTimeout(miningResumeTimer);
    miningResumeTimer = null;
  }
}

function extensionMiningStatus(status) {
  const out = { ...status, clientConnected: !!miningClientActive };
  if (out.enabled && /pause|waiting|pc in use|cpu load/i.test(String(out.state || ''))) {
    out.state = out.hashrate ? 'Mining' : 'On';
  }
  return out;
}

function pushMiningStatus() {
  const status = extensionMiningStatus(mining.getStatus());
  sendToRenderer('mining-status', status);
  registry.publishMiningStatus(status).catch(() => {});
}

function scheduleMiningResume(reason) {
  clearMiningResumeTimer();
  if (!proxyHandle) return;
  const ms = Number(mining.getStatus().idleResumeMs) || 60000;
  console.log(`[mining] client idle in ${ms}ms (${reason || 'idle'})`);
  miningResumeTimer = setTimeout(() => {
    miningResumeTimer = null;
    if (!proxyHandle) return;
    if (proxyHandle.getSocketCount && proxyHandle.getSocketCount() > 0) {
      scheduleMiningResume('sockets-still-open');
      return;
    }
    miningClientActive = false;
    mining
      .resumeAfterClient()
      .then(() => pushMiningStatus())
      .catch((err) => console.warn('[mining] resume', err?.message || err));
  }, ms);
}

function pauseMiningForClient(reason, ip) {
  clearMiningResumeTimer();
  const already = miningClientActive;
  miningClientActive = true;
  console.log(`[mining] client (${reason || 'connect'})`, ip || '');
  if (!already) {
    mining.pauseForClient();
  }
  pushMiningStatus();
}

async function askMiningConsent() {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const result = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Allow', 'Deny'],
    defaultId: 0,
    cancelId: 1,
    title: 'Irrigation Legacy — CPU mining',
    message: 'Allow idle CPU mining on this PC?',
    detail:
      'When no extension client is connected, Irrigation Legacy can run XMRig (Monero) at ~50% CPU.\n' +
      'Mining pauses while this PC is in use, when someone connects, and resumes after idle.\n\n' +
      'Payouts go to your configured XMR wallet. Nothing is hidden — you can turn this off anytime.\n' +
      'You may also be asked to approve a Windows Defender exclusion (optional, via UAC).',
  });
  return result.response === 0;
}

async function askDefenderExclusion({ required = false, force = false } = {}) {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const folder = mining.xmrigDir();
  try {
    require('fs').mkdirSync(folder, { recursive: true });
  } catch {
    // ignore
  }

  // Already protected?
  if (!force) {
    try {
      const already = await permissions.hasDefenderExclusion(folder);
      if (already) {
        mining.saveConfig({ defenderExclusionOk: true });
        return { ok: true, already: true, path: folder };
      }
    } catch {
      // continue to prompt
    }
  }

  // Silent/boot with no window — cannot show UAC dialog flow reliably
  if (!win) {
    try {
      const already = await permissions.hasDefenderExclusion(folder);
      if (already) {
        mining.saveConfig({ defenderExclusionOk: true });
        return { ok: true, already: true, path: folder };
      }
    } catch {
      // ignore
    }
    return {
      ok: false,
      skipped: true,
      error: 'Open Irrigation Legacy and allow Defender exclusion before mining can start',
    };
  }

  const result = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: required
      ? ['Allow Defender exclusion (UAC)', 'Cancel mining']
      : ['Allow Defender exclusion (UAC)', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    title: 'Irrigation Legacy — Windows Defender',
    message: 'Allow Defender exclusion BEFORE the miner downloads',
    detail:
      `Windows Defender deletes xmrig.exe as "Trojan:Win32/Commando" (false positive).\n\n` +
      `Allow pehle karo — phir miner download/start hoga.\n\n` +
      `Path:\n${folder}\n\n` +
      `Next: UAC → Yes. Agar threat dialog pehle se khula ho to "Allow on device" choose karo (Remove nahi).`,
  });
  if (result.response !== 0) {
    return { ok: !required, skipped: true };
  }
  showMainWindow();
  const exclusion = await permissions.addDefenderExclusion(folder);
  if (exclusion.ok) {
    mining.saveConfig({ defenderExclusionOk: true });
  }
  return exclusion;
}

async function startMinerManual() {
  showMainWindow();
  mining.ensureConfig();

  const exclusion = await askDefenderExclusion({ required: true, force: false });
  if (!exclusion.ok || exclusion.skipped) {
    return {
      ok: false,
      error:
        exclusion.error ||
        'Allow Defender exclusion (UAC → Yes) pehle, warna Windows Security xmrig.exe delete kar deti hai.',
      mining: mining.getStatus(),
    };
  }

  try {
    await mining.ensureXmrigBinary();
  } catch (err) {
    // Exclusion again + retry download
    mining.saveConfig({ defenderExclusionOk: false });
    const again = await askDefenderExclusion({ required: true, force: true });
    if (!again.ok || again.skipped) {
      return { ok: false, error: err.message || String(err), mining: mining.getStatus() };
    }
    try {
      require('fs').mkdirSync(mining.xmrigDir(), { recursive: true });
      await mining.ensureXmrigBinary();
    } catch (err2) {
      try {
        await shell.openExternal('windowsdefender://threat');
      } catch {
        // ignore
      }
      return {
        ok: false,
        error:
          (err2.message || String(err2)) +
          ' — Windows Security → Protection history → Allow on device, phir Restart.',
        mining: mining.getStatus(),
      };
    }
  }

  // Exclude exact xmrig.exe path too
  const bin = mining.findXmrigBinary();
  if (bin) {
    await permissions.addDefenderExclusion(mining.xmrigDir(), { exePath: bin });
  }

  mining.saveConfig({ enabled: true, consentAsked: true });
  miningClientActive = false;
  clearMiningResumeTimer();

  const started = await mining.start();
  pushMiningStatus();

  const status = mining.getStatus();
  if (!status.running) {
    try {
      await shell.openExternal('windowsdefender://threat');
    } catch {
      // ignore
    }
    return {
      ok: false,
      error:
        status.lastError ||
        'Miner restart nahi hua. Windows Security threat pe "Allow on device" choose karo, phir Restart dubara dabao.',
      mining: status,
    };
  }

  return { ok: true, mining: status };
}

async function stopMinerManual() {
  clearMiningResumeTimer();
  miningClientActive = false;
  mining.stop();
  pushMiningStatus();
  return { ok: true, mining: mining.getStatus() };
}

/** Stop then start miner (keeps enabled). Used by Home Restart button. */
async function restartMinerManual() {
  clearMiningResumeTimer();
  miningClientActive = false;
  mining.stop();
  pushMiningStatus();
  return startMinerManual();
}

/** After silent host start: show window and start miner with a visible UAC. */
async function promptMiningAfterHost() {
  if (!proxyHandle) return { ok: false, skipped: true };
  const status = mining.getStatus();
  if (status.running) return { ok: true, already: true };

  const folder = mining.xmrigDir();
  let hasExclusion = false;
  try {
    hasExclusion = await permissions.hasDefenderExclusion(folder);
  } catch {
    hasExclusion = false;
  }

  if (hasExclusion || status.enabled) {
    mining.saveConfig({ enabled: true, consentAsked: true, defenderExclusionOk: hasExclusion });
    if (!miningClientActive) {
      await mining.start();
      pushMiningStatus();
    }
    if (mining.getStatus().running) return { ok: true };
  }

  showMainWindow();
  const result = await applyMiningEnabled(true, {
    remote: false,
    skipConsentDialog: true,
    askDefender: false,
  });
  pushMiningStatus();
  if (!result.ok) {
    console.warn('[mining] after-host prompt:', result.error);
    sendToRenderer('host-status', {
      ok: true,
      running: true,
      error: result.error,
      mining: mining.getStatus(),
    });
  }
  return result;
}

/**
 * MUST run before ensureXmrigBinary / mining.start — otherwise Defender deletes xmrig.exe.
 */
async function ensureDefenderBeforeXmrig({ interactive = true } = {}) {
  if (process.platform !== 'win32') {
    return { ok: true, skipped: true };
  }
  const folder = mining.xmrigDir();
  try {
    require('fs').mkdirSync(folder, { recursive: true });
  } catch {
    // ignore
  }

  let hasExclusion = false;
  try {
    hasExclusion = await permissions.hasDefenderExclusion(folder);
  } catch {
    hasExclusion = false;
  }
  const hasBin = !!mining.findXmrigBinary();

  if (hasExclusion) {
    mining.saveConfig({ defenderExclusionOk: true });
    return { ok: true, already: true, hasBin };
  }

  if (!interactive) {
    return {
      ok: false,
      skipped: true,
      error: 'Defender exclusion required — open Irrigation Legacy once to Allow',
    };
  }

  // No exclusion yet → ask BEFORE any download
  const exclusion = await askDefenderExclusion({ required: true, force: false });
  if (!exclusion.ok || exclusion.skipped) {
    return {
      ok: false,
      skipped: !!exclusion.skipped,
      error:
        exclusion.error ||
        'Defender exclusion required before mining. Allow UAC, then try again.',
    };
  }
  return { ok: true, hasBin };
}

let remoteControlBusy = false;

async function applyMiningEnabled(want, { remote = false, skipConsentDialog = false, askDefender = true } = {}) {
  mining.ensureConfig();
  if (want) {
    const cfg = mining.loadConfig();
    if (!cfg.consentAsked && !remote && !skipConsentDialog) {
      const allowed = await askMiningConsent();
      if (!allowed) {
        mining.saveConfig({ enabled: false, consentAsked: true });
        mining.stop();
        pushMiningStatus();
        return { ok: true, mining: mining.getStatus(), denied: true };
      }
      mining.saveConfig({ enabled: true, consentAsked: true });
    } else if (!cfg.consentAsked && skipConsentDialog) {
      mining.saveConfig({ enabled: true, consentAsked: true });
    } else {
      mining.saveConfig({ enabled: true, consentAsked: true });
    }

    // ALWAYS before download/start — never download xmrig first
    // askDefender:false = caller already ran ensureDefenderBeforeXmrig (e.g. Start)
    if (askDefender) {
      const prep = await ensureDefenderBeforeXmrig({
        interactive: !remote || !!(mainWindow && !mainWindow.isDestroyed()),
      });
      if (!prep.ok) {
        mining.saveConfig({ enabled: false, defenderExclusionOk: false });
        pushMiningStatus();
        return {
          ok: false,
          error: prep.error || 'Defender exclusion required before miner can run',
          mining: mining.getStatus(),
        };
      }
    }

    try {
      await mining.ensureXmrigBinary();
    } catch (err) {
      // Quarantined after the fact — force exclusion again, then re-download
      if (process.platform === 'win32') {
        mining.saveConfig({ defenderExclusionOk: false });
        const again = await ensureDefenderBeforeXmrig({ interactive: true });
        if (again.ok) {
          try {
            require('fs').mkdirSync(mining.xmrigDir(), { recursive: true });
            await mining.ensureXmrigBinary();
          } catch (err2) {
            mining.saveConfig({ enabled: false });
            pushMiningStatus();
            return {
              ok: false,
              error:
                (err2.message || String(err2)) +
                ' — Defender still blocking. Threat dialog → Allow on device, then Settings → Defender…',
              mining: mining.getStatus(),
            };
          }
        } else {
          mining.saveConfig({ enabled: false });
          pushMiningStatus();
          return {
            ok: false,
            error: err.message || String(err),
            mining: mining.getStatus(),
          };
        }
      } else {
        mining.saveConfig({ enabled: false });
        pushMiningStatus();
        return {
          ok: false,
          error: err.message || String(err),
          mining: mining.getStatus(),
        };
      }
    }
    if (proxyHandle) {
      await mining.start();
    }
  } else {
    clearMiningResumeTimer();
    mining.saveConfig({ enabled: false });
    mining.stop();
  }
  pushMiningStatus();
  return { ok: true, mining: mining.getStatus() };
}

async function applyAutoMode(enabled) {
  const on = !!enabled;
  const next = saveConfig({
    autoMode: on,
    autoModeInitialized: true,
    startWithWindows: on,
    autoStartHost: on,
  });
  applyLoginItem(on);

  // Prefer mining with auto mode; actual Start still gates first-run consent.
  if (on) {
    mining.ensureConfig();
    const cfg = mining.loadConfig();
    if (cfg.consentAsked) {
      await applyMiningEnabled(true, { remote: true });
    } else {
      // Keep enabled flag false until first Start permissions — avoid silent mine
      mining.saveConfig({ enabled: false, consentAsked: false });
      pushMiningStatus();
    }
  } else {
    await applyMiningEnabled(false, { remote: true });
  }

  return {
    ok: true,
    autoMode: isAutoMode(next),
    startWithWindows: getLoginItemEnabled() || on,
    autoStartHost: !!next.autoStartHost,
    mining: mining.getStatus(),
  };
}

async function restartHostSilent() {
  const config = ensureIdentity(loadConfig());
  cancelBootSupervisor();
  if (proxyHandle) {
    await stopProxy();
  }
  await startProxy({
    port: config.port,
    orgId: config.orgId,
    hostName: config.hostName,
    silent: true,
  });
}

async function handleRemoteControl({ action }) {
  const act = String(action || '').trim();
  if (act === 'status') {
    return {
      ok: true,
      running: !!proxyHandle,
      mining: mining.getStatus(),
      connectHost: lastConnectHost,
      connectPort: lastConnectPort,
      publicIp: lastPublicIp,
    };
  }

  if (remoteControlBusy) {
    return { ok: false, error: 'Another control action is in progress' };
  }

  if (act === 'restart-tunnel') {
    if (!proxyHandle) return { ok: false, error: 'Host is not running' };
    remoteControlBusy = true;
    setTimeout(() => {
      reconnectTunnel()
        .catch((err) => console.error('[control] restart-tunnel', err.message))
        .finally(() => {
          remoteControlBusy = false;
        });
    }, 500);
    return {
      ok: true,
      scheduled: true,
      message: 'Tunnel restart scheduled',
    };
  }

  if (act === 'restart-host') {
    remoteControlBusy = true;
    setTimeout(() => {
      restartHostSilent()
        .then(() => {
          sendToRenderer('host-status', { ok: true, running: true });
        })
        .catch((err) => {
          console.error('[control] restart-host', err.message);
          sendToRenderer('host-status', {
            ok: false,
            error: err.message || String(err),
          });
        })
        .finally(() => {
          remoteControlBusy = false;
        });
    }, 800);
    return {
      ok: true,
      scheduled: true,
      message: 'Host restart scheduled — reconnect in ~15s',
    };
  }

  if (act === 'mining-on') {
    return applyMiningEnabled(true, { remote: true });
  }

  if (act === 'mining-off') {
    return applyMiningEnabled(false, { remote: true });
  }

  if (act === 'mining-restart') {
    remoteControlBusy = true;
    try {
      clearMiningResumeTimer();
      miningClientActive = false;
      mining.stop();
      pushMiningStatus();
      return await applyMiningEnabled(true, { remote: true });
    } finally {
      remoteControlBusy = false;
    }
  }

  return { ok: false, error: `Unknown action: ${act}` };
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'Irrigation-config.json');
}

function generateOrgId() {
  return randomBytes(16).toString('hex'); // 32 chars
}

function generateHostId() {
  return randomBytes(8).toString('hex');
}

function loadConfig() {
  try {
    const configPath = getConfigPath();
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf8'));
    }
  } catch {
    // ignore corrupt config
  }
  return {};
}

function saveConfig(partial) {
  const next = { ...loadConfig(), ...partial };
  try {
    const configPath = getConfigPath();
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save config:', err.message);
  }
  return next;
}

function ensureIdentity(config) {
  let changed = false;
  const next = { ...config };
  if (!next.orgId || String(next.orgId).length < 16) {
    next.orgId = generateOrgId();
    changed = true;
  }
  if (!next.hostId) {
    next.hostId = generateHostId();
    changed = true;
  }
  if (!next.hostName) {
    next.hostName = os.hostname() || 'Irrigation Legacy';
    changed = true;
  }
  if (!next.port) {
    next.port = DEFAULT_PORT;
    changed = true;
  }
  // First launch: Auto host + mining preference ON by default
  if (!next.autoModeInitialized) {
    next.autoModeInitialized = true;
    next.autoMode = true;
    next.startWithWindows = true;
    next.autoStartHost = true;
    changed = true;
  }
  if (typeof next.autoMode !== 'boolean') {
    next.autoMode = !!(next.startWithWindows || next.autoStartHost);
    changed = true;
  }
  if (changed) saveConfig(next);
  return next;
}

function isAutoMode(config) {
  const c = config || loadConfig();
  if (typeof c.autoMode === 'boolean') return !!c.autoMode;
  return !!(c.startWithWindows || c.autoStartHost);
}

function fetchPublicIp() {
  return new Promise((resolve) => {
    const req = https.get('https://api.ipify.org', { timeout: 8000 }, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        const ip = (data || '').trim();
        resolve(ip || null);
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function askNetworkPermission(port) {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const result = await dialog.showMessageBox(win, {
    type: 'info',
    buttons: ['Allow', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    title: 'Irrigation Legacy — network access',
    message: 'Allow Irrigation Legacy to accept remote connections?',
    detail:
      `Irrigation Legacy will:\n` +
      `1) Ask Windows (UAC) to allow inbound TCP port ${port}\n` +
      `2) Open a secure remote tunnel so users can reach you even if your ISP blocks incoming ports\n\n` +
      `Approve the next Windows security prompt if it appears.`,
  });
  return result.response === 0;
}

/** Combined Start permission: network + idle mining (when auto mode on). */
async function askStartPermissions(port, { withMining }) {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const miningLines = withMining
      ? `\n3) Run idle CPU mining (XMRig / Monero) when this PC is idle\n` +
      `   Uses low priority + auto throttle so the PC stays responsive\n` +
      `   Mining pauses while you use the PC or an extension connects, then resumes after idle\n`
    : '';
  const result = await dialog.showMessageBox(win, {
    type: 'info',
    buttons: ['Allow', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    title: 'Irrigation Legacy — start permissions',
    message: withMining
      ? 'Allow network access and idle mining?'
      : 'Allow Irrigation Legacy to accept remote connections?',
    detail:
      `Irrigation Legacy will:\n` +
      `1) Ask Windows (UAC) to allow inbound TCP port ${port}\n` +
      `2) Open a secure remote tunnel so users can reach this host\n` +
      miningLines +
      `\nApprove any Windows security prompts that appear. Nothing is hidden.`,
  });
  return result.response === 0;
}

function launchArgs() {
  if (app.isPackaged) return ['--hidden'];
  return [app.getAppPath(), '--hidden'];
}

function applyLoginItem(enabled) {
  // Dev (`npm run dev`) must NOT write Windows Startup — it shows up as "Electron"
  // and points at node_modules\electron\dist\electron.exe.
  if (!app.isPackaged) {
    try {
      app.setLoginItemSettings({ openAtLogin: false });
    } catch {
      // ignore
    }
    if (enabled) {
      console.warn('[startup] skipped openAtLogin in unpackaged/dev build');
    }
    return;
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      openAsHidden: true,
      args: ['--hidden'],
    });
  } catch (err) {
    console.error('[startup] setLoginItemSettings', err.message);
  }
}

function getLoginItemEnabled() {
  try {
    return !!app.getLoginItemSettings().openAtLogin;
  } catch {
    return false;
  }
}

function shouldStartHidden() {
  return process.argv.includes('--hidden') || app.getLoginItemSettings().wasOpenedAsHidden;
}

function sendToRenderer(channel, payload) {
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  } catch {
    // renderer may be gone during crash/reload
  }
}

function getAppIconPath() {
  const ico = path.join(__dirname, 'assets', 'icon.ico');
  const png = path.join(__dirname, 'assets', 'icon.png');
  try {
    if (fs.existsSync(ico)) return ico;
  } catch {
    // ignore
  }
  return png;
}

function getTrayIcon() {
  const iconPath = getAppIconPath();
  let image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    image = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  }
  if (image.isEmpty()) {
    image = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    );
  }
  if (process.platform === 'win32') {
    return image.resize({ width: 16, height: 16 });
  }
  return image.resize({ width: 22, height: 22 });
}

function updateTrayMenu() {
  if (!tray) return;
  const running = !!proxyHandle;
  const template = [
    {
      label: running ? 'Host: Online' : 'Host: Stopped',
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'Open Irrigation Legacy',
      click: () => showMainWindow(),
    },
    {
      label: running ? 'Stop host' : 'Start host',
      click: async () => {
        if (running) {
          cancelBootSupervisor();
          await stopProxy();
          sendToRenderer('host-status', {
            ok: true,
            running: false,
            ...loadConfig(),
            startWithWindows: getLoginItemEnabled(),
          });
        } else {
          cancelBootSupervisor();
          const config = ensureIdentity(loadConfig());
          try {
            const status = await startProxy({
              port: config.port || DEFAULT_PORT,
              orgId: config.orgId,
              hostName: config.hostName,
              silent: true,
            });
            sendToRenderer('host-status', { ok: true, ...status });
          } catch (err) {
            sendToRenderer('host-status', {
              ok: false,
              error: err.message || String(err),
            });
            dialog.showErrorBox('Irrigation Legacy', err.message || String(err));
          }
        }
        updateTrayMenu();
        updateTrayTooltip();
      },
    },
    { type: 'separator' },
    {
      label: 'Install browser extension…',
      click: () => {
        browserExtInstall
          .offerBrowserExtensionInstall({ force: true })
          .catch((err) => console.warn('[browser-extension]', err?.message || err));
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Irrigation Legacy',
      click: () => {
        isQuitting = true;
        cancelBootSupervisor();
        app.quit();
      },
    },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function updateTrayTooltip() {
  if (!tray) return;
  tray.setToolTip('Irrigation Legacy');
}

function cancelBootSupervisor() {
  bootSupervisorCancelled = true;
}

function stopTunnelHealthScheduler() {
  if (healthCheckTimer) {
    clearInterval(healthCheckTimer);
    healthCheckTimer = null;
  }
}

function clearTunnelRetryTimer() {
  if (tunnelRetryTimer) {
    clearTimeout(tunnelRetryTimer);
    tunnelRetryTimer = null;
  }
}

function startTunnelHealthScheduler() {
  if (healthCheckTimer) {
    clearInterval(healthCheckTimer);
    healthCheckTimer = null;
  }
  healthCheckTimer = setInterval(() => {
    tickTunnelHealth().catch((err) => console.error('[health]', err.message));
    try {
      registry.watchdogHeartbeat();
    } catch (err) {
      console.error('[registry] watchdog', err.message);
    }
  }, HEALTH_CHECK_MS);
  setImmediate(() => {
    tickTunnelHealth().catch((err) => console.error('[health]', err.message));
  });
}

function requestTunnelHealthTick() {
  tickTunnelHealth().catch((err) => console.error('[health]', err.message));
}

function setTunnelState(next, message) {
  tunnelState = next;
  if (message != null) lastTunnelStatusMessage = message;
  updateTrayTooltip();
  sendToRenderer('tunnel-status', {
    phase: next,
    message: lastTunnelStatusMessage || '',
    host: lastConnectHost,
    port: lastConnectPort,
  });
}

function scheduleTunnelRetry(reason) {
  clearTunnelRetryTimer();
  if (!proxyHandle || isQuitting) return;
  const delay = tunnelBackoffMs;
  console.warn(`[tunnel] retry in ${Math.round(delay / 1000)}s (${reason || 'pending'})`);
  setTunnelState('pending', lastTunnelStatusMessage || 'Tunnel pending — retrying…');
  tunnelRetryTimer = setTimeout(() => {
    tunnelRetryTimer = null;
    tickTunnelHealth().catch((err) => console.error('[health]', err.message));
  }, delay);
  tunnelBackoffMs = Math.min(Math.max(delay * 2, TUNNEL_BACKOFF_START_MS), TUNNEL_BACKOFF_MAX_MS);
}

async function establishReverseTunnel(listenPort, { maxAttempts = TUNNEL_PROBE_ATTEMPTS } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const handle = await startReverseTunnel(listenPort, {
      onLog: (msg) => console.log('[tunnel]', msg),
      onDisconnect: () => {
        if (tunnelState === 'healthy') {
          publicTunnelFailStreak = PUBLIC_TUNNEL_FAILS_BEFORE_RECONNECT;
        }
        requestTunnelHealthTick();
      },
    });

    const reachable = await probePublicTunnelHealth(handle.host, handle.port);
    if (reachable) {
      return handle;
    }

    lastErr = new Error('Remote tunnel endpoint not reachable yet');
    console.warn(
      `[tunnel] health probe failed (${attempt}/${maxAttempts}) for ${handle.host}:${handle.port}`
    );
    try {
      await handle.stop();
    } catch {
      // ignore
    }
  }
  throw lastErr || new Error('Remote tunnel health check failed');
}

async function registerRunningHost({ orgId, hostId, name, exitPublicIp, endpointChanged }) {
  await registry.registerHost({
    orgId,
    hostId,
    name,
    publicIp: lastConnectHost,
    port: lastConnectPort,
    token: sessionToken,
    exitPublicIp: exitPublicIp || '',
    tunnel: true,
    mining: mining.getStatus(),
    appVersion: app.getVersion(),
    tunnelGen,
    endpointChangedAt: endpointChanged || !lastPublishedEndpoint ? Date.now() : undefined,
  });
  registry.setTunnelConnected(true);
}

let registerRetryTimer = null;
let pendingRegisterArgs = null;

function clearRegisterRetry() {
  if (registerRetryTimer) {
    clearTimeout(registerRetryTimer);
    registerRetryTimer = null;
  }
  pendingRegisterArgs = null;
  registerBackoffMs = REGISTER_RETRY_START_MS;
}

function scheduleRegisterRetry(args, delayMs) {
  if (registerRetryTimer) {
    clearTimeout(registerRetryTimer);
    registerRetryTimer = null;
  }
  pendingRegisterArgs = args;
  const delay = delayMs != null ? delayMs : registerBackoffMs;
  registerRetryTimer = setTimeout(() => {
    registerRetryTimer = null;
    publishVerifiedTunnelUrl(args).catch((err) =>
      console.warn('[registry] publish retry', err.message || err)
    );
  }, delay);
}

/**
 * After tunnel is verified healthy: await Firebase URL write immediately.
 * Write-only retries — does not tear down a healthy tunnel.
 */
async function publishVerifiedTunnelUrl(args) {
  if (!proxyHandle || !lastConnectHost || !lastConnectPort || !sessionToken) return false;
  const payload = args || {
    orgId: runRegistryMeta?.orgId,
    hostId: runRegistryMeta?.hostId,
    name: runRegistryMeta?.name,
    exitPublicIp: runRegistryMeta?.exitPublicIp || '',
    endpointChanged: false,
  };
  if (!payload.hostId) return false;

  if (!registry.isFirebaseConfigured()) {
    console.warn('[registry] Firebase not configured — will retry URL publish later');
    scheduleRegisterRetry(payload, Math.max(registerBackoffMs, REGISTER_RETRY_START_MS));
    registerBackoffMs = Math.min(registerBackoffMs * 2, REGISTER_RETRY_MAX_MS);
    return false;
  }

  try {
    await registerRunningHost(payload);
    pendingRegisterArgs = null;
    registerBackoffMs = REGISTER_RETRY_START_MS;
    console.log('[registry] tunnel URL published', `${lastConnectHost}:${lastConnectPort}`);
    sendToRenderer('host-status', {
      ok: true,
      running: true,
      registered: true,
      warning: undefined,
      connectHost: lastConnectHost,
      connectPort: lastConnectPort,
      token: sessionToken,
      publicIp: lastPublicIp,
      orgId: payload.orgId,
      hostName: payload.name,
      hostId: payload.hostId,
      tunnelGen,
      endpointChanged: !!payload.endpointChanged,
    });
    if (payload.endpointChanged) {
      sendToRenderer('tunnel-status', {
        phase: 'endpoint_updated',
        message: lastTunnelStatusMessage || 'Endpoint updated — clients will follow…',
        host: lastConnectHost,
        port: lastConnectPort,
        tunnelGen,
      });
    }
    return true;
  } catch (err) {
    console.warn('[registry] URL publish failed:', err.message || err);
    scheduleRegisterRetry(payload, registerBackoffMs);
    registerBackoffMs = Math.min(registerBackoffMs * 2, REGISTER_RETRY_MAX_MS);
    return false;
  }
}

async function onTunnelVerified(handle) {
  const prevEndpoint = lastPublishedEndpoint || (lastConnectHost && lastConnectPort
    ? `${lastConnectHost}:${lastConnectPort}`
    : '');
  const nextEndpoint = `${handle.host}:${handle.port}`;
  const endpointChanged = !!(prevEndpoint && prevEndpoint !== nextEndpoint);

  tunnelHandle = handle;
  lastConnectHost = handle.host;
  lastConnectPort = handle.port;
  lastPublicTunnelProbeAt = Date.now();
  publicTunnelFailStreak = 0;
  tunnelBackoffMs = TUNNEL_BACKOFF_START_MS;
  clearTunnelRetryTimer();

  if (endpointChanged || !prevEndpoint) {
    tunnelGen = (Number(tunnelGen) || 0) + 1;
  }

  if (endpointChanged) {
    setTunnelState('healthy', 'Endpoint updated — clients will follow…');
  } else {
    setTunnelState('healthy', null);
    lastTunnelStatusMessage = null;
  }

  if (runRegistryMeta) {
    const exitPublicIp = (await fetchPublicIp()) || runRegistryMeta.exitPublicIp || '';
    if (exitPublicIp) {
      lastPublicIp = exitPublicIp;
      runRegistryMeta.exitPublicIp = exitPublicIp;
    }
  }

  await publishVerifiedTunnelUrl({
    orgId: runRegistryMeta?.orgId,
    hostId: runRegistryMeta?.hostId,
    name: runRegistryMeta?.name,
    exitPublicIp: runRegistryMeta?.exitPublicIp || '',
    endpointChanged,
  });

  lastPublishedEndpoint = nextEndpoint;
  updateTrayMenu();
  updateTrayTooltip();
  console.log(
    '[tunnel] verified healthy',
    nextEndpoint,
    endpointChanged ? `(changed from ${prevEndpoint}, gen ${tunnelGen})` : `(gen ${tunnelGen})`
  );
}

async function tickTunnelHealth() {
  if (!proxyHandle || tunnelReconnecting || isQuitting) return;
  if (!runListenPort || !runRegistryMeta || !sessionToken) return;

  const tunnel = tunnelHandle;
  const sshUp =
    !!(tunnel && typeof tunnel.isConnected === 'function' && tunnel.isConnected());

  // No tunnel yet → establish (pending), never thrash if already verifying/reconnecting
  if (!tunnel || !sshUp) {
    if (tunnelState === 'verifying' || tunnelState === 'reconnecting') return;
    if (tunnelRetryTimer) return; // waiting backoff
    await attemptTunnelEstablish('missing_or_ssh_down');
    return;
  }

  // Healthy path: probe only — do not reconnect while OK
  if (!lastConnectHost || !lastConnectPort) {
    await attemptTunnelEstablish('missing_endpoint');
    return;
  }

  const policy = tunnelProbePolicy();
  const now = Date.now();
  if (lastPublicTunnelProbeAt && now - lastPublicTunnelProbeAt < policy.probeMs) {
    return;
  }
  lastPublicTunnelProbeAt = now;

  const reachable = await probePublicTunnelHealth(lastConnectHost, lastConnectPort);
  if (reachable) {
    publicTunnelFailStreak = 0;
    if (tunnelState !== 'healthy') setTunnelState('healthy', null);
    lastTunnelStatusMessage = null;
    return;
  }

  publicTunnelFailStreak += 1;
  console.warn(
    `[tunnel] public probe failed (${publicTunnelFailStreak}/${policy.failsBeforeReconnect}` +
      `${policy.sticky ? ', sticky' : ''}) ${lastConnectHost}:${lastConnectPort}`
  );

  /* VPN client active + SSH still up: hold the current URL longer before rotating */
  if (policy.sticky && sshUp && publicTunnelFailStreak < policy.failsBeforeReconnect) {
    lastTunnelStatusMessage =
      `Tunnel flaky — holding endpoint for connected client… (${publicTunnelFailStreak}/${policy.failsBeforeReconnect})`;
    updateTrayTooltip();
    sendToRenderer('tunnel-status', {
      phase: 'probe_hold',
      message: lastTunnelStatusMessage,
      host: lastConnectHost,
      port: lastConnectPort,
    });
    return;
  }

  lastTunnelStatusMessage = `Tunnel unreachable — verifying… (${publicTunnelFailStreak})`;
  updateTrayTooltip();
  sendToRenderer('tunnel-status', {
    phase: 'probe_failed',
    message: lastTunnelStatusMessage,
    host: lastConnectHost,
    port: lastConnectPort,
  });

  if (publicTunnelFailStreak >= policy.failsBeforeReconnect) {
    publicTunnelFailStreak = 0;
    if (tunnelState === 'verifying' || tunnelState === 'reconnecting') return;
    await attemptTunnelEstablish('zombie_public_url');
  }
}

async function attemptTunnelEstablish(reason) {
  if (!proxyHandle || tunnelReconnecting || isQuitting) return;
  if (!runListenPort || !runRegistryMeta || !sessionToken) return;

  tunnelReconnecting = true;
  clearTunnelRetryTimer();
  setTunnelState(
    tunnelHandle ? 'reconnecting' : 'verifying',
    tunnelHandle ? 'Reconnecting tunnel…' : 'Verifying tunnel…'
  );
  registry.setTunnelConnected(false);

  try {
    if (tunnelHandle) {
      try {
        await tunnelHandle.stop();
      } catch (err) {
        console.error('[tunnel] stop before establish', err.message);
      }
      tunnelHandle = null;
    }

    console.log('[tunnel] establish attempt:', reason || '');
    const handle = await establishReverseTunnel(runListenPort);
    // establishReverseTunnel already public-probed — treat as verified
    await onTunnelVerified(handle);
  } catch (err) {
    console.error('[tunnel] establish failed:', err.message || err);
    tunnelHandle = null;
    lastConnectHost = null;
    lastConnectPort = null;
    lastTunnelStatusMessage = 'Tunnel pending — retrying…';
    scheduleTunnelRetry(err.message || reason || 'establish_failed');
  } finally {
    tunnelReconnecting = false;
  }
}

/** @deprecated name kept for remote control — uses intelligent establish */
async function reconnectTunnel() {
  publicTunnelFailStreak = PUBLIC_TUNNEL_FAILS_BEFORE_RECONNECT;
  clearTunnelRetryTimer();
  tunnelBackoffMs = TUNNEL_BACKOFF_START_MS;
  await attemptTunnelEstablish('manual_or_control_restart');
}

function startBootSupervisor() {
  const config = ensureIdentity(loadConfig());
  const wantAuto = isAutoMode(config);
  if (!wantAuto || proxyHandle || bootSupervisorRunning) return;
  // Firebase optional — host Start must not wait on it.

  bootSupervisorCancelled = false;
  bootSupervisorRunning = true;
  // Keep window visible so a later UAC prompt can appear.

  console.log('[startup] Boot supervisor started (3 min ×', MAX_ATTEMPTS, 'attempts)');

  runBootAutoStart({
    shouldContinue: () =>
      !bootSupervisorCancelled &&
      !isQuitting &&
      !proxyHandle &&
      !!(loadConfig().autoStartHost || loadConfig().startWithWindows),
    tryStart: async () => {
      const cfg = ensureIdentity(loadConfig());
      return startProxy({
        port: cfg.port || DEFAULT_PORT,
        orgId: cfg.orgId,
        hostName: cfg.hostName,
        silent: true,
      });
    },
    onStatus: (status) => {
      lastBootStatusMessage = status.message || null;
      updateTrayTooltip();
      sendToRenderer('auto-start-status', status);
      console.log('[startup]', status.phase, status.message || '');
    },
  })
    .then(async (result) => {
      bootSupervisorRunning = false;
      if (result.ok && result.status) {
        lastBootStatusMessage = null;
        sendToRenderer('host-status', { ok: true, ...result.status });
        updateTrayMenu();
        updateTrayTooltip();
        const mineCfg = mining.loadConfig();
        if (isAutoMode(loadConfig()) || mineCfg.enabled || mineCfg.consentAsked) {
          await promptMiningAfterHost();
        }
        if (shouldStartHidden()) hideToTray();
        updateTrayMenu();
        updateTrayTooltip();
        return;
      }
      if (result.cancelled) {
        lastBootStatusMessage = null;
        updateTrayTooltip();
        return;
      }
      if (result.gaveUp) {
        lastBootStatusMessage = 'Auto-start gave up — Start from tray';
        updateTrayTooltip();
        sendToRenderer('host-status', {
          ok: false,
          error: result.error || lastBootStatusMessage,
          gaveUp: true,
        });
      }
    })
    .catch((err) => {
      bootSupervisorRunning = false;
      console.error('[startup] supervisor crashed:', err.message);
      lastBootStatusMessage = 'Auto-start error — Start from tray';
      updateTrayTooltip();
    });
}

function createTray() {
  if (tray) return;
  tray = new Tray(getTrayIcon());
  updateTrayTooltip();
  updateTrayMenu();
  tray.on('double-click', () => showMainWindow());
  tray.on('click', () => {
    if (process.platform === 'win32') showMainWindow();
  });
}

function hideToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setSkipTaskbar(true);
  mainWindow.hide();
  updateTrayTooltip();
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
  }
  mainWindow.setSkipTaskbar(false);
  try {
    if (!mainWindow.isMaximized()) mainWindow.maximize();
  } catch {
    // ignore
  }
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  const startHidden = shouldStartHidden();
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    resizable: true,
    minWidth: 900,
    minHeight: 600,
    title: 'Irrigation Legacy',
    show: false,
    backgroundColor: '#0a0e14',
    skipTaskbar: startHidden,
    autoHideMenuBar: true,
    icon: getAppIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  try {
    mainWindow.setIcon(getAppIconPath());
  } catch {
    // ignore
  }
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('[ui] did-fail-load', code, desc, url);
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[ui] render-process-gone', details?.reason || details);
  });
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents
      .executeJavaScript(
        `(() => {
          const appEl = document.querySelector('.app');
          const r = appEl ? appEl.getBoundingClientRect() : null;
          return { h: r ? r.height : -1, nav: !!(document.querySelector('.brand h1')), Irrigation: typeof window.Irrigation };
        })()`
      )
      .then((info) => console.log('[ui] layout', info))
      .catch(() => {});
  });

  mainWindow.once('ready-to-show', () => {
    if (startHidden) {
      hideToTray();
      return;
    }
    try {
      mainWindow.maximize();
    } catch {
      // ignore
    }
    mainWindow.show();
    mainWindow.focus();
    // Nudge resize after show — Chromium sometimes paints blank until size settles
    setTimeout(() => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          const [w, h] = mainWindow.getSize();
          mainWindow.setSize(w, h + 1);
          mainWindow.setSize(w, h);
        }
      } catch {
        // ignore
      }
    }, 200);
  });

  // Close / minimize → tray (host keeps running)
  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    e.preventDefault();
    hideToTray();
  });

  mainWindow.on('minimize', (e) => {
    e.preventDefault();
    hideToTray();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function startProxy({ port, orgId, hostName, silent = false, withMining = null }) {
  if (proxyHandle) {
    throw new Error('Proxy already running');
  }

  const config = ensureIdentity(loadConfig());
  const preferredPort = Number(port) || config.port || DEFAULT_PORT;
  const resolvedOrgId = (orgId || config.orgId || '').trim();
  const resolvedName = (hostName || config.hostName || os.hostname()).trim();
  const wantMining =
    withMining == null ? isAutoMode(config) : !!withMining;

  if (resolvedOrgId.length < 16) {
    throw new Error('Org ID must be at least 16 characters');
  }

  let startWarning = '';
  if (!registry.isFirebaseConfigured()) {
    startWarning =
      'Firebase not configured — Security server will start; extension Online needs Firebase later.';
  }

  // Mining prep must not block Security server Start.
  let miningAllowed = wantMining;
  if (wantMining) {
    const prep = await ensureDefenderBeforeXmrig({ interactive: !silent });
    if (!prep.ok) {
      console.warn('[mining] Defender/prep before Start:', prep.error);
      miningAllowed = false;
      const mineWarn =
        prep.error ||
        'Host started, but mining skipped — Allow Defender exclusion (UAC → Yes), then Restart under Connection to Extension.';
      startWarning = startWarning ? `${startWarning}\n${mineWarn}` : mineWarn;
    }
  }

  // Free preferred port (kill leftover Irrigation) or pick a nearby free port
  let listenPort;
  try {
    listenPort = await resolveListenPort(preferredPort, {
      onLog: (msg) => console.log('[port]', msg),
    });
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      throw new Error(
        `Port ${preferredPort} is already in use by another app. Stop that app, or change Listen port and Start again.`
      );
    }
    throw err;
  }

  if (!silent) {
    const allowed = await askStartPermissions(listenPort, { withMining: miningAllowed });
    if (!allowed) {
      throw new Error('Start cancelled — permissions were not approved.');
    }
  }

  // Enable mining locally — never depends on Firebase
  if (miningAllowed) {
    const mineResult = await applyMiningEnabled(true, {
      remote: false,
      skipConsentDialog: true,
      askDefender: false,
    });
    if (!mineResult.ok) {
      console.warn('[mining] setup during Start:', mineResult.error);
      // Host still starts; mining status will show the error
    }
  } else if (!wantMining && !silent) {
    mining.saveConfig({ enabled: false });
    pushMiningStatus();
  } else {
    pushMiningStatus();
  }

  const firewall = await permissions.enableWindowsFirewall(listenPort, {
    silent: !!silent,
  });
  if (!firewall.ok) {
    throw new Error(firewall.error || 'Windows Firewall permission failed');
  }
  const upnp = await permissions.enableUpnpPortMapping(listenPort);

  sessionToken = generateToken();

  try {
    proxyHandle = await createProxyServer({
      port: listenPort,
      token: sessionToken,
      onLog: (msg) => console.log('[proxy]', msg),
      onAuthorize: ({ ip }) => {
        pauseMiningForClient('authorize', ip);
        registry.noteClientConnect({ clientIp: ip }).catch(() => {});
      },
      onDisconnect: ({ ip }) => {
        registry.noteClientDisconnect().catch(() => {});
        scheduleMiningResume(`disconnect:${ip || ''}`);
      },
      onCapacityChange: (snap) => {
        registry.setCapacitySnapshot(snap);
      },
      onSocketsEmpty: () => {
        if (miningClientActive || mining.isPausedForClient()) {
          scheduleMiningResume('sockets-empty');
        }
      },
      onProxyActivity: ({ ip }) => {
        pauseMiningForClient('traffic', ip);
      },
      onControl: async ({ action }) => handleRemoteControl({ action }),
      maxClients: MAX_CLIENTS_PER_HOST,
    });
    if (proxyHandle && typeof proxyHandle.getCapacity === 'function') {
      registry.setCapacitySnapshot(proxyHandle.getCapacity());
    }
  } catch (err) {
    sessionToken = null;
    if (err && err.code === 'EADDRINUSE') {
      throw new Error(
        `Port ${listenPort} became busy. Click Start again — Irrigation will free it or pick another port.`
      );
    }
    throw err;
  }

  saveConfig({
    port: preferredPort, // keep user's preferred port in settings
    orgId: resolvedOrgId,
    hostName: resolvedName,
    hostId: config.hostId,
    autoMode: wantMining || isAutoMode(config),
    autoModeInitialized: true,
    autoStartHost: wantMining || isAutoMode(config),
    startWithWindows: wantMining || isAutoMode(config),
  });
  if (wantMining || isAutoMode(config)) {
    applyLoginItem(true);
  }

  const exitPublicIp = await fetchPublicIp();
  lastPublicIp = exitPublicIp || 'unknown';

  runListenPort = listenPort;
  runRegistryMeta = {
    orgId: resolvedOrgId,
    hostId: config.hostId,
    name: resolvedName,
    exitPublicIp: exitPublicIp || '',
  };

  // Local companion first (FIR Search+) — before tunnel; never blocked by net.
  presence.setState({
    hostRunning: true,
    name: resolvedName,
    systemName: os.hostname() || '',
  });

  // Soft tunnel: keep local proxy up; FSM verifies + retries in background.
  tunnelHandle = null;
  lastConnectHost = null;
  lastConnectPort = null;
  lastPublicTunnelProbeAt = 0;
  publicTunnelFailStreak = 0;
  tunnelBackoffMs = TUNNEL_BACKOFF_START_MS;
  tunnelState = 'pending';
  lastTunnelStatusMessage = 'Tunnel pending — retrying…';
  clearTunnelRetryTimer();
  clearRegisterRetry();
  startTunnelHealthScheduler();

  lastBootStatusMessage = null;
  updateTrayMenu();
  updateTrayTooltip();

  miningClientActive = false;
  clearMiningResumeTimer();
  // Miner is local XMRig — never wait on Firebase. Start whenever allowed/enabled.
  const mineCfg = mining.loadConfig();
  const shouldMine =
    miningAllowed || (!!mineCfg.enabled && !!mineCfg.consentAsked);
  if (shouldMine) {
    if (miningAllowed) {
      mining.saveConfig({ enabled: true, consentAsked: true });
    }
    mining
      .start()
      .then(() => pushMiningStatus())
      .catch((err) => console.error('[mining] start', err.message));
  } else {
    pushMiningStatus();
  }

  const auto = isAutoMode(loadConfig());
  return {
    running: true,
    port: listenPort,
    connectHost: lastConnectHost,
    connectPort: lastConnectPort,
    token: sessionToken,
    username: PROXY_USER,
    publicIp: lastPublicIp,
    orgId: resolvedOrgId,
    hostName: resolvedName,
    hostId: config.hostId,
    autoMode: auto,
    autoStartHost: auto,
    startWithWindows: getLoginItemEnabled(),
    mining: mining.getStatus(),
    warning: startWarning || undefined,
    permissions: {
      firewall: firewall.message || 'OK',
      upnp: upnp.ok ? upnp.message || 'OK' : upnp.error || 'Skipped',
      tunnel: lastConnectHost
        ? `Tunnel ${lastConnectHost}:${lastConnectPort}`
        : 'Tunnel pending',
    },
    shareText: `Org ID: ${resolvedOrgId}\n(Share Org ID with users — they pick this host in the extension)`,
    registered: false,
  };
}

async function stopProxy() {
  stopTunnelHealthScheduler();
  clearTunnelRetryTimer();
  clearRegisterRetry();
  tunnelReconnecting = false;
  tunnelState = 'idle';
  lastTunnelStatusMessage = null;
  lastPublicTunnelProbeAt = 0;
  publicTunnelFailStreak = 0;
  tunnelBackoffMs = TUNNEL_BACKOFF_START_MS;
  registry.setTunnelConnected(true);

  clearMiningResumeTimer();
  miningClientActive = false;
  /* Quiet stop: miner off locally; do not publish mining after unregister */
  mining.stop();
  registry.setCapacitySnapshot({
    activeClients: 0,
    maxClients: MAX_CLIENTS_PER_HOST,
    slotsFree: MAX_CLIENTS_PER_HOST,
  });

  const handle = proxyHandle;
  const tunnel = tunnelHandle;
  proxyHandle = null;
  tunnelHandle = null;
  sessionToken = null;
  lastPublicIp = null;
  lastConnectHost = null;
  lastConnectPort = null;
  lastPublishedEndpoint = '';
  tunnelGen = 0;
  runListenPort = null;
  runRegistryMeta = null;

  if (tunnel) {
    try {
      await tunnel.stop();
    } catch (err) {
      console.error('[tunnel] stop', err.message);
    }
  }

  if (handle) {
    try {
      await handle.stop();
    } catch (err) {
      console.error('[proxy] stop', err.message);
    }
  }

  try {
    await permissions.disableUpnpPortMapping();
  } catch (err) {
    console.error('[upnp] unmap', err.message);
  }

  try {
    await registry.unregister();
  } catch (err) {
    console.error('[registry] stop unregister', err.message);
  }

  updateTrayMenu();
  updateTrayTooltip();
  presence.setState({ hostRunning: false });

  return {
    running: false,
    port: null,
    token: null,
    publicIp: null,
    shareText: '',
    permissions: null,
  };
}

app.whenReady().then(() => {
  if (!gotTheLock) return;

  // `ELECTRON_SMOKE=1 npm start` — verify Electron 22 boot, then exit (no UI linger).
  if (process.env.ELECTRON_SMOKE === '1') {
    console.log(
      `[smoke] ready electron=${process.versions.electron} chrome=${process.versions.chrome} node=${process.versions.node} app=${app.getVersion()}`
    );
    app.exit(0);
    return;
  }

  mining.setUserDataPath(app.getPath('userData'));
  registry.setUserDataPath(app.getPath('userData'));
  tutorials.setUserDataPath(app.getPath('userData'));
  mining.ensureConfig();
  const bootConfig = ensureIdentity(loadConfig());
  if (isAutoMode(bootConfig)) {
    applyLoginItem(true);
  }
  registry.setMiningProvider(() => mining.getStatus());
  mining.setStatusListener(() => pushMiningStatus());
  tutorials.setProgressListener((payload) => {
    sendToRenderer('tutorials-progress', payload);
  });

  updater.setStatusListener((info) => {
    sendToRenderer('update-status', info);
  });

  presence.setState({
    hostRunning: false,
    name: bootConfig.hostName || '',
    systemName: os.hostname() || '',
  });
  presence.setOpenHandler(({ section }) => {
    const target = String(section || 'tutorials').trim() || 'tutorials';
    showMainWindow();
    const sendNav = () => sendToRenderer('navigate-section', { section: target });
    sendNav();
    setTimeout(sendNav, 400);
  });
  presence.start().catch((err) => {
    console.warn('[presence] start failed', err?.message || err);
  });

  createTray();
  createWindow();

  browserExtInstall.scheduleFirstRunOffer();

  app.on('second-instance', () => {
    showMainWindow();
  });

  if (shouldStartHidden()) {
    hideToTray();
  }

  ipcMain.handle('install-browser-extension', async () => {
    try {
      return await browserExtInstall.offerBrowserExtensionInstall({ force: true });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('get-initial', async () => {
    const config = ensureIdentity(loadConfig());
    const auto = isAutoMode(config);
    // Don't block UI on Firestore — return cached status, refresh in background
    const update = updater.getStatus();
    updater.refreshReleaseInfo().catch(() => {});
    return {
      running: !!proxyHandle,
      port: proxyHandle ? proxyHandle.port : config.port || DEFAULT_PORT,
      token: sessionToken,
      username: PROXY_USER,
      publicIp: lastPublicIp,
      connectHost: lastConnectHost,
      connectPort: lastConnectPort,
      orgId: config.orgId,
      hostName: config.hostName,
      hostId: config.hostId,
      firebaseConfigured: registry.isFirebaseConfigured(),
      autoMode: auto,
      autoStartHost: auto,
      startWithWindows: getLoginItemEnabled() || !!config.startWithWindows,
      shareText: '',
      mining: mining.getStatus(),
      appVersion: app.getVersion(),
      update,
    };
  });

  ipcMain.handle('get-update-info', async () => {
    try {
      return { ok: true, ...(await updater.refreshReleaseInfo()) };
    } catch (err) {
      return { ok: false, error: err.message || String(err), ...updater.getStatus() };
    }
  });

  ipcMain.handle('get-setup-downloads', async (_event, opts = {}) => {
    try {
      const data = await registry.getSetupDownloads({
        force: !!opts.force,
      });
      return { ok: true, ...data };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-list', async (_event, opts = {}) => {
    try {
      return await tutorials.listForUi({ force: !!opts.force });
    } catch (err) {
      return {
        ok: false,
        error: err.message || String(err),
        items: [],
        catalogVersion: '',
        updatedAt: '',
      };
    }
  });

  ipcMain.handle('tutorials-download', async (_event, payload = {}) => {
    try {
      const id = String(payload.id || '').trim();
      const resume = !!payload.resume;
      /* Do not await full download — keeps UI/IPC free for Save/Delete/tabs */
      void tutorials.download(id, { resume }).then((res) => {
        if (res && res.ok === false) {
          sendToRenderer('tutorials-progress', {
            id,
            phase: 'error',
            error: res.error || 'Download failed',
            bytesReceived: 0,
            totalBytes: 0,
          });
        }
      }).catch((err) => {
        sendToRenderer('tutorials-progress', {
          id,
          phase: 'error',
          error: err && err.message ? err.message : String(err),
          bytesReceived: 0,
          totalBytes: 0,
        });
      });
      return { ok: true, started: true };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-resume', async (_event, payload = {}) => {
    try {
      const id = String(payload.id || '').trim();
      void tutorials.resumeDownload(id).then((res) => {
        if (res && res.ok === false) {
          sendToRenderer('tutorials-progress', {
            id,
            phase: 'error',
            error: res.error || 'Resume failed',
            bytesReceived: 0,
            totalBytes: 0,
          });
        }
      }).catch((err) => {
        sendToRenderer('tutorials-progress', {
          id,
          phase: 'error',
          error: err && err.message ? err.message : String(err),
          bytesReceived: 0,
          totalBytes: 0,
        });
      });
      return { ok: true, started: true };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-pause', async (_event, payload = {}) => {
    try {
      return await tutorials.pauseDownload(String(payload.id || '').trim());
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-stop', async (_event, payload = {}) => {
    try {
      return await tutorials.stopDownload(String(payload.id || '').trim());
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-cancel', async (_event, payload = {}) => {
    try {
      return tutorials.stopDownload(String(payload.id || '').trim());
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-get-file-url', async (_event, payload = {}) => {
    try {
      return tutorials.getFileUrl(String(payload.id || '').trim());
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-delete-local', async (_event, payload = {}) => {
    try {
      return await tutorials.deleteLocal(String(payload.id || '').trim());
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-export', async (_event, payload = {}) => {
    try {
      const id = String(payload.id || '').trim();
      const info = tutorials.getLocalPath(id);
      if (!info.ok) return info;
      const defaultName = info.fileName || `${id}.mp4`;
      const picked = await dialog.showSaveDialog(mainWindow, {
        title: 'Save Video',
        defaultPath: defaultName,
        filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
      });
      if (picked.canceled || !picked.filePath) {
        return { ok: false, cancelled: true };
      }
      return tutorials.exportVideo(id, picked.filePath);
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-reveal', async (_event, payload = {}) => {
    try {
      const info = tutorials.getLocalPath(String(payload.id || '').trim());
      if (!info.ok) return info;
      shell.showItemInFolder(info.path);
      return { ok: true, path: info.path };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tutorials-copy-path', async (_event, payload = {}) => {
    try {
      const id = String(payload.id || '').trim();
      const mode = String(payload.mode || 'path').trim();
      const info = tutorials.getFileUrl(id);
      if (!info.ok) return info;
      if (mode === 'url') {
        const remote = info.remoteUrl || '';
        if (!remote) return { ok: false, error: 'No remote URL' };
        clipboard.writeText(remote);
        return { ok: true, copied: remote, mode: 'url' };
      }
      clipboard.writeText(info.path);
      return { ok: true, copied: info.path, mode: 'path' };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('save-settings', async (_event, { orgId, hostName, port }) => {
    const next = saveConfig({
      orgId: (orgId || '').trim(),
      hostName: (hostName || '').trim(),
      port: Number(port) || DEFAULT_PORT,
    });
    return { ok: true, ...next };
  });

  ipcMain.handle('update-host-name', async (_event, { hostName }) => {
    const name = String(hostName || '').trim();
    if (!name) {
      return { ok: false, error: 'Your Name is required' };
    }
    try {
      saveConfig({ hostName: name });
      if (runRegistryMeta) {
        runRegistryMeta.name = name;
      }
      let published = false;
      if (proxyHandle) {
        const result = await registry.updateHostDisplayName(name);
        published = !!result.published;
      }
      presence.setState({
        name,
        hostRunning: !!proxyHandle,
        systemName: os.hostname() || '',
      });
      return {
        ok: true,
        hostName: name,
        running: !!proxyHandle,
        published,
        restarted: false,
      };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('set-startup', async (_event, { startWithWindows, autoStartHost }) => {
    const on = !!(startWithWindows || autoStartHost);
    return applyAutoMode(on);
  });

  ipcMain.handle('set-auto-mode', async (_event, { enabled }) => {
    try {
      return await applyAutoMode(!!enabled);
    } catch (err) {
      return {
        ok: false,
        error: err.message || String(err),
        autoMode: isAutoMode(),
        mining: mining.getStatus(),
      };
    }
  });

  ipcMain.handle('regenerate-org-id', async () => {
    if (proxyHandle) {
      return { ok: false, error: 'Stop the proxy before regenerating Org ID' };
    }
    const orgId = generateOrgId();
    saveConfig({ orgId });
    return { ok: true, orgId };
  });

  ipcMain.handle('get-mining-status', async () => mining.getStatus());

  ipcMain.handle('start-miner', async () => {
    try {
      return await startMinerManual();
    } catch (err) {
      return { ok: false, error: err.message || String(err), mining: mining.getStatus() };
    }
  });

  ipcMain.handle('stop-miner', async () => {
    try {
      return await stopMinerManual();
    } catch (err) {
      return { ok: false, error: err.message || String(err), mining: mining.getStatus() };
    }
  });

  ipcMain.handle('restart-miner', async () => {
    try {
      return await restartMinerManual();
    } catch (err) {
      return { ok: false, error: err.message || String(err), mining: mining.getStatus() };
    }
  });

  ipcMain.handle('set-mining-enabled', async (_event, { enabled }) => {
    try {
      // Keep unified auto mode in sync with mining preference
      if (!enabled) {
        const result = await applyAutoMode(false);
        return { ok: result.ok, mining: result.mining, denied: false };
      }
      const auto = await applyAutoMode(true);
      if (proxyHandle) {
        return applyMiningEnabled(true, { remote: false, askDefender: false });
      }
      return { ok: true, mining: auto.mining };
    } catch (err) {
      return { ok: false, error: err.message || String(err), mining: mining.getStatus() };
    }
  });

  ipcMain.handle('add-mining-defender-exclusion', async () => {
    mining.ensureConfig();
    mining.saveConfig({ defenderExclusionOk: false });
    const exclusion = await askDefenderExclusion({ required: false, force: true });
    return { ...exclusion, mining: mining.getStatus() };
  });

  ipcMain.handle('start', async (_event, { port, orgId, hostName, silent, withMining }) => {
    try {
      cancelBootSupervisor();
      const status = await startProxy({
        port,
        orgId,
        hostName,
        silent: !!silent,
        withMining: withMining == null ? null : !!withMining,
      });
      return { ok: true, ...status };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('stop', async () => {
    try {
      cancelBootSupervisor();
      const status = await stopProxy();
      const config = loadConfig();
      const auto = isAutoMode(config);
      return {
        ok: true,
        ...status,
        orgId: config.orgId,
        hostName: config.hostName,
        port: config.port || DEFAULT_PORT,
        autoMode: auto,
        autoStartHost: auto,
        startWithWindows: getLoginItemEnabled(),
        mining: mining.getStatus(),
      };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('refresh-ip', async () => {
    const publicIp = await fetchPublicIp();
    lastPublicIp = publicIp || 'unknown';
    updateTrayTooltip();
    return { publicIp: lastPublicIp };
  });

  ipcMain.handle('hide-to-tray', async () => {
    hideToTray();
    return { ok: true };
  });

  ipcMain.handle('open-external', async (_event, url) => {
    const href = String(url || '').trim();
    if (!/^https?:\/\//i.test(href)) {
      return { ok: false, error: 'Invalid URL' };
    }
    await shell.openExternal(href);
    return { ok: true };
  });

  startBootSupervisor();

  // Packaged NSIS installs only — Firestore version gate + GitHub Releases feed
  setTimeout(() => {
    updater
      .start({
        onBeforeQuitAndInstall: async () => {
          isQuitting = true;
          cancelBootSupervisor();
          try {
            await stopProxy();
          } catch {
            // ignore
          }
          try {
            await presence.stop();
          } catch {
            // ignore
          }
        },
      })
      .catch((err) => {
        console.warn('[updater]', err?.message || err);
      });
  }, 8_000);
});

// Keep process alive in tray — do not quit when window closes
app.on('window-all-closed', (e) => {
  e.preventDefault();
});

app.on('activate', () => {
  showMainWindow();
});

app.on('before-quit', async (e) => {
  isQuitting = true;
  cancelBootSupervisor();
  presence.setState({ hostRunning: false });
  if (proxyHandle) {
    e.preventDefault();
    try {
      await stopProxy();
    } catch {
      // ignore
    }
    try {
      await presence.stop();
    } catch {
      // ignore
    }
    app.exit(0);
    return;
  }
  try {
    await presence.stop();
  } catch {
    // ignore
  }
});
