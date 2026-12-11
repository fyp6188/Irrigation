/**
 * Irrigation Extension — Form A Add New Occupier
 * Paste Excel (TSV) → fill Occupier → Owner status → Khasra/Kanal/Marla →
 * Land Type → Channel → Outlet (2s gaps) → Save Khasra → Reset → restore admin → next
 * Failures: 3 tries · offline → pause · 3rd try 15s user help · else skip + end report tab
 * Panel: Ctrl+Shift+F2
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'irrAddOccupier';
  var SUMMARY_KEY = 'irrAddOccupierSummary';
  var HUD_ID = 'irr-add-hud';
  var STEP_DELAY_MS = 2000;
  var MAX_TRIES = 3;
  var USER_HELP_MS = 15000;

  var state = {
    running: false,
    paused: false,
    finished: false,
    index: 0,
    total: 0,
    done: 0,
    failed: 0,
    queue: [],
    rows: [],
    doneLabels: [],
    skippedNotes: [],
    helpedNotes: [],
    pauseReason: '',
    picking: false,
    pickCandidates: [],
    adminSnap: null,
    adminReady: false,
    status: 'idle'
  };

  var abortFlag = false;
  var runToken = 0;
  var loopActive = false;
  var hudVisible = false;
  var offlineArmed = false;
  var bridgeReqSeq = 0;
  var bridgeWaiters = {};

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function waitWhilePaused() {
    return new Promise(function (resolve) {
      function tick() {
        if (abortFlag || state.finished || !state.paused) {
          resolve();
          return;
        }
        setTimeout(tick, 200);
      }
      tick();
    });
  }

  async function waitFor(predicate, timeoutMs, intervalMs) {
    var start = Date.now();
    var interval = intervalMs || 200;
    var timeout = timeoutMs || 20000;
    while (Date.now() - start < timeout) {
      if (abortFlag) return false;
      if (state.paused) await waitWhilePaused();
      if (abortFlag) return false;
      try {
        if (predicate()) return true;
      } catch (_e) { /* ignore */ }
      await sleep(interval);
    }
    return false;
  }

  function q(sel, root) {
    return (root || document).querySelector(sel);
  }

  function qa(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  function isVisible(el) {
    if (!el) return false;
    var style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    return el.offsetParent !== null || style.position === 'fixed';
  }

  function isOnline() {
    try {
      return navigator.onLine !== false;
    } catch (_e) {
      return true;
    }
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function injectPageBridge() {
    if (document.documentElement.getAttribute('data-irr-bridge') === '1') return;
    document.documentElement.setAttribute('data-irr-bridge', '1');
    var s = document.createElement('script');
    s.src = chrome.runtime.getURL('scripts/page-bridge.js');
    s.async = false;
    (document.head || document.documentElement).appendChild(s);
  }

  window.addEventListener('message', function (ev) {
    try {
      if (!ev || !ev.data || ev.data.source !== 'irrigation-extension-page') return;
      if (ev.data.type !== 'IRR_BRIDGE_RESULT') return;
      var reqId = ev.data.reqId;
      var waiter = bridgeWaiters[reqId];
      if (!waiter) return;
      delete bridgeWaiters[reqId];
      waiter(ev.data.payload || {});
    } catch (_e) { /* ignore */ }
  });

  function bridgeCall(type, data, timeoutMs) {
    return new Promise(function (resolve) {
      injectPageBridge();
      var reqId = 'r' + (++bridgeReqSeq);
      var timer = setTimeout(function () {
        delete bridgeWaiters[reqId];
        resolve({ ok: false, reason: 'timeout' });
      }, timeoutMs || 8000);
      bridgeWaiters[reqId] = function (payload) {
        clearTimeout(timer);
        resolve(payload);
      };
      var msg = Object.assign({ source: 'irrigation-extension', type: type, reqId: reqId }, data || {});
      window.postMessage(msg, '*');
    });
  }

  function clickEl(el) {
    if (!el) return false;
    try {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      return true;
    } catch (_e) {
      try {
        el.click();
        return true;
      } catch (_e2) {
        return false;
      }
    }
  }

  function setInputValue(id, value) {
    var el = q('#' + id);
    if (!el) return false;
    var v = value == null ? '' : String(value);
    el.disabled = false;
    el.removeAttribute('disabled');
    el.focus();
    el.value = v;
    try {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('keyup', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    } catch (_e) { /* ignore */ }
    return el.value === v || String(el.value) === v;
  }

  function setCheckboxChecked(el, checked) {
    if (!el) return false;
    el.checked = !!checked;
    try {
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('click', { bubbles: true }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    } catch (_e) { /* ignore */ }
    return !!el.checked === !!checked;
  }

  function ensureAgreeKhasraChecked() {
    var chk = q('#chkAgreeKhasra');
    if (!chk) return false;
    if (!chk.checked) {
      setCheckboxChecked(chk, true);
      if (!chk.checked) {
        chk.checked = true;
        try { chk.dispatchEvent(new Event('change', { bubbles: true })); } catch (_e) { /* ignore */ }
      }
    }
    return !!chk.checked;
  }

  async function setSelectByText(id, text) {
    if (!text) return { ok: false, reason: 'empty' };
    return bridgeCall('IRR_SET_SELECT_BY_TEXT', { id: id, text: String(text) });
  }

  async function setSelectByValue(id, value) {
    return bridgeCall('IRR_SET_SELECT', { id: id, value: String(value) });
  }

  async function getSelect(id) {
    return bridgeCall('IRR_GET_SELECT', { id: id });
  }

  function getSelectValueLocal(id) {
    var el = q('#' + id);
    return el ? String(el.value || '') : '';
  }

  function getSelectTextLocal(id) {
    var el = q('#' + id);
    if (!el || el.selectedIndex < 0) return '';
    return (el.options[el.selectedIndex].text || '').trim();
  }

  function loaderIdle() {
    var loader = q('.loader');
    var loaderInner = q('#loader');
    var loaderHidden = !loader || loader.style.display === 'none' || !isVisible(loader);
    var innerHidden = !loaderInner || loaderInner.style.display === 'none';
    return loaderHidden && innerHidden;
  }

  async function waitLoaderIdle(timeoutMs) {
    await waitFor(loaderIdle, timeoutMs || 25000);
    await sleep(200);
  }

  function addTabActive() {
    var pane = q('#tabAddProgram');
    return !!(pane && pane.classList.contains('active'));
  }

  function ensureAddTab() {
    if (addTabActive()) return true;
    var link = q('#liAddProgram a') || q('a[href="#tabAddProgram"]');
    return clickEl(link);
  }

  function snapshotAdmin() {
    return {
      zone: getSelectValueLocal('ddlZone'),
      circle: getSelectValueLocal('ddlCircle'),
      division: getSelectValueLocal('ddlDivision'),
      subDivision: getSelectValueLocal('ddlSubDivision'),
      district: getSelectValueLocal('ddlDistrict'),
      tehsil: getSelectValueLocal('ddlTehsil'),
      village: getSelectValueLocal('ddlVillage'),
      zoneText: getSelectTextLocal('ddlZone'),
      circleText: getSelectTextLocal('ddlCircle'),
      divisionText: getSelectTextLocal('ddlDivision'),
      subDivisionText: getSelectTextLocal('ddlSubDivision'),
      districtText: getSelectTextLocal('ddlDistrict'),
      tehsilText: getSelectTextLocal('ddlTehsil'),
      villageText: getSelectTextLocal('ddlVillage')
    };
  }

  function isSelectedValue(v) {
    return !!(v && String(v) !== '0' && String(v).toLowerCase() !== 'select one');
  }

  /** Sub Div + District + Tehsil + Village must be chosen before Excel paste. */
  function isAdminReady(snap) {
    snap = snap || snapshotAdmin();
    return isSelectedValue(snap.subDivision) &&
      isSelectedValue(snap.district) &&
      isSelectedValue(snap.tehsil) &&
      isSelectedValue(snap.village);
  }

  function adminSummary(snap) {
    snap = snap || snapshotAdmin();
    var parts = [];
    if (snap.zoneText && !/^select/i.test(snap.zoneText)) parts.push(snap.zoneText);
    if (snap.circleText && !/^select/i.test(snap.circleText)) parts.push(snap.circleText);
    if (snap.divisionText && !/^select/i.test(snap.divisionText)) parts.push(snap.divisionText);
    if (snap.subDivisionText && !/^select/i.test(snap.subDivisionText)) parts.push(snap.subDivisionText);
    if (snap.districtText && !/^select/i.test(snap.districtText)) parts.push(snap.districtText);
    if (snap.tehsilText && !/^select/i.test(snap.tehsilText)) parts.push(snap.tehsilText);
    if (snap.villageText && !/^select/i.test(snap.villageText)) parts.push(snap.villageText);
    return parts.join(' → ') || '—';
  }

  function updateAdminBanner() {
    var el = q('#' + HUD_ID + ' .irr-admin-banner');
    if (!el) return;
    var snap = snapshotAdmin();
    var ready = isAdminReady(snap);
    el.className = 'irr-admin-banner' + (ready ? ' irr-admin-ready' : ' irr-admin-wait');
    if (ready) {
      el.innerHTML = '<strong>Admin OK</strong> · ' + escapeHtml(adminSummary(snap));
    } else {
      el.innerHTML = '<strong>Select admin first</strong> · Sub Div / District / Tehsil / Village';
    }
  }

  /**
   * Gate paste UI: only after user selects admin boundaries.
   * Watches dropdown changes and refreshes live.
   */
  function updateAdminGate(opts) {
    opts = opts || {};
    ensureHud();
    var snap = snapshotAdmin();
    var ready = isAdminReady(snap);
    var wasReady = !!state.adminReady;
    state.adminReady = ready;

    if (ready && !state.running && !state.paused) {
      state.adminSnap = snap;
    }

    updateAdminBanner();

    var pasteWrap = q('#' + HUD_ID + ' .irr-add-paste');
    var main = q('#' + HUD_ID + ' .irr-add-main');
    var waitNote = q('#' + HUD_ID + ' .irr-admin-wait-note');

    if (state.picking || state.running || state.paused) {
      if (waitNote) waitNote.style.display = 'none';
      updateHudButtons();
      return;
    }

    if (ready) {
      if (pasteWrap) pasteWrap.style.display = '';
      if (main) main.style.display = '';
      if (waitNote) waitNote.style.display = 'none';
      if (!wasReady || opts.forceStatus) {
        setHudVisible(true);
        if (state.rows && state.rows.length) {
          setStatus('Admin set · ' + state.rows.length + ' rows ready — Parse/Start.', { ok: true });
        } else {
          setStatus('Admin set. Paste Excel text below, then Parse.', { ok: true });
        }
      } else {
        updateHudButtons();
        persistState();
      }
    } else {
      if (pasteWrap) pasteWrap.style.display = 'none';
      if (main) {
        // Keep panel actions hidden until admin ready
        var parseBtn = q('#' + HUD_ID + ' .irr-btn-parse');
        var startBtn = q('#' + HUD_ID + ' .irr-btn-start');
        if (parseBtn) parseBtn.style.display = 'none';
        if (startBtn) startBtn.style.display = 'none';
      }
      if (waitNote) waitNote.style.display = '';
      if (wasReady || opts.forceStatus || !opts.silent) {
        setStatus('Pehle Administrative Boundaries select karo (Village tak).', { warn: true });
      } else {
        updateHudButtons();
      }
    }
  }

  var adminWatchBound = false;
  var adminWatchTimer = null;

  function scheduleAdminGate() {
    if (adminWatchTimer) clearTimeout(adminWatchTimer);
    adminWatchTimer = setTimeout(function () {
      adminWatchTimer = null;
      updateAdminGate({ silent: true });
    }, 250);
  }

  function bindAdminWatch() {
    if (adminWatchBound) return;
    adminWatchBound = true;
    var ids = [
      'ddlZone', 'ddlCircle', 'ddlDivision',
      'ddlSubDivision', 'ddlDistrict', 'ddlTehsil', 'ddlVillage'
    ];
    ids.forEach(function (id) {
      var el = q('#' + id);
      if (!el) return;
      el.addEventListener('change', scheduleAdminGate);
    });

    // Select2 updates chosen text without always bubbling reliably — observe UI
    var obs = new MutationObserver(function () {
      scheduleAdminGate();
    });
    [
      's2id_ddlSubDivision', 's2id_ddlDistrict', 's2id_ddlTehsil', 's2id_ddlVillage',
      'select2-chosen-11', 'select2-chosen-12', 'select2-chosen-13', 'select2-chosen-14'
    ].forEach(function (id) {
      var node = q('#' + id);
      if (node) obs.observe(node, { childList: true, subtree: true, characterData: true });
    });

    // Re-bind if selects are replaced by ASP.NET partial updates
    var bodyObs = new MutationObserver(function () {
      ids.forEach(function (id) {
        var el = q('#' + id);
        if (!el || el.getAttribute('data-irr-admin-watch') === '1') return;
        el.setAttribute('data-irr-admin-watch', '1');
        el.addEventListener('change', scheduleAdminGate);
      });
      scheduleAdminGate();
    });
    var body = document.body || document.documentElement;
    if (body) bodyObs.observe(body, { childList: true, subtree: true });

    // Mark initial selects
    ids.forEach(function (id) {
      var el = q('#' + id);
      if (el) el.setAttribute('data-irr-admin-watch', '1');
    });
  }

  async function restoreAdmin(snap) {
    if (!snap) return true;
    // Cascade: SubDivision → District → Tehsil → Village
    if (snap.subDivision && snap.subDivision !== '0') {
      await setSelectByValue('ddlSubDivision', snap.subDivision);
      await sleep(600);
      await waitLoaderIdle(15000);
    }
    if (snap.district && snap.district !== '0') {
      await setSelectByValue('ddlDistrict', snap.district);
      await sleep(800);
      await waitFor(function () {
        var el = q('#ddlTehsil');
        return el && el.options && el.options.length > 1;
      }, 20000);
      await waitLoaderIdle(15000);
    }
    if (snap.tehsil && snap.tehsil !== '0') {
      await setSelectByValue('ddlTehsil', snap.tehsil);
      await sleep(800);
      await waitFor(function () {
        var el = q('#ddlVillage');
        return el && el.options && el.options.length > 1;
      }, 20000);
      await waitLoaderIdle(15000);
    }
    if (snap.village && snap.village !== '0') {
      await setSelectByValue('ddlVillage', snap.village);
      await sleep(800);
      await waitFor(function () {
        var el = q('#ddlChannel');
        return el && el.options && el.options.length > 1;
      }, 25000);
      await waitLoaderIdle(15000);
    }
    return true;
  }

  function rowLabel(row, i) {
    if (!row) return '#' + ((i || 0) + 1);
    var name = (row.occupierName || '').trim();
    var khata = row.khataNo != null ? String(row.khataNo) : '';
    if (name && khata) return name + ' (K:' + khata + ')';
    return name || ('Khata ' + khata) || ('#' + ((i || 0) + 1));
  }

  function formatEntryList(labels, maxShow) {
    maxShow = maxShow || 4;
    if (!labels || !labels.length) return '—';
    if (labels.length <= maxShow) return labels.join(', ');
    return labels.slice(0, maxShow).join(', ') + ' +' + (labels.length - maxShow) + ' more';
  }

  function remainingLabels() {
    return (state.queue || []).slice(Math.max(0, state.index)).map(function (r, i) {
      return rowLabel(r, state.index + i);
    });
  }

  function buildProgressLines() {
    var lines = [];
    var skipN = (state.skippedNotes && state.skippedNotes.length) || 0;
    var helpN = (state.helpedNotes && state.helpedNotes.length) || 0;
    lines.push('Done ' + state.done + ' / ' + state.total +
      (skipN ? (' · Skipped ' + skipN) : '') +
      (helpN ? (' · Your help ' + helpN) : '') +
      (state.failed && !skipN ? (' · Failed ' + state.failed) : ''));
    if (state.total > 0) {
      lines.push('Done: ' + formatEntryList(state.doneLabels || []));
      var left = remainingLabels();
      lines.push('Left ' + left.length + ': ' + formatEntryList(left));
      if (skipN) {
        lines.push('Skipped: ' + formatEntryList(state.skippedNotes.map(function (n) {
          return n.label || '';
        }), 3));
      }
    } else if (state.rows && state.rows.length) {
      lines.push('Rows loaded: ' + state.rows.length);
    }
    return lines.join('\n');
  }

  function persistState() {
    try {
      chrome.storage.local.set({
        [STORAGE_KEY]: {
          running: state.running,
          paused: state.paused,
          finished: state.finished,
          index: state.index,
          total: state.total,
          done: state.done,
          failed: state.failed,
          status: state.status,
          pauseReason: state.pauseReason || '',
          doneLabels: state.doneLabels || [],
          skippedNotes: state.skippedNotes || [],
          helpedNotes: state.helpedNotes || [],
          queue: state.queue,
          rows: state.rows,
          adminSnap: state.adminSnap
        }
      });
    } catch (_e) { /* ignore */ }
  }

  function rowNotePayload(row, extra) {
    var base = {
      label: rowLabel(row),
      occupierName: (row && row.occupierName) || '',
      khataNo: row && row.khataNo != null ? String(row.khataNo) : '',
      khasra: row && row.khasra != null ? String(row.khasra) : '',
      channel: (row && row.channel) || '',
      outlet: row && row.outlet != null ? String(row.outlet) : '',
      landType: (row && row.landType) || ''
    };
    if (extra) {
      Object.keys(extra).forEach(function (k) { base[k] = extra[k]; });
    }
    return base;
  }

  function noteSkipped(row, reason, step) {
    state.skippedNotes.push(rowNotePayload(row, {
      reason: reason || 'Failed after 3 tries',
      step: step || '',
      kind: 'skipped'
    }));
    state.failed = state.skippedNotes.length;
  }

  function noteHelped(row, detail) {
    state.helpedNotes.push(rowNotePayload(row, {
      detail: detail || 'Saved with your help',
      kind: 'helped'
    }));
  }

  function openCompletionReport() {
    var payload = {
      finishedAt: new Date().toISOString(),
      done: state.done,
      total: state.total,
      doneLabels: (state.doneLabels || []).slice(),
      skipped: (state.skippedNotes || []).slice(),
      helped: (state.helpedNotes || []).slice()
    };
    try {
      chrome.storage.local.set({ [SUMMARY_KEY]: payload }, function () {
        try {
          chrome.runtime.sendMessage({ type: 'IRR_OPEN_ADD_SUMMARY' }, function () {
            void chrome.runtime.lastError;
          });
        } catch (_e) { /* ignore */ }
      });
    } catch (_e) { /* ignore */ }
  }

  function setStatus(text, opts) {
    state.status = text;
    opts = opts || {};
    var el = q('#' + HUD_ID + ' .irr-hud-status');
    if (el) {
      var icon = '';
      if (opts.spin) icon = '<span class="irr-spin"></span>';
      else if (opts.ok) icon = '<span class="irr-tick">✓</span>';
      else if (opts.warn) icon = '<span class="irr-warn">!</span>';
      el.innerHTML = icon + escapeHtml(text);
    }
    var prog = q('#' + HUD_ID + ' .irr-hud-progress');
    if (prog) prog.textContent = buildProgressLines();
    updateHudButtons();
    persistState();
  }

  function setHudVisible(on) {
    hudVisible = !!on;
    var hud = q('#' + HUD_ID);
    if (!hud) return;
    if (hudVisible) hud.classList.add('irr-hud-visible');
    else hud.classList.remove('irr-hud-visible');
  }

  function toggleHud() {
    ensureHud();
    setHudVisible(!hudVisible);
  }

  function updateHudButtons() {
    var hud = q('#' + HUD_ID);
    if (!hud) return;
    var main = q('#' + HUD_ID + ' .irr-add-main');
    var pick = q('#' + HUD_ID + ' .irr-hud-pick');
    var pasteWrap = q('#' + HUD_ID + ' .irr-add-paste');
    var waitNote = q('#' + HUD_ID + ' .irr-admin-wait-note');
    var startBtn = q('#' + HUD_ID + ' .irr-btn-start');
    var stopBtn = q('#' + HUD_ID + ' .irr-btn-stop');
    var resumeBtn = q('#' + HUD_ID + ' .irr-btn-resume');
    var finishBtn = q('#' + HUD_ID + ' .irr-btn-finish');
    var parseBtn = q('#' + HUD_ID + ' .irr-btn-parse');
    var adminOk = isAdminReady();

    if (state.picking) {
      if (main) main.style.display = 'none';
      if (pasteWrap) pasteWrap.style.display = 'none';
      if (waitNote) waitNote.style.display = 'none';
      if (pick) pick.style.display = '';
      hud.classList.add('irr-hud-picking');
      return;
    }
    hud.classList.remove('irr-hud-picking');
    if (pick) pick.style.display = 'none';

    if (state.finished || (!state.running && !state.paused)) {
      if (adminOk) {
        if (pasteWrap) pasteWrap.style.display = '';
        if (main) main.style.display = '';
        if (waitNote) waitNote.style.display = 'none';
        if (startBtn) startBtn.style.display = '';
        if (parseBtn) parseBtn.style.display = '';
      } else {
        if (pasteWrap) pasteWrap.style.display = 'none';
        if (main) main.style.display = 'none';
        if (waitNote) waitNote.style.display = '';
        if (startBtn) startBtn.style.display = 'none';
        if (parseBtn) parseBtn.style.display = 'none';
      }
      if (stopBtn) stopBtn.style.display = 'none';
      if (resumeBtn) resumeBtn.style.display = 'none';
      if (finishBtn) finishBtn.style.display = 'none';
      return;
    }
    if (state.paused) {
      if (pasteWrap) pasteWrap.style.display = 'none';
      if (waitNote) waitNote.style.display = 'none';
      if (main) main.style.display = '';
      if (startBtn) startBtn.style.display = 'none';
      if (parseBtn) parseBtn.style.display = 'none';
      if (stopBtn) stopBtn.style.display = 'none';
      if (resumeBtn) resumeBtn.style.display = '';
      if (finishBtn) finishBtn.style.display = '';
      return;
    }
    if (pasteWrap) pasteWrap.style.display = 'none';
    if (waitNote) waitNote.style.display = 'none';
    if (main) main.style.display = '';
    if (startBtn) startBtn.style.display = 'none';
    if (parseBtn) parseBtn.style.display = 'none';
    if (stopBtn) stopBtn.style.display = '';
    if (resumeBtn) resumeBtn.style.display = 'none';
    if (finishBtn) finishBtn.style.display = 'none';
  }

  function updatePickCount() {
    var countEl = q('#' + HUD_ID + ' .irr-pick-count');
    var boxes = qa('#' + HUD_ID + ' .irr-pick-list input[type="checkbox"]');
    var n = boxes.filter(function (b) { return b.checked; }).length;
    if (countEl) countEl.textContent = n + ' / ' + boxes.length + ' selected';
  }

  function setAllPickChecks(checked) {
    qa('#' + HUD_ID + ' .irr-pick-list input[type="checkbox"]').forEach(function (b) {
      b.checked = !!checked;
    });
    updatePickCount();
  }

  function closePickPanel() {
    state.picking = false;
    state.pickCandidates = [];
    var list = q('#' + HUD_ID + ' .irr-pick-list');
    if (list) list.innerHTML = '';
    updateHudButtons();
  }

  function openPickPanel(items) {
    ensureHud();
    state.picking = true;
    state.pickCandidates = items.slice();
    setHudVisible(true);
    var list = q('#' + HUD_ID + ' .irr-pick-list');
    if (!list) return;
    list.innerHTML = '';
    items.forEach(function (item, i) {
      var id = 'irr-add-pick-' + i;
      var name = (item.occupierName || '').trim() || ('Row ' + (i + 1));
      var bits = [];
      if (item.khataNo != null && item.khataNo !== '') bits.push('Khata ' + item.khataNo);
      if (item.khasra != null && item.khasra !== '') bits.push('Khasra ' + item.khasra);
      if (item.channel) bits.push(item.channel);
      if (item.outlet) bits.push(item.outlet);
      var row = document.createElement('label');
      row.className = 'irr-pick-row';
      row.htmlFor = id;
      row.innerHTML =
        '<input type="checkbox" id="' + id + '" data-idx="' + i + '" checked />' +
        '<span class="irr-pick-main">' +
        '  <span class="irr-pick-title"><span class="irr-pick-num">' + (i + 1) + '.</span> ' +
        escapeHtml(name) + '</span>' +
        (bits.length ? '<span class="irr-pick-sub">' + escapeHtml(bits.join(' · ')) + '</span>' : '') +
        '</span>';
      list.appendChild(row);
    });
    list.onchange = function () { updatePickCount(); };
    updatePickCount();
    setStatus('Check rows to enter, then Start Selected.', {});
    updateHudButtons();
  }

  function getSelectedPickItems() {
    var boxes = qa('#' + HUD_ID + ' .irr-pick-list input[type="checkbox"]');
    var out = [];
    boxes.forEach(function (b) {
      if (!b.checked) return;
      var idx = parseInt(b.getAttribute('data-idx'), 10);
      if (!isNaN(idx) && state.pickCandidates[idx]) out.push(state.pickCandidates[idx]);
    });
    return out;
  }

  function normalizeHeader(h) {
    return String(h || '')
      .toLowerCase()
      .replace(/\./g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function mapHeader(h) {
    var n = normalizeHeader(h);
    if (n === 'occupier name') return 'occupierName';
    if (n === 'occupier father name') return 'occupierFatherName';
    if (n === 'occupier cnic') return 'occupierCnic';
    if (n === 'occupier cell no' || n === 'occupier cell no.') return 'occupierCell';
    if (n === 'occupier status') return 'occupierStatus';
    if (n === 'khata no') return 'khataNo';
    if (n === 'khasra' || n === 'khasra no') return 'khasra';
    if (n === 'kanal') return 'kanal';
    if (n === 'marla') return 'marla';
    if (n === 'type of land') return 'landType';
    if (n === 'channel') return 'channel';
    if (n === 'outlet') return 'outlet';
    return null;
  }

  function parsePasteText(text) {
    var raw = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!raw) return [];
    var lines = raw.split(/\r\n|\n|\r/).filter(function (l) {
      return String(l).trim().length > 0;
    });
    if (!lines.length) return [];

    var delim = lines[0].indexOf('\t') !== -1 ? '\t' : ',';
    function splitLine(line) {
      if (delim === '\t') return line.split('\t');
      // simple CSV
      var out = [];
      var cur = '';
      var inQ = false;
      for (var i = 0; i < line.length; i++) {
        var ch = line[i];
        if (ch === '"') {
          inQ = !inQ;
          continue;
        }
        if (ch === ',' && !inQ) {
          out.push(cur);
          cur = '';
          continue;
        }
        cur += ch;
      }
      out.push(cur);
      return out;
    }

    var headerCells = splitLine(lines[0]).map(function (c) { return c.trim(); });
    var keys = headerCells.map(mapHeader);
    var hasMapped = keys.some(Boolean);
    var startIdx = 0;
    if (hasMapped) {
      startIdx = 1;
    } else {
      // Assume fixed order matching Excel template
      keys = [
        'occupierName', 'occupierFatherName', 'occupierCnic', 'occupierCell',
        'occupierStatus', 'khataNo', 'khasra', 'kanal', 'marla',
        'landType', 'channel', 'outlet'
      ];
      startIdx = 0;
      // If first cell looks like a name header, skip
      if (/occupier/i.test(headerCells[0] || '')) startIdx = 1;
    }

    var rows = [];
    for (var r = startIdx; r < lines.length; r++) {
      var cells = splitLine(lines[r]);
      var obj = {};
      var any = false;
      keys.forEach(function (k, i) {
        if (!k) return;
        var val = cells[i] != null ? String(cells[i]).trim() : '';
        if (val !== '') any = true;
        obj[k] = val;
      });
      if (!any) continue;
      if (!obj.occupierName && !obj.khataNo && !obj.khasra) continue;
      if (!obj.occupierStatus) obj.occupierStatus = 'Owner';
      rows.push(obj);
    }
    return rows;
  }

  function ensureHud() {
    if (q('#' + HUD_ID)) return;
    var hud = document.createElement('div');
    hud.id = HUD_ID;
    hud.innerHTML =
      '<div class="irr-hud-head"><span>Irrigation · Add Occupier (Excel)</span></div>' +
      '<div class="irr-hud-body">' +
      '  <div class="irr-hud-status">Pehle Administrative Boundaries select karo.</div>' +
      '  <div class="irr-admin-banner irr-admin-wait"><strong>Select admin first</strong> · Sub Div / District / Tehsil / Village</div>' +
      '  <div class="irr-hud-progress">Done 0 / 0</div>' +
      '  <div class="irr-admin-wait-note">Village tak options select hone ke baad yahan Excel paste mangega.</div>' +
      '  <div class="irr-add-paste" style="display:none">' +
      '    <div class="irr-paste-label">Excel se copy karke yahan paste karo (text):</div>' +
      '    <textarea class="irr-add-textarea" placeholder="Ctrl+C Excel rows (with header) → Ctrl+V here"></textarea>' +
      '  </div>' +
      '  <div class="irr-add-main irr-hud-actions" style="display:none">' +
      '    <button type="button" class="irr-btn-parse">Parse Paste</button>' +
      '    <button type="button" class="irr-btn-start">Start</button>' +
      '    <button type="button" class="irr-btn-stop" style="display:none">Stop</button>' +
      '    <button type="button" class="irr-btn-resume" style="display:none">Resume</button>' +
      '    <button type="button" class="irr-btn-finish" style="display:none">Finish</button>' +
      '  </div>' +
      '  <div class="irr-hud-pick" style="display:none">' +
      '    <div class="irr-pick-toolbar">' +
      '      <button type="button" class="irr-btn-select-all">Select All</button>' +
      '      <button type="button" class="irr-btn-unselect-all">Unselect All</button>' +
      '      <span class="irr-pick-count">0 / 0 selected</span>' +
      '    </div>' +
      '    <div class="irr-pick-list"></div>' +
      '    <div class="irr-pick-actions">' +
      '      <button type="button" class="irr-btn-confirm-start">Start Selected</button>' +
      '      <button type="button" class="irr-btn-cancel-pick">Cancel</button>' +
      '    </div>' +
      '  </div>' +
      '  <div class="irr-hud-hint">Toggle: Ctrl+Shift+F2 · Admin changes auto-detect</div>' +
      '</div>';
    document.documentElement.appendChild(hud);
    if (hudVisible) hud.classList.add('irr-hud-visible');

    hud.querySelector('.irr-btn-parse').addEventListener('click', function () {
      parseFromTextarea();
    });
    hud.querySelector('.irr-btn-start').addEventListener('click', function () {
      startAdd();
    });
    hud.querySelector('.irr-btn-stop').addEventListener('click', function () {
      pauseAdd();
    });
    hud.querySelector('.irr-btn-resume').addEventListener('click', function () {
      resumeAdd();
    });
    hud.querySelector('.irr-btn-finish').addEventListener('click', function () {
      finishAdd();
    });
    hud.querySelector('.irr-btn-select-all').addEventListener('click', function () {
      setAllPickChecks(true);
    });
    hud.querySelector('.irr-btn-unselect-all').addEventListener('click', function () {
      setAllPickChecks(false);
    });
    hud.querySelector('.irr-btn-confirm-start').addEventListener('click', function () {
      confirmSelectedStart();
    });
    hud.querySelector('.irr-btn-cancel-pick').addEventListener('click', function () {
      closePickPanel();
      setStatus('Selection cancelled.', {});
    });
  }

  function parseFromTextarea() {
    if (!isAdminReady()) {
      setStatus('Pehle admin boundaries (Village tak) select karo.', { warn: true });
      updateAdminGate({ forceStatus: true });
      return;
    }
    var ta = q('#' + HUD_ID + ' .irr-add-textarea');
    var text = ta ? ta.value : '';
    var rows = parsePasteText(text);
    state.rows = rows;
    if (!rows.length) {
      setStatus('No rows parsed. Paste Excel text, then Parse.', { warn: true });
      return;
    }
    setStatus(rows.length + ' rows ready — press Start to choose.', { ok: true });
  }

  function stopEverything(reason) {
    abortFlag = true;
    state.running = false;
    state.paused = false;
    state.finished = true;
    state.pauseReason = '';
    offlineArmed = false;
    runToken += 1;
    setStatus(reason || 'Stopped', {});
  }

  function pauseAdd() {
    if (!state.running && !state.paused) return;
    state.paused = true;
    state.running = false;
    state.pauseReason = 'user';
    setStatus('Paused — Resume or Finish', {});
  }

  function pauseForOffline() {
    if (state.finished) return;
    if (!state.running && !state.paused) return;
    state.paused = true;
    state.running = false;
    state.pauseReason = 'offline';
    setHudVisible(true);
    setStatus('Internet off — paused. Resume when online.', { warn: true });
  }

  function resumeAdd() {
    if (!state.paused || state.finished) return;
    if (!isOnline()) {
      setStatus('Still offline — reconnect, then Resume.', { warn: true });
      setHudVisible(true);
      return;
    }
    state.pauseReason = '';
    state.paused = false;
    state.running = true;
    abortFlag = false;
    offlineArmed = true;
    setStatus('Resuming…', { spin: true });
    if (!loopActive) runLoop(runToken);
  }

  function finishAdd() {
    var left = remainingLabels();
    var msg = 'Finished by user · Done ' + state.done;
    if (left.length) msg += ' · Left ' + left.length + ': ' + formatEntryList(left, 6);
    // Mark remaining as skipped notes so report shows unfinished rows
    var already = {};
    (state.skippedNotes || []).forEach(function (n) {
      if (n && n.label) already[n.label] = true;
    });
    remainingItemsForNotes().forEach(function (row) {
      var lab = rowLabel(row);
      if (already[lab]) return;
      noteSkipped(row, 'Left unfinished (Finish pressed)', 'finish');
      already[lab] = true;
    });
    stopEverything(msg);
    openCompletionReport();
  }

  function remainingItemsForNotes() {
    return (state.queue || []).slice(Math.max(0, state.index));
  }

  async function fillOccupier(row) {
    setInputValue('txtOccupierName', row.occupierName || '');
    await sleep(120);
    setInputValue('txtOccupierFatherName', row.occupierFatherName || '');
    await sleep(120);
    setInputValue('txtOccupierCNIC', row.occupierCnic || '');
    await sleep(120);
    setInputValue('txtOccupierCellNo', row.occupierCell || '');
    await sleep(120);
    setInputValue('txtKhataNo', row.khataNo != null ? String(row.khataNo) : '');
    await sleep(150);
    // Status last so Owner copies into owner fields
    var status = (row.occupierStatus || 'Owner').trim();
    if (!/^owner$/i.test(status) && !/^tenant$/i.test(status)) status = 'Owner';
    await setSelectByText('ddlOccupierStatus', status);
    await sleep(300);
    await bridgeCall('IRR_FN_SET_OWNER', {});
    await sleep(400);
  }

  async function fillLandArea(row) {
    setInputValue('txtKhasraNo', row.khasra != null ? String(row.khasra) : '');
    await sleep(120);
    setInputValue('txtKanal', row.kanal != null ? String(row.kanal) : '0');
    await sleep(120);
    setInputValue('txtMarla', row.marla != null ? String(row.marla) : '0');
    await sleep(120);
  }

  function formatOptionHint(payload, maxN) {
    maxN = maxN || 8;
    var opts = (payload && payload.options) || [];
    if (!opts.length) return '(no options in dropdown — check Village)';
    var names = opts.slice(0, maxN).map(function (o) { return o.text; });
    var extra = opts.length > maxN ? (' +' + (opts.length - maxN) + ' more') : '';
    return names.join(', ') + extra;
  }

  async function ensureChannelOptionsLoaded() {
    var ready = await waitFor(function () {
      var el = q('#ddlChannel');
      return el && el.options && el.options.length > 1;
    }, 8000);
    if (ready) return true;
    await bridgeCall('IRR_RELOAD_CHANNELS', {});
    await sleep(800);
    await waitLoaderIdle(20000);
    return waitFor(function () {
      var el = q('#ddlChannel');
      return el && el.options && el.options.length > 1;
    }, 20000);
  }

  async function waitOutletOptions(timeoutMs) {
    var start = Date.now();
    var timeout = timeoutMs || 30000;
    while (Date.now() - start < timeout) {
      if (abortFlag) return false;
      if (state.paused) await waitWhilePaused();
      var el = q('#ddlOutlet');
      if (el && el.options && el.options.length > 1) return true;
      await sleep(300);
    }
    return false;
  }

  async function selectOutletWithRetry(outletText, attempts) {
    attempts = attempts || 4;
    var last = null;
    for (var i = 0; i < attempts; i++) {
      if (abortFlag) return { ok: false, reason: 'abort' };
      setStatus('Outlet · ' + outletText + (i ? (' (try ' + (i + 1) + ')') : ''), { spin: true });

      // Refresh outlet list from channel
      await bridgeCall('IRR_RELOAD_OUTLETS', {});
      await sleep(600);
      await waitLoaderIdle(20000);
      var ready = await waitOutletOptions(20000);
      if (!ready) {
        last = { ok: false, reason: 'empty', options: [] };
        continue;
      }

      last = await setSelectByText('ddlOutlet', outletText);
      if (last && last.ok) {
        await sleep(350);
        var now = await getSelect('ddlOutlet');
        if (now && now.value && now.value !== '0') {
          // Force rate calc
          await bridgeCall('IRR_SET_SELECT', { id: 'ddlOutlet', value: now.value });
          return last;
        }
      }
      await sleep(700);
    }
    return last || { ok: false, reason: 'not_found', text: outletText };
  }

  async function fillAuthorizedUse(row, token) {
    setStatus('Land Type · ' + (row.landType || ''), { spin: true });
    var lt = await setSelectByText('ddlLandType', row.landType || 'CCA');
    if (!lt || !lt.ok) {
      return { ok: false, step: 'landType', detail: 'Land Type not set: ' + (row.landType || '') };
    }
    await sleep(STEP_DELAY_MS);
    if (token !== runToken || abortFlag) return { ok: false, step: 'abort' };
    await waitWhilePaused();

    setStatus('Channel · ' + (row.channel || ''), { spin: true });
    var chReady = await ensureChannelOptionsLoaded();
    if (!chReady) {
      return { ok: false, step: 'channel', detail: 'Channel list empty — Village select / wait, then retry' };
    }

    var ch = await setSelectByText('ddlChannel', row.channel || '');
    if (!ch || !ch.ok) {
      return {
        ok: false,
        step: 'channel',
        detail: 'Channel not found: "' + (row.channel || '') + '". Available: ' + formatOptionHint(ch)
      };
    }
    await sleep(400);
    var chNow = await getSelect('ddlChannel');
    if (!chNow || !chNow.value || chNow.value === '0') {
      ch = await setSelectByText('ddlChannel', row.channel || '');
      if (!ch || !ch.ok) {
        return { ok: false, step: 'channel', detail: 'Channel select failed for "' + (row.channel || '') + '"' };
      }
    }

    // Channel onchange loads outlets — give it time, then force reload
    await sleep(STEP_DELAY_MS);
    if (token !== runToken || abortFlag) return { ok: false, step: 'abort' };
    await waitWhilePaused();
    await bridgeCall('IRR_RELOAD_OUTLETS', {});
    await sleep(500);
    await waitLoaderIdle(25000);

    var outletText = row.outlet != null ? String(row.outlet).trim() : '';
    setStatus('Loading outlets for · ' + (row.channel || ''), { spin: true });
    var ou = await selectOutletWithRetry(outletText, 4);
    if (!ou || !ou.ok) {
      var hint = formatOptionHint(ou);
      return {
        ok: false,
        step: 'outlet',
        detail: 'Outlet not set: "' + outletText + '". Available: ' + hint
      };
    }

    await sleep(STEP_DELAY_MS);
    await waitLoaderIdle(15000);
    // Rate is nice-to-have; do not block forever
    var rateOk = await waitFor(function () {
      var el = q('#ddlRate');
      return el && el.value && el.value !== '0';
    }, 8000);
    if (!rateOk) {
      // Try set Full if options exist
      var rateSet = await setSelectByText('ddlRate', 'Full');
      if (!rateSet || !rateSet.ok) {
        await setSelectByValue('ddlRate', '1');
      }
      await sleep(300);
    }
    return { ok: true };
  }

  function snapshotFormCritical() {
    return {
      landType: getSelectValueLocal('ddlLandType') || '',
      channel: getSelectValueLocal('ddlChannel') || '',
      outlet: getSelectValueLocal('ddlOutlet') || '',
      khasra: (q('#txtKhasraNo') && q('#txtKhasraNo').value) || '',
      occupier: (q('#txtOccupierName') && q('#txtOccupierName').value) || '',
      agree: !!(q('#chkAgreeKhasra') && q('#chkAgreeKhasra').checked)
    };
  }

  function selectLooksSet(val) {
    return !!(val && String(val) !== '0' && String(val).trim() !== '');
  }

  /** True when the failing step (or full form) looks ready after user input. */
  function formReadyAfterUser(step, beforeSnap) {
    var cur = snapshotFormCritical();
    if (step === 'channel') return selectLooksSet(cur.channel);
    if (step === 'outlet') return selectLooksSet(cur.outlet);
    if (step === 'landType') return selectLooksSet(cur.landType);
    if (step === 'agree') return !!cur.agree;
    if (step === 'occupier' || step === 'fill') {
      return !!(cur.occupier && String(cur.occupier).trim());
    }
    if (step === 'khasra' || step === 'land') {
      return !!(cur.khasra && String(cur.khasra).trim());
    }
    if (step === 'save') {
      return selectLooksSet(cur.channel) && selectLooksSet(cur.outlet) && cur.agree;
    }
    // Generic: user changed something and core dropdowns are set
    if (beforeSnap) {
      var changed =
        cur.channel !== beforeSnap.channel ||
        cur.outlet !== beforeSnap.outlet ||
        cur.landType !== beforeSnap.landType ||
        cur.khasra !== beforeSnap.khasra ||
        cur.agree !== beforeSnap.agree;
      if (changed && selectLooksSet(cur.channel) && selectLooksSet(cur.outlet)) return true;
    }
    return (
      selectLooksSet(cur.landType) &&
      selectLooksSet(cur.channel) &&
      selectLooksSet(cur.outlet)
    );
  }

  async function waitForUserFix(label, step, beforeSnap, timeoutMs, token) {
    var start = Date.now();
    var lastSec = -1;
    setHudVisible(true);
    while (Date.now() - start < timeoutMs) {
      if (token !== runToken || abortFlag) return false;
      if (state.paused) {
        await waitWhilePaused();
        if (token !== runToken || abortFlag) return false;
      }
      if (!isOnline()) {
        pauseForOffline();
        return 'offline';
      }
      if (formReadyAfterUser(step, beforeSnap)) return true;

      var leftSec = Math.ceil((timeoutMs - (Date.now() - start)) / 1000);
      if (leftSec !== lastSec) {
        lastSec = leftSec;
        var stepHint = step || 'option/input';
        setStatus(
          '3rd try — aap ' + stepHint + ' set kar do (' + leftSec + 's) · ' + label +
            ' · warna skip',
          { warn: true }
        );
      }
      await sleep(250);
    }
    return formReadyAfterUser(step, beforeSnap);
  }

  /** Agree → Save → Reset → restore admin (form already filled / user-fixed). */
  async function finishSaveAndReset(row, token, label) {
    if (token !== runToken || abortFlag) return false;
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    setStatus('Certify checkbox · ' + label, { spin: true });
    await waitFor(function () { return !!q('#chkAgreeKhasra'); }, 8000);
    if (!ensureAgreeKhasraChecked()) {
      return { ok: false, step: 'agree', detail: 'Could not check Agree Khasra' };
    }
    await sleep(200);

    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    setStatus('Save Khasra · ' + label, { spin: true });
    var saveBtn = q('#btnAddKhasraNewRequest');
    if (!saveBtn) {
      return { ok: false, step: 'save', detail: 'Save Khasra button missing' };
    }
    clickEl(saveBtn);
    await sleep(800);
    await waitLoaderIdle(30000);

    if (token !== runToken || abortFlag) return false;
    await waitWhilePaused();
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    setStatus('Reset · ' + label, { spin: true });
    var resetBtn = q('#btnReset');
    if (resetBtn) clickEl(resetBtn);
    await sleep(700);
    await waitLoaderIdle(20000);

    if (state.adminSnap) {
      setStatus('Restore admin after reset…', { spin: true });
      await restoreAdmin(state.adminSnap);
    }

    return { ok: true };
  }

  /**
   * One auto fill+save attempt. Does NOT bump done/failed counters.
   * @returns {'offline'|false|{ok:true}|{ok:false,step,detail}}
   */
  async function processOneAttempt(row, token, attempt) {
    if (token !== runToken || abortFlag) return false;
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    var label = rowLabel(row);
    setStatus(
      'Filling · ' + label + (attempt > 1 ? (' (try ' + attempt + '/' + MAX_TRIES + ')') : ''),
      { spin: true }
    );

    ensureAddTab();
    await waitFor(addTabActive, 8000);
    await waitLoaderIdle(10000);

    if (state.adminSnap) {
      var curVill = getSelectValueLocal('ddlVillage');
      if (!curVill || curVill === '0' || curVill !== state.adminSnap.village) {
        setStatus('Restoring admin boundaries…', { spin: true });
        await restoreAdmin(state.adminSnap);
      }
    }

    if (token !== runToken || abortFlag) return false;
    await waitWhilePaused();
    if (state.paused) return state.pauseReason === 'offline' ? 'offline' : false;

    try {
      await fillOccupier(row);
    } catch (_e) {
      if (!isOnline()) {
        pauseForOffline();
        return 'offline';
      }
      return { ok: false, step: 'occupier', detail: 'Occupier fields fill error' };
    }
    if (token !== runToken || abortFlag) return false;
    await waitWhilePaused();

    try {
      await fillLandArea(row);
    } catch (_e) {
      if (!isOnline()) {
        pauseForOffline();
        return 'offline';
      }
      return { ok: false, step: 'khasra', detail: 'Khasra/Kanal/Marla fill error' };
    }
    if (token !== runToken || abortFlag) return false;

    var auth = await fillAuthorizedUse(row, token);
    if (auth && auth.step === 'abort') return false;
    if (!auth || !auth.ok) {
      if (!isOnline()) {
        pauseForOffline();
        return 'offline';
      }
      return {
        ok: false,
        step: (auth && auth.step) || 'dropdown',
        detail: (auth && auth.detail) || ('Failed ' + ((auth && auth.step) || 'dropdown'))
      };
    }

    if (token !== runToken || abortFlag) return false;
    await waitWhilePaused();
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    var saved = await finishSaveAndReset(row, token, label);
    if (saved === 'offline') return 'offline';
    if (!saved || saved === false) return false;
    if (!saved.ok) return saved;
    return { ok: true };
  }

  /**
   * Up to 3 tries. Offline → pause. 3rd try asks user (15s). Else skip + note.
   * @returns {'offline'|'skipped'|true|{ok:true,helped:true}}
   */
  async function processOne(row, token) {
    if (token !== runToken || abortFlag) return false;
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    var label = rowLabel(row);
    var lastFail = null;

    for (var attempt = 1; attempt <= MAX_TRIES; attempt++) {
      if (token !== runToken || abortFlag) return false;
      if (!isOnline()) {
        pauseForOffline();
        return 'offline';
      }
      await waitWhilePaused();
      if (token !== runToken || abortFlag) return false;
      if (state.paused) return state.pauseReason === 'offline' ? 'offline' : false;

      if (attempt === MAX_TRIES) {
        setHudVisible(true);
        setStatus(
          '3rd try — agar samajh aaye to select/input kar do (15 sec) · ' + label,
          { warn: true }
        );
      }

      var beforeSnap = snapshotFormCritical();
      var result = null;
      try {
        result = await processOneAttempt(row, token, attempt);
      } catch (err) {
        if (!isOnline()) {
          pauseForOffline();
          return 'offline';
        }
        result = {
          ok: false,
          step: 'error',
          detail: (err && err.message) ? err.message : String(err)
        };
      }

      if (result === 'offline' || (state.paused && state.pauseReason === 'offline')) {
        return 'offline';
      }
      if (result && result.ok) {
        state.done += 1;
        state.doneLabels.push(label);
        // If 3rd try and user had changed fields before success, count as helped
        if (attempt === MAX_TRIES) {
          var afterOk = snapshotFormCritical();
          var userTouched =
            afterOk.channel !== beforeSnap.channel ||
            afterOk.outlet !== beforeSnap.outlet ||
            afterOk.landType !== beforeSnap.landType ||
            afterOk.khasra !== beforeSnap.khasra;
          if (userTouched) {
            noteHelped(row, 'Saved on 3rd try with your input');
            setStatus('Saved with your help · ' + label, { ok: true });
            return { ok: true, helped: true };
          }
        }
        setStatus('Saved · ' + label, { ok: true });
        return true;
      }

      if (result === false) {
        lastFail = { step: 'abort', detail: 'Stopped' };
        break;
      }

      lastFail = result && typeof result === 'object'
        ? result
        : { step: 'unknown', detail: 'Save/fill failed' };

      if (attempt < MAX_TRIES) {
        setStatus(
          'Try ' + attempt + '/' + MAX_TRIES + ' fail · ' +
            (lastFail.detail || lastFail.step || 'error') +
            ' — retry… · ' + label,
          { warn: true }
        );
        await sleep(700);
        continue;
      }

      // 3rd auto attempt failed — give user 15s to fix, then save or skip
      var snap = snapshotFormCritical();
      var userFix = await waitForUserFix(
        label,
        lastFail.step || '',
        snap,
        USER_HELP_MS,
        token
      );
      if (userFix === 'offline') return 'offline';
      if (userFix) {
        setStatus('User input mili — Save try · ' + label, { spin: true });
        var saved = await finishSaveAndReset(row, token, label);
        if (saved === 'offline') return 'offline';
        if (saved && saved.ok) {
          state.done += 1;
          state.doneLabels.push(label);
          noteHelped(row, 'Aap ne ' + (lastFail.step || 'field') + ' set kiya, phir save hua');
          setStatus('Saved with your help · ' + label, { ok: true });
          return { ok: true, helped: true };
        }
        lastFail = (saved && saved.detail)
          ? saved
          : { step: lastFail.step || 'save', detail: (saved && saved.detail) || 'Save failed after your input' };
      }

      noteSkipped(
        row,
        lastFail.detail || ('Failed after ' + MAX_TRIES + ' tries'),
        lastFail.step || ''
      );
      setStatus(
        'Skipped · ' + label + ' — ' + (lastFail.detail || lastFail.step || 'not done'),
        { warn: true }
      );
      return 'skipped';
    }

    noteSkipped(row, (lastFail && lastFail.detail) || 'Failed', (lastFail && lastFail.step) || '');
    setStatus('Skipped · ' + label, { warn: true });
    return 'skipped';
  }

  async function runLoop(token) {
    if (loopActive) return;
    loopActive = true;
    try {
      while (token === runToken && !abortFlag && !state.finished) {
        if (state.paused) {
          await waitWhilePaused();
          if (abortFlag || state.finished || token !== runToken) break;
          if (!state.running && !state.paused) break;
          state.running = true;
        }

        if (!isOnline()) {
          pauseForOffline();
          await waitWhilePaused();
          continue;
        }

        if (state.index >= state.queue.length) {
          state.running = false;
          state.paused = false;
          state.finished = true;
          state.pauseReason = '';
          offlineArmed = false;
          var skipN = (state.skippedNotes && state.skippedNotes.length) || 0;
          var helpN = (state.helpedNotes && state.helpedNotes.length) || 0;
          setStatus(
            'All done — ' + state.done + ' saved' +
              (helpN ? (', ' + helpN + ' with your help') : '') +
              (skipN ? (', ' + skipN + ' skipped') : ''),
            { ok: true }
          );
          openCompletionReport();
          break;
        }

        var row = state.queue[state.index];
        state.running = true;
        var result = false;
        try {
          result = await processOne(row, token);
        } catch (err) {
          if (!isOnline()) {
            pauseForOffline();
            result = 'offline';
          } else {
            noteSkipped(row, (err && err.message) ? err.message : String(err), 'error');
            setStatus('Skipped (error) · ' + rowLabel(row), { warn: true });
            result = 'skipped';
          }
          await sleep(400);
        }

        if (result === 'offline' || (state.paused && state.pauseReason === 'offline')) {
          persistState();
          continue;
        }

        state.index += 1;
        persistState();

        if (abortFlag || state.finished || token !== runToken) break;
        if (state.paused) continue;
        await sleep(500);
      }
    } finally {
      loopActive = false;
    }
  }

  function beginRun(items) {
    if (!items || !items.length) {
      setStatus('No rows selected.', { warn: true });
      return;
    }
    if (!isOnline()) {
      setStatus('Internet off — connect first.', { warn: true });
      return;
    }

    ensureAddTab();
    state.adminSnap = snapshotAdmin();
    if (!isAdminReady(state.adminSnap)) {
      setStatus('Select Sub Division / District / Tehsil / Village first, then Start.', { warn: true });
      updateAdminGate({ forceStatus: true });
      return;
    }

    closePickPanel();
    abortFlag = false;
    runToken += 1;
    var token = runToken;

    state.running = true;
    state.paused = false;
    state.finished = false;
    state.pauseReason = '';
    state.index = 0;
    state.done = 0;
    state.failed = 0;
    state.doneLabels = [];
    state.skippedNotes = [];
    state.helpedNotes = [];
    state.queue = items.slice();
    state.total = items.length;
    offlineArmed = true;

    setStatus('Starting… ' + state.total + ' rows (admin kept)', { spin: true });
    runLoop(token);
  }

  function confirmSelectedStart() {
    var selected = getSelectedPickItems();
    if (!selected.length) {
      setStatus('Select at least one row.', { warn: true });
      return;
    }
    beginRun(selected);
  }

  function startAdd() {
    if (state.picking) return;
    if (state.running || state.paused) {
      setStatus('Already running. Stop/Finish first.', {});
      return;
    }
    if (!isOnline()) {
      setStatus('Internet off — connect first.', { warn: true });
      return;
    }
    if (!isAdminReady()) {
      setStatus('Pehle admin boundaries (Village tak) select karo.', { warn: true });
      updateAdminGate({ forceStatus: true });
      setHudVisible(true);
      return;
    }

    // Parse textarea if rows empty
    if (!state.rows.length) {
      parseFromTextarea();
    }
    if (!state.rows.length) {
      setStatus('Excel text paste karo, Parse, phir Start.', { warn: true });
      return;
    }

    openPickPanel(state.rows);
  }

  function boot() {
    injectPageBridge();
    ensureHud();
    bindAdminWatch();
    updateAdminGate({ forceStatus: true, silent: false });

    document.addEventListener('keydown', function (e) {
      if (e.ctrlKey && e.shiftKey && (e.key === 'F2' || e.code === 'F2')) {
        e.preventDefault();
        e.stopPropagation();
        toggleHud();
        updateAdminGate({ silent: true });
      }
    }, true);

    window.addEventListener('offline', function () {
      if (state.running || offlineArmed) pauseForOffline();
    });
    window.addEventListener('online', function () {
      if (state.paused && state.pauseReason === 'offline') {
        setHudVisible(true);
        setStatus('Internet back — press Resume.', { ok: true });
      }
    });

    window.addEventListener('pagehide', function () {
      if (state.running || state.paused) {
        abortFlag = true;
        state.running = false;
        persistState();
      }
    });

    try {
      chrome.storage.local.get([STORAGE_KEY], function (data) {
        var saved = data && data[STORAGE_KEY];
        if (saved && saved.rows && saved.rows.length) {
          state.rows = saved.rows;
        }
        if (saved && saved.paused && saved.queue && saved.queue.length && !saved.finished) {
          state.paused = true;
          state.running = false;
          state.finished = false;
          state.index = saved.index || 0;
          state.total = saved.total || saved.queue.length;
          state.done = saved.done || 0;
          state.failed = saved.failed || 0;
          state.queue = saved.queue;
          state.doneLabels = saved.doneLabels || [];
          state.skippedNotes = saved.skippedNotes || [];
          state.helpedNotes = saved.helpedNotes || [];
          state.pauseReason = saved.pauseReason || 'user';
          state.adminSnap = saved.adminSnap || null;
          setHudVisible(true);
          setStatus('Paused session — press Resume.', { warn: true });
        }
        updateAdminGate({ silent: true });
      });
    } catch (_e) { /* ignore */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
