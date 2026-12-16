// Notes database, shared by notes.html and background.js (which saves reels into it).
// notes: { id, title, lines, folder, updated } · folders: { id, name } · images: { id, blob, at } (also reel videos)
const wait = (r) => new Promise((ok, bad) => { r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
const INSPIRATION = { id: 'inspiration', name: 'Inspiration' }; // where "Add to Burner" saves
const STARTERS = [INSPIRATION, { id: 'products', name: 'Products' }, { id: 'ideas', name: 'Ideas' }];
const sameName = (f, g) => f.name.trim().toLowerCase() === g.name.toLowerCase();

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
  return db;
}
