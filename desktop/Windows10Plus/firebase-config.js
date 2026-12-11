/**
 * Firebase web app config for Irrigation Host (Electron).
 * Keep in sync with PVPN/credentials if you share the same fleet project.
 */
module.exports = {
  apiKey: 'AIzaSyDpUuRVaTgwEVmgzjOJdjeviYp5oTJcpX4',
  authDomain: 'pvpn-61c66.firebaseapp.com',
  projectId: 'pvpn-61c66',
  storageBucket: 'pvpn-61c66.firebasestorage.app',
  messagingSenderId: '248195682500',
  appId: '1:248195682500:web:39c9e96c14a1397ba17991',
  measurementId: 'G-HD6PWWE57R',
};

function isFirebaseConfigured(config) {
  if (!config || !config.apiKey || !config.projectId) return false;
  return (
    !String(config.apiKey).startsWith('YOUR_') &&
    !String(config.projectId).startsWith('YOUR_')
  );
}

module.exports.isFirebaseConfigured = isFirebaseConfigured;
