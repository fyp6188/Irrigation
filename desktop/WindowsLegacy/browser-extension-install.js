/**
 * Optional Chrome / Edge helper install (IDM / Foxit style opt-in).
 * Chromium no longer allows silent force-install of private unpacked extensions
 * without enterprise policy — so we:
 *  1) copy the packaged extension to a stable folder
 *  2) ask the user Yes/No
 *  3) open chrome://extensions (or edge://extensions) + copy path for Load unpacked
 *  4) optionally launch the browser once with --load-extension for this session
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { dialog, shell, clipboard, app } = require('electron');

const FLAG_NAME = 'install-browser-extension.flag';
const DONE_NAME = 'browser-extension-offer-done.json';

function resourcesExtensionDir() {
  // Packaged: resources/browser-extension
  // Dev: ../../extension/dist next to desktop app
  const packaged = path.join(process.resourcesPath || '', 'browser-extension');
  if (fs.existsSync(path.join(packaged, 'manifest.json'))) return packaged;

  const nearExe = path.join(path.dirname(process.execPath), 'browser-extension');
  if (fs.existsSync(path.join(nearExe, 'manifest.json'))) return nearExe;

  const devDist = path.resolve(__dirname, '..', '..', 'extension', 'dist');
  if (fs.existsSync(path.join(devDist, 'manifest.json'))) return devDist;

  const devRoot = path.resolve(__dirname, '..', '..', 'extension');
  if (fs.existsSync(path.join(devRoot, 'manifest.json'))) return devRoot;

  return packaged;
}

function installTargetDir() {
  const base = path.join(app.getPath('userData'), 'browser-extension');
  return base;
}

function flagPaths() {
  const userData = app.getPath('userData');
  const nextToExe = path.dirname(process.execPath);
  return {
    installFlag: [
      path.join(nextToExe, FLAG_NAME),
      path.join(userData, FLAG_NAME),
      path.join(process.resourcesPath || '', FLAG_NAME),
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
          path: installTargetDir(),
        },
        null,
        2
      ),
      'utf8'
    );
  } catch (_e) { /* ignore */ }
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) throw new Error('Extension source missing: ' + src);
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    if (ent.isDirectory()) copyDirRecursive(from, to);
    else fs.copyFileSync(from, to);
  }
}

function findBrowsers() {
  const local = process.env.LOCALAPPDATA || '';
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const candidates = [
    { id: 'chrome', name: 'Google Chrome', exe: path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { id: 'chrome', name: 'Google Chrome', exe: path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { id: 'chrome', name: 'Google Chrome', exe: path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { id: 'edge', name: 'Microsoft Edge', exe: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
    { id: 'edge', name: 'Microsoft Edge', exe: path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
    { id: 'edge', name: 'Microsoft Edge', exe: path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
  ];
  const out = [];
  const seen = {};
  candidates.forEach((c) => {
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

function launchWithExtension(browser, extPath) {
  try {
    const args =
      browser.id === 'edge'
        ? [`--load-extension=${extPath}`, 'edge://extensions/']
        : [`--load-extension=${extPath}`, 'chrome://extensions/'];
    spawn(browser.exe, args, { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch (_e) {
    return false;
  }
}

function openExtensionsPage(browser) {
  const url = browser.id === 'edge' ? 'edge://extensions/' : 'chrome://extensions/';
  try {
    spawn(browser.exe, [url], { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch (_e) {
    try {
      shell.openExternal(url);
      return true;
    } catch (_e2) {
      return false;
    }
  }
}

/**
 * Copy bundled extension into userData and return target path.
 */
function stageExtensionFiles() {
  const src = resourcesExtensionDir();
  const dest = installTargetDir();
  if (!fs.existsSync(path.join(src, 'manifest.json'))) {
    throw new Error(
      'Browser extension package not found. Build Irrigation/extension (npm run build) before packaging the desktop installer.'
    );
  }
  if (fs.existsSync(dest)) {
    fs.rmSync(dest, { recursive: true, force: true });
  }
  copyDirRecursive(src, dest);
  return dest;
}

/**
 * Ask user (Yes/No) and install helper into Chrome/Edge when possible.
 * @returns {Promise<{ok:boolean, skipped?:boolean, path?:string, error?:string}>}
 */
async function offerBrowserExtensionInstall(opts) {
  opts = opts || {};
  const force = !!opts.force;

  if (!force && alreadyOffered() && !consumeInstallFlag()) {
    return { ok: true, skipped: true, reason: 'already-offered' };
  }

  // Installer left a flag → always ask once even if offered before was cleared
  const fromInstaller = consumeInstallFlag();

  let dest;
  try {
    dest = stageExtensionFiles();
  } catch (err) {
    markOffered('missing-package');
    return { ok: false, error: err.message || String(err) };
  }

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
    message: 'Add Irrigation helper extension to your browser?',
    detail:
      'Like IDM / Foxit: optional browser add-on for eAbiana Form A (bulk update / delete / add occupier).\n\n' +
      'Detected: ' +
      browserNames +
      '\n\nIf you choose Yes, we copy the extension and open Extensions page.\n' +
      'Turn ON Developer mode → Load unpacked → folder is already on your clipboard.\n\n' +
      (fromInstaller ? '(Asked because you allowed it during Setup.)\n' : '') +
      'Path:\n' +
      dest,
    noLink: true,
  });

  if (result.response !== 0) {
    markOffered('declined');
    return { ok: true, skipped: true, path: dest, reason: 'declined' };
  }

  try {
    clipboard.writeText(dest);
  } catch (_e) { /* ignore */ }

  const primary = browsers[0] || null;
  if (primary) {
    // Session load + extensions UI
    launchWithExtension(primary, dest);
    setTimeout(() => openExtensionsPage(primary), 800);
  } else {
    try {
      shell.openPath(dest);
    } catch (_e) { /* ignore */ }
  }

  await dialog.showMessageBox({
    type: 'info',
    buttons: ['OK'],
    title: 'Finish in browser',
    message: 'Almost done — confirm Load unpacked',
    detail:
      '1) Developer mode = ON\n' +
      '2) Load unpacked\n' +
      '3) Paste / select:\n' +
      dest +
      '\n\n(Path copied to clipboard.)\n' +
      'Ctrl+Shift+F1 = Bulk Update/Delete · Ctrl+Shift+F2 = Add Occupier',
  });

  markOffered('installed');
  return { ok: true, path: dest, browsers: browsers.map((b) => b.id) };
}

/**
 * Call once after window/tray ready. Non-blocking for host boot.
 */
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
  stageExtensionFiles,
  resourcesExtensionDir,
  installTargetDir,
  FLAG_NAME,
};
