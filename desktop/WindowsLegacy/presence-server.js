const http = require('http');
const os = require('os');

/**
 * Fixed loopback port for companion Chrome extensions (never bind 0.0.0.0).
 * MUST stay 17991 + service "irrigation-host" — FIR Search+ / FireBulkSearch+ hardcode this.
 */
const PRESENCE_PORT = 17991;
const PRESENCE_HOST = '127.0.0.1';

let server = null;
let openHandler = null;
let state = {
  hostRunning: false,
  name: '',
  systemName: '',
  updatedAt: Date.now(),
};

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  };
}

function sendJson(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    ...corsHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function buildPayload() {
  return {
    ok: true,
    // Companion extensions match on this exact service id — do not rename.
    service: 'irrigation-host',
    appAlive: true,
    hostRunning: !!state.hostRunning,
    name: state.name || '',
    systemName: state.systemName || os.hostname() || '',
    updatedAt: state.updatedAt || Date.now(),
    // Extra hint for debugging; companions ignore unknown fields.
    channel: 'legacy',
  };
}

function setState(partial = {}) {
  if (typeof partial.hostRunning === 'boolean') {
    state.hostRunning = partial.hostRunning;
  }
  if (partial.name != null) {
    state.name = String(partial.name || '').trim();
  }
  if (partial.systemName != null) {
    state.systemName = String(partial.systemName || '').trim();
  }
  state.updatedAt = Date.now();
}

function setOpenHandler(fn) {
  openHandler = typeof fn === 'function' ? fn : null;
}

function handleOpenRequest(reqUrl) {
  let section = 'tutorials';
  try {
    const u = new URL(reqUrl || '/', 'http://127.0.0.1');
    const raw = String(u.searchParams.get('section') || 'tutorials')
      .trim()
      .toLowerCase();
    if (raw) section = raw.replace(/[^a-z0-9_-]/g, '').slice(0, 40) || 'tutorials';
  } catch {
    section = 'tutorials';
  }

  if (typeof openHandler !== 'function') {
    return { ok: false, error: 'Open handler not ready', section };
  }

  try {
    openHandler({ section });
    return { ok: true, section };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? String(err.message) : String(err),
      section,
    };
  }
}

function start() {
  if (server) return Promise.resolve({ ok: true, already: true });

  return new Promise((resolve) => {
    const httpServer = http.createServer((req, res) => {
      let pathname = '/';
      try {
        pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      } catch {
        sendJson(res, 400, { ok: false, error: 'Bad request' });
        return;
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders());
        res.end();
        return;
      }

      if (req.method === 'GET' && (pathname === '/presence' || pathname === '/')) {
        sendJson(res, 200, buildPayload());
        return;
      }

      if (req.method === 'GET' && pathname === '/open') {
        const result = handleOpenRequest(req.url || '/');
        sendJson(res, result.ok ? 200 : 503, result);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    });

    httpServer.on('error', (err) => {
      console.warn(
        `[presence] could not bind ${PRESENCE_HOST}:${PRESENCE_PORT} —`,
        err.message || err
      );
      server = null;
      resolve({ ok: false, error: err.message || String(err) });
    });

    httpServer.listen(PRESENCE_PORT, PRESENCE_HOST, () => {
      server = httpServer;
      state.systemName = state.systemName || os.hostname() || '';
      state.updatedAt = Date.now();
      console.log(`[presence] listening on http://${PRESENCE_HOST}:${PRESENCE_PORT}/presence`);
      resolve({ ok: true, port: PRESENCE_PORT });
    });
  });
}

function stop() {
  return new Promise((resolve) => {
    if (!server) {
      resolve({ ok: true, skipped: true });
      return;
    }
    const s = server;
    server = null;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
    };
    s.close(() => finish({ ok: true }));
    setTimeout(() => finish({ ok: true, forced: true }), 1500);
  });
}

module.exports = {
  PRESENCE_PORT,
  PRESENCE_HOST,
  start,
  stop,
  setState,
  setOpenHandler,
  getState: () => ({ ...state }),
};
