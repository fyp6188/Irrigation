const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const DESKTOP_FALLBACK = {
  hasBattery: false,
  batteryLevel: null,
  batteryCharging: true,
  powerLabel: 'Desktop',
};

function desktopPower() {
  return { ...DESKTOP_FALLBACK };
}

function batteryPower(level, charging) {
  const pct =
    level == null || Number.isNaN(Number(level))
      ? null
      : Math.max(0, Math.min(100, Math.round(Number(level))));
  return {
    hasBattery: true,
    batteryLevel: pct,
    batteryCharging: !!charging,
    powerLabel: '',
  };
}

function runCommand(cmd, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve(null);
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

async function readWindowsPower() {
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
try {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  $p = [System.Windows.Forms.SystemInformation]::PowerStatus
  $noBat = ([int]$p.BatteryChargeStatus -band 128) -ne 0
  $pct = [int]([math]::Round([double]$p.BatteryLifePercent * 100))
  if ($pct -lt 0 -or $pct -gt 100) { $pct = -1 }
  $line = [string]$p.PowerLineStatus
  $charging = ($line -eq 'Online')
  @{
    noBattery = [bool]$noBat
    level = $pct
    charging = [bool]$charging
  } | ConvertTo-Json -Compress
} catch {
  $bats = @(Get-CimInstance Win32_Battery)
  if (-not $bats -or $bats.Count -eq 0) {
    @{ noBattery = $true; level = -1; charging = $true } | ConvertTo-Json -Compress
  } else {
    $b = $bats[0]
    $st = [int]$b.BatteryStatus
    $chg = ($st -eq 2 -or $st -eq 6 -or $st -eq 7 -or $st -eq 8 -or $st -eq 9)
    @{
      noBattery = $false
      level = [int]$b.EstimatedChargeRemaining
      charging = [bool]$chg
    } | ConvertTo-Json -Compress
  }
}
`.trim();
  const out = await runCommand('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    script,
  ]);
  if (out == null) return desktopPower();
  const trimmed = out.trim();
  if (!trimmed) return desktopPower();

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return desktopPower();
  }

  if (parsed.noBattery) return desktopPower();
  const level = Number(parsed.level);
  if (!Number.isFinite(level) || level < 0) {
    return batteryPower(null, !!parsed.charging);
  }
  return batteryPower(level, !!parsed.charging);
}

function readLinuxPowerSync() {
  const base = '/sys/class/power_supply';
  let entries;
  try {
    entries = fs.readdirSync(base);
  } catch {
    return desktopPower();
  }
  const bats = entries.filter((n) => n.startsWith('BAT'));
  if (!bats.length) return desktopPower();

  try {
    const batPath = path.join(base, bats[0]);
    const capacity = fs.readFileSync(path.join(batPath, 'capacity'), 'utf8').trim();
    let status = '';
    try {
      status = fs.readFileSync(path.join(batPath, 'status'), 'utf8').trim().toLowerCase();
    } catch {
      // ignore
    }
    const charging =
      status === 'charging' || status === 'full' || status === 'not charging';
    return batteryPower(capacity, charging);
  } catch {
    return desktopPower();
  }
}

async function readMacPower() {
  const out = await runCommand('pmset', ['-g', 'batt']);
  if (out == null) return desktopPower();
  if (/no battery|not drawing from|AC Power/i.test(out) && !/%/.test(out)) {
    return desktopPower();
  }
  const m = out.match(/(\d+)\s*%/);
  if (!m) return desktopPower();
  const charging = /charging|charged|AC Power/i.test(out) && !/discharging/i.test(out);
  return batteryPower(m[1], charging);
}

async function readPowerStatus() {
  try {
    if (process.platform === 'win32') return await readWindowsPower();
    if (process.platform === 'darwin') return await readMacPower();
    if (process.platform === 'linux') return readLinuxPowerSync();
    return desktopPower();
  } catch {
    return desktopPower();
  }
}

module.exports = {
  readPowerStatus,
  desktopPower,
  batteryPower,
};
