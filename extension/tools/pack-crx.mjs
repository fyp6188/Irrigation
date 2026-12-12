/**
 * Pack dist/ into a signed CRX3 + updates.xml with a stable extension ID.
 * Usage: node tools/pack-crx.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import fse from 'fs-extra';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const outDir = path.join(root, 'crx-out');
const keyPath = path.join(root, 'signing', 'key.pem');
/** jsDelivr = stable HTTPS (GitHub release asset 302s break Chrome update checks). */
const UPDATE_BASE =
  'https://cdn.jsdelivr.net/gh/fyp6188/Irrigation@main/extension/crx-out';

function ensureKey() {
  fse.ensureDirSync(path.dirname(keyPath));
  if (fs.existsSync(keyPath)) return fs.readFileSync(keyPath);
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.writeFileSync(keyPath, privateKey, 'utf8');
  console.log('[pack-crx] generated', keyPath);
  return Buffer.from(privateKey);
}

function publicKeyDerFromPem(pem) {
  const keyObj = crypto.createPrivateKey(pem);
  const pub = crypto.createPublicKey(keyObj);
  return pub.export({ type: 'spki', format: 'der' });
}

/** Chrome / Chromium extension ID from SPKI DER public key. */
function extensionIdFromPublicKeyDer(der) {
  const hash = crypto.createHash('sha256').update(der).digest().subarray(0, 16);
  let id = '';
  for (const byte of hash) {
    id += String.fromCharCode(97 + (byte >> 4));
    id += String.fromCharCode(97 + (byte & 0xf));
  }
  return id;
}

function findChrome() {
  const local = process.env.LOCALAPPDATA || '';
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const cands = [
    path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ];
  return cands.find((p) => fs.existsSync(p)) || null;
}

function injectManifestKeyAndUpdateUrl(pem) {
  const manPath = path.join(dist, 'manifest.json');
  const man = JSON.parse(fs.readFileSync(manPath, 'utf8'));
  const pub = crypto.createPublicKey(crypto.createPrivateKey(pem));
  // Chromium expects raw RSA public key in base64 (SubjectPublicKeyInfo stripped? Actually "key" field is base64 of SPKI)
  const spki = pub.export({ type: 'spki', format: 'der' });
  man.key = spki.toString('base64');
  man.update_url = `${UPDATE_BASE}/updates.xml`;
  fs.writeFileSync(manPath, JSON.stringify(man, null, 2) + '\n', 'utf8');
  return extensionIdFromPublicKeyDer(spki);
}

function packWithChrome(chromeExe, pem) {
  // Chrome --pack-extension expects PEM next to output; writes .crx + .pem beside folder
  const packDir = path.join(outDir, 'unpacked');
  fse.removeSync(outDir);
  fse.copySync(dist, packDir);
  const tmpKey = path.join(outDir, 'key.pem');
  fs.writeFileSync(tmpKey, pem);
  const r = spawnSync(
    chromeExe,
    [`--pack-extension=${packDir}`, `--pack-extension-key=${tmpKey}`],
    { encoding: 'utf8' }
  );
  if (r.status !== 0) {
    console.error(r.stdout || '');
    console.error(r.stderr || '');
    throw new Error('Chrome pack-extension failed (status ' + r.status + ')');
  }
  const crxPath = path.join(outDir, 'unpacked.crx');
  if (!fs.existsSync(crxPath)) {
    throw new Error('CRX not produced at ' + crxPath);
  }
  return crxPath;
}

function writeUpdatesXml(extensionId, version) {
  const xml =
    `<?xml version='1.0' encoding='UTF-8'?>\n` +
    `<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>\n` +
    `  <app appid='${extensionId}'>\n` +
    `    <updatecheck codebase='${UPDATE_BASE}/irrigation-extension.crx' version='${version}' />\n` +
    `  </app>\n` +
    `</gupdate>\n`;
  const p = path.join(outDir, 'updates.xml');
  fs.writeFileSync(p, xml, 'utf8');
  return p;
}

async function main() {
  if (!fs.existsSync(path.join(dist, 'manifest.json'))) {
    throw new Error('Run npm run build first (dist/ missing)');
  }
  const pem = ensureKey();
  const id = injectManifestKeyAndUpdateUrl(pem);
  const man = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
  const version = String(man.version || '1.0.0');

  const chrome = findChrome();
  if (!chrome) throw new Error('Chrome/Edge not found — needed to pack CRX');
  console.log('[pack-crx] packing with', chrome);
  const crxSrc = packWithChrome(chrome, pem);
  const crxDest = path.join(outDir, 'irrigation-extension.crx');
  fse.copySync(crxSrc, crxDest);
  writeUpdatesXml(id, version);
  fs.writeFileSync(
    path.join(outDir, 'extension-id.txt'),
    id + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(outDir, 'install-meta.json'),
    JSON.stringify(
      {
        extensionId: id,
        version,
        updateUrl: `${UPDATE_BASE}/updates.xml`,
        crxFile: 'irrigation-extension.crx',
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
  console.log('[pack-crx] id=', id);
  console.log('[pack-crx] out=', outDir);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
