const https = require('https');

const INTERVAL_MS = 3 * 60 * 1000;
const MAX_ATTEMPTS = 20;
const INITIAL_DELAY_MS = 8_000;
const PROBE_TIMEOUT_MS = 8_000;

function sleep(ms, shouldContinue) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (typeof shouldContinue === 'function' && !shouldContinue()) {
        resolve(false);
        return;
      }
      const left = ms - (Date.now() - started);
      if (left <= 0) {
        resolve(true);
        return;
      }
      setTimeout(tick, Math.min(1_000, left));
    };
    tick();
  });
}

function probeInternet() {
  return new Promise((resolve) => {
    const req = https.get('https://api.ipify.org', { timeout: PROBE_TIMEOUT_MS }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 400);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function isFatalBootError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('firebase is not configured') ||
    msg.includes('org id must') ||
    msg.includes('host display name') ||
    msg.includes('not configured')
  );
}

/**
 * Boot auto-start: try silent start up to MAX_ATTEMPTS, waiting INTERVAL_MS between failures.
 *
 * @param {{
 *   shouldContinue: () => boolean,
 *   tryStart: () => Promise<any>,
 *   onStatus?: (status: object) => void,
 *   initialDelayMs?: number,
 * }} opts
 */
async function runBootAutoStart({
  shouldContinue,
  tryStart,
  onStatus,
  initialDelayMs = INITIAL_DELAY_MS,
}) {
  const emit = (status) => {
    if (typeof onStatus === 'function') onStatus(status);
  };

  if (initialDelayMs > 0) {
    emit({
      phase: 'waiting',
      attempt: 0,
      maxAttempts: MAX_ATTEMPTS,
      message: 'Waiting to auto-start…',
    });
    const ok = await sleep(initialDelayMs, shouldContinue);
    if (!ok || !shouldContinue()) {
      emit({ phase: 'cancelled', attempt: 0, maxAttempts: MAX_ATTEMPTS });
      return { ok: false, cancelled: true };
    }
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (!shouldContinue()) {
      emit({ phase: 'cancelled', attempt, maxAttempts: MAX_ATTEMPTS });
      return { ok: false, cancelled: true };
    }

    emit({
      phase: 'probing',
      attempt,
      maxAttempts: MAX_ATTEMPTS,
      message: `Checking internet (${attempt}/${MAX_ATTEMPTS})…`,
    });

    const online = await probeInternet();
    if (!online) {
      const errMsg = 'No internet connection';
      emit({
        phase: 'retry_wait',
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        error: errMsg,
        message: `No internet (${attempt}/${MAX_ATTEMPTS}) — retry in 3 min`,
      });
      if (attempt >= MAX_ATTEMPTS) {
        emit({
          phase: 'gave_up',
          attempt,
          maxAttempts: MAX_ATTEMPTS,
          error: errMsg,
          message: 'Auto-start gave up — Start from tray',
        });
        return { ok: false, gaveUp: true, error: errMsg };
      }
      const waited = await sleep(INTERVAL_MS, shouldContinue);
      if (!waited || !shouldContinue()) {
        emit({ phase: 'cancelled', attempt, maxAttempts: MAX_ATTEMPTS });
        return { ok: false, cancelled: true };
      }
      continue;
    }

    emit({
      phase: 'starting',
      attempt,
      maxAttempts: MAX_ATTEMPTS,
      message: `Auto-starting (${attempt}/${MAX_ATTEMPTS})…`,
    });

    try {
      const status = await tryStart();
      emit({
        phase: 'success',
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        message: 'Host online',
      });
      return { ok: true, status };
    } catch (err) {
      const error = err?.message || String(err);
      console.error(`[boot] attempt ${attempt}/${MAX_ATTEMPTS} failed:`, error);

      if (isFatalBootError(err)) {
        emit({
          phase: 'gave_up',
          attempt,
          maxAttempts: MAX_ATTEMPTS,
          error,
          message: error,
          fatal: true,
        });
        return { ok: false, gaveUp: true, fatal: true, error };
      }

      if (attempt >= MAX_ATTEMPTS) {
        emit({
          phase: 'gave_up',
          attempt,
          maxAttempts: MAX_ATTEMPTS,
          error,
          message: 'Auto-start gave up — Start from tray',
        });
        return { ok: false, gaveUp: true, error };
      }

      emit({
        phase: 'retry_wait',
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        error,
        message: `Retry ${attempt}/${MAX_ATTEMPTS} failed — next try in 3 min`,
      });

      const waited = await sleep(INTERVAL_MS, shouldContinue);
      if (!waited || !shouldContinue()) {
        emit({ phase: 'cancelled', attempt, maxAttempts: MAX_ATTEMPTS });
        return { ok: false, cancelled: true };
      }
    }
  }

  emit({
    phase: 'gave_up',
    attempt: MAX_ATTEMPTS,
    maxAttempts: MAX_ATTEMPTS,
    message: 'Auto-start gave up — Start from tray',
  });
  return { ok: false, gaveUp: true };
}

module.exports = {
  INTERVAL_MS,
  MAX_ATTEMPTS,
  INITIAL_DELAY_MS,
  probeInternet,
  isFatalBootError,
  runBootAutoStart,
};
