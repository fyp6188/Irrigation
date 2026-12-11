/**
 * Load main-process modules without starting the Electron GUI.
 * Run: npm run smoke
 */
'use strict';

const path = require('path');
const root = path.join(__dirname, '..');

function load(rel) {
  const mod = require(path.join(root, rel));
  console.log('OK', rel);
  return mod;
}

load('firebase-config.js');
load('proxy.js');
load('port-utils.js');
load('tunnel-probe.js');
load('tunnel.js');
load('power-status.js');
load('boot-supervisor.js');
load('presence-server.js');
load('permissions.js');
load('mining-manager.js');
load('registry.js');
// updater / main need Electron APIs — skipped here

const firebase = require('firebase/app');
const firestore = require('firebase/firestore');
console.log('OK firebase/app', typeof firebase.initializeApp);
console.log('OK firebase/firestore', typeof firestore.getFirestore);

console.log('\nSmoke require passed. Next: npm start');
