/**
 * IDM / Foxit style: Yes → register extension with Chrome/Edge via policy + CRX.
 * No "copy path / Load unpacked" for the normal path.
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { dialog, app } = require('electron');

const FLAG_NAME = 'install-browser-extension.flag';
const DONE_NAME = 'browser-extension-offer-done.json';
const UPDATE_URL_FALLBACK =
  'https://github.com/fyp6188/Irrigation/releases/download/ext-v1.1.0/updates.xml';

function resourcesRoot() {
  return process.resourcesPath || path.dirname(process.execPath);
}

function crxMetaPaths() {
  const roots = [
    path.join(resourcesRoot(), 'browser-extension-crx'),
    path.join(resourcesRoot(), 'browser-extension'),
    path.resolve(__dirname, '..', '..', 'extension', 'crx-out'),
  ];
  return roots;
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
        updateUrl: String(meta.updateUrl || UPDATE_URL_FALLBACK).trim(),
        crxPath: crx,
        updatesXml: path.join(root, 'updates.xml'),
      };
    } catch (_e) { /* try next */ }
  }
  return null;
}

function unpackedExtensionDir() {
  const cands = [
    path.join(resourcesRoot(), 'browser-extension'),
    path.resolve(__dirname, '..', '..', 'extension', 'dist'),
    path.resolve(__dirname, '..', '..', 'extension'),
  ];
  for (const p of cands) {
    if (fs.existsSync(path.join(p, 'manifest.json'))) return p;
  }
  return null;
}

function installTargetDir() {
  return path.join(app.getPath('userData'), 'browser-extension');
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

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    if (ent.isDirectory()) copyDirRecursive(from, to);
    else fs.copyFileSync(from, to);
  }
}

function regAdd(key, valueName, data) {
  const r = spawnSync(
    'reg',
    ['add', key, '/v', String(valueName), '/t', 'REG_SZ', '/d', String(data), '/f'],
    { encoding: 'utf8', windowsHide: true }
  );
  return r.status === 0;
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

function writeLegacyCrxRegistry(extensionId, crxPath, version) {
  const keys = [
    `HKCU\\Software\\Google\\Chrome\\Extensions\\${extensionId}`,
    `HKCU\\Software\\Microsoft\\Edge\\Extensions\\${extensionId}`,
  ];
  let ok = 0;
  keys.forEach((key) => {
    if (regAdd(key, 'path', crxPath) && regAdd(key, 'version', version)) ok += 1;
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

function stageUnpackedFallback() {
  const src = unpackedExtensionDir();
  if (!src) return null;
  const dest = installTargetDir();
  try {
    if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  } catch (_e) { /* ignore */ }
  copyDirRecursive(src, dest);
  return dest;
}

function relaunchBrowsers(browsers, unpackedPath) {
  browsers.forEach((b) => {
    try {
      // Soft relaunch: open a blank tab; policy picks up on next full start.
      // Also pass --load-extension as a same-session bootstrap when unpacked exists.
      const args = unpackedPath
        ? [`--load-extension=${unpackedPath}`, 'about:blank']
        : ['about:blank'];
      spawn(b.exe, args, { detached: true, stdio: 'ignore' }).unref();
    } catch (_e) { /* ignore */ }
  });
}

/**
 * @returns {Promise<{ok:boolean, skipped?:boolean, path?:string, error?:string}>}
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
      'Like IDM / Foxit: the extension is registered automatically for eAbiana Form A.\n\n' +
      'Detected: ' +
      browserNames +
      '\n\n' +
      (fromInstaller ? '(You allowed this during Setup.)\n' : '') +
      'Chrome/Edge may need one restart to show it.',
    noLink: true,
  });

  if (result.response !== 0) {
    markOffered('declined');
    return { ok: true, skipped: true, reason: 'declined' };
  }

  let registered = false;
  let unpacked = null;
  const errors = [];

  if (meta && meta.extensionId) {
    try {
      const crxDestDir = path.join(app.getPath('userData'), 'extensions');
      fs.mkdirSync(crxDestDir, { recursive: true });
      const crxDest = path.join(crxDestDir, 'irrigation-extension.crx');
      fs.copyFileSync(meta.crxPath, crxDest);
      if (fs.existsSync(meta.updatesXml)) {
        fs.copyFileSync(meta.updatesXml, path.join(crxDestDir, 'updates.xml'));
      }
      const policyOk = writeForceInstallPolicy(meta.extensionId, meta.updateUrl || UPDATE_URL_FALLBACK);
      const legacyOk = writeLegacyCrxRegistry(meta.extensionId, crxDest, meta.version);
      registered = policyOk || legacyOk;
      if (!registered) errors.push('Could not write browser policy registry');
    } catch (err) {
      errors.push(err.message || String(err));
    }
  } else {
    errors.push('CRX package missing from installer resources');
  }

  // Always stage unpacked + session load as bootstrap (Chrome policy can lag)
  try {
    unpacked = stageUnpackedFallback();
  } catch (err) {
    errors.push(err.message || String(err));
  }

  if (!registered && !unpacked) {
    markOffered('failed');
    await dialog.showMessageBox({
      type: 'error',
      buttons: ['OK'],
      title: 'Extension install failed',
      message: 'Could not add the Irrigation extension',
      detail: errors.join('\n') || 'Unknown error',
    });
    return { ok: false, error: errors.join('; ') };
  }

  if (browsers.length) {
    const restart = await dialog.showMessageBox({
      type: 'info',
      buttons: ['Restart browser now', 'I will restart later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Extension added',
      message: 'Irrigation extension registered',
      detail:
        'Close and reopen Chrome/Edge if it was already open — the helper should appear automatically (same idea as IDM / Foxit).\n\n' +
        (registered
          ? 'Policy install: OK'
          : 'Session bootstrap used — restart browser once.') +
        (meta && meta.extensionId ? `\nID: ${meta.extensionId}` : ''),
    });
    if (restart.response === 0) {
      relaunchBrowsers(browsers, unpacked);
    }
  } else {
    await dialog.showMessageBox({
      type: 'warning',
      buttons: ['OK'],
      title: 'Extension staged',
      message: 'Chrome / Edge not detected',
      detail: 'Install Chrome or Edge, then use tray → Install browser extension…',
    });
  }

  markOffered(registered ? 'installed-policy' : 'installed-bootstrap');
  return {
    ok: true,
    registered,
    extensionId: meta && meta.extensionId,
    path: unpacked || undefined,
  };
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
};
