/**
 * Runs in the PAGE world (not the extension isolated world).
 * Site helpers (fnEditAll, Select2/jQuery) live here.
 */
(function () {
  'use strict';
  if (window.__irrPageBridge) return;
  window.__irrPageBridge = true;

  function jq() {
    return window.jQuery || window.$ || null;
  }

  function normalizeText(s) {
    return String(s || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function compactText(s) {
    return normalizeText(s).replace(/[\s\-_./\\]/g, '');
  }

  function listOptions(select) {
    if (!select) return [];
    return Array.prototype.map.call(select.options, function (o) {
      return { value: o.value, text: String(o.text || '').trim() };
    }).filter(function (o) {
      return o.value && o.value !== '0' && !/^select\s*one$/i.test(o.text);
    });
  }

  /** Normalize outlet-like codes: 24447/L, 24447 / L, 24447-L */
  function normalizeOutletCode(s) {
    var t = normalizeText(s).replace(/\s+/g, '');
    t = t.replace(/-/g, '/');
    return t;
  }

  function findOptionValue(select, text) {
    if (!select || !text) return null;
    var needle = normalizeText(text);
    var needleCompact = compactText(text);
    var needleOutlet = normalizeOutletCode(text);
    var exact = null;
    var starts = null;
    var partial = null;
    var compactHit = null;
    var outletHit = null;

    for (var i = 0; i < select.options.length; i++) {
      var opt = select.options[i];
      var t = normalizeText(opt.text);
      var v = normalizeText(opt.value);
      var tc = compactText(opt.text);
      var to = normalizeOutletCode(opt.text);
      if (!t || t === 'select one' || opt.value === '0') continue;

      if (t === needle || v === needle) {
        exact = opt.value;
        break;
      }
      if (!outletHit && needleOutlet && (to === needleOutlet || to.indexOf(needleOutlet) !== -1 || needleOutlet.indexOf(to) !== -1)) {
        outletHit = opt.value;
      }
      if (!starts && (t.indexOf(needle) === 0 || needle.indexOf(t) === 0)) {
        starts = opt.value;
      }
      if (!partial && (t.indexOf(needle) !== -1 || needle.indexOf(t) !== -1)) {
        partial = opt.value;
      }
      if (!compactHit && tc && needleCompact && (tc === needleCompact || tc.indexOf(needleCompact) !== -1 || needleCompact.indexOf(tc) !== -1)) {
        compactHit = opt.value;
      }
    }
    if (exact != null) return exact;
    if (outletHit != null) return outletHit;
    if (starts != null) return starts;
    if (partial != null) return partial;
    return compactHit;
  }

  function syncSelect2(el, val) {
    var $ = jq();
    if (!$ || !el) return;
    var $el = $(el);
    try {
      // Select2 v3 (this site): select2('val', x) updates UI + change
      if ($el.data('select2')) {
        try {
          $el.select2('val', String(val));
        } catch (_e1) {
          $el.val(String(val)).trigger('change');
        }
        try { $el.trigger('change'); } catch (_e2) { /* ignore */ }
        return;
      }
    } catch (_e3) { /* ignore */ }
    try {
      $el.val(String(val)).trigger('change');
    } catch (_e4) { /* ignore */ }
  }

  function fireNativeChange(el) {
    if (!el) return;
    try {
      if (typeof el.onchange === 'function') {
        el.onchange();
        return;
      }
    } catch (_e) { /* ignore */ }
    try {
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (_e2) {
      try {
        var evt = document.createEvent('HTMLEvents');
        evt.initEvent('change', true, false);
        el.dispatchEvent(evt);
      } catch (_e3) { /* ignore */ }
    }
  }

  function setSelectValue(id, value) {
    var el = document.getElementById(id);
    if (!el) return { ok: false, reason: 'missing', id: id };
    var val = String(value == null ? '' : value);

    var has = false;
    for (var i = 0; i < el.options.length; i++) {
      if (String(el.options[i].value) === val) {
        has = true;
        break;
      }
    }
    if (!has && val !== '' && val !== '0') {
      return { ok: false, reason: 'no_option', id: id, value: val, options: listOptions(el) };
    }

    el.value = val;
    syncSelect2(el, val);
    fireNativeChange(el);

    // Explicit site loaders (Select2 sometimes swallows handlers)
    try {
      if (id === 'ddlChannel' && typeof window.fnLoadOutletByChannelCode1 === 'function') {
        window.fnLoadOutletByChannelCode1();
      }
      if (id === 'ddlOutlet' && typeof window.fnSetRate === 'function') {
        window.fnSetRate('ddlLandType', 'ddlOutlet', 'ddlRate', 'search');
      }
      if (id === 'ddlVillage' && typeof window.fnLoadChannelBySubDivisionCode === 'function') {
        window.fnLoadChannelBySubDivisionCode();
      }
      if (id === 'ddlOccupierStatus' && typeof window.fnSetOwnerInformation === 'function') {
        window.fnSetOwnerInformation();
      }
    } catch (_e5) { /* ignore */ }

    var ok = String(el.value) === val;
    return {
      ok: ok,
      id: id,
      value: el.value,
      text: el.options[el.selectedIndex] ? String(el.options[el.selectedIndex].text || '').trim() : '',
      optionCount: el.options.length
    };
  }

  function reply(reqId, payload) {
    window.postMessage({
      source: 'irrigation-extension-page',
      type: 'IRR_BRIDGE_RESULT',
      reqId: reqId,
      payload: payload || {}
    }, '*');
  }

  window.addEventListener('message', function (ev) {
    try {
      if (!ev || !ev.data || ev.data.source !== 'irrigation-extension') return;
      var type = ev.data.type;
      var reqId = ev.data.reqId;

      if (type === 'IRR_FN_EDIT_ALL') {
        var a = ev.data.args || [];
        if (typeof window.fnEditAll === 'function') {
          window.fnEditAll(
            String(a[0] || ''),
            String(a[1] || ''),
            String(a[2] || ''),
            String(a[3] || ''),
            String(a[4] || '')
          );
        }
        return;
      }

      if (type === 'IRR_FN_DELETE_KHATA') {
        var d = ev.data.args || [];
        if (typeof window.fnDeleteKhata === 'function') {
          window.fnDeleteKhata(
            String(d[0] || ''),
            String(d[1] || ''),
            String(d[2] || '')
          );
        }
        return;
      }

      if (type === 'IRR_FN_LOAD_PAGE') {
        var page = ev.data.page;
        if (typeof window.fnLoadAllRecords === 'function') {
          window.fnLoadAllRecords(page);
        }
        return;
      }

      if (type === 'IRR_SET_SELECT') {
        var r1 = setSelectValue(ev.data.id, ev.data.value);
        if (reqId) reply(reqId, r1);
        return;
      }

      if (type === 'IRR_SET_SELECT_BY_TEXT') {
        var sel = document.getElementById(ev.data.id);
        if (!sel) {
          if (reqId) reply(reqId, { ok: false, reason: 'missing', id: ev.data.id });
          return;
        }
        var found = findOptionValue(sel, ev.data.text);
        if (found == null) {
          if (reqId) {
            reply(reqId, {
              ok: false,
              reason: 'not_found',
              id: ev.data.id,
              text: ev.data.text,
              optionCount: sel.options.length,
              options: listOptions(sel)
            });
          }
          return;
        }
        var r2 = setSelectValue(ev.data.id, found);
        if (reqId) reply(reqId, r2);
        return;
      }

      if (type === 'IRR_GET_SELECT') {
        var s = document.getElementById(ev.data.id);
        if (!s) {
          if (reqId) reply(reqId, { ok: false });
          return;
        }
        if (reqId) {
          reply(reqId, {
            ok: true,
            value: s.value,
            text: s.options[s.selectedIndex] ? String(s.options[s.selectedIndex].text || '').trim() : '',
            optionCount: s.options.length,
            options: listOptions(s)
          });
        }
        return;
      }

      if (type === 'IRR_RELOAD_CHANNELS') {
        try {
          if (typeof window.fnLoadChannelBySubDivisionCode === 'function') {
            window.fnLoadChannelBySubDivisionCode();
          }
        } catch (_e6) { /* ignore */ }
        if (reqId) reply(reqId, { ok: true });
        return;
      }

      if (type === 'IRR_RELOAD_OUTLETS') {
        try {
          if (typeof window.fnLoadOutletByChannelCode1 === 'function') {
            window.fnLoadOutletByChannelCode1();
          } else if (typeof window.fnLoadOutletByChannelCode === 'function') {
            window.fnLoadOutletByChannelCode();
          }
        } catch (_e7) { /* ignore */ }
        if (reqId) reply(reqId, { ok: true });
        return;
      }

      if (type === 'IRR_FN_SET_OWNER') {
        if (typeof window.fnSetOwnerInformation === 'function') {
          window.fnSetOwnerInformation();
        }
        if (reqId) reply(reqId, { ok: true });
      }
    } catch (_e) { /* ignore */ }
  });
})();
