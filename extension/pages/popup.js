(function () {
  try {
    var v = chrome.runtime.getManifest().version;
    var el = document.getElementById('ver');
    if (el) el.textContent = 'v' + v;
  } catch (_e) { /* ignore */ }
})();
