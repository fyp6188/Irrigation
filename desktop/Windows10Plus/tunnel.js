const net = require('net');
const { Client } = require('ssh2');

/**
 * Outbound TCP reverse tunnel via Pinggy (ssh2).
 * Works behind CGNAT — no inbound public port required.
 */

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
}

function parseTunnelEndpoint(text) {
  const clean = stripAnsi(text);
  const m = clean.match(/tcp:\/\/([a-zA-Z0-9.-]+):(\d+)/i);
  if (!m) return null;
  return { host: m[1], port: Number(m[2]) };
}

function startReverseTunnel(localPort, { onLog, onDisconnect } = {}) {
  const log = (msg) => {
    if (typeof onLog === 'function') onLog(msg);
  };

  return new Promise((resolve, reject) => {
    const conn = new Client();
    let settled = false;
    let buffer = '';
    let shellStream = null;
    let sshReady = false;
    let intentionalStop = false;

    const notifyDisconnect = () => {
      if (intentionalStop || !settled) return;
      if (typeof onDisconnect === 'function') onDisconnect();
    };

    const cleanup = () => {
      intentionalStop = true;
      try {
        if (shellStream) shellStream.close();
      } catch {
        // ignore
      }
      shellStream = null;
      try {
        conn.end();
      } catch {
        // ignore
      }
      sshReady = false;
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const succeed = (ep) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      log(`Tunnel ready: ${ep.host}:${ep.port}`);

      conn.on('close', () => {
        sshReady = false;
        notifyDisconnect();
      });
      conn.on('end', () => {
        sshReady = false;
      });

      if (shellStream) {
        const onShellDown = () => {
          sshReady = false;
          notifyDisconnect();
        };
        shellStream.on('close', onShellDown);
        shellStream.on('end', onShellDown);
      }

      resolve({
        host: ep.host,
        port: ep.port,
        isConnected() {
          if (intentionalStop || !sshReady) return false;
          if (!shellStream) return true;
          return !shellStream.destroyed && shellStream.readable !== false;
        },
        stop: () =>
          new Promise((res) => {
            cleanup();
            setTimeout(res, 200);
          }),
      });
    };

    const timer = setTimeout(() => {
      fail(
        new Error(
          'Remote tunnel timed out. Check internet, then Start again.'
        )
      );
    }, 50000);

    const consider = (chunk) => {
      buffer += chunk;
      const parsed = parseTunnelEndpoint(buffer);
      if (parsed) succeed(parsed);
    };

    conn.on('banner', (msg) => consider(msg));

    conn.on('ready', () => {
      sshReady = true;
      log('Tunnel authenticated…');

      conn.on('tcp connection', (details, accept, rejectTcp) => {
        let remote;
        try {
          remote = accept();
        } catch {
          try {
            rejectTcp();
          } catch {
            // ignore
          }
          return;
        }
        const local = net.connect(
          { host: '127.0.0.1', port: Number(localPort) },
          () => {
            remote.pipe(local);
            local.pipe(remote);
          }
        );
        local.on('error', () => {
          try {
            remote.end();
          } catch {
            // ignore
          }
        });
        remote.on('error', () => {
          try {
            local.end();
          } catch {
            // ignore
          }
        });
      });

      conn.forwardIn('0.0.0.0', 0, (err) => {
        if (err) {
          fail(new Error(`Tunnel forward failed: ${err.message}`));
          return;
        }
        log('Remote forward requested…');
      });

      conn.shell({ term: 'dumb' }, (err, stream) => {
        if (err) {
          fail(new Error(`Tunnel shell failed: ${err.message}`));
          return;
        }
        shellStream = stream;
        stream.on('data', (d) => consider(d.toString('utf8')));
        stream.stderr.on('data', (d) => consider(d.toString('utf8')));
        stream.on('close', () => {
          if (!settled) fail(new Error('Tunnel shell closed early'));
        });
      });
    });

    conn.on('error', (err) => fail(err));

    conn.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
      finish(prompts.map(() => ''));
    });

    log('Starting secure remote tunnel…');
    conn.connect({
      host: 'free.pinggy.io',
      port: 443,
      username: 'tcp',
      password: '',
      tryKeyboard: true,
      readyTimeout: 40000,
      keepaliveInterval: 15000,
    });
  });
}

module.exports = {
  startReverseTunnel,
  parseTunnelEndpoint,
};
