/**
 * Seed Firestore auto-update docs for Irrigation Setup builds.
 * Uses the same web config as the desktop hosts (open rules on config/*).
 *
 * Usage:
 *   node tools/seed-firestore-release.js
 */
const path = require('path');
const hostRoot = path.join(__dirname, '..', 'desktop', 'Windows10Plus');
module.paths.unshift(path.join(hostRoot, 'node_modules'));

const { initializeApp } = require('firebase/app');
const { getFirestore, doc, setDoc } = require('firebase/firestore');

const firebaseConfig = require(path.join(hostRoot, 'firebase-config.js'));

const WIN = {
  enabled: true,
  version: '1.0.0',
  feedUrl: 'https://github.com/fyp6188/Irrigation/releases/download/win-v1.0.0/',
  setupUrl:
    'https://github.com/fyp6188/Irrigation/releases/download/win-v1.0.0/Irrigation-Setup-1.0.0.exe',
  notes: 'Irrigation 1.0.0 — Win10/11 host + browser extension offer',
};

const LEGACY = {
  enabled: true,
  version: '1.0.0',
  feedUrl: 'https://github.com/fyp6188/Irrigation/releases/download/legacy-v1.0.0/',
  setupUrl:
    'https://github.com/fyp6188/Irrigation/releases/download/legacy-v1.0.0/Irrigation-Legacy-Setup-1.0.0-x64.exe',
  notes: 'Irrigation Legacy 1.0.0 — Windows 7 / 8 / 8.1',
};

async function main() {
  initializeApp(firebaseConfig);
  const db = getFirestore();
  await setDoc(doc(db, 'config', 'irrigationDesktopRelease'), WIN, { merge: true });
  console.log('wrote config/irrigationDesktopRelease', WIN);
  await setDoc(doc(db, 'config', 'irrigationDesktopReleaseLegacy'), LEGACY, {
    merge: true,
  });
  console.log('wrote config/irrigationDesktopReleaseLegacy', LEGACY);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
