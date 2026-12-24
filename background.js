importScripts('db.js', 'hub-sync.js');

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

// The side panel is shared by notes and the trim editor; panel.js in both pages follows this.
const showInPanel = (windowId, page, toggle) => chrome.storage.session.set({ ['panel:' + windowId]: { page, toggle, at: Date.now() } });

// Toolbar icon: opens notes in the side panel, or closes them if they're showing (panel.js does that).
// Falls back to a small window if the side panel isn't available.
chrome.action.onClicked.addListener((tab) => {
  showInPanel(tab.windowId, 'notes.html', true);
  // Must be called synchronously, while Chrome still counts the user's click.
  chrome.sidePanel.open({ windowId: tab.windowId })
    .catch(() => chrome.windows.create({ url: 'notes.html', type: 'popup', width: 460, height: 900 }));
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
    if (sender.tab) showInPanel(sender.tab.windowId, 'editor.html');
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

// "Add to Burner": keeps the reel's video, with a link back, as a note in the Inspiration folder.
async function saveReel({ code, url, user, caption }) {
  const db = await openDb();
  try {
    const id = 'reel-' + code; // one note per reel
    if (await wait(db.transaction('notes').objectStore('notes').get(id))) return { ok: true, already: true };
    const res = await fetch(url);
    if (!res.ok) throw new Error('video HTTP ' + res.status);
    const blob = await res.blob(), video = crypto.randomUUID(), now = Date.now();
    const folders = await wait(db.transaction('folders').objectStore('folders').getAll());
    const folder = folders.find((f) => f.id === INSPIRATION.id) || folders.find((f) => sameName(f, INSPIRATION));
    const tx = db.transaction(['notes', 'images', 'folders'], 'readwrite');
    if (!folder) tx.objectStore('folders').put(INSPIRATION);
    tx.objectStore('images').put({ id: video, blob, at: now });
    tx.objectStore('notes').put({
      id, folder: (folder || INSPIRATION).id, updated: now,
      title: [user && '@' + user, (caption || '').trim().split('\n')[0].slice(0, 60)].filter(Boolean).join(' · ') || 'Reel',
      lines: [{ t: 'reel', x: '', in: 0, imgs: [video], url: `${IG}reel/${code}/` }, { t: 'text', x: '', in: 0 }],
    });
    await new Promise((ok, bad) => { tx.oncomplete = ok; tx.onerror = tx.onabort = () => bad(tx.error); });
    const bus = new BroadcastChannel('outlier-notes');
    bus.postMessage({ id }); bus.close();
    hubSyncSoon();
    return { ok: true, folder: (folder || INSPIRATION).name };
  } finally { db.close(); }
}
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== 'burner-save') return;
  saveReel(msg).then(reply, (e) => reply({ ok: false, error: e?.message || 'storage error' }));
  return true;
});

// ---------- update check ----------
// Once a day: compare our version with the newest one on GitHub. Newer one out → "NEW" on the toolbar icon.
const LATEST_URL = 'https://raw.githubusercontent.com/aashish749/insta-burner-extension/main/manifest.json';
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
async function checkUpdate() {
  try {
    const latest = (await (await fetch(LATEST_URL, { cache: 'no-store' })).json()).version;
    const mine = chrome.runtime.getManifest().version;
    const update = latest && newer(latest, mine);
    await chrome.action.setBadgeText({ text: update ? 'NEW' : '' });
    if (update) await chrome.action.setBadgeBackgroundColor({ color: '#ff3b5c' });
    await chrome.action.setTitle({ title: update ? `InstaBurner ${mine}: update ${latest} is out (Hub → Tools shows how)` : `InstaBurner ${mine}` });
  } catch {}
}
chrome.alarms.create('update-check', { periodInMinutes: 24 * 60, delayInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'update-check') checkUpdate(); });
chrome.runtime.onStartup.addListener(checkUpdate);
chrome.runtime.onInstalled.addListener(checkUpdate);
