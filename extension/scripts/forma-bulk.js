/**
 * Irrigation Extension — Form A bulk Update / Delete Khata
 *
 * 1) Collect / Show All — store Edit + Delete (fnDeleteKhata) args
 * 2) Start Update — edit → certify → Update → next edit
 * 3) Start Delete — pick rows → final confirm → fnDeleteKhata → Yes → next
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'irrBulkUpdateKhata';
  var LINKS_KEY = 'irrCollectedEditLinks';
  var HUD_ID = 'irr-bulk-hud';

  var state = {
    running: false,
    paused: false,
    finished: false,
    index: 0,
    total: 0,
    done: 0,
    failed: 0,
    queue: [],
    collectedLinks: [],
    doneLabels: [],
    allPagesShown: false,
    pauseReason: '',
    picking: false,
    pickCandidates: [],
    pickMode: 'update', // 'update' | 'delete'
    mode: 'update',
    status: 'idle'
  };

  var abortFlag = false;
  var runToken = 0;
  var collectRunning = false;
  var showAllRunning = false;
  var hudVisible = false;
  var offlineArmed = false;
  var loopActive = false;

  function isOnline() {
    try {
      return navigator.onLine !== false;
    } catch (_e) {
      return true;
    }
  }

  function entryLabel(item, i) {
    if (!item) return '#' + ((i || 0) + 1);
    var name = (item.occupierName || '').trim();
    var khata = (item.khataNo || '').trim();
    if (name && khata) return name + ' (K:' + khata + ')';
    if (name) return name;
    if (khata) return 'Khata ' + khata;
    return item.occupierId || ('#' + ((i || 0) + 1));
  }

  function formatEntryList(labels, maxShow) {
    maxShow = maxShow || 4;
    if (!labels || !labels.length) return '—';
    if (labels.length <= maxShow) return labels.join(', ');
    return labels.slice(0, maxShow).join(', ') + ' +' + (labels.length - maxShow) + ' more';
  }

  function remainingItems() {
    var q = state.queue || [];
    return q.slice(Math.max(0, state.index));
  }

  function remainingLabels() {
    return remainingItems().map(function (it, i) {
      return entryLabel(it, state.index + i);
    });
  }

  function buildProgressLines() {
    var lines = [];
    lines.push('Done ' + state.done + ' / ' + state.total +
      (state.failed ? (' · Failed ' + state.failed) : ''));
    if (state.total > 0) {
      lines.push('Done: ' + formatEntryList(state.doneLabels || []));
      var left = remainingLabels();
      lines.push('Left ' + left.length + ': ' + formatEntryList(left));
    } else {
      var linksN = (state.collectedLinks && state.collectedLinks.length) || 0;
      if (linksN) lines.push('Links ready: ' + linksN);
    }
    return lines.join('\n');
  }

  /** True when Show All Pages flattened the table (pagination hidden / marker). */
  function isShowAllTableActive() {
    if (state.allPagesShown) {
      var pag = q('#ulLinks');
      if (pag && pag.style.display === 'none') return true;
      var info = q('#divRecsInfo');
      if (info && /all pages/i.test(info.textContent || '')) return true;
    }
    var pag2 = q('#ulLinks');
    if (pag2 && pag2.style.display === 'none') {
      var info2 = q('#divRecsInfo');
      if (info2 && /all pages/i.test(info2.textContent || '')) return true;
    }
    return false;
  }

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

  function listTabActive() {
    var pane = q('#tabProgramList');
    return !!(pane && pane.classList.contains('active'));
  }

  function editTabActive() {
    var pane = q('#tabEditProgram');
    return !!(pane && pane.classList.contains('active'));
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

  function itemKey(item) {
    return (item.occupierId || '') + '|' + (item.villageId || '') + '|' + (item.khataNo || '');
  }

  function parseEditFromImg(editImg, cells) {
    if (!editImg) return null;
    var onclick = editImg.getAttribute('onclick') || '';
    var m = onclick.match(/fnEditAll\s*\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"/);
    if (!m && !onclick) return null;
    return {
      occupierId: m ? m[1] : '',
      district: m ? m[2] : '',
      villageId: m ? m[3] : '',
      khataNo: m ? m[4] : (cells && cells[9] ? (cells[9].textContent || '').trim() : ''),
      occupierName: cells && cells[10] ? (cells[10].textContent || '').trim() : '',
      fifth: m && m[5] !== undefined ? m[5] : '',
      onclick: onclick
    };
  }

  function parseDeleteFromImg(delImg) {
    if (!delImg) return null;
    var onclick = delImg.getAttribute('onclick') || '';
    var m = onclick.match(/fnDeleteKhata\s*\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"/);
    if (!m) return null;
    return {
      occupierId: m[1] || '',
      khataNo: m[2] || '',
      villageId: m[3] || '',
      deleteOnclick: onclick
    };
  }

  /** Collect Edit + Delete args from visible table rows. */
  function collectEditLinksFromTable() {
    var rows = qa('#datatable-default tbody tr');
    var items = [];
    rows.forEach(function (tr) {
      var editImg = tr.querySelector('img[onclick*="fnEditAll"]');
      if (!editImg) {
        var imgs = tr.querySelectorAll('td:last-child img');
        if (imgs.length) editImg = imgs[0];
      }
      var delImg = tr.querySelector('img[onclick*="fnDeleteKhata"]');
      var cells = tr.querySelectorAll('td');
      var item = parseEditFromImg(editImg, cells);
      if (!item || !item.occupierId) {
        // Fallback from delete-only row
        var dOnly = parseDeleteFromImg(delImg);
        if (!dOnly || !dOnly.occupierId) return;
        item = {
          occupierId: dOnly.occupierId,
          district: '',
          villageId: dOnly.villageId,
          khataNo: dOnly.khataNo,
          occupierName: cells && cells[10] ? (cells[10].textContent || '').trim() : '',
          fifth: '',
          onclick: ''
        };
      }
      var del = parseDeleteFromImg(delImg);
      if (del) {
        item.deleteOccupierId = del.occupierId;
        item.deleteKhataNo = del.khataNo;
        item.deleteVillageId = del.villageId;
        item.deleteOnclick = del.deleteOnclick;
      } else {
        // Derive delete args from edit args: fnDeleteKhata(occupierId, khataNo, villageId)
        item.deleteOccupierId = item.occupierId;
        item.deleteKhataNo = item.khataNo;
        item.deleteVillageId = item.villageId;
      }
      items.push(item);
    });
    return items;
  }

  function getActivePageNumber() {
    var active = q('#ulLinks li.active a');
    if (!active) return 1;
    var n = parseInt((active.textContent || '').trim(), 10);
    return isNaN(n) ? 1 : n;
  }

  function getMaxPageNumber() {
    var links = qa('#ulLinks li a[onclick*="fnLoadAllRecords"]');
    var max = 1;
    links.forEach(function (a) {
      var m = (a.getAttribute('onclick') || '').match(/fnLoadAllRecords\s*\(\s*(\d+)\s*\)/);
      if (m) {
        var n = parseInt(m[1], 10);
        if (n > max) max = n;
      }
    });
    // Also read "of N entries" to estimate pages if pagination UI truncated
    var info = q('#divRecsInfo');
    if (info) {
      var ofMatch = (info.textContent || '').match(/of\s+(\d+)/i);
      if (ofMatch) {
        var total = parseInt(ofMatch[1], 10);
        if (!isNaN(total) && total > 0) {
          var pageSize = Math.max(collectEditLinksFromTable().length, 5);
          var est = Math.ceil(total / pageSize);
          if (est > max) max = est;
        }
      }
    }
    return max;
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

  async function waitTableSettled(timeoutMs) {
    await waitFor(function () {
      return listTabActive() && loaderIdle() && qa('#datatable-default tbody tr').length > 0;
    }, timeoutMs || 20000);
    await sleep(300);
  }

  async function goToPage(pageNum) {
    if (getActivePageNumber() === pageNum && collectEditLinksFromTable().length > 0) {
      return true;
    }
    var link = qa('#ulLinks li a').filter(function (a) {
      var oc = a.getAttribute('onclick') || '';
      return oc.indexOf('fnLoadAllRecords(' + pageNum + ')') !== -1;
    })[0];
    try {
      if (link) {
        clickEl(link);
      } else {
        callPageLoadRecords(pageNum);
      }
    } catch (_e) {
      return false;
    }
    var ok = await waitFor(function () {
      return getActivePageNumber() === pageNum && collectEditLinksFromTable().length > 0;
    }, 20000);
    await waitTableSettled(15000);
    return ok;
  }

  function ensureListTab() {
    if (listTabActive()) return true;
    var link = q('#liProgramList a') || q('a[href="#tabProgramList"]');
    return clickEl(link);
  }

  /**
   * Inject page-bridge.js into the PAGE world (extension CSP blocks new Function / eval).
   * Site functions like fnEditAll live only in the page world.
   */
  function injectPageBridge() {
    if (document.documentElement.getAttribute('data-irr-bridge') === '1') return;
    document.documentElement.setAttribute('data-irr-bridge', '1');
    var s = document.createElement('script');
    s.src = chrome.runtime.getURL('scripts/page-bridge.js');
    s.async = false;
    (document.head || document.documentElement).appendChild(s);
  }

  /** Ask page world to run fnEditAll with the stored Edit-link args. */
  function openEditForm(item) {
    if (!item || !item.occupierId) return false;
    injectPageBridge();
    window.postMessage({
      source: 'irrigation-extension',
      type: 'IRR_FN_EDIT_ALL',
      args: [
        String(item.occupierId),
        String(item.district || ''),
        String(item.villageId || ''),
        String(item.khataNo || ''),
        ''
      ]
    }, '*');
    return true;
  }

  function deleteArgsOf(item) {
    if (!item) return null;
    var oid = item.deleteOccupierId || item.occupierId || '';
    var khata = item.deleteKhataNo || item.khataNo || '';
    var vid = item.deleteVillageId || item.villageId || '';
    if (!oid || !khata || !vid) return null;
    return { occupierId: String(oid), khataNo: String(khata), villageId: String(vid) };
  }

  function hasDeleteArgs(item) {
    return !!deleteArgsOf(item);
  }

  /** Ask page world to run fnDeleteKhata(occupierId, khataNo, villageId). */
  function openDeleteKhata(item) {
    var d = deleteArgsOf(item);
    if (!d) return false;
    injectPageBridge();
    window.postMessage({
      source: 'irrigation-extension',
      type: 'IRR_FN_DELETE_KHATA',
      args: [d.occupierId, d.khataNo, d.villageId]
    }, '*');
    return true;
  }

  function deleteConfirmModalVisible() {
    var modal = q('#DeleteConfirmationModal');
    if (modal) {
      if (modal.classList.contains('in') || modal.classList.contains('show')) return true;
      try {
        if (isVisible(modal) && window.getComputedStyle(modal).display !== 'none') return true;
      } catch (_e) { /* ignore */ }
    }
    var yes = q('#btnYesDeleteKhatta');
    return !!(yes && isVisible(yes));
  }

  function deleteConfirmModalGone() {
    return !deleteConfirmModalVisible();
  }

  function callPageLoadRecords(pageNum) {
    injectPageBridge();
    window.postMessage({
      source: 'irrigation-extension',
      type: 'IRR_FN_LOAD_PAGE',
      page: pageNum
    }, '*');
  }

  function persistCollectedLinks() {
    try {
      chrome.storage.local.set({ [LINKS_KEY]: state.collectedLinks || [] });
    } catch (_e) { /* ignore */ }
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
          allPagesShown: !!state.allPagesShown,
          doneLabels: state.doneLabels || [],
          mode: state.mode === 'delete' ? 'delete' : 'update',
          queue: state.queue
        }
      });
    } catch (_e) { /* ignore */ }
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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

  function updateHudButtons() {
    var startBtn = q('#' + HUD_ID + ' .irr-btn-start');
    var deleteBtn = q('#' + HUD_ID + ' .irr-btn-delete');
    var stopBtn = q('#' + HUD_ID + ' .irr-btn-stop');
    var resumeBtn = q('#' + HUD_ID + ' .irr-btn-resume');
    var finishBtn = q('#' + HUD_ID + ' .irr-btn-finish');
    var collectBtn = q('#' + HUD_ID + ' .irr-btn-collect');
    var pagesBtn = q('#' + HUD_ID + ' .irr-btn-pages');
    var mainActions = q('#' + HUD_ID + ' .irr-hud-actions');
    var pickPanel = q('#' + HUD_ID + ' .irr-hud-pick');
    var confirmBtn = q('#' + HUD_ID + ' .irr-btn-confirm-start');
    var hud = q('#' + HUD_ID);
    if (!startBtn) return;

    if (state.picking) {
      if (mainActions) mainActions.style.display = 'none';
      if (pickPanel) pickPanel.style.display = '';
      if (hud) hud.classList.add('irr-hud-picking');
      if (confirmBtn) {
        confirmBtn.textContent = state.pickMode === 'delete' ? 'Start Delete Selected' : 'Start Update Selected';
        confirmBtn.classList.toggle('irr-btn-confirm-delete', state.pickMode === 'delete');
      }
      return;
    }
    if (pickPanel) pickPanel.style.display = 'none';
    if (hud) hud.classList.remove('irr-hud-picking');
    if (mainActions) mainActions.style.display = '';

    if (state.finished || (!state.running && !state.paused)) {
      startBtn.style.display = '';
      if (deleteBtn) deleteBtn.style.display = '';
      if (collectBtn) collectBtn.style.display = '';
      if (pagesBtn) pagesBtn.style.display = '';
      stopBtn.style.display = 'none';
      resumeBtn.style.display = 'none';
      finishBtn.style.display = 'none';
      return;
    }
    if (state.paused) {
      startBtn.style.display = 'none';
      if (deleteBtn) deleteBtn.style.display = 'none';
      if (collectBtn) collectBtn.style.display = 'none';
      if (pagesBtn) pagesBtn.style.display = 'none';
      stopBtn.style.display = 'none';
      resumeBtn.style.display = '';
      finishBtn.style.display = '';
      return;
    }
    startBtn.style.display = 'none';
    if (deleteBtn) deleteBtn.style.display = 'none';
    if (collectBtn) collectBtn.style.display = 'none';
    if (pagesBtn) pagesBtn.style.display = 'none';
    stopBtn.style.display = '';
    resumeBtn.style.display = 'none';
    finishBtn.style.display = 'none';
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
    state.pickMode = 'update';
    var list = q('#' + HUD_ID + ' .irr-pick-list');
    if (list) list.innerHTML = '';
    updateHudButtons();
  }

  function openPickPanel(items, mode) {
    ensureHud();
    state.picking = true;
    state.pickMode = mode === 'delete' ? 'delete' : 'update';
    state.pickCandidates = items.slice();
    setHudVisible(true);

    var list = q('#' + HUD_ID + ' .irr-pick-list');
    if (!list) return;
    list.innerHTML = '';

    items.forEach(function (item, i) {
      var id = 'irr-pick-' + i;
      var name = (item.occupierName || '').trim() || ('Occupier ' + (item.occupierId || (i + 1)));
      var bits = [];
      var khata = item.deleteKhataNo || item.khataNo;
      var oid = item.deleteOccupierId || item.occupierId;
      var vid = item.deleteVillageId || item.villageId;
      if (khata) bits.push('Khata ' + khata);
      if (oid) bits.push('ID ' + oid);
      if (vid) bits.push('Vill ' + vid);
      var subText = bits.join(' · ');

      var row = document.createElement('label');
      row.className = 'irr-pick-row';
      row.htmlFor = id;
      row.innerHTML =
        '<input type="checkbox" id="' + id + '" data-idx="' + i + '" checked />' +
        '<span class="irr-pick-main">' +
        '  <span class="irr-pick-title">' +
        '    <span class="irr-pick-num">' + (i + 1) + '.</span> ' +
        '    <span class="irr-pick-name">' + escapeHtml(name) + '</span>' +
        '  </span>' +
        (subText ? '<span class="irr-pick-sub">' + escapeHtml(subText) + '</span>' : '') +
        '</span>';
      list.appendChild(row);
    });

    list.onchange = function () { updatePickCount(); };
    updatePickCount();
    setStatus(
      state.pickMode === 'delete'
        ? 'Check records to DELETE, then Start Delete Selected.'
        : 'Check records to update, then Start Selected.',
      state.pickMode === 'delete' ? { warn: true } : {}
    );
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

  function ensureHud() {
    if (q('#' + HUD_ID)) return;
    var hud = document.createElement('div');
    hud.id = HUD_ID;
    hud.innerHTML =
      '<div class="irr-hud-head"><span>Irrigation · Bulk Update / Delete</span></div>' +
      '<div class="irr-hud-body">' +
      '  <div class="irr-hud-status">Filter village → Collect Links → Start Update or Start Delete.</div>' +
      '  <div class="irr-hud-progress">Done 0 / 0</div>' +
      '  <div class="irr-hud-actions">' +
      '    <button type="button" class="irr-btn-pages">Show All Pages</button>' +
      '    <button type="button" class="irr-btn-collect">Collect All Links</button>' +
      '    <button type="button" class="irr-btn-start">Start Update</button>' +
      '    <button type="button" class="irr-btn-delete">Start Delete</button>' +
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
      '      <button type="button" class="irr-btn-confirm-start">Start Update Selected</button>' +
      '      <button type="button" class="irr-btn-cancel-pick">Cancel</button>' +
      '    </div>' +
      '  </div>' +
      '  <div class="irr-hud-hint">Toggle panel: Ctrl+Shift+F1</div>' +
      '</div>';
    document.documentElement.appendChild(hud);
    if (hudVisible) hud.classList.add('irr-hud-visible');

    hud.querySelector('.irr-btn-pages').addEventListener('click', function () {
      showAllPages();
    });
    hud.querySelector('.irr-btn-collect').addEventListener('click', function () {
      collectAllLinks();
    });
    hud.querySelector('.irr-btn-start').addEventListener('click', function () {
      startBulk('update');
    });
    hud.querySelector('.irr-btn-delete').addEventListener('click', function () {
      startBulk('delete');
    });
    hud.querySelector('.irr-btn-stop').addEventListener('click', function () {
      pauseBulk();
    });
    hud.querySelector('.irr-btn-resume').addEventListener('click', function () {
      resumeBulk();
    });
    hud.querySelector('.irr-btn-finish').addEventListener('click', function () {
      finishBulk();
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

  function setPagStatus(text) {
    var el = q('#irr-show-all-status');
    if (el) el.textContent = text || '';
  }

  function ensurePagButtons() {
    var pag = q('#ulLinks');
    if (!pag || !pag.parentNode) return;
    if (q('#irr-show-all-wrap')) return;

    var wrap = document.createElement('div');
    wrap.id = 'irr-show-all-wrap';
    wrap.innerHTML =
      '<button type="button" id="irr-show-all-btn">Show All Pages</button>' +
      '<button type="button" id="irr-collect-links-btn">Collect All Links</button>' +
      '<span id="irr-show-all-status"></span>';
    pag.parentNode.insertBefore(wrap, pag);
    wrap.querySelector('#irr-show-all-btn').addEventListener('click', function () {
      showAllPages();
    });
    wrap.querySelector('#irr-collect-links-btn').addEventListener('click', function () {
      collectAllLinks();
    });
  }

  function snapshotTableRowsHtml() {
    return qa('#datatable-default tbody tr').map(function (tr) {
      var editImg = tr.querySelector('img[onclick*="fnEditAll"]');
      if (!editImg) {
        var imgs = tr.querySelectorAll('td:last-child img');
        if (imgs.length) editImg = imgs[0];
      }
      if (!editImg) return null;
      var item = parseEditFromImg(editImg, tr.querySelectorAll('td'));
      if (!item || !item.occupierId) return null;
      return { key: itemKey(item), html: tr.outerHTML, item: item };
    }).filter(Boolean);
  }

  function renumberTableRows() {
    qa('#datatable-default tbody tr').forEach(function (tr, i) {
      var first = tr.querySelector('td');
      if (first) first.textContent = String(i + 1);
    });
  }

  function injectAllRows(rowHtmlList) {
    var tbody = q('#datatable-default tbody');
    if (!tbody) return 0;
    tbody.innerHTML = rowHtmlList.join('');
    renumberTableRows();
    var n = rowHtmlList.length;
    var info = q('#divRecsInfo');
    if (info) {
      info.innerHTML = '<b>Showing <span style="color:red">1</span> to <span style="color:red">' +
        n + '</span> of <span style="color:red">' + n + '</span> entries (all pages)</b>';
    }
    var dtInfo = q('#datatable-default_info');
    if (dtInfo) dtInfo.textContent = 'Showing 1 to ' + n + ' of ' + n + ' entries';
    var pag = q('#ulLinks');
    if (pag) pag.style.display = 'none';
    return n;
  }

  /** Walk pages, append every row into one table; also store Edit links. */
  async function showAllPages() {
    if (state.running || state.paused) {
      setStatus('Stop/Finish bulk first, then Show All Pages.', {});
      return;
    }
    if (showAllRunning || collectRunning) return;

    ensureListTab();
    await waitFor(listTabActive, 8000);

    var btn = q('#irr-show-all-btn');
    var hudBtn = q('#' + HUD_ID + ' .irr-btn-pages');
    var collectBtn = q('#irr-collect-links-btn');
    var hudCollect = q('#' + HUD_ID + ' .irr-btn-collect');
    showAllRunning = true;
    if (btn) btn.disabled = true;
    if (hudBtn) hudBtn.disabled = true;
    if (collectBtn) collectBtn.disabled = true;
    if (hudCollect) hudCollect.disabled = true;

    var seen = {};
    var htmlRows = [];
    var links = [];

    try {
      await waitTableSettled(15000);
      var maxPage = getMaxPageNumber();
      if (maxPage < 1) maxPage = 1;

      setStatus('Show All Pages… 0 / ' + maxPage, { spin: true });
      setPagStatus('Pages 0 / ' + maxPage);

      for (var p = 1; p <= maxPage; p++) {
        if (!showAllRunning) break;
        setStatus('Show All Pages… ' + p + ' / ' + maxPage, { spin: true });
        setPagStatus('Pages ' + p + ' / ' + maxPage);

        if (maxPage > 1) await goToPage(p);
        else await waitTableSettled(10000);

        var freshMax = getMaxPageNumber();
        if (freshMax > maxPage) maxPage = freshMax;

        snapshotTableRowsHtml().forEach(function (r) {
          if (!r.key || seen[r.key]) return;
          seen[r.key] = true;
          htmlRows.push(r.html);
          links.push(r.item);
        });
      }

      if (!htmlRows.length) {
        setStatus('No rows found. Filter a village first.', {});
        setPagStatus('0 rows');
        return;
      }

      var n = injectAllRows(htmlRows);
      state.collectedLinks = links;
      state.allPagesShown = true;
      persistCollectedLinks();
      persistState();
      setPagStatus(n + ' rows + links');
      setStatus('All pages on one table · ' + n + ' rows (links saved — Collect can reuse).', { ok: true });
    } catch (err) {
      setStatus('Show All failed: ' + (err && err.message ? err.message : String(err)), {});
      setPagStatus('Error');
    } finally {
      showAllRunning = false;
      if (btn) btn.disabled = false;
      if (hudBtn) hudBtn.disabled = false;
      if (collectBtn) collectBtn.disabled = false;
      if (hudCollect) hudCollect.disabled = false;
    }
  }

  function finishCollectWith(collected, sourceNote) {
    state.collectedLinks = collected;
    persistCollectedLinks();
    if (!collected.length) {
      setStatus('No Edit links found. Filter a village first.', {});
      setPagStatus('0 links');
      return;
    }
    setPagStatus(collected.length + ' links ready');
    setStatus(collected.length + ' edit links ready' + (sourceNote ? ' · ' + sourceNote : '') + ' — Start.', { ok: true });
  }

  /**
   * Store Edit (fnEditAll) links.
   * If Show All already flattened the table / saved links — reuse, no pagination walk.
   */
  async function collectAllLinks() {
    if (state.running || state.paused) {
      setStatus('Stop/Finish bulk first, then collect links.', {});
      return;
    }
    if (collectRunning || showAllRunning) return;

    var btn = q('#irr-collect-links-btn');
    var hudBtn = q('#' + HUD_ID + ' .irr-btn-collect');
    var pagesBtn = q('#irr-show-all-btn');
    var hudPages = q('#' + HUD_ID + ' .irr-btn-pages');
    collectRunning = true;
    if (btn) btn.disabled = true;
    if (hudBtn) hudBtn.disabled = true;
    if (pagesBtn) pagesBtn.disabled = true;
    if (hudPages) hudPages.disabled = true;

    try {
      // Fast path: Show All already did the work
      if (isShowAllTableActive()) {
        ensureListTab();
        await waitFor(listTabActive, 5000);
        var fromTable = collectEditLinksFromTable();
        if (fromTable.length) {
          finishCollectWith(fromTable, 'from Show All table');
          return;
        }
        if (state.collectedLinks && state.collectedLinks.length) {
          finishCollectWith(state.collectedLinks.slice(), 'reused Show All links');
          return;
        }
      }

      if (state.allPagesShown && state.collectedLinks && state.collectedLinks.length) {
        finishCollectWith(state.collectedLinks.slice(), 'reused Show All links (no re-pagination)');
        return;
      }

      ensureListTab();
      await waitFor(listTabActive, 8000);

      var seen = {};
      var collected = [];

      await waitTableSettled(15000);
      var maxPage = getMaxPageNumber();
      if (maxPage < 1) maxPage = 1;

      setStatus('Collecting links… page 0 / ' + maxPage, { spin: true });
      setPagStatus('Collecting 0 / ' + maxPage);

      for (var p = 1; p <= maxPage; p++) {
        if (!collectRunning) break;
        if (!isOnline()) {
          setStatus('Collect paused — internet off. Retry Collect when online.', { warn: true });
          setPagStatus('Offline');
          return;
        }
        setStatus('Collecting links… page ' + p + ' / ' + maxPage, { spin: true });
        setPagStatus('Collecting ' + p + ' / ' + maxPage);

        if (maxPage > 1) {
          await goToPage(p);
        } else {
          await waitTableSettled(10000);
        }

        var freshMax = getMaxPageNumber();
        if (freshMax > maxPage) maxPage = freshMax;

        collectEditLinksFromTable().forEach(function (item) {
          var k = itemKey(item);
          if (!k || seen[k]) return;
          seen[k] = true;
          collected.push(item);
        });
      }

      if (maxPage > 1) {
        try { await goToPage(1); } catch (_e) { /* ignore */ }
      }

      state.allPagesShown = false;
      finishCollectWith(collected, '');
    } catch (err) {
      setStatus('Collect failed: ' + (err && err.message ? err.message : String(err)), {});
      setPagStatus('Error');
    } finally {
      collectRunning = false;
      if (btn) btn.disabled = false;
      if (hudBtn) hudBtn.disabled = false;
      if (pagesBtn) pagesBtn.disabled = false;
      if (hudPages) hudPages.disabled = false;
    }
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

  function pauseBulk() {
    if (!state.running && !state.paused) return;
    state.paused = true;
    state.running = false;
    state.pauseReason = 'user';
    setStatus('Paused — Resume or Finish', {});
  }

  function pauseForOffline() {
    if (state.finished) return;
    if (!state.running && !state.paused) return;
    if (state.paused && state.pauseReason === 'offline') {
      setHudVisible(true);
      setStatus('Internet off — paused. Resume when online.', { warn: true });
      return;
    }
    state.paused = true;
    state.running = false;
    state.pauseReason = 'offline';
    setHudVisible(true);
    setStatus('Internet off — paused. Resume when online.', { warn: true });
  }

  function resumeBulk() {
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
    setStatus(
      state.mode === 'delete' ? 'Resuming deletes…' : 'Resuming from left entries…',
      { spin: true }
    );
    // If loop is blocked in waitWhilePaused, clearing pause is enough
    if (!loopActive) runLoop(runToken);
  }

  function finishBulk() {
    var left = remainingLabels();
    var msg = 'Finished by user · Done ' + state.done;
    if (left.length) msg += ' · Left ' + left.length + ': ' + formatEntryList(left, 6);
    stopEverything(msg);
  }

  function editFormReady() {
    return editTabActive() && !!q('#btnUpdateKhata') && isVisible(q('#btnUpdateKhata'));
  }

  /**
   * Open edit for item via fnEditAll — stays on edit path; no list click required.
   * Optional one retry via list tab only if direct open fails.
   */
  async function openEditForItem(item, token) {
    var label = entryLabel(item);
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }
    setStatus('Opening form · ' + label, { spin: true });

    if (!openEditForm(item)) {
      return false;
    }

    var opened = await waitFor(editFormReady, 25000);
    if (opened) return true;
    if (token !== runToken || abortFlag) return false;
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    // Rare fallback if site rejected open while still on previous edit
    ensureListTab();
    await waitFor(listTabActive, 8000);
    await waitLoaderIdle(12000);
    if (token !== runToken || abortFlag) return false;
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    openEditForm(item);
    opened = await waitFor(editFormReady, 25000);
    if (!opened && !isOnline()) {
      pauseForOffline();
      return 'offline';
    }
    return !!opened;
  }

  async function processOne(item, token, opts) {
    if (token !== runToken || abortFlag) return false;
    opts = opts || {};

    var label = entryLabel(item);

    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    if (!opts.formAlreadyOpen) {
      var opened = await openEditForItem(item, token);
      if (opened === 'offline') return 'offline';
      if (!opened) {
        if (!isOnline()) {
          pauseForOffline();
          return 'offline';
        }
        state.failed += 1;
        setStatus('Edit form did not open · ' + label, {});
        return false;
      }
    }

    if (token !== runToken || abortFlag) return false;
    await waitWhilePaused();
    if (token !== runToken || abortFlag) return false;
    if (state.paused) return state.pauseReason === 'offline' ? 'offline' : false;
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    setStatus('Certify + Update · ' + label, { spin: true });

    await waitFor(function () { return !!q('#chkAgreeKhata'); }, 8000);
    var chk = q('#chkAgreeKhata');
    if (chk && !chk.checked) {
      setCheckboxChecked(chk, true);
      await sleep(120);
      if (!chk.checked) setCheckboxChecked(chk, true);
    }

    await sleep(200);
    if (token !== runToken || abortFlag) return false;
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    var btn = q('#btnUpdateKhata');
    if (!btn || !isVisible(btn)) {
      state.failed += 1;
      setStatus('Update button missing · ' + label, {});
      return false;
    }
    clickEl(btn);

    await sleep(600);
    await waitLoaderIdle(30000);

    if (token !== runToken || abortFlag) return false;
    if (!isOnline()) {
      // Update may have been sent — mark carefully: if edit form gone, count done
      if (!editFormReady()) {
        state.done += 1;
        state.doneLabels.push(label);
        setStatus('Updated · ' + label + ' (then offline)', { ok: true });
        pauseForOffline();
        return true;
      }
      pauseForOffline();
      return 'offline';
    }
    await waitWhilePaused();
    if (token !== runToken || abortFlag) return false;
    if (state.paused) return state.pauseReason === 'offline' ? 'offline' : false;

    // Do NOT return to list — next record opens via fnEditAll immediately
    state.done += 1;
    state.doneLabels.push(label);
    setStatus('Updated · ' + label, { ok: true });
    return true;
  }

  /** Delete one Khata: fnDeleteKhata → Yes on confirm modal → wait idle. */
  async function processDeleteOne(item, token) {
    if (token !== runToken || abortFlag) return false;

    var label = entryLabel(item);
    var d = deleteArgsOf(item);
    if (!d) {
      state.failed += 1;
      setStatus('Missing delete args · ' + label, {});
      return false;
    }

    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    // Ensure list tab so delete icons / modal behave normally
    ensureListTab();
    await waitFor(listTabActive, 8000);
    await waitLoaderIdle(12000);
    if (token !== runToken || abortFlag) return false;
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    // Close leftover modal if any
    if (deleteConfirmModalVisible()) {
      var noBtn = q('#btnNoDeleteKhatta');
      if (noBtn) clickEl(noBtn);
      await waitFor(deleteConfirmModalGone, 5000);
      await sleep(200);
    }

    setStatus('Delete · ' + label, { spin: true });
    if (!openDeleteKhata(item)) {
      state.failed += 1;
      setStatus('Could not call delete · ' + label, {});
      return false;
    }

    var modalOk = await waitFor(deleteConfirmModalVisible, 15000);
    if (token !== runToken || abortFlag) return false;
    if (!modalOk) {
      if (!isOnline()) {
        pauseForOffline();
        return 'offline';
      }
      state.failed += 1;
      setStatus('Delete confirm missing · ' + label, {});
      return false;
    }

    await waitWhilePaused();
    if (token !== runToken || abortFlag) return false;
    if (state.paused) return state.pauseReason === 'offline' ? 'offline' : false;
    if (!isOnline()) {
      pauseForOffline();
      return 'offline';
    }

    var yesBtn = q('#btnYesDeleteKhatta');
    if (!yesBtn || !isVisible(yesBtn)) {
      // brief retry — modal animation
      await sleep(300);
      yesBtn = q('#btnYesDeleteKhatta');
    }
    if (!yesBtn) {
      state.failed += 1;
      setStatus('Yes button missing · ' + label, {});
      return false;
    }
    clickEl(yesBtn);

    await sleep(500);
    await waitLoaderIdle(30000);
    await waitFor(deleteConfirmModalGone, 12000);

    if (token !== runToken || abortFlag) return false;
    if (!isOnline()) {
      // Likely deleted if modal closed
      if (deleteConfirmModalGone()) {
        state.done += 1;
        state.doneLabels.push(label);
        setStatus('Deleted · ' + label + ' (then offline)', { ok: true });
        pauseForOffline();
        return true;
      }
      pauseForOffline();
      return 'offline';
    }
    await waitWhilePaused();
    if (token !== runToken || abortFlag) return false;
    if (state.paused) return state.pauseReason === 'offline' ? 'offline' : false;

    state.done += 1;
    state.doneLabels.push(label);
    setStatus('Deleted · ' + label, { ok: true });
    return true;
  }

  async function runLoop(token) {
    if (loopActive) return;
    loopActive = true;
    var nextAlreadyOpen = false;
    var isDelete = state.mode === 'delete';

    try {
      while (token === runToken && !abortFlag && !state.finished) {
        if (state.paused) {
          await waitWhilePaused();
          if (abortFlag || state.finished || token !== runToken) break;
          if (!state.running && !state.paused) break;
          state.running = true;
          nextAlreadyOpen = false;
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
          ensureListTab();
          setStatus(
            'All done — ' + state.done + (isDelete ? ' deleted' : ' updated') +
              (state.failed ? (', ' + state.failed + ' failed') : ''),
            { ok: true }
          );
          break;
        }

        var item = state.queue[state.index];
        state.running = true;
        var result = false;
        try {
          if (isDelete) {
            result = await processDeleteOne(item, token);
          } else {
            result = await processOne(item, token, { formAlreadyOpen: nextAlreadyOpen });
          }
        } catch (err) {
          if (!isOnline()) {
            pauseForOffline();
            result = 'offline';
          } else {
            state.failed += 1;
            setStatus('Error: ' + (err && err.message ? err.message : String(err)), {});
            result = false;
          }
          nextAlreadyOpen = false;
          await sleep(400);
        }

        // Offline mid-item: keep same index so Resume retries this entry
        if (result === 'offline' || (state.paused && state.pauseReason === 'offline')) {
          nextAlreadyOpen = false;
          persistState();
          continue;
        }

        state.index += 1;
        persistState();
        nextAlreadyOpen = false;

        if (abortFlag || state.finished || token !== runToken) break;
        if (state.paused) continue;

        // Update mode: immediately open next edit — skip list / pagination
        if (!isDelete && result === true && state.index < state.queue.length) {
          var next = state.queue[state.index];
          var nextLabel = entryLabel(next, state.index);
          setStatus('Next edit · ' + nextLabel, { spin: true });
          await sleep(250);
          if (token !== runToken || abortFlag || state.paused) continue;
          if (!isOnline()) {
            pauseForOffline();
            continue;
          }
          var preOpened = await openEditForItem(next, token);
          if (preOpened === 'offline') {
            nextAlreadyOpen = false;
            continue;
          }
          nextAlreadyOpen = !!preOpened;
          if (!preOpened) {
            setStatus('Could not open next · ' + nextLabel + ' (will retry)', {});
            await sleep(300);
          }
        } else {
          await sleep(isDelete ? 450 : 300);
        }
      }
    } finally {
      loopActive = false;
    }
  }

  function gatherStartCandidates() {
    var items = [];
    if (isShowAllTableActive()) {
      items = collectEditLinksFromTable();
      if (items.length) {
        state.collectedLinks = items;
        persistCollectedLinks();
      }
    }
    if (!items.length && state.collectedLinks && state.collectedLinks.length) {
      items = state.collectedLinks.slice();
    }
    if (!items.length) items = collectEditLinksFromTable();
    return items;
  }

  function beginBulkRun(items, mode) {
    if (!items || !items.length) {
      setStatus('No records selected.', { warn: true });
      return;
    }
    if (!isOnline()) {
      setStatus('Internet off — connect first, then Start.', { warn: true });
      return;
    }

    var runMode = mode === 'delete' ? 'delete' : 'update';
    if (runMode === 'delete') {
      items = items.filter(hasDeleteArgs);
      if (!items.length) {
        setStatus('No deletable records in selection (missing fnDeleteKhata args).', { warn: true });
        return;
      }
    }

    closePickPanel();

    abortFlag = false;
    runToken += 1;
    var token = runToken;

    state.mode = runMode;
    state.running = true;
    state.paused = false;
    state.finished = false;
    state.pauseReason = '';
    state.index = 0;
    state.done = 0;
    state.failed = 0;
    state.doneLabels = [];
    state.queue = items.slice();
    state.total = items.length;
    offlineArmed = true;

    setStatus(
      (runMode === 'delete' ? 'Deleting… ' : 'Starting… ') + state.total + ' selected entries',
      { spin: true }
    );
    runLoop(token);
  }

  function confirmSelectedStart() {
    var selected = getSelectedPickItems();
    if (!selected.length) {
      setStatus('Select at least one record (or Select All).', { warn: true });
      return;
    }
    var mode = state.pickMode === 'delete' ? 'delete' : 'update';
    if (mode === 'delete') {
      var msg =
        'Delete ' + selected.length + ' Khata record(s)?\n\n' +
        'This cannot be undone.\n\nContinue with Start Delete?';
      var ok = false;
      try {
        ok = window.confirm(msg);
      } catch (_e) {
        ok = false;
      }
      if (!ok) {
        setStatus('Delete cancelled — selection kept.', { warn: true });
        return;
      }
    }
    beginBulkRun(selected, mode);
  }

  /** Start → open checkbox picker (Select All / Unselect All / per-record). */
  function startBulk(mode) {
    if (state.picking) return;
    if (collectRunning || showAllRunning) {
      setStatus('Wait for Collect / Show All to finish.', {});
      return;
    }
    if (state.running || state.paused) {
      setStatus('Bulk already in progress. Stop/Finish first.', {});
      return;
    }
    if (!isOnline()) {
      setStatus('Internet off — connect first, then Start.', { warn: true });
      return;
    }

    var runMode = mode === 'delete' ? 'delete' : 'update';
    var items = gatherStartCandidates();
    if (runMode === 'delete') {
      items = items.filter(hasDeleteArgs);
    }
    if (!items.length) {
      setStatus(
        runMode === 'delete'
          ? 'No delete links. Filter village → Show All / Collect → Start Delete.'
          : 'No links. Filter village → Show All / Collect → Start.',
        {}
      );
      return;
    }

    openPickPanel(items, runMode);
  }

  window.addEventListener('pagehide', function () {
    if (state.running || state.paused) {
      abortFlag = true;
      state.running = false;
      state.paused = false;
      persistState();
    }
    collectRunning = false;
    showAllRunning = false;
  });
  window.addEventListener('beforeunload', function () {
    if (state.running || state.paused) abortFlag = true;
    collectRunning = false;
    showAllRunning = false;
  });

  function boot() {
    injectPageBridge();
    ensureHud(); // created hidden — Ctrl+Shift+F1 to show
    ensurePagButtons();
    setStatus('Ctrl+Shift+F1 to open panel.', {});

    document.addEventListener('keydown', function (e) {
      if (e.ctrlKey && e.shiftKey && (e.key === 'F1' || e.code === 'F1')) {
        e.preventDefault();
        e.stopPropagation();
        toggleHud();
      }
    }, true);

    window.addEventListener('offline', function () {
      if (state.running || (state.paused && state.pauseReason !== 'offline')) {
        pauseForOffline();
      } else if (offlineArmed && !state.finished) {
        pauseForOffline();
      }
    });
    window.addEventListener('online', function () {
      if (state.paused && state.pauseReason === 'offline') {
        setHudVisible(true);
        setStatus('Internet back — press Resume to continue left entries.', { ok: true });
      }
    });

    // Fresh page/division each visit — do not restore old Collect Links
    state.collectedLinks = [];
    state.allPagesShown = false;
    setPagStatus('');
    try {
      chrome.storage.local.remove([LINKS_KEY], function () { /* ignore */ });
      chrome.storage.local.get([STORAGE_KEY], function (data) {
        var saved = data && data[STORAGE_KEY];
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
          state.pauseReason = saved.pauseReason || 'user';
          state.allPagesShown = !!saved.allPagesShown;
          state.mode = saved.mode === 'delete' ? 'delete' : 'update';
          setHudVisible(true);
          setStatus(
            (state.pauseReason === 'offline' ? 'Was offline — ' : 'Paused — ') +
              'Resume for left ' + (state.mode === 'delete' ? 'deletes' : 'entries') + '.',
            { warn: true }
          );
        }
      });
    } catch (_e) { /* ignore */ }

    var obs = new MutationObserver(function () {
      ensurePagButtons();
    });
    var body = document.body || document.documentElement;
    if (body) obs.observe(body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
