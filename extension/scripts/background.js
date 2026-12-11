/* Irrigation Extension — service worker */
chrome.runtime.onInstalled.addListener(function () {
  console.log('[IrrigationExtension] installed');
});

chrome.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
  if (!message || !message.type) return;
  if (message.type === 'IRR_PING') {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
    return;
  }
  if (message.type === 'IRR_OPEN_ADD_SUMMARY') {
    var url = chrome.runtime.getURL('pages/add-summary.html');
    chrome.tabs.create({ url: url }, function () {
      sendResponse({ ok: !chrome.runtime.lastError });
    });
    return true;
  }
});
