/**
 * Chrome/Edge extension install (closest to IDM/Foxit without Web Store).
 *
 * Do NOT use --load-extension / unpacked bootstrap — Chrome marks those
 * "not in Web Store", disables them, and greys out the On toggle.
 *
 * Working path:
 *  1) Close Chrome/Edge
 *  2) ExtensionInstallSources + ExtensionInstallForcelist (policy)
 *  3) Enable Developer Mode in Preferences (helps consumer Chrome)
 *  4) Relaunch browser cleanly so policy force-install can enable the CRX
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { dialog, app } = require('electron');

const FLAG_NAME = 'install-browser-extension.flag';
const DONE_NAME = 'browser-extension-offer-done.json';

/** Stable HTTPS feed (no GitHub release 302 redirects — those break Chrome update checks). */
const UPDATE_URL =
  'https://cdn.jsdelivr.net/gh/fyp6188/Irrigation@main/extension/crx-out/updates.xml';

const INSTALL_SOURCE_PATTERNS = [
  'https://cdn.jsdelivr.net/*',
  'https://github.com/fyp6188/*',
  'https://raw.githubusercontent.com/fyp6188/*',
  'https://objects.githubusercontent.com/*',
  'https://release-assets.githubusercontent.com/*',
];

function resourcesRoot() {
  return process.resourcesPath || path.dirname(process.execPath);
}

function crxMetaPaths() {
  return [
    path.join(resourcesRoot(), 'browser-extension-crx'),
    path.join(resourcesRoot(), 'browser-extension'),
    path.resolve(__dirname, '..', '..', 'extension', 'crx-out'),
  ];
}

function loadInstallMeta() {
  for (const root of crxMetaPaths()) {
    const metaFile = path.join(root, 'install-meta.json');
    if (!fs.existsSync(metaFile)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      const crx = path.join(root, meta.crxFile || 'irrigation-extension.crx');
      if (!fs.existsSync(crx)) continue;
      return {
        extensionId: String(meta.extensionId || '').trim(),
        version: String(meta.version || '1.0.0').trim(),
        // Prefer jsDelivr feed even if meta still points at GitHub releases
        updateUrl: UPDATE_URL,
        crxPath: crx,
        updatesXml: path.join(root, 'updates.xml'),
      };
    } catch (_e) { /* try next */ }
  }
  return null;
}

function flagPaths() {
  const userData = app.getPath('userData');
  const nextToExe = path.dirname(process.execPath);
  return {
    installFlag: [
      path.join(nextToExe, FLAG_NAME),
      path.join(userData, FLAG_NAME),
      path.join(resourcesRoot(), FLAG_NAME),
    ],
    doneFile: path.join(userData, DONE_NAME),
  };
}

function consumeInstallFlag() {
  const { installFlag } = flagPaths();
  let found = false;
  installFlag.forEach((p) => {
    try {
      if (fs.existsSync(p)) {
        found = true;
        fs.unlinkSync(p);
      }
    } catch (_e) { /* ignore */ }
  });
  return found;
}

function alreadyOffered() {
  try {
    const { doneFile } = flagPaths();
    if (!fs.existsSync(doneFile)) return false;
    const raw = JSON.parse(fs.readFileSync(doneFile, 'utf8'));
    return !!(raw && raw.offered);
  } catch (_e) {
    return false;
  }
}

function markOffered(result) {
  try {
    const { doneFile } = flagPaths();
    fs.writeFileSync(
      doneFile,
      JSON.stringify(
        {
          offered: true,
          at: new Date().toISOString(),
          result: result || 'unknown',
        },
        null,
        2
      ),
      'utf8'
    );
  } catch (_e) { /* ignore */ }
}

function regAdd(key, valueName, data) {
  const r = spawnSync(
    'reg',
    ['add', key, '/v', String(valueName), '/t', 'REG_SZ', '/d', String(data), '/f'],
    { encoding: 'utf8', windowsHide: true }
  );
  return r.status === 0;
}

function writeInstallSources() {
  const keyBases = [
    'HKCU\\Software\\Policies\\Google\\Chrome\\ExtensionInstallSources',
    'HKCU\\Software\\Policies\\Microsoft\\Edge\\ExtensionInstallSources',
    'HKLM\\Software\\Policies\\Google\\Chrome\\ExtensionInstallSources',
    'HKLM\\Software\\Policies\\Microsoft\\Edge\\ExtensionInstallSources',
  ];
  let ok = 0;
  keyBases.forEach((base) => {
    INSTALL_SOURCE_PATTERNS.forEach((pattern, i) => {
      if (regAdd(base, String(i + 1), pattern)) ok += 1;
    });
  });
  return ok > 0;
}

function writeForceInstallPolicy(extensionId, updateUrl) {
  const value = `${extensionId};${updateUrl}`;
  const keys = [
    'HKCU\\Software\\Policies\\Google\\Chrome\\ExtensionInstallForcelist',
    'HKCU\\Software\\Policies\\Microsoft\\Edge\\ExtensionInstallForcelist',
    'HKLM\\Software\\Policies\\Google\\Chrome\\ExtensionInstallForcelist',
    'HKLM\\Software\\Policies\\Microsoft\\Edge\\ExtensionInstallForcelist',
  ];
  let ok = 0;
  keys.forEach((key) => {
    if (regAdd(key, '1', value)) ok += 1;
  });
  return ok > 0;
}

/** Force-installed extensions should stay enabled (admin / policy style). */
function writeExtensionSettingsPolicy(extensionId) {
  // JSON policy value for ExtensionSettings
  const json = JSON.stringify({
    [extensionId]: {
      installation_mode: 'force_installed',
      update_url: UPDATE_URL,
      toolbar_pin: 'force_pinned',
    },
  });
  const keys = [
    'HKCU\\Software\\Policies\\Google\\Chrome',
    'HKCU\\Software\\Policies\\Microsoft\\Edge',
    'HKLM\\Software\\Policies\\Google\\Chrome',
    'HKLM\\Software\\Policies\\Microsoft\\Edge',
  ];
  let ok = 0;
  keys.forEach((key) => {
    if (regAdd(key, 'ExtensionSettings', json)) ok += 1;
  });
  return ok > 0;
}

function findBrowsers() {
  const local = process.env.LOCALAPPDATA || '';
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const cands = [
    { id: 'chrome', name: 'Google Chrome', exe: path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { id: 'chrome', name: 'Google Chrome', exe: path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { id: 'chrome', name: 'Google Chrome', exe: path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { id: 'edge', name: 'Microsoft Edge', exe: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
    { id: 'edge', name: 'Microsoft Edge', exe: path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
  ];
  const out = [];
  const seen = {};
  cands.forEach((c) => {
    if (seen[c.id]) return;
    try {
      if (fs.existsSync(c.exe)) {
        seen[c.id] = true;
        out.push(c);
      }
    } catch (_e) { /* ignore */ }
  });
  return out;
}

function killBrowsers() {
  ['chrome.exe', 'msedge.exe'].forEach((image) => {
    try {
      spawnSync('taskkill', ['/IM', image, '/F'], {
        encoding: 'utf8',
        windowsHide: true,
      });
    } catch (_e) { /* ignore */ }
  });
  // Let profiles unlock
  spawnSync('ping', ['-n', '3', '127.0.0.1'], { windowsHide: true });
}

function chromeUserDataRoots() {
  const local = process.env.LOCALAPPDATA || '';
  return [
    path.join(local, 'Google', 'Chrome', 'User Data'),
    path.join(local, 'Microsoft', 'Edge', 'User Data'),
  ].filter((p) => fs.existsSync(p));
}

function listProfileDirs(userDataRoot) {
  const names = ['Default'];
  try {
    fs.readdirSync(userDataRoot).forEach((n) => {
      if (/^Profile \d+$/i.test(n)) names.push(n);
    });
  } catch (_e) { /* ignore */ }
  return names
    .map((n) => path.join(userDataRoot, n))
    .filter((p) => fs.existsSync(path.join(p, 'Preferences')));
}

/**
 * Enable Developer Mode + clear disable flags for our extension id if present.
 * Must run while Chrome/Edge are closed.
 */
function patchBrowserPreferences(extensionId) {
  let patched = 0;
  chromeUserDataRoots().forEach((root) => {
    listProfileDirs(root).forEach((profileDir) => {
      const prefsPath = path.join(profileDir, 'Preferences');
      try {
        const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
        prefs.extensions = prefs.extensions || {};
        prefs.extensions.ui = prefs.extensions.ui || {};
        prefs.extensions.ui.developer_mode = true;

        if (extensionId && prefs.extensions.settings && prefs.extensions.settings[extensionId]) {
          const st = prefs.extensions.settings[extensionId];
          st.state = 1; // ENABLED
          st.disable_reasons = 0;
          st.was_installed_by_default = false;
          st.was_installed_by_oem = false;
          // Clear "acknowledged" / blacklisted style flags when present
          if (st.blacklist === true) st.blacklist = false;
          if (st.runtime_blocked_reasons) st.runtime_blocked_reasons = [];
        }

        fs.writeFileSync(prefsPath, JSON.stringify(prefs), 'utf8');
        patched += 1;
      } catch (err) {
        console.warn('[browser-extension] prefs patch', prefsPath, err?.message || err);
      }
    });
  });
  return patched;
}

function relaunchBrowsers(browsers) {
  browsers.forEach((b) => {
    try {
      // Clean launch — NO --load-extension (that causes Off + grey toggle)
      spawn(b.exe, ['chrome://extensions/', '--new-window'], {
        detached: true,
        stdio: 'ignore',
      }).unref();
    } catch (_e) {
      try {
        spawn(b.exe, ['about:blank'], { detached: true, stdio: 'ignore' }).unref();
      } catch (_e2) { /* ignore */ }
    }
  });
}

/**
 * @returns {Promise<{ok:boolean, skipped?:boolean, error?:string}>}
 */
async function offerBrowserExtensionInstall(opts) {
  opts = opts || {};
  const force = !!opts.force;

  if (!force && alreadyOffered() && !consumeInstallFlag()) {
    return { ok: true, skipped: true, reason: 'already-offered' };
  }

  const fromInstaller = consumeInstallFlag();
  const meta = loadInstallMeta();
  const browsers = findBrowsers();
  const browserNames = browsers.length
    ? browsers.map((b) => b.name).join(' / ')
    : 'Chrome or Edge';

  const result = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Yes, add extension', 'Not now'],
    defaultId: 0,
    cancelId: 1,
    title: 'Irrigation — Browser extension',
    message: 'Add Irrigation helper to Chrome / Edge?',
    detail:
      'Chrome/Edge will be closed briefly, then the extension is force-installed (policy), like IDM/Foxit.\n\n' +
      'If an old Irrigation extension is stuck Off, Remove it on chrome://extensions first, then choose Yes.\n\n' +
      'Detected: ' +
      browserNames +
      (fromInstaller ? '\n(You allowed this during Setup.)' : ''),
    noLink: true,
  });

  if (result.response !== 0) {
    markOffered('declined');
    return { ok: true, skipped: true, reason: 'declined' };
  }

  if (!meta || !meta.extensionId) {
    markOffered('failed');
    await dialog.showMessageBox({
      type: 'error',
      buttons: ['OK'],
      title: 'Extension package missing',
      message: 'CRX / install-meta not found in app resources',
      detail: 'Rebuild the desktop app with extension/crx-out included.',
    });
    return { ok: false, error: 'missing-crx' };
  }

  const errors = [];
  try {
    killBrowsers();

    writeInstallSources();
    const policyOk = writeForceInstallPolicy(meta.extensionId, meta.updateUrl || UPDATE_URL);
    writeExtensionSettingsPolicy(meta.extensionId);
    patchBrowserPreferences(meta.extensionId);

    if (!policyOk) errors.push('Could not write ExtensionInstallForcelist');

    // Stage CRX copy for local reference (policy uses HTTPS update URL)
    try {
      const crxDestDir = path.join(app.getPath('userData'), 'extensions');
      fs.mkdirSync(crxDestDir, { recursive: true });
      fs.copyFileSync(meta.crxPath, path.join(crxDestDir, 'irrigation-extension.crx'));
    } catch (err) {
      errors.push(err.message || String(err));
    }
  } catch (err) {
    errors.push(err.message || String(err));
  }

  if (errors.length && !writeForceInstallPolicy(meta.extensionId, UPDATE_URL)) {
    markOffered('failed');
    await dialog.showMessageBox({
      type: 'error',
      buttons: ['OK'],
      title: 'Extension install failed',
      message: 'Could not register the Irrigation extension',
      detail: errors.join('\n'),
    });
    return { ok: false, error: errors.join('; ') };
  }

  if (browsers.length) {
    const restart = await dialog.showMessageBox({
      type: 'info',
      buttons: ['Open Chrome/Edge now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Extension registered',
      message: 'Policy install written',
      detail:
        '1) If Irrigation Extension was stuck Off before → Remove it\n' +
        '2) Open Chrome again — it should install as force-installed and stay On\n' +
        '3) chrome://policy → reload policies if it does not appear\n\n' +
        'ID: ' +
        meta.extensionId +
        '\nFeed: ' +
        UPDATE_URL,
    });
    if (restart.response === 0) {
      relaunchBrowsers(browsers);
    }
  }

  markOffered('installed-policy');
  return { ok: true, registered: true, extensionId: meta.extensionId };
}

function scheduleFirstRunOffer() {
  setTimeout(() => {
    offerBrowserExtensionInstall({ force: false }).catch((err) => {
      console.warn('[browser-extension]', err?.message || err);
    });
  }, 2500);
}

module.exports = {
  offerBrowserExtensionInstall,
  scheduleFirstRunOffer,
  FLAG_NAME,
  UPDATE_URL,
};
