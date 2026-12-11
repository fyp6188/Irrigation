const http = require('http');
const net = require('net');
const { URL } = require('url');

const PROXY_USER = 'irrigation';
/** Concurrent authorized VPN clients per host (local authority). */
const MAX_CLIENTS_PER_HOST = 5;

function normalizeIp(addr) {
  if (!addr) return '';
  if (addr.startsWith('::ffff:')) return addr.slice(7);
  if (addr === '::1') return '127.0.0.1';
  return addr;
}

function parseBasicAuth(header) {
  if (!header || !header.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    if (idx === -1) return null;
    return {
      username: decoded.slice(0, idx),
      password: decoded.slice(idx + 1),
    };
  } catch {
    return null;
  }
}

function unauthorized(res) {
  res.writeHead(407, {
    'Proxy-Authenticate': 'Basic realm="irrigation"',
    'Content-Type': 'text/plain',
    Connection: 'close',
  });
  res.end('Proxy authentication required');
}

function unauthorizedSocket(socket) {
  socket.write(
    'HTTP/1.1 407 Proxy Authentication Required\r\n' +
      'Proxy-Authenticate: Basic realm="irrigation"\r\n' +
      'Content-Length: 0\r\n' +
      'Connection: close\r\n\r\n'
  );
  socket.destroy();
}

function createProxyServer({
  port,
  token,
  onLog,
  onAuthorize,
  onDisconnect,
  onSocketsEmpty,
  onProxyActivity,
  onControl,
  onCapacityChange,
  maxClients = MAX_CLIENTS_PER_HOST,
}) {
  const log = (msg) => {
    if (typeof onLog === 'function') onLog(msg);
  };

  const clientCap = Math.max(1, Number(maxClients) || MAX_CLIENTS_PER_HOST);
  /** @type {Set<string>} */
  const allowedIps = new Set();
  const sockets = new Set();

  function capacitySnapshot() {
    const activeClients = allowedIps.size;
    return {
      activeClients,
      maxClients: clientCap,
      slotsFree: Math.max(0, clientCap - activeClients),
    };
  }

  function emitCapacity() {
    if (typeof onCapacityChange !== 'function') return;
    try {
      onCapacityChange(capacitySnapshot());
    } catch (err) {
      log(`onCapacityChange error: ${err.message}`);
    }
  }

  function clientIp(sock) {
    return normalizeIp(sock.remoteAddress);
  }

  function hasBasicAuth(req) {
    const auth = parseBasicAuth(req.headers['proxy-authorization']);
    return !!(auth && auth.username === PROXY_USER && auth.password === token);
  }

  function isAuthorized(req, sock) {
    const ip = clientIp(sock || req.socket);
    if (ip && allowedIps.has(ip)) return true;
    return hasBasicAuth(req);
  }

  function notifyActivity(reason, ip) {
    if (typeof onProxyActivity === 'function') {
      try {
        onProxyActivity({ reason, ip: ip || null, socketCount: sockets.size });
      } catch (err) {
        log(`onProxyActivity error: ${err.message}`);
      }
    }
  }

  function trackSocket(socket) {
    if (!socket) return;
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
      if (sockets.size === 0 && typeof onSocketsEmpty === 'function') {
        try {
          onSocketsEmpty({ allowedCount: allowedIps.size });
        } catch (err) {
          log(`onSocketsEmpty error: ${err.message}`);
        }
      }
    });
  }

  function tokenOk(req) {
    const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const headerToken = String(req.headers['x-irrigation-token'] || '').trim();
    const basic = parseBasicAuth(req.headers.authorization || '');
    const basicOk = !!(basic && basic.username === PROXY_USER && basic.password === token);
    return bearer === token || headerToken === token || basicOk;
  }

  function readJsonBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > 64_000) {
          resolve({});
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          const raw = Buffer.concat(chunks).toString('utf8');
          resolve(raw ? JSON.parse(raw) : {});
        } catch {
          resolve({});
        }
      });
      req.on('error', () => resolve({}));
    });
  }

  function sendJson(res, status, obj) {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify(obj));
  }

  function corsPreflight(res) {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, X-Irrigation-Token, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end();
  }

  async function handleControl(req, res) {
    const ip = clientIp(req.socket);
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }

    if (pathname === '/__irrigation__/health') {
      sendJson(res, 200, { ok: true, service: 'irrigation' });
      return;
    }

    const secured = [
      '/__irrigation__/authorize',
      '/__irrigation__/disconnect',
      '/__irrigation__/control',
      '/__irrigation__/status',
    ];
    if (secured.includes(pathname)) {
      if (req.method === 'OPTIONS') {
        corsPreflight(res);
        return;
      }

      if (!tokenOk(req)) {
        sendJson(res, 401, { ok: false, error: 'Invalid token' });
        return;
      }

      if (pathname === '/__irrigation__/authorize') {
        const already = !!(ip && allowedIps.has(ip));
        if (!already && allowedIps.size >= clientCap) {
          const cap = capacitySnapshot();
          sendJson(res, 429, {
            ok: false,
            error: 'host_full',
            activeClients: cap.activeClients,
            maxClients: cap.maxClients,
            slotsFree: cap.slotsFree,
          });
          return;
        }
        if (ip) {
          allowedIps.add(ip);
          log(`Authorized client IP ${ip} (${allowedIps.size}/${clientCap})`);
        }
        emitCapacity();
        if (typeof onAuthorize === 'function') {
          try {
            onAuthorize({
              ip: ip || null,
              ...capacitySnapshot(),
            });
          } catch (err) {
            log(`onAuthorize error: ${err.message}`);
          }
        }
        sendJson(res, 200, {
          ok: true,
          ip: ip || null,
          ...capacitySnapshot(),
        });
        return;
      }

      if (pathname === '/__irrigation__/disconnect') {
        if (ip) {
          allowedIps.delete(ip);
          log(`Disconnected client IP ${ip}`);
        }
        emitCapacity();
        if (typeof onDisconnect === 'function') {
          try {
            onDisconnect({
              ip: ip || null,
              allowedCount: allowedIps.size,
              ...capacitySnapshot(),
            });
          } catch (err) {
            log(`onDisconnect error: ${err.message}`);
          }
        }
        sendJson(res, 200, {
          ok: true,
          ip: ip || null,
          allowedCount: allowedIps.size,
          ...capacitySnapshot(),
        });
        return;
      }

      if (pathname === '/__irrigation__/status' || pathname === '/__irrigation__/control') {
        if (typeof onControl !== 'function') {
          sendJson(res, 501, { ok: false, error: 'Control not available' });
          return;
        }
        let body = {};
        if (req.method === 'POST') {
          body = await readJsonBody(req);
        }
        const action =
          pathname === '/__irrigation__/status'
            ? 'status'
            : String(body.action || '').trim();
        if (!action) {
          sendJson(res, 400, { ok: false, error: 'action required' });
          return;
        }
        try {
          const result = await onControl({ action, body, ip: ip || null });
          sendJson(res, result && result.ok === false ? 400 : 200, result || { ok: true });
        } catch (err) {
          log(`onControl error: ${err.message}`);
          sendJson(res, 500, { ok: false, error: err.message || String(err) });
        }
        return;
      }
    }

    res.writeHead(404);
    res.end('Not found');
  }

  const server = http.createServer((req, res) => {
    if (req.url && req.url.startsWith('/__irrigation__/')) {
      handleControl(req, res).catch((err) => {
        log(`handleControl: ${err.message}`);
        if (!res.headersSent) {
          res.writeHead(500);
          res.end('Internal error');
        }
      });
      return;
    }

    if (!isAuthorized(req)) {
      unauthorized(res);
      return;
    }

    notifyActivity('http', clientIp(req.socket));

    let target;
    try {
      target = new URL(req.url);
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }

    if (target.protocol !== 'http:') {
      res.writeHead(400);
      res.end('Only http:// proxy requests supported for non-CONNECT');
      return;
    }

    const options = {
      hostname: target.hostname,
      port: Number(target.port) || 80,
      path: target.pathname + target.search,
      method: req.method,
      headers: { ...req.headers },
    };
    delete options.headers['proxy-authorization'];
    delete options.headers['proxy-connection'];
    options.headers.host = target.host;

    const upstream = http.request(options, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode, upstreamRes.headers);
      upstreamRes.pipe(res);
    });

    upstream.on('error', (err) => {
      log(`HTTP proxy error: ${err.message}`);
      if (!res.headersSent) {
        res.writeHead(502);
        res.end('Bad gateway');
      }
    });

    req.pipe(upstream);
  });

  server.on('connect', (req, clientSocket, head) => {
    if (!isAuthorized(req, clientSocket)) {
      unauthorizedSocket(clientSocket);
      return;
    }

    const [host, portStr] = (req.url || '').split(':');
    const targetPort = parseInt(portStr, 10) || 443;

    if (!host) {
      clientSocket.end();
      return;
    }

    notifyActivity('connect', clientIp(clientSocket));
    trackSocket(clientSocket);

    const serverSocket = net.connect(targetPort, host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) serverSocket.write(head);
      serverSocket.pipe(clientSocket);
      clientSocket.pipe(serverSocket);
    });

    trackSocket(serverSocket);

    serverSocket.on('error', (err) => {
      log(`CONNECT error (${host}:${targetPort}): ${err.message}`);
      if (!clientSocket.destroyed) clientSocket.end();
    });

    clientSocket.on('error', () => {
      if (!serverSocket.destroyed) serverSocket.end();
    });
  });

  // Avoid Node holding sockets forever on idle proxy clients
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;

  server.on('connection', (socket) => {
    trackSocket(socket);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      log(`Proxy listening on 0.0.0.0:${port}`);
      resolve({
        server,
        port,
        allowedIps,
        getSocketCount: () => sockets.size,
        getCapacity: () => capacitySnapshot(),
        maxClients: clientCap,
        stop: () =>
          new Promise((res) => {
            for (const socket of sockets) {
              try {
                socket.destroy();
              } catch {
                // ignore
              }
            }
            sockets.clear();
            allowedIps.clear();
            emitCapacity();

            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              res();
            };

            server.close(() => finish());
            // Never hang Stop forever if clients still linger
            setTimeout(finish, 1500);
          }),
      });
    });
  });
}

function generateToken(bytes = 16) {
  const { randomBytes } = require('crypto');
  return randomBytes(bytes).toString('hex');
}

module.exports = {
  createProxyServer,
  generateToken,
  PROXY_USER,
  MAX_CLIENTS_PER_HOST,
};
