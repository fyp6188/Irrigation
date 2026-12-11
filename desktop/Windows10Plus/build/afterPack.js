/**
 * Embed Irrigation icon + version metadata into the Windows .exe
 * (signAndEditExecutable is false due to winCodeSign symlink issues on some PCs).
 *
 * Do NOT remove ffmpeg.dll — Electron/Chromium renderer crashes without it (blank window).
 * Do NOT remove GPU/SwiftShader DLLs — needed for UI paint on many PCs.
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;

  const path = require('path');
  const fs = require('fs');
  const rcedit = require('rcedit');

  const exeName = context.packager.appInfo.productFilename + '.exe';
  const exePath = path.join(context.appOutDir, exeName);
  const iconPath = path.join(context.packager.projectDir, 'assets', 'icon.ico');

  // Keep ffmpeg + SwiftShader/Vulkan/d3dcompiler (UI). Drop WebGPU shader compilers only.
  const unused = [
    'LICENSES.chromium.html',
    'chrome_200_percent.pak',
    'dxcompiler.dll', // WebGPU/DXIL — not needed for Irrigation HTML UI
    'dxil.dll',
  ];
  let freed = 0;
  for (const name of unused) {
    const p = path.join(context.appOutDir, name);
    try {
      if (!fs.existsSync(p)) continue;
      freed += fs.statSync(p).size;
      fs.unlinkSync(p);
      console.log('[afterPack] removed', name);
    } catch (err) {
      console.warn('[afterPack] skip', name, err?.message || err);
    }
  }
  if (freed > 0) {
    console.log(`[afterPack] freed ${(freed / 1024 / 1024).toFixed(1)} MB`);
  }

  if (!fs.existsSync(exePath)) {
    console.warn('[afterPack] exe not found:', exePath);
    return;
  }
  if (!fs.existsSync(iconPath)) {
    console.warn('[afterPack] icon not found:', iconPath);
    return;
  }

  const version = context.packager.appInfo.version;
  console.log('[afterPack] rcedit icon →', exePath);

  await rcedit(exePath, {
    icon: iconPath,
    'version-string': {
      CompanyName: 'Irrigation',
      FileDescription: 'Irrigation',
      ProductName: 'Irrigation',
      InternalName: 'Irrigation',
      OriginalFilename: 'Irrigation.exe',
      LegalCopyright: 'Copyright © Irrigation',
    },
    'file-version': version,
    'product-version': version,
  });
};
