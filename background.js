const IG = 'https://www.instagram.com/';

async function inject(tabId) {
  try { await chrome.scripting.executeScript({ target: { tabId }, files: ['inject.js'], world: 'MAIN' }); } catch {}
  try { await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }); } catch {}
}

// Inject into Instagram tabs that were already open when the extension was installed/reloaded.
chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: IG + '*' });
  for (const t of tabs) if (t.id) inject(t.id);
});

// Toolbar icon: jump to the bar (or tell the user to open a profile).
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  if (!tab.url || !tab.url.startsWith(IG)) {
    chrome.tabs.create({ url: IG });
    return;
  }
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'focus' });
  } catch {
    await inject(tab.id);
    chrome.tabs.sendMessage(tab.id, { type: 'focus' }).catch(() => {});
  }
});

// Save a reel video (URL found by content.js) into Downloads/Outlier/.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== 'download') return;
  chrome.downloads.download({ url: msg.url, filename: msg.filename, conflictAction: 'uniquify' })
    .then(() => reply({ ok: true }))
    .catch((e) => reply({ ok: false, error: e.message }));
  return true; // async reply
});

// Trim editor: opens in Chrome's side panel; falls back to a small window if the side panel isn't available.
let sidePanelFailed = false;
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === 'editor-open') {
    // Must be called synchronously, while Chrome still counts the user's click.
    const tabId = sender.tab?.id;
    try {
      chrome.sidePanel.open({ tabId })
        .then(() => { sidePanelFailed = false; reply({ ok: true }); })
        .catch((e) => { sidePanelFailed = true; reply({ ok: false, error: e.message }); });
    } catch (e) { sidePanelFailed = true; reply({ ok: false, error: e.message }); }
    return true;
  }
  if (msg?.type === 'editor-load') {
    const clip = { url: msg.url, name: msg.name, at: Date.now() };
    chrome.storage.session.set({ clip }).then(() => {
      if (sidePanelFailed) {
        const url = chrome.runtime.getURL('editor.html') + '?' + new URLSearchParams({ url: msg.url, name: msg.name });
        return chrome.windows.create({ url, type: 'popup', width: 460, height: 900 });
      }
    }).then(() => reply({ ok: true })).catch((e) => reply({ ok: false, error: e.message }));
    return true;
  }
});
