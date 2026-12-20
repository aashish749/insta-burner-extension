// Hub sync: pushes notes (text + reel links, not images/videos) to the Organic Hub with the person's own key,
// so their Claude Code can read them (MCP tools list/search/read_extension_note). Runs in background.js.
// Settings live in chrome.storage.local: hubKey, hubUrl, hubState { hashes, at, error, name, count }.

const HUB_DEFAULT = 'https://organichub.agency';
const SYNC_DELAY = 4000; // after an edit, wait for typing to settle

// ---------- note → markdown ----------
function noteMarkdown(n) {
  const out = [];
  let num = 0;
  for (const l of n.lines || []) {
    const pad = l.in ? '  ' : '';
    const x = l.x || '';
    num = l.t === 'num' ? num + 1 : 0;
    switch (l.t) {
      case 'h1': out.push(`# ${x}`); break;
      case 'h2': out.push(`## ${x}`); break;
      case 'h3': out.push(`### ${x}`); break;
      case 'todo': out.push(`${pad}- [${l.c ? 'x' : ' '}] ${x}`); break;
      case 'bullet': out.push(`${pad}- ${x}`); break;
      case 'num': out.push(`${pad}${num}. ${x}`); break;
      case 'callout': out.push(`${pad}> 💡 ${x}`); break;
      case 'acc': out.push(`${pad}▸ **${x}**`); break;
      case 'img': out.push(`${pad}[image]`); break;
      case 'gal': out.push(`${pad}[gallery: ${(l.imgs || []).length} images]`); break;
      case 'hr': out.push('---'); break;
      case 'reel': out.push(`${pad}[Saved reel](${l.url || ''})`); break;
      default: out.push(pad + x);
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function hashOf(s) { // small, fast string hash (FNV-1a), enough to spot changed notes
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36) + ':' + s.length;
}

// ---------- sync ----------
let syncT = 0, running = null, again = false;

async function hubSettings() {
  const s = await chrome.storage.local.get(['hubKey', 'hubUrl', 'hubState']);
  return { key: s.hubKey || '', url: (s.hubUrl || HUB_DEFAULT).replace(/\/+$/, ''), state: s.hubState || {} };
}

async function hubFetch(url, key, init = {}) {
  const res = await fetch(url + '/api/extension/notes', {
    ...init,
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Hub answered ${res.status}`);
  return body;
}

async function readAllNotes() {
  const db = await openDb();
  try {
    const notes = await wait(db.transaction('notes').objectStore('notes').getAll());
    const folders = await wait(db.transaction('folders').objectStore('folders').getAll());
    return { notes, folders: new Map(folders.map((f) => [f.id, f.name])) };
  } finally { db.close(); }
}

/** Pushes changed notes. full = resend everything (after connecting). */
async function hubSync(full = false) {
  if (running) { again = true; return running; }
  running = (async () => {
    const { key, url, state } = await hubSettings();
    if (!key) return { ok: false, error: 'Not connected' };
    try {
      const { notes, folders } = await readAllNotes();
      const old = full ? {} : state.hashes || {};
      const hashes = {}, changed = [];
      for (const n of notes) {
        const empty = !(n.title || '').trim() && (n.lines || []).every((l) => l.t === 'text' && !(l.x || '').trim());
        if (empty) continue;
        const item = {
          id: n.id,
          title: (n.title || '').trim() || (n.lines || []).find((l) => (l.x || '').trim())?.x.trim().slice(0, 80) || 'Untitled',
          folder: folders.get(n.folder) || '',
          markdown: noteMarkdown(n),
          links: (n.lines || []).filter((l) => l.t === 'reel' && l.url).map((l) => l.url),
          images: (n.lines || []).reduce((s, l) => s + (l.imgs || []).length, 0),
          updated: n.updated || Date.now(),
        };
        const h = hashOf(JSON.stringify([item.title, item.folder, item.markdown, item.links, item.images]));
        hashes[n.id] = h;
        if (old[n.id] !== h) changed.push(item);
      }
      const keep = Object.keys(hashes);
      const gone = Object.keys(old).some((id) => !(id in hashes));
      if (changed.length || gone || full) {
        const batches = []; // keep each request small (Vercel caps a request at ~4 MB)
        for (let i = 0; i < changed.length; i += 25) batches.push(changed.slice(i, i + 25));
        if (!batches.length) batches.push([]);
        for (let b = 0; b < batches.length; b++) {
          const last = b === batches.length - 1; // the full id list goes last, so deletions happen after the upserts
          await hubFetch(url, key, { method: 'POST', body: JSON.stringify({ notes: batches[b], keep: last ? keep : undefined }) });
        }
      }
      await chrome.storage.local.set({ hubState: { ...state, hashes, at: Date.now(), error: '', count: keep.length } });
      return { ok: true, sent: changed.length, count: keep.length };
    } catch (e) {
      const error = e?.message || String(e);
      await chrome.storage.local.set({ hubState: { ...state, error, failedAt: Date.now() } });
      return { ok: false, error };
    }
  })();
  try { return await running; } finally {
    running = null;
    if (again) { again = false; hubSyncSoon(); }
  }
}

function hubSyncSoon() { clearTimeout(syncT); syncT = setTimeout(() => hubSync(), SYNC_DELAY); }

/** Checks a key with the Hub, then saves it and sends every note. */
async function hubConnect(rawKey, rawUrl) {
  const key = (String(rawKey || '').match(/ohk_[A-Za-z0-9_-]+/) || [])[0]; // the whole "Connect Claude Code" command works too
  if (!key) return { ok: false, error: 'No Hub key found. It starts with ohk_' };
  const url = (rawUrl || HUB_DEFAULT).trim().replace(/\/+$/, '');
  try {
    const me = await hubFetch(url, key);
    await chrome.storage.local.set({ hubKey: key, hubUrl: url, hubState: { name: me.name } });
    const r = await hubSync(true);
    return r.ok ? { ok: true, name: me.name, count: r.count } : r;
  } catch (e) { return { ok: false, error: e?.message || String(e) }; }
}

async function hubDisconnect() {
  await chrome.storage.local.remove(['hubKey', 'hubState']);
  return { ok: true };
}

// Edits in any notes window → sync a few seconds later. Every 5 min as a safety net.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'hub-sync-soon') { hubSyncSoon(); return; }
  if (msg?.type === 'hub-sync-now') { hubSync(!!msg.full).then(reply); return true; }
  if (msg?.type === 'hub-connect') { hubConnect(msg.key, msg.url).then(reply); return true; }
  if (msg?.type === 'hub-disconnect') { hubDisconnect().then(reply); return true; }
});
chrome.alarms?.create('hub-sync', { periodInMinutes: 5 });
chrome.alarms?.onAlarm.addListener((a) => { if (a.name === 'hub-sync') hubSync(); });
chrome.runtime.onStartup.addListener(() => hubSync());
