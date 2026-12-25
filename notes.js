// Notes. A note is a flat list of lines: { t: type, x: text, c: checked, shut: accordion closed,
// in: inside the accordion above, imgs: [image ids], url: link of a saved reel, d: indent (sub-to-dos, Tab / Shift+Tab),
// id: a to-do's stable id (the Hub and Claude refer to it), b: its brief for Claude, op: added by Claude (Hub op id) }. The browser only handles plain typing;
// everything that adds, removes or joins lines goes through the model below and re-renders.

const $ = (id) => document.getElementById(id);
const ed = $('ed'), titleEl = $('title'), menu = $('menu');
const uid = () => crypto.randomUUID();

const BLOCKS = [
  ['text', 'Text', 'T', 'paragraph'],
  ['h1', 'Heading 1', 'H1', 'h1'],
  ['h2', 'Heading 2', 'H2', 'h2'],
  ['h3', 'Heading 3', 'H3', 'h3'],
  ['todo', 'To-do list', '☑', 'todo,to do,checklist,list'],
  ['bullet', 'Bulleted list', '•', 'list'],
  ['num', 'Numbered list', '1.', 'list'],
  ['callout', 'Callout', '💡', ''],
  ['acc', 'Accordion', '▾', 'toggle'],
  ['img', 'Image', '▣', 'photo,picture'],
  ['gal', 'Gallery', '▦', 'photos,images'],
  ['hr', 'Divider', '—', 'line,hr'],
];
const TYPES = new Set([...BLOCKS.map((b) => b[0]), 'reel']); // reel: only made by "Add to Burner"
const PH = { text: 'Type / for blocks', h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', todo: 'To-do', bullet: 'List', num: 'List', callout: 'Callout', acc: 'Accordion' };
const isMedia = (l) => l.t === 'img' || l.t === 'gal' || l.t === 'hr' || l.t === 'reel';
const isList = (l) => l.t === 'todo' || l.t === 'bullet' || l.t === 'num';
const len = (l) => (isMedia(l) ? 1 : l.x.length);
const line = (t = 'text', x = '', inside = 0) => ({ t, x, in: inside });
const sib = (l, x) => ({ ...line(isList(l) ? l.t : 'text', x, inner(l)), ...(l.d ? { d: l.d } : {}) }); // next line keeps the indent
const MAX_D = 4;

// ---------- storage (IndexedDB, this computer only) ----------
let db;
const store = (name, mode) => db.transaction(name, mode).objectStore(name);
const write = (name, fn) => new Promise((ok, bad) => {
  const tx = db.transaction(name, 'readwrite');
  fn(tx.objectStore(name));
  tx.oncomplete = ok; tx.onerror = tx.onabort = () => bad(tx.error);
});

const bus = new BroadcastChannel('outlier-notes'); // keeps sidebars in other windows up to date
const hubSoon = () => { try { chrome.runtime.sendMessage({ type: 'hub-sync-soon' }).catch(() => {}); } catch {} }; // hub-sync.js pushes changes to the Hub
const _post = bus.postMessage.bind(bus); bus.postMessage = (m) => { _post(m); hubSoon(); };
let note = null, lines = [], saveT = 0, dirty = false;

function changed() { dirty = true; clearTimeout(saveT); saveT = setTimeout(save, 250); }
async function save() {
  clearTimeout(saveT);
  if (!dirty || !note) return true;
  dirty = false;
  const n = note;
  n.title = titleEl.value; n.lines = lines; n.updated = Date.now();
  try { await write('notes', (s) => s.put(n)); bus.postMessage({ id: n.id }); return true; }
  catch (e) { dirty = true; toast('Couldn’t save: ' + (e?.message || 'storage error')); return false; }
}
addEventListener('pagehide', save);
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
beforePanelSwitch = save;

bus.onmessage = async ({ data }) => {
  drawList(); fillWhere();
  if (!note || data.id !== note.id) return;
  if (data.deleted) return openLatest();
  if (!dirty && !document.hasFocus()) {
    const n = await wait(store('notes').get(note.id));
    if (n && !dirty && note?.id === n.id) load(n);
  }
};

// Deletes images no note uses any more. A day's grace keeps undo and cut/paste safe.
async function cleanImages() {
  const used = new Set((await wait(store('notes').getAll())).flatMap((n) => n.lines.flatMap((l) => l.imgs || [])));
  await write('images', (s) => {
    s.openCursor().onsuccess = (e) => {
      const c = e.target.result;
      if (!c) return;
      if (!used.has(c.value.id) && Date.now() - c.value.at > 864e5) c.delete();
      c.continue();
    };
  });
}

let toastT;
function toast(msg) {
  $('toast').textContent = msg; $('toast').hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

// ---------- sidebar: folders with their notes, then loose notes ----------
// A note has a folder id. If that folder is gone, the note simply shows as a loose one.
const ICONS = {
  folder: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 5h6.5l2 2.5H21V19H3z"/></svg>',
  open: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 19V5h6.5l2 2.5H19V11M3 19l3-8h16l-3 8z"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6 3h8l5 5v13H6zM14 3v5h5"/></svg>',
  reel: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 20l1-5L16 4l4 4L9 19z"/></svg>',
  bin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
};
const list = $('list'), search = $('search');
search.oninput = () => drawList();
search.onkeydown = (e) => { if (e.key === 'Escape' && search.value) { e.stopPropagation(); search.value = ''; drawList(); } };
let listJob = 0, shutFolders = new Set(); // folders show their notes unless you fold them
try { shutFolders = new Set(JSON.parse(localStorage.shutFolders)); } catch {}
const unfold = (id, on) => { shutFolders[on ? 'delete' : 'add'](id); localStorage.shutFolders = JSON.stringify([...shutFolders]); };
const getFolders = async () => (await wait(store('folders').getAll())).sort((p, q) => p.name.localeCompare(q.name));
const getNotes = async () => (await wait(store('notes').getAll())).sort((p, q) => q.updated - p.updated);

// Opens when the mouse rests on the header button, closes once it leaves the button and the sidebar.
// A click pins it instead: it stays open, pushes the note to the right and can be resized by dragging its edge.
const drawerOpen = () => document.body.classList.contains('drawer');
const pinned = () => document.body.classList.contains('pinned');
let wantDrawer = false, overDrawer = false, draggingNote = false, hoverT = 0;
async function setDrawer(on) {
  if (!on && pinned()) return; // a pinned sidebar only closes by clicking the button again
  wantDrawer = on;
  clearTimeout(hoverT);
  if (on && !drawerOpen()) { closeMenu(); await save(); await drawList(); }
  if (wantDrawer !== on) return; // changed while loading
  document.body.classList.toggle('drawer', on);
  $('drawer').inert = !on;
  $('toggle').ariaExpanded = String(on);
}
function setPinned(on) {
  document.body.classList.toggle('pinned', on);
  localStorage.drawerPinned = on ? '1' : '';
  $('toggle').title = on ? 'Unpin sidebar' : 'Folders & notes (click to pin)';
  $('toggle').ariaPressed = String(on);
  setDrawer(on);
}
function closeSoon() { // the short wait lets the mouse cross from the button to the sidebar
  clearTimeout(hoverT);
  hoverT = setTimeout(() => { if (!overDrawer && !draggingNote && !list.querySelector('input') && document.activeElement !== search) setDrawer(false); }, 250);
}
for (const el of [$('toggle'), $('drawer')]) {
  el.onmouseenter = () => {
    overDrawer = true;
    clearTimeout(hoverT);
    if (el === $('toggle')) hoverT = setTimeout(() => setDrawer(true), 80);
  };
  el.onmouseleave = () => { overDrawer = false; closeSoon(); };
}
$('toggle').onclick = () => setPinned(!pinned());
// pinned width: drag the sidebar's right edge, remembered for next time
const setWidth = (w) => { w = Math.round(Math.max(180, Math.min(w, innerWidth - 240))); document.body.style.setProperty('--dw', w + 'px'); return w; };
if (+localStorage.drawerWidth) setWidth(+localStorage.drawerWidth);
$('grip').onpointerdown = (e) => {
  e.preventDefault();
  $('grip').setPointerCapture(e.pointerId);
  document.body.classList.add('resizing');
  $('grip').onpointermove = (m) => setWidth(m.clientX);
  $('grip').onpointerup = $('grip').onpointercancel = (u) => {
    $('grip').onpointermove = $('grip').onpointerup = $('grip').onpointercancel = null;
    document.body.classList.remove('resizing');
    localStorage.drawerWidth = setWidth(u.clientX);
  };
};
$('grip').ondblclick = () => { localStorage.drawerWidth = ''; document.body.style.removeProperty('--dw'); };
addEventListener('resize', () => { if (+localStorage.drawerWidth) setWidth(+localStorage.drawerWidth); });
$('shade').onclick = () => setDrawer(false);
list.addEventListener('dragstart', () => { draggingNote = true; });
for (const t of ['drop', 'dragend']) document.addEventListener(t, () => { if (draggingNote) { draggingNote = false; overDrawer = $('drawer').matches(':hover'); closeSoon(); } }, true);

async function drawList() {
  const job = ++listJob, [folders, notes] = await Promise.all([getFolders(), getNotes()]);
  if (job !== listJob || list.querySelector('input')) return; // don't interrupt typing a folder name
  const q = search.value.trim().toLowerCase();
  if (q) { // searching: one flat list of matching notes (title, text, reel link), newest first
    const words = q.split(/\s+/);
    const hits = notes.filter((n) => {
      const hay = [n.title, ...n.lines.map((l) => l.x || ''), ...n.lines.map((l) => l.url || '')].join(' ').toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    list.replaceChildren(...(hits.length ? hits.map((n) => noteRow(n, null)) : [Object.assign(document.createElement('p'), { className: 'none', textContent: 'No notes found' })]));
    return;
  }
  const known = new Set(folders.map((f) => f.id)), rows = [];
  for (const f of folders) {
    const inside = notes.filter((n) => n.folder === f.id);
    rows.push(folderRow(f, inside.length));
    if (shutFolders.has(f.id)) continue;
    if (inside.length) rows.push(...inside.map((n) => noteRow(n, f.id)));
    else rows.push(Object.assign(document.createElement('p'), { className: 'none', textContent: 'Empty' }));
  }
  list.replaceChildren(...rows, ...notes.filter((n) => !known.has(n.folder)).map((n) => noteRow(n, null)));
}
function row(icon, name, onOpen) {
  const el = document.createElement('div');
  el.className = 'row';
  el.innerHTML = `<button class="open">${icon}<span></span></button>`;
  el.querySelector('span').textContent = el.firstChild.title = name;
  el.firstChild.onclick = onOpen;
  return el;
}
function act(html, label, fn) {
  const b = button('act', '', label);
  b.innerHTML = html; b.onclick = fn;
  return b;
}
function bin(el, label, del) { // first click asks, second deletes
  const b = act(ICONS.bin, label, () => {
    if (b.classList.contains('sure')) return del();
    b.classList.add('sure'); b.textContent = 'Delete?';
  });
  b.onblur = el.onmouseleave = () => { b.classList.remove('sure'); b.innerHTML = ICONS.bin; };
  return b;
}
function dropInto(el, folderId) {
  const ours = (e) => e.dataTransfer.types.includes('x-outlier/note');
  el.ondragover = (e) => { if (ours(e)) { e.preventDefault(); el.classList.add('over'); } };
  el.ondragleave = () => el.classList.remove('over');
  el.ondrop = async (e) => {
    if (!ours(e)) return;
    e.preventDefault(); el.classList.remove('over');
    const id = e.dataTransfer.getData('x-outlier/note');
    if (note?.id === id) { note.folder = folderId; changed(); await save(); fillWhere(); }
    else {
      const n = await wait(store('notes').get(id));
      if (n) { n.folder = folderId; await write('notes', (s) => s.put(n)); bus.postMessage({ id }); }
    }
    if (folderId) unfold(folderId, true);
    drawList();
  };
}
function noteRow(n, folderId) {
  const name = n.title.trim() || n.lines.find((l) => l.x?.trim())?.x.trim() || 'Untitled';
  const el = row(n.lines.some((l) => l.t === 'reel') ? ICONS.reel : ICONS.note, name, () => openNote(n.id));
  el.classList.toggle('sub', !!folderId);
  el.classList.toggle('on', n.id === note?.id);
  el.draggable = true;
  el.ondragstart = (e) => e.dataTransfer.setData('x-outlier/note', n.id);
  dropInto(el, folderId);
  if (isLocked(n)) { el.classList.add('locked'); el.title = 'Claude’s space: can’t be deleted'; return el; }
  el.append(bin(el, 'Delete note', async () => {
    if (n.id === note?.id) { dirty = false; clearTimeout(saveT); }
    await write('notes', (s) => s.delete(n.id));
    bus.postMessage({ id: n.id, deleted: true });
    if (n.id === note?.id) await openLatest();
    drawList();
  }));
  return el;
}
function folderRow(f, count) {
  const isOpen = !shutFolders.has(f.id);
  const el = row(isOpen ? ICONS.open : ICONS.folder, f.name || 'Untitled folder', () => { unfold(f.id, !isOpen); drawList(); });
  el.classList.add('folder');
  el.firstChild.ariaExpanded = String(isOpen);
  if (count) el.firstChild.append(Object.assign(document.createElement('small'), { textContent: count }));
  dropInto(el, f.id);
  if (isLocked(f)) { // Claude's folders: new notes yes, rename / delete no
    el.classList.add('locked'); el.title = 'Claude’s space: can’t be deleted';
    el.append(act('+', 'New note in this folder', () => newNote(f.id)));
    return el;
  }
  el.append(
    act('+', 'New note in this folder', () => newNote(f.id)),
    act(ICONS.pen, 'Rename folder', () => nameFolder(f, el)),
    bin(el, 'Delete folder (keeps its notes)', async () => {
      await write('folders', (s) => s.delete(f.id));
      bus.postMessage({});
      if (count) toast('Folder deleted. Its notes are still in the list.');
      drawList(); fillWhere();
    }),
  );
  return el;
}
function nameFolder(f, el) { // types a name in place of row el; Esc or an empty name changes nothing
  const box = document.createElement('div'), input = document.createElement('input');
  box.className = 'row';
  input.value = f.name; input.placeholder = 'Folder name'; input.ariaLabel = 'Folder name';
  box.append(input);
  if (el) el.replaceWith(box); else list.prepend(box);
  let done = false;
  const finish = async (keep) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    box.remove();
    if (keep && name && name !== f.name) { await write('folders', (s) => s.put({ ...f, name })); bus.postMessage({}); fillWhere(); }
    drawList();
    if (!overDrawer) closeSoon();
  };
  input.onblur = () => finish(true);
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
  };
  input.focus(); input.select();
}
$('addFolder').onclick = () => { if (!list.querySelector('input')) nameFolder({ id: uid(), name: '' }); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawerOpen()) setDrawer(false); });

// Folder picker in the header.
async function fillWhere() {
  const folders = await getFolders();
  if (!note) return;
  $('where').replaceChildren(new Option('No folder', ''), ...folders.map((f) => new Option(f.name || 'Untitled folder', f.id)));
  $('where').value = folders.some((f) => f.id === note.folder) ? note.folder : '';
  $('where').hidden = !folders.length;
}
$('where').onchange = () => { note.folder = $('where').value || null; changed(); };

// ---------- opening notes ----------
function load(n) {
  note = n; dirty = false; clearTimeout(saveT);
  lines = n.lines; undo = []; redo = []; lastMark = 0;
  titleEl.value = n.title;
  titleEl.readOnly = isLocked(n); // the Claude Work note keeps its name
  localStorage.lastNote = n.id;
  closeMenu(); render(); fillWhere();
}
const blankNote = (folder) => ({ id: uid(), title: '', lines: [line()], folder, updated: Date.now() }); // stored on the first edit
async function leave() { // saves the open note, or drops it if nothing was ever written in it
  if (!(await save())) return false;
  if (note && !titleEl.value.trim() && lines.every((l) => l.t === 'text' && !l.x.trim())) {
    const { id } = note;
    await write('notes', (s) => s.delete(id));
  }
  return true;
}
async function openNote(id) {
  search.blur(); // the sidebar may close again once a note is picked
  if (id !== note?.id) {
    if (!(await leave())) return;
    const n = await wait(store('notes').get(id));
    if (!n) return drawList();
    load(n); scrollTo(0, 0);
  }
  if (overDrawer || pinned()) drawList(); else setDrawer(false); // with the mouse, it closes when you move away
}
async function newNote(folder) {
  if (!(await leave())) return;
  if (folder) unfold(folder, true);
  load(blankNote(folder)); setDrawer(false); scrollTo(0, 0);
  titleEl.focus();
}
async function openLatest() { load((await getNotes())[0] || blankNote(null)); }
$('add').onclick = () => newNote(null);
titleEl.oninput = changed;
titleEl.onkeydown = (e) => {
  if (e.isComposing || (e.key !== 'Enter' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  if (e.key === 'Enter' && (isMedia(lines[0]) || lines[0].x)) { mark(); lines.unshift(line()); commit(0, 0); } else caret(0, 0);
};

// ---------- render ----------
const urls = new Map(); // image id → object URL
async function showImg(img, id) { // img or video
  if (!urls.has(id)) urls.set(id, wait(store('images').get(id)).then((r) => (r ? URL.createObjectURL(r.blob) : null)));
  const url = await urls.get(id);
  if (url) img.src = url; else img.alt = 'Image missing';
}
const button = (cls, text, label) => Object.assign(document.createElement('button'), { className: cls, textContent: text, title: label, ariaLabel: label });
function pic(id) {
  const el = document.createElement('div'), img = document.createElement('img');
  el.className = 'pic'; el.dataset.id = id; img.alt = ''; img.draggable = false;
  showImg(img, id);
  el.append(img, button('x', '×', 'Remove image'));
  return el;
}
function mediaEl(l) {
  const el = document.createElement('div');
  el.contentEditable = 'false';
  if (l.t === 'hr') el.append(document.createElement('hr'));
  else if (l.t === 'img') el.append(pic(l.imgs[0]));
  else if (l.t === 'reel') {
    const v = document.createElement('video'), a = document.createElement('a');
    v.controls = v.playsInline = true; v.preload = 'metadata';
    showImg(v, l.imgs[0]);
    a.href = l.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Open on Instagram ↗';
    const links = document.createElement('div');
    links.className = 'links';
    links.append(a, linkBtn('Copy link', () => copyLink(l.url)), linkBtn('Open in editor ✂', () => openInEditor(l)));
    el.append(v, links);
  }
  else {
    const g = document.createElement('div');
    g.className = 'grid';
    g.append(...l.imgs.map(pic), button('more', '+', 'Add images'));
    el.append(g);
  }
  return el;
}
function linkBtn(text, fn) {
  const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text });
  b.onclick = fn;
  return b;
}
async function copyLink(url) {
  try { await navigator.clipboard.writeText(url); toast('Link copied'); }
  catch { toast('Couldn’t copy the link'); }
}
// Opens the saved reel video in the trim editor (same side panel / window), straight from the notes database.
async function openInEditor(l) {
  if ((await save()) === false) return;
  const code = (l.url.match(/\/(?:reel|p)\/([^/?#]+)/) || [])[1] || 'reel';
  const user = (titleEl.value.match(/^@([\w.]+)/) || [])[1] || 'reel';
  try {
    await chrome.storage.session.set({ clip: { blob: l.imgs[0], name: `${user}-${code}`, at: Date.now() } });
    const win = (await chrome.windows.getCurrent()).id;
    await chrome.storage.session.set({ ['panel:' + win]: { page: 'editor.html', at: Date.now() } });
  } catch (e) { toast('Couldn’t open the editor: ' + (e?.message || 'error')); }
}
function placeholder(el, l) {
  if (!isMedia(l) && !l.x) el.dataset.ph = l.t === 'text' && l.in ? 'Inside the accordion' : PH[l.t];
  else delete el.dataset.ph;
}
let newIds = false;
function tidy() {
  let open = false;
  const ids = new Set();
  for (const l of lines) {
    if (l.t === 'acc') { l.in = 0; open = true; } else if (!l.in) open = false; else if (!open) l.in = 0;
    if (l.t === 'todo') { if (!l.id || ids.has(l.id)) { l.id = shortId(); newIds = true; } ids.add(l.id); }
  }
  if (!lines.length || isMedia(lines.at(-1))) lines.push(line()); // always somewhere to type
}
function render() {
  tidy();
  if (newIds) { newIds = false; if (note) changed(); } // stable ids for to-dos (saved with the note)
  // Reuse image elements so they don't flicker on every Enter.
  const old = new Map();
  for (const el of ed.children) if (el.dataset.key) old.set(el.dataset.key, el);
  let shut = false, n = 0, prev = null;
  const next = lines.map((l) => {
    let el;
    if (isMedia(l)) {
      const key = l.t + (l.imgs || []).join();
      el = old.get(key) || mediaEl(l);
      old.delete(key);
      el.dataset.key = key;
    } else {
      el = document.createElement('div');
      if (l.x) withLinks(el, l.x);
      if (!l.x || l.x.endsWith('\n')) el.append(document.createElement('br'));
    }
    el.className = 'ln'; el.dataset.t = l.t;
    if (l.d) el.dataset.d = l.d; else delete el.dataset.d;
    if (l.t === 'acc') shut = !!l.shut; else if (!l.in) shut = false;
    if (l.in) { el.dataset.in = 1; el.classList.toggle('gone', shut); } else delete el.dataset.in;
    if (l.t === 'todo' && l.c) el.dataset.c = 1;
    if (l.t === 'acc' && l.shut) el.dataset.shut = 1;
    if (l.t === 'num') { n = prev?.t === 'num' && !prev.in === !l.in ? n + 1 : 1; el.dataset.n = n; }
    placeholder(el, l);
    prev = l;
    return el;
  });
  // Leave reused elements in place: taking a <video> out of the page, even briefly, pauses it.
  const keep = new Set(next);
  for (const el of [...ed.children]) if (!keep.has(el)) el.remove();
  let at = ed.firstChild;
  for (const el of next) if (el === at) at = at.nextSibling; else ed.insertBefore(el, at);
  paintBadges();
}

// Links in text are real links: a click opens them in a new tab (the text stays plain text in the note).
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+[^\s<>"'.,;:!?)\]}]/gi;
function withLinks(el, x) {
  let at = 0;
  for (const m of x.matchAll(URL_RE)) {
    if (m.index > at) el.append(x.slice(at, m.index));
    const a = document.createElement('a');
    a.className = 'lnk'; a.textContent = m[0]; a.href = /^www\./i.test(m[0]) ? 'https://' + m[0] : m[0];
    a.target = '_blank'; a.rel = 'noopener';
    el.append(a);
    at = m.index + m[0].length;
  }
  if (at < x.length) el.append(x.slice(at));
}

// A to-do's job from the Hub ("Send to Claude"): a small badge after its text (CSS ::after, not part of the text).
let planInfo = new Map(); // to-do id → { status, runAt, chatId, lastNote } for the open note (plan-ui.js fills it)
function badgeText(j) {
  if (j.status === 'scheduled' && j.runAt) {
    const d = new Date(j.runAt), today = d.toDateString() === new Date().toDateString();
    return '⏰ ' + (today ? '' : d.toLocaleDateString([], { weekday: 'short' }) + ' ') + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return { sent: '● Claude on it', needs_you: '? needs you', done: '✓ Claude done' }[j.status] || '';
}
function paintBadges() {
  [...ed.children].forEach((el, i) => {
    const l = lines[i], j = l?.t === 'todo' && l.id && planInfo.get(l.id), b = j ? badgeText(j) : '';
    if (b) { el.dataset.badge = b; el.dataset.job = j.status; } else { delete el.dataset.badge; delete el.dataset.job; }
  });
}

// ---------- caret & selection: positions are [line, offset]; an image/divider has length 1 ----------
function pos(node, off, end) {
  if (node === ed) return off < lines.length ? [off, 0] : [lines.length - 1, len(lines.at(-1))];
  let el = node;
  while (el && el.parentNode !== ed) el = el.parentNode;
  const i = el ? [...ed.children].indexOf(el) : -1;
  if (i < 0 || !lines[i]) return null;
  if (isMedia(lines[i])) return [i, end ? 1 : 0];
  const r = document.createRange();
  r.setStart(el, 0); r.setEnd(node, off);
  return [i, Math.min(r.toString().length, len(lines[i]))];
}
function span(r) {
  if (!r) return null;
  const a = pos(r.startContainer, r.startOffset, false);
  const collapsed = r.startContainer === r.endContainer && r.startOffset === r.endOffset;
  let b = collapsed ? a : pos(r.endContainer, r.endOffset, true);
  if (!a || !b) return null;
  if (b[0] > a[0] && b[1] === 0) b = [b[0] - 1, len(lines[b[0] - 1])]; // e.g. triple-click
  return { a, b, empty: a[0] === b[0] && a[1] === b[1] };
}
function sel() {
  const s = getSelection();
  return s.rangeCount && ed.contains(s.anchorNode) ? span(s.getRangeAt(0)) : null;
}
function textAt(el, o) { // [text node, offset] for character offset o in a line (links make several text nodes)
  const nodes = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) nodes.push(n);
  const inLink = (n) => !!n.parentNode.closest?.('a');
  for (let k = 0; k < nodes.length; k++) {
    const n = nodes[k];
    if (o < n.length) return [n, o];
    if (o === n.length) { // on the border of two nodes: stay out of links, so typing doesn't grow a link
      const next = nodes[k + 1];
      return next && inLink(n) && !inLink(next) ? [next, 0] : [n, o];
    }
    o -= n.length;
  }
  const last = nodes.at(-1);
  return last ? [last, last.length] : [el, 0];
}
function caret(i, o) {
  const el = ed.children[i], r = document.createRange();
  if (!el) return;
  ed.focus({ preventScroll: true });
  if (isMedia(lines[i])) r.selectNode(el);
  else r.setStart(...textAt(el, o));
  const s = getSelection();
  s.removeAllRanges(); s.addRange(r);
  el.scrollIntoView({ block: 'nearest' });
}
document.addEventListener('selectionchange', () => {
  if (!note) return;
  const s = sel();
  [...ed.children].forEach((el, i) => {
    el.classList.toggle('cur', !!s?.empty && s.a[0] === i);
    el.classList.toggle('sel', !!s && !s.empty && !!lines[i] && isMedia(lines[i]) && i >= s.a[0] && i <= s.b[0]);
  });
  if (!menu.hidden && !slash()) closeMenu();
});
function commit(i, o) { render(); caret(i, o); changed(); }

// ---------- undo ----------
let undo = [], redo = [], lastMark = 0;
const snap = () => ({ lines: structuredClone(lines), at: sel()?.a || [0, 0] });
function mark(typing) {
  const now = Date.now(), join = typing && now - lastMark < 800;
  lastMark = typing ? now : 0;
  if (join) return;
  undo.push(snap()); redo = [];
  if (undo.length > 100) undo.shift();
}
function travel(from, to) {
  if (!from.length) return;
  to.push(snap());
  const s = from.pop();
  lines = s.lines; lastMark = 0;
  closeMenu(); commit(...s.at);
}

// ---------- edits ----------
const inner = (l) => (l.t === 'acc' ? (l.shut ? 0 : 1) : l.in || 0); // does a line added after l belong in the accordion?
const after = (i) => { // where a line added after i goes (past a closed accordion's hidden lines)
  let k = i + 1;
  if (lines[i].t === 'acc' && lines[i].shut) while (lines[k]?.in) k++;
  return k;
};
// Removes a range. keep: leave an empty line where an image was, so typed text has a place to go.
function cut({ a: [i, o], b: [j, p] }, keep) {
  const A = lines[i], B = lines[j];
  if (!isMedia(A)) {
    A.x = A.x.slice(0, o) + (isMedia(B) ? '' : B.x.slice(p));
    lines.splice(i + 1, j - i);
    return [i, o];
  }
  if (isMedia(B)) lines.splice(i, j - i + 1);
  else { B.x = B.x.slice(p); lines.splice(i, j - i); }
  if (isMedia(B) && (keep || !lines[i] || isMedia(lines[i]))) lines.splice(i, 0, line('text', '', A.in));
  return [i, 0];
}
function insert(s, text) {
  let [i, o] = s.empty ? s.a : cut(s, true);
  if (isMedia(lines[i])) { lines.splice(i + 1, 0, line('text', '', lines[i].in)); i++; o = 0; }
  const parts = text.replace(/\r\n?/g, '\n').split('\n'), l = lines[i], rest = l.x.slice(o);
  l.x = l.x.slice(0, o) + parts[0];
  if (parts.length === 1) { l.x += rest; return commit(i, o + text.length); }
  const add = parts.slice(1).map((x) => sib(l, x));
  const end = add.at(-1).x.length, k = after(i);
  add.at(-1).x += rest;
  lines.splice(k, 0, ...add);
  commit(k + add.length - 1, end);
}
function enter(s) {
  const [i, o] = s.empty ? s.a : cut(s, true), l = lines[i];
  if (isMedia(l)) { lines.splice(i + 1, 0, line('text', '', l.in)); return commit(i + 1, 0); }
  if (!l.x && l.d) { l.d--; if (!l.d) delete l.d; return commit(i, 0); } // empty sub-to-do: step out one level
  if (!l.x && l.t !== 'text' && l.t !== 'acc') { l.t = 'text'; return commit(i, 0); }
  if (!l.x && l.in && !lines[i + 1]?.in) { l.in = 0; return commit(i, 0); } // leave the accordion
  if (!o && l.x) { lines.splice(i, 0, { ...line(isList(l) ? l.t : 'text', '', l.in), ...(l.d ? { d: l.d } : {}) }); return commit(i + 1, 0); }
  const k = after(i);
  lines.splice(k, 0, sib(l, l.x.slice(o)));
  l.x = l.x.slice(0, o);
  commit(k, 0);
}
function joinBack(i) { // Backspace at the start of line i
  const l = lines[i], p = lines[i - 1];
  if (l.d && isList(l)) { l.d--; if (!l.d) delete l.d; return commit(i, 0); } // sub-to-do: step out one level first
  if (l.t !== 'text') { l.t = 'text'; return commit(i, 0); }
  if (l.in && !lines[i + 1]?.in) { l.in = 0; return commit(i, 0); }
  if (!p) return;
  if (isMedia(p)) {
    if (!l.x && i < lines.length - 1) lines.splice(i, 1);
    reveal(i - 1);
    return commit(i - 1, 0);
  }
  reveal(i - 1);
  const o = p.x.length;
  p.x += l.x; lines.splice(i, 1);
  commit(i - 1, o);
}
function joinNext(i) { // Delete at the end of line i
  const l = lines[i], n = lines[i + 1];
  if (!n) return;
  if (l.t === 'acc') l.shut = 0;
  if (isMedia(n)) return commit(i + 1, 0);
  const o = l.x.length;
  l.x += n.x; lines.splice(i + 1, 1);
  commit(i, o);
}
function reveal(i) { if (lines[i].in) { while (lines[i].t !== 'acc') i--; lines[i].shut = 0; } }

ed.addEventListener('beforeinput', (e) => {
  const t = e.inputType;
  if (e.isComposing || t === 'insertCompositionText') return; // can't be cancelled; synced on input
  if (t === 'historyUndo' || t === 'historyRedo') { e.preventDefault(); return t === 'historyUndo' ? travel(undo, redo) : travel(redo, undo); }
  const s = sel();
  if (!s) return e.preventDefault();
  if (t === 'insertText' || t === 'insertReplacementText') {
    const same = s.a[0] === s.b[0] && !isMedia(lines[s.a[0]]);
    mark(same);
    if (same) return; // plain typing: let the browser do it
    e.preventDefault();
    return insert(s, e.data || '');
  }
  e.preventDefault(); // everything else is ours (formatting shortcuts like ⌘B do nothing)
  if (t === 'insertParagraph') { mark(); enter(s); }
  else if (t === 'insertLineBreak') {
    mark();
    const [i, o] = s.empty ? s.a : cut(s, true);
    if (isMedia(lines[i])) return enter({ a: [i, o], empty: true });
    lines[i].x = lines[i].x.slice(0, o) + '\n' + lines[i].x.slice(o);
    commit(i, o + 1);
  } else if (t.startsWith('delete')) {
    if (!s.empty) { mark(); return commit(...cut(s)); }
    const [i, o] = s.a, fwd = t.endsWith('Forward');
    if (isMedia(lines[i])) { mark(); return commit(...cut({ a: [i, 0], b: [i, 1] })); }
    if (fwd ? o === lines[i].x.length : o === 0) { mark(); return fwd ? joinNext(i) : joinBack(i); }
    const r = e.getTargetRanges()[0], d = r && span(r);
    let from = d && d.a[0] === i ? d.a[1] : fwd ? o : 0, to = d && d.b[0] === i ? d.b[1] : fwd ? lines[i].x.length : o;
    if (from === to) { if (fwd) to = o + 1; else from = o - 1; }
    mark(true);
    commit(...cut({ a: [i, from], b: [i, to] }));
    checkSlash();
  }
});
ed.addEventListener('compositionstart', () => {
  const s = sel();
  if (!s) return;
  mark(true);
  if (s.a[0] !== s.b[0] || isMedia(lines[s.a[0]])) insert(s, '');
});
ed.addEventListener('input', () => {
  if (ed.children.length !== lines.length) return render(); // the browser restructured something: restore the model
  lines.forEach((l, i) => {
    if (isMedia(l)) return;
    const x = ed.children[i].textContent;
    if (x !== l.x) { l.x = x; placeholder(ed.children[i], l); }
  });
  changed(); checkSlash();
});

ed.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (!menu.hidden) {
    const n = menu.children.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); return pick((picked + (e.key === 'ArrowDown' ? 1 : n - 1)) % n); }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return menu.children[picked].click(); }
    if (e.key === 'Escape') { e.preventDefault(); return closeMenu(); }
  }
  if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey && indent(e.shiftKey ? -1 : 1)) return e.preventDefault();
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && !e.altKey && (k === 'z' || k === 'y')) {
    e.preventDefault();
    if (k === 'y' || e.shiftKey) travel(redo, undo); else travel(undo, redo);
  }
});

// Tab: make the list line(s) a sub-item of the one above (to-do → sub-to-do). Shift+Tab: one level out.
function indent(dir) {
  const s = sel();
  if (!s) return false;
  const rows = [];
  for (let i = s.a[0]; i <= s.b[0]; i++) if (isList(lines[i]) || lines[i].d) rows.push(i);
  if (!rows.length) return false;
  mark();
  for (const i of rows) {
    const l = lines[i], cur = l.d || 0, p = lines[i - 1];
    const max = p && (isList(p) || p.d) ? Math.min(MAX_D, (p.d || 0) + 1) : 0; // never deeper than one below the line above
    const d = dir < 0 ? Math.max(0, cur - 1) : Math.max(cur, Math.min(cur + 1, max));
    if (d) l.d = d; else delete l.d;
  }
  render(); changed();
  caret(...s.a);
  return true;
}

// ---------- clicks ----------
const indexOf = (target) => [...ed.children].indexOf(target.closest?.('.ln'));
ed.addEventListener('mousedown', (e) => {
  const i = indexOf(e.target), l = lines[i];
  if (!l) return;
  if (l.t === 'reel') return; // video controls and link work normally
  if (isMedia(l)) { e.preventDefault(); if (l.t === 'hr') caret(i, 0); return; }
  const gutter = e.button === 0 && e.clientX < ed.children[i].getBoundingClientRect().left + 24;
  if (!gutter || (l.t !== 'todo' && l.t !== 'acc')) return;
  e.preventDefault();
  mark();
  const s = sel();
  if (l.t === 'todo') l.c = l.c ? 0 : 1; else l.shut = l.shut ? 0 : 1;
  render(); changed();
  if (s && document.activeElement === ed) caret(...(ed.children[s.a[0]].classList.contains('gone') ? [i, l.x.length] : s.a));
});
ed.addEventListener('click', (e) => {
  const a = e.target.closest?.('a.lnk');
  if (a) { // a link in the text: open it (unless text is being selected)
    e.preventDefault();
    if (getSelection().isCollapsed) chrome.tabs.create({ url: a.href }).catch(() => open(a.href, '_blank', 'noopener'));
    return;
  }
  const i = indexOf(e.target), l = lines[i], p = e.target.closest('.pic');
  if (!l) return;
  if (e.target.closest('.more')) return chooseFiles(true, (ids) => {
    if (lines.includes(l)) { mark(); l.imgs = [...l.imgs, ...ids]; render(); changed(); }
  });
  if (!p) return;
  if (e.target.closest('.x')) {
    mark();
    l.imgs = l.imgs.filter((_, k) => k !== [...p.parentNode.children].indexOf(p));
    if (l.imgs.length) { render(); changed(); } else commit(...cut({ a: [i, 0], b: [i, 1] }));
  } else if (p.firstChild.src) { $('zoom').firstChild.src = p.firstChild.src; $('zoom').hidden = false; }
});
$('zoom').onclick = () => { $('zoom').hidden = true; };
document.addEventListener('keydown', (e) => {
  if (!$('zoom').hidden) { e.preventDefault(); e.stopPropagation(); if (e.key === 'Escape') $('zoom').hidden = true; }
}, true);
$('tail').onmousedown = (e) => {
  e.preventDefault();
  const l = lines.at(-1);
  if (l.t === 'text' && !l.in) return caret(lines.length - 1, l.x.length);
  mark(); lines.push(line()); commit(lines.length - 1, 0);
};

// ---------- copy / paste ----------
const MIME = 'application/x-outlier-lines';
function copy(e) {
  const s = sel();
  if (!s || s.empty) return;
  e.preventDefault();
  const got = structuredClone(lines.slice(s.a[0], s.b[0] + 1)), last = got.at(-1);
  if (!isMedia(last)) last.x = last.x.slice(0, s.b[1]);
  if (!isMedia(got[0])) got[0].x = got[0].x.slice(s.a[1]);
  let n = 0;
  const plain = got.length === 1 ? got[0].x || '' : got.map((l) => {
    n = l.t === 'num' ? n + 1 : 0;
    return ({ todo: l.c ? '[x] ' : '[ ] ', bullet: '- ', num: n + '. ', hr: '---', reel: l.url }[l.t] || '') + (l.x || '');
  }).join('\n');
  e.clipboardData.setData('text/plain', plain);
  if (got.length > 1 || isMedia(got[0])) e.clipboardData.setData(MIME, JSON.stringify(got));
  if (e.type === 'cut') { mark(); commit(...cut(s)); }
}
ed.addEventListener('copy', copy);
ed.addEventListener('cut', copy);
// Clipboard data can come from any page, so rebuild each line from known fields only.
function parseLines(json) {
  try {
    return JSON.parse(json).filter((l) => TYPES.has(l?.t)).map((l) => ({
      ...line(l.t, String(l.x ?? ''), l.in ? 1 : 0), c: l.c ? 1 : 0, shut: l.shut ? 1 : 0,
      ...(l.d > 0 ? { d: Math.min(MAX_D, Math.floor(l.d)) } : {}),
      ...(l.t === 'reel' ? { url: String(l.url) } : {}),
      ...(l.t === 'img' || l.t === 'gal' || l.t === 'reel' ? { imgs: (Array.isArray(l.imgs) ? l.imgs : []).map(String) } : {}),
    })).filter((l) => (!l.imgs || l.imgs.length) && (l.t !== 'reel' || l.url.startsWith('https://www.instagram.com/')));
  } catch { return []; }
}
function insertLines(s, add) {
  const [i, o] = s.empty ? s.a : cut(s, true), l = lines[i], inside = inner(l);
  if (inside) for (const n of add) { n.in = 1; if (n.t === 'acc') n.t = 'text'; }
  let k = after(i);
  if (!isMedia(l)) {
    const rest = l.x.slice(o);
    l.x = l.x.slice(0, o);
    if (!l.x && !rest && l.t === 'text') { lines.splice(i, 1); k = i; }
    else if (rest) lines.splice(k, 0, line(isList(l) ? l.t : 'text', rest, inside));
  }
  lines.splice(k, 0, ...add);
  const end = k + add.length - 1;
  if (!isMedia(add.at(-1))) return commit(end, add.at(-1).x.length);
  if (!lines[end + 1] || isMedia(lines[end + 1])) lines.splice(end + 1, 0, line('text', '', inside));
  commit(end + 1, 0);
}
ed.addEventListener('paste', (e) => {
  e.preventDefault();
  const s = sel(), d = e.clipboardData;
  if (!s) return;
  const add = parseLines(d.getData(MIME) || '[]'), text = d.getData('text/plain');
  if (add.length) { mark(); insertLines(s, add); }
  else if (text) { mark(); insert(s, text); }
  else addFiles(d.files);
});
ed.addEventListener('dragstart', (e) => e.preventDefault());
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); if (note) addFiles(e.dataTransfer.files); });

// ---------- images ----------
async function saveImage(file) {
  let blob = file;
  const bmp = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  if (file.type !== 'image/gif' && (k < 1 || file.size > 1e6)) { // shrink big photos
    const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    blob = await c.convertToBlob({ type: 'image/webp', quality: 0.88 });
  }
  bmp.close();
  const id = uid();
  await write('images', (s) => s.put({ id, blob, at: Date.now() }));
  return id;
}
async function saveImages(files) {
  const ids = [];
  let bad = 0;
  for (const f of files) try { ids.push(await saveImage(f)); } catch { bad++; }
  if (bad) toast(bad === 1 ? 'Couldn’t add that image' : `Couldn’t add ${bad} images`);
  return ids;
}
const mediaLine = (t, imgs) => ({ ...line(t), imgs });
const endOfNote = () => { const p = [lines.length - 1, len(lines.at(-1))]; return { a: p, b: p, empty: true }; };
async function addFiles(list) {
  const files = [...list].filter((f) => f.type.startsWith('image/')), n = note;
  if (!files.length) return;
  const ids = await saveImages(files);
  if (!ids.length || note !== n) return;
  mark(); insertLines(sel() || endOfNote(), [mediaLine(ids.length > 1 ? 'gal' : 'img', ids)]);
}
function chooseFiles(multiple, done) {
  const f = $('file'), n = note;
  f.multiple = multiple; f.value = '';
  f.onchange = async () => {
    const ids = await saveImages([...f.files]);
    if (ids.length && note === n) done(ids);
  };
  f.click();
}

// ---------- "/" menu ----------
let picked = 0;
function slash() { // the "/word" being typed right before the caret
  const s = sel();
  if (!s?.empty || isMedia(lines[s.a[0]])) return null;
  const [i, o] = s.a, m = /(?:^|\s)\/([\w-][\w -]*)?$/.exec(lines[i].x.slice(0, o));
  return m && { i, o, q: (m[1] || '').toLowerCase(), from: o - (m[1] || '').length - 1 };
}
function closeMenu() { menu.hidden = true; }
function pick(k) {
  picked = k;
  [...menu.children].forEach((b, n) => b.classList.toggle('on', n === k));
  menu.children[k].scrollIntoView({ block: 'nearest' });
}
function checkSlash() {
  const s = slash();
  // Opens on "/" only, so Esc keeps it closed while you go on typing the same word.
  if (!s || (menu.hidden && s.q)) return closeMenu();
  const hits = BLOCKS.filter(([, name, , also]) => [name, ...also.split(',')].some((w) => w && w.toLowerCase().startsWith(s.q)));
  if (!hits.length) return closeMenu();
  menu.replaceChildren(...hits.map(([t, name, icon], k) => {
    const b = document.createElement('button');
    b.innerHTML = '<i></i><span></span>';
    b.firstChild.textContent = icon; b.lastChild.textContent = name;
    b.onmousedown = (e) => e.preventDefault(); // keep the caret
    b.onmousemove = () => { if (picked !== k) pick(k); };
    b.onclick = () => choose(t);
    return b;
  }));
  menu.hidden = false;
  const r = getSelection().getRangeAt(0).getBoundingClientRect(), h = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = (r.bottom + 6 + h > innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6) + 'px';
  pick(0);
}
function choose(t) {
  const s = slash();
  closeMenu();
  if (!s) return;
  mark();
  const l = lines[s.i];
  l.x = l.x.slice(0, s.from) + l.x.slice(s.o);
  const at = { a: [s.i, s.from], b: [s.i, s.from], empty: true };
  if (t === 'hr') return insertLines(at, [line('hr')]);
  if (t === 'img' || t === 'gal') {
    commit(s.i, s.from);
    return chooseFiles(t === 'gal', (ids) => { mark(); insertLines(sel() || endOfNote(), [mediaLine(t, ids)]); });
  }
  l.t = t; l.c = 0; l.shut = 0;
  if (t === 'acc') { l.in = 0; if (!lines[s.i + 1]?.in) lines.splice(s.i + 1, 0, line('text', '', 1)); }
  commit(s.i, s.from);
}
addEventListener('scroll', closeMenu);

// ---------- start: reopen the note you were on ----------
(async () => {
  try {
    db = await openDb();
    const last = localStorage.lastNote && (await wait(store('notes').get(localStorage.lastNote)));
    if (last) load(last); else await openLatest();
    if (localStorage.drawerPinned) setPinned(true); // stays pinned after a reload
    cleanImages().catch(() => {});
  } catch (e) { toast('Couldn’t open notes: ' + (e?.message || 'storage error')); }
})();
