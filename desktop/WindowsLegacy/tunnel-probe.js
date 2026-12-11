const http = require('http');

const DEFAULT_PROBE_TIMEOUT_MS = 8_000;

function probePublicTunnelHealth(host, port, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        host,
        port: Number(port),
        path: '/__irrigation__/health',
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 400);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

module.exports = {
  probePublicTunnelHealth,
  DEFAULT_PROBE_TIMEOUT_MS,
};
