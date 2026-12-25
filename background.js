importScripts('db.js', 'hub-sync.js', 'plan-sync.js');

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
    await chrome.action.setTitle({ title: update ? `Organic Hub extension ${mine}: update ${latest} is out (the Hub shows how)` : `Organic Hub extension ${mine}` });
  } catch {}
}
chrome.alarms.create('update-check', { periodInMinutes: 24 * 60, delayInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'update-check') checkUpdate(); });
chrome.runtime.onStartup.addListener(checkUpdate);
chrome.runtime.onInstalled.addListener(checkUpdate);

// ---------- plan: "Send to Claude" on a to-do → a chat in the Hub's Claude panel ----------
// The Hub keeps the job (now or at a set time); Claude ticks the to-dos back (MCP update_plan_todo), we collect
// those changes here (plan-pull) and the open notes page applies them (or we do, when no notes page is open).
const ACTIVE = ['scheduled', 'sent', 'needs_you'];

async function planFetch(init, query = '') {
  const { key, url } = await hubSettings();
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = 'Bearer ' + key;
  const res = await fetch(url + '/api/extension/plan' + query, { ...init, headers, credentials: 'include' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Hub answered ${res.status}`);
  return body;
}

async function planPull() {
  const r = await planFetch({ method: 'GET' }, '?v=' + chrome.runtime.getManifest().version);
  await chrome.storage.local.set({ planTasks: r.tasks || [], planPulledAt: Date.now() });
  return { ok: true, ops: r.ops || [], tasks: r.tasks || [] };
}

async function planAck(ids) {
  if (ids?.length) await planFetch({ method: 'POST', body: JSON.stringify({ action: 'ack', ids }) });
  return { ok: true };
}

/** Focus an open Hub tab and open the chat in its Claude panel, or open the Hub on it. */
async function openHubChat(chatId) {
  const { url } = await hubSettings();
  const [tab] = await chrome.tabs.query({ url: url + '/*' });
  if (tab?.id) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    try { await chrome.tabs.sendMessage(tab.id, { type: 'open-chat', chatId }); return; } catch {} // page from before an update: open a fresh one
  }
  await chrome.tabs.create({ url: `${url}/?claudeChat=${encodeURIComponent(chatId)}` });
}

async function planSend({ noteId, todoId, brief, runAt }) {
  const { off } = await hubSettings();
  if (off) return { ok: false, error: 'Hub sync is paused (bottom of the sidebar). Turn it on first.' };
  await hubSync(); await hubSync(); // the second run catches an edit made while the first was sending
  const r = await planFetch({ method: 'POST', body: JSON.stringify({ action: 'send', noteId, todoId, brief: brief || '', runAt: runAt || null }) });
  if (r.error) return { ok: false, error: r.error };
  if (r.task?.chatId && r.task.status === 'sent') openHubChat(r.task.chatId).catch(() => {});
  planPull().catch(() => {});
  return { ok: true, task: r.task };
}

async function planCancel({ noteId, todoId }) {
  await planFetch({ method: 'POST', body: JSON.stringify({ action: 'cancel', noteId, todoId }) });
  await planPull().catch(() => {});
  return { ok: true };
}

/** Changes for notes when no notes page is open: write them straight into the database. */
async function applyOpsInDb(ops) {
  const byNote = new Map();
  for (const o of ops) byNote.set(o.noteId, [...(byNote.get(o.noteId) || []), { ...o.op, opId: o.id }]);
  const db = await openDb();
  try {
    for (const [id, list] of byNote) {
      const n = (await wait(db.transaction('notes').objectStore('notes').get(id))) || planNewNote(id, list);
      if (!n || !applyPlanOps(n.lines, list)) continue;
      n.updated = Date.now();
      await new Promise((ok, bad) => { const tx = db.transaction('notes', 'readwrite'); tx.objectStore('notes').put(n); tx.oncomplete = ok; tx.onerror = tx.onabort = () => bad(tx.error); });
      const bus = new BroadcastChannel('outlier-notes'); bus.postMessage({ id }); bus.close();
    }
  } finally { db.close(); }
  hubSyncSoon();
}

async function notesPageOpen() {
  try {
    const ctx = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL', 'TAB', 'POPUP'] });
    return ctx.some((c) => (c.documentUrl || '').includes('/notes.html'));
  } catch { return false; }
}

// Every 3 min: collect Claude's changes (ticks, its own notes); the notes page does this itself while it's open.
chrome.alarms.create('plan-pull', { periodInMinutes: 3 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'plan-pull') return;
  if (await notesPageOpen()) return; // the open notes page collects them itself
  try {
    const { ops } = await planPull();
    if (ops.length) { await applyOpsInDb(ops); await planAck(ops.map((o) => o.id)); }
  } catch {}
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const run = (p) => { p.then(reply, (e) => reply({ ok: false, error: e?.message || String(e) })); return true; };
  switch (msg?.type) {
    case 'plan-pull': return run(planPull());
    case 'plan-ack': return run(planAck(msg.ids));
    case 'plan-send': return run(planSend(msg));
    case 'plan-cancel': return run(planCancel(msg));
    case 'plan-open-chat': return run(openHubChat(msg.chatId).then(() => ({ ok: true })));
    case 'reload-self': // the Hub's "Reload extension" button after an update (only from the Hub page)
      if (sender.origin === HUB_DEFAULT || (sender.url || '').startsWith(HUB_DEFAULT + '/')) setTimeout(() => chrome.runtime.reload(), 100);
      return;
  }
});
