(function () {
  'use strict';

  var SUMMARY_KEY = 'irrAddOccupierSummary';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderTable(rows, cols) {
    if (!rows || !rows.length) {
      return '<p class="empty">Koi entry nahi.</p>';
    }
    var html = '<table><thead><tr>';
    cols.forEach(function (c) {
      html += '<th>' + esc(c.label) + '</th>';
    });
    html += '</tr></thead><tbody>';
    rows.forEach(function (row) {
      html += '<tr>';
      cols.forEach(function (c) {
        html += '<td class="' + (c.cls || '') + '">' + esc(c.get(row)) + '</td>';
      });
      html += '</tr>';
    });
    html += '</tbody></table>';
    return html;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString();
    } catch (_e) {
      return iso;
    }
  }

  chrome.storage.local.get([SUMMARY_KEY], function (data) {
    var p = (data && data[SUMMARY_KEY]) || {};
    var skipped = p.skipped || [];
    var helped = p.helped || [];
    var doneLabels = p.doneLabels || [];
    var helpedLabels = {};
    helped.forEach(function (h) {
      if (h && h.label) helpedLabels[h.label] = true;
    });
    var autoDone = doneLabels.filter(function (l) {
      return !helpedLabels[l];
    });

    var meta = document.getElementById('meta');
    if (meta) {
      meta.textContent =
        'Finished: ' + (fmtTime(p.finishedAt) || '—') +
        ' · Saved ' + (p.done || 0) + ' / ' + (p.total || 0);
    }

    var stats = document.getElementById('stats');
    if (stats) {
      stats.innerHTML =
        '<div class="stat"><b>' + esc(p.done || 0) + '</b><span>Saved</span></div>' +
        '<div class="stat"><b>' + esc(helped.length) + '</b><span>Your help</span></div>' +
        '<div class="stat"><b>' + esc(skipped.length) + '</b><span>Skipped</span></div>' +
        '<div class="stat"><b>' + esc(p.total || 0) + '</b><span>Total queue</span></div>';
    }

    var skippedEl = document.getElementById('skipped');
    if (skippedEl) {
      skippedEl.innerHTML = renderTable(skipped, [
        { label: 'Entry', get: function (r) { return r.label || r.occupierName || '—'; } },
        { label: 'Khata', get: function (r) { return r.khataNo || '—'; } },
        { label: 'Channel / Outlet', get: function (r) {
          return [r.channel, r.outlet].filter(Boolean).join(' / ') || '—';
        } },
        { label: 'Step', get: function (r) { return r.step || '—'; } },
        { label: 'Reason', cls: 'reason', get: function (r) { return r.reason || '—'; } }
      ]);
    }

    var helpedEl = document.getElementById('helped');
    if (helpedEl) {
      helpedEl.innerHTML = renderTable(helped, [
        { label: 'Entry', get: function (r) { return r.label || r.occupierName || '—'; } },
        { label: 'Khata', get: function (r) { return r.khataNo || '—'; } },
        { label: 'Channel / Outlet', get: function (r) {
          return [r.channel, r.outlet].filter(Boolean).join(' / ') || '—';
        } },
        { label: 'Note', get: function (r) { return r.detail || 'Aap ke help se save'; } }
      ]);
    }

    var doneEl = document.getElementById('done');
    if (doneEl) {
      if (!autoDone.length) {
        doneEl.innerHTML = '<p class="empty">Koi pure-auto entry nahi (ya sab helped list mein hain).</p>';
      } else {
        doneEl.innerHTML =
          '<table><thead><tr><th>#</th><th>Entry</th></tr></thead><tbody>' +
          autoDone.map(function (l, i) {
            return '<tr><td>' + (i + 1) + '</td><td>' + esc(l) + '</td></tr>';
          }).join('') +
          '</tbody></table>';
      }
    }
  });
})();
