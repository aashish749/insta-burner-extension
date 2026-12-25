// Notes database, shared by notes.html and background.js (which saves reels into it).
// notes: { id, title, lines, folder, updated } · folders: { id, name } · images: { id, blob, at } (also reel videos)
const wait = (r) => new Promise((ok, bad) => { r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
const INSPIRATION = { id: 'inspiration', name: 'Inspiration' }; // where "Add to Burner" saves
const STARTERS = [INSPIRATION, { id: 'products', name: 'Products' }, { id: 'ideas', name: 'Ideas' }];
const sameName = (f, g) => f.name.trim().toLowerCase() === g.name.toLowerCase();
// Claude's own space (can't be deleted or renamed): Claude writes its plans and progress here from the Hub chat.
// Fixed ids, the same in every browser, so the Hub can write to them before they ever synced.
const CLAUDE_FOLDERS = [{ id: 'claude-work', name: 'Claude Work', locked: 1 }, { id: 'claude', name: 'Claude', locked: 1 }];
const CLAUDE_NOTE = { id: 'claude-work', title: 'Claude Work', folder: null, locked: 1 };
const LOCKED = new Set(['claude-work', 'claude']);
const isLocked = (x) => !!x && LOCKED.has(x.id);

async function openDb() {
  const r = indexedDB.open('outlier-notes', 3);
  r.onupgradeneeded = () => {
    for (const s of ['notes', 'images', 'folders']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' });
    // Starter folders are added once, so deleting one sticks.
    const folders = r.transaction.objectStore('folders'), all = folders.getAll();
    all.onsuccess = () => { for (const s of STARTERS) if (!all.result.some((f) => sameName(f, s))) folders.put(s); };
  };
  const db = await wait(r);
  db.onversionchange = () => db.close();
  await ensureClaudeSpace(db).catch(() => {});
  return db;
}

let claudeSpaceOk = false;
async function ensureClaudeSpace(db) { // puts the locked note + folders back if they're missing (once per page)
  if (claudeSpaceOk) return;
  const [folders, note] = await Promise.all([
    wait(db.transaction('folders').objectStore('folders').getAll()),
    wait(db.transaction('notes').objectStore('notes').get(CLAUDE_NOTE.id)),
  ]);
  const missing = CLAUDE_FOLDERS.filter((f) => !folders.some((g) => g.id === f.id));
  if (missing.length || !note) {
    await new Promise((ok, bad) => {
      const tx = db.transaction(['folders', 'notes'], 'readwrite');
      for (const f of missing) tx.objectStore('folders').put(f);
      if (!note) tx.objectStore('notes').put({ ...CLAUDE_NOTE, updated: Date.now(), lines: [
        { t: 'text', x: 'Claude writes its plans and progress here and ticks them off as it works. ⏳ = waiting on something · ❓ = needs your decision.', in: 0 },
        { t: 'text', x: '', in: 0 },
      ] });
      tx.oncomplete = ok; tx.onerror = tx.onabort = () => bad(tx.error);
    });
  }
  claudeSpaceOk = true;
}
