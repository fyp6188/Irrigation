/**
 * Build IrrigationExtension → dist/
 * Copies static assets; lightly obfuscates JS for client delivery.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fse from 'fs-extra';
import JavaScriptObfuscator from 'javascript-obfuscator';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');

const LIGHT_OBFUSCATE = {
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: false,
  stringArray: true,
  stringArrayCallsTransform: false,
  stringArrayEncoding: [],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayThreshold: 0.5,
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  target: 'browser'
};

async function clean() {
  await fse.remove(dist);
}

async function copyStatic() {
  await fse.copy(path.join(root, 'manifest.json'), path.join(dist, 'manifest.json'));
  await fse.copy(path.join(root, 'icons'), path.join(dist, 'icons'));
  await fse.copy(path.join(root, 'styles'), path.join(dist, 'styles'));
  await fse.copy(path.join(root, 'pages'), path.join(dist, 'pages'));
}

async function obfuscateFile(srcRel, destRel) {
  const src = path.join(root, srcRel);
  const dest = path.join(dist, destRel);
  const code = await fse.readFile(src, 'utf8');
  const result = JavaScriptObfuscator.obfuscate(code, LIGHT_OBFUSCATE);
  await fse.ensureDir(path.dirname(dest));
  await fse.writeFile(dest, result.getObfuscatedCode(), 'utf8');
  console.log('  obfuscated', destRel);
}

async function build() {
  console.log('[IrrigationExtension] clean dist…');
  await clean();
  if (process.argv.includes('--clean-only')) {
    console.log('[IrrigationExtension] cleaned.');
    return;
  }

  console.log('[IrrigationExtension] copy static…');
  await fse.ensureDir(dist);
  await copyStatic();

  // Re-obfuscate JS that was copied under pages/
  console.log('[IrrigationExtension] obfuscate JS…');
  await obfuscateFile('scripts/background.js', 'scripts/background.js');
  await obfuscateFile('scripts/forma-bulk.js', 'scripts/forma-bulk.js');
  await obfuscateFile('scripts/forma-add.js', 'scripts/forma-add.js');
  await obfuscateFile('scripts/page-bridge.js', 'scripts/page-bridge.js');
  await obfuscateFile('pages/popup.js', 'pages/popup.js');
  await obfuscateFile('pages/add-summary.js', 'pages/add-summary.js');

  // Write a small marker so clients know this is a build artifact
  await fse.writeFile(
    path.join(dist, 'BUILD.txt'),
    `Irrigation Extension build\nversion: ${(await fse.readJson(path.join(root, 'package.json'))).version}\nbuilt: ${new Date().toISOString()}\nLoad this folder (dist) as an unpacked Chrome extension.\n`,
    'utf8'
  );

  console.log('[IrrigationExtension] done →', dist);
  console.log('Send clients the dist/ folder (Load unpacked).');
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
