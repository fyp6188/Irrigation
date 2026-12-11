const net = require('net');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

function canBind(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', (err) => {
      resolve({ ok: false, error: err });
    });
    tester.once('listening', () => {
      tester.close(() => resolve({ ok: true }));
    });
    tester.listen(port, host);
  });
}

async function findPidsOnPortWindows(port) {
  try {
    const { stdout } = await execFileAsync(
      'cmd.exe',
      ['/c', `netstat -ano | findstr :${port}`],
      { windowsHide: true, timeout: 8000 }
    );
    const pids = new Set();
    for (const line of String(stdout || '').split(/\r?\n/)) {
      if (!line.includes('LISTENING')) continue;
      const parts = line.trim().split(/\s+/);
      const pid = Number(parts[parts.length - 1]);
      if (pid > 0) pids.add(pid);
    }
    return [...pids];
  } catch {
    return [];
  }
}

async function processLooksLikeIrrigation(pid) {
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
      ],
      { windowsHide: true, timeout: 8000 }
    );
    const cmd = String(stdout || '').toLowerCase();
    return (
      cmd.includes('Irrigation') ||
      cmd.includes('Irrigation-desktop') ||
      cmd.includes('Irrigation host')
    );
  } catch {
    return false;
  }
}

async function killPidWindows(pid) {
  try {
    await execFileAsync('taskkill', ['/PID', String(pid), '/F'], {
      windowsHide: true,
      timeout: 8000,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Make sure `port` is free. On Windows, if an old Irrigation/Electron still holds it
 * (crash / power-cut), kill that PID. Otherwise try nearby free ports.
 */
async function resolveListenPort(preferredPort, { onLog } = {}) {
  const log = typeof onLog === 'function' ? onLog : () => {};
  const preferred = Number(preferredPort) || 17890;

  let check = await canBind(preferred);
  if (check.ok) return preferred;

  if (process.platform === 'win32' && check.error?.code === 'EADDRINUSE') {
    const pids = await findPidsOnPortWindows(preferred);
    for (const pid of pids) {
      if (pid === process.pid) continue;
      const ours = await processLooksLikeIrrigation(pid);
      if (!ours) continue;
      log(`Port ${preferred} held by old Irrigation (pid ${pid}) — releasing…`);
      await killPidWindows(pid);
    }
    await new Promise((r) => setTimeout(r, 600));
    check = await canBind(preferred);
    if (check.ok) return preferred;
  }

  // Fall back to next free ports so Start still works
  for (let offset = 1; offset <= 20; offset++) {
    const candidate = preferred + offset;
    if (candidate > 65535) break;
    const free = await canBind(candidate);
    if (free.ok) {
      log(`Port ${preferred} busy — using ${candidate}`);
      return candidate;
    }
  }

  const err = check.error || new Error(`Port ${preferred} is already in use`);
  err.code = err.code || 'EADDRINUSE';
  throw err;
}

module.exports = {
  canBind,
  resolveListenPort,
};
