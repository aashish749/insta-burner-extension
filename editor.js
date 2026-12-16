// Trim editor. Loads the reel's MP4, lets you pick a range (zoomable, frame-accurate),
// and records just that range in real time with Chrome's MediaRecorder.

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
let NAME = 'reel';
const safeName = (n) => (n || 'reel').replace(/[^\w.-]+/g, '_');
const MIN_CLIP = 0.05; // shortest clip (s)
const MIN_SPAN = 0.1;  // most zoomed-in view (s visible across the bar)
const TARGET = 2;      // minimum output length when the ≥2s guard is on (Seedance needs 2s)
const AUTO_MIN = 0.5;  // Auto speed never slows below 0.5×

// Settings (remembered between sessions).
let speedMode = 'auto'; // 'auto' or a number like 0.75
let guard = true;       // never export < 2s
let muted = false;

const v = $('v'), track = $('track'), sel = $('sel'), head = $('head'), status = $('status');
const inA = $('inA'), inB = $('inB'), strip = $('strip');
const dlBtn = $('dl'), playBtn = $('play');

let dur = 0, a = 0, b = 0;      // selection (s)
let vs = 0, ve = 0;             // visible window (s)
let fps = 30;                   // estimated while playing
let active = 'a';               // handle that arrow keys move
let blobUrl = null, exporting = false, audio = null, drag = null;

const once = (el, ev) => new Promise((r) => el.addEventListener(ev, r, { once: true }));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const fmtT = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(3).padStart(6, '0')}`;
const fileT = (t) => t.toFixed(3).replace('.', '_');
const frame = () => 1 / fps;
const span = () => ve - vs;
const xOf = (t) => ((t - vs) / span()) * 100;

// Speed actually used: Auto slows a short selection just enough to come out at exactly 2s.
const effSpeed = () => (speedMode === 'auto' ? (guard ? clamp((b - a) / TARGET, AUTO_MIN, 1) : 1) : speedMode);
const outLen = () => (b - a) / effSpeed();
const tooShort = () => guard && outLen() < TARGET - 0.0005;
// Shortest selection the handles allow.
const minSel = () => (guard ? Math.min(dur, TARGET * (speedMode === 'auto' ? AUTO_MIN : speedMode)) : Math.min(dur, MIN_CLIP));
function fixSel() {
  const m = minSel();
  if (b - a < m) { b = Math.min(dur, a + m); a = Math.max(0, b - m); }
}

beforePanelSwitch = () => !exporting; // don't leave for notes in the middle of an export

let loadId = 0;
async function init(src, name) {
  const id = ++loadId;
  if (exporting) return;
  v.pause();
  document.body.classList.remove('ready');
  dlBtn.disabled = playBtn.disabled = true;
  if (!src) { status.textContent = 'Click ✂ on any Instagram reel to trim it here.'; return; }
  NAME = safeName(name);
  status.textContent = 'Loading video…';
  try {
    const res = await fetch(src);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    if (id !== loadId) return;
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    if (tv) { tv.removeAttribute('src'); tv.load(); tv = null; }
    delete strip.dataset.s; strip.width = 0;
    blobUrl = URL.createObjectURL(blob);
    v.src = blobUrl;
    await once(v, 'loadedmetadata');
    dur = v.duration;
    a = 0; b = dur; vs = 0; ve = dur;
    fixSel();
    status.textContent = '';
    document.body.classList.add('ready');
    dlBtn.disabled = playBtn.disabled = false;
    layout();
    scheduleThumbs(0);
  } catch (e) {
    status.textContent = `Couldn’t load this video (${e.message}). Close this window and try again.`;
    dlBtn.disabled = playBtn.disabled = true;
  }
}

// ---------- drawing ----------
function layout() {
  if (!dur) return;
  const xa = xOf(a), xb = xOf(b);
  sel.style.left = xa + '%';
  sel.style.width = xb - xa + '%';
  $('shadeL').style.width = clamp(xa, 0, 100) + '%';
  $('shadeR').style.width = clamp(100 - xb, 0, 100) + '%';
  head.style.left = xOf(v.currentTime) + '%';
  sel.querySelector('.l').classList.toggle('active', active === 'a');
  sel.querySelector('.r').classList.toggle('active', active === 'b');
  if (document.activeElement !== inA) inA.value = fmtT(a);
  if (document.activeElement !== inB) inB.value = fmtT(b);
  const sp = effSpeed(), lenEl = $('len');
  lenEl.textContent = sp < 0.999 ? `${(b - a).toFixed(3)}s → ${outLen().toFixed(2)}s at ${+sp.toFixed(3)}×` : (b - a).toFixed(3) + 's';
  lenEl.classList.toggle('bad', tooShort());
  if (!exporting && !dlBtn.dataset.flash) {
    dlBtn.disabled = tooShort();
    dlBtn.textContent = tooShort() ? `Too short — needs ${TARGET}s` : 'Download clip';
  }

  const z = dur / span();
  $('zFit').textContent = z < 1.05 ? '1×' : (z < 10 ? z.toFixed(1) : Math.round(z)) + '×';
  const sc = $('scroll');
  sc.classList.toggle('on', z > 1.05);
  $('thumb').style.left = (vs / dur) * 100 + '%';
  $('thumb').style.width = (span() / dur) * 100 + '%';

  // Thumbnail canvas is positioned in time, so zooming stretches it until it's redrawn sharp.
  if (strip.dataset.s) {
    const s0 = +strip.dataset.s, s1 = +strip.dataset.e;
    strip.style.left = xOf(s0) + '%';
    strip.style.width = ((s1 - s0) / span()) * 100 + '%';
  }
  drawRuler();
}

function drawRuler() {
  const w = track.clientWidth || 400;
  const want = span() / (w / 64); // roughly one label per 64px
  const steps = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60];
  const step = steps.find((s) => s >= want) || 60;
  const dec = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  const label = (t) => (t >= 60 ? `${Math.floor(t / 60)}:${(t % 60).toFixed(dec).padStart(dec ? 3 + dec : 2, '0')}` : t.toFixed(dec) + 's');
  let html = '';
  for (let i = Math.ceil(vs / step - 1e-9); i * step <= ve + 1e-9; i++) {
    const t = i * step;
    html += `<span style="left:${xOf(t)}%">${label(t)}</span>`;
  }
  $('ruler').innerHTML = html;
}

// ---------- zoom / pan ----------
function setView(s, len) {
  len = clamp(len, Math.min(MIN_SPAN, dur), dur);
  s = clamp(s, 0, dur - len);
  vs = s; ve = s + len;
  layout();
  scheduleThumbs();
}
function zoomAt(factor, t) {
  const len = clamp(span() / factor, Math.min(MIN_SPAN, dur), dur);
  const r = (t - vs) / span();
  setView(t - r * len, len);
}
const zoomCenter = () => (v.currentTime >= vs && v.currentTime <= ve ? v.currentTime : (vs + ve) / 2);
$('zIn').onclick = () => zoomAt(2, zoomCenter());
$('zOut').onclick = () => zoomAt(0.5, zoomCenter());
$('zFit').onclick = () => setView(0, dur);

track.addEventListener('wheel', (e) => {
  if (!dur) return;
  e.preventDefault();
  const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
  if (horizontal && !e.ctrlKey) {
    const d = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
    setView(vs + (d / track.clientWidth) * span(), span());
  } else {
    // ctrlKey = trackpad pinch; plain wheel also zooms
    const k = e.ctrlKey ? 0.01 : 0.002;
    zoomAt(Math.exp(-e.deltaY * k), timeAt(e));
  }
}, { passive: false });

// Drag the little scrollbar to pan.
$('scroll').addEventListener('pointerdown', (e) => {
  const sc = $('scroll'), r = sc.getBoundingClientRect();
  const move = (ev) => setView(((ev.clientX - r.left) / r.width) * dur - span() / 2, span());
  move(e);
  sc.setPointerCapture(e.pointerId);
  sc.onpointermove = move;
  sc.onpointerup = () => { sc.onpointermove = null; };
});

// ---------- selecting ----------
const timeAt = (e) => {
  const r = track.getBoundingClientRect();
  return clamp(vs + ((e.clientX - r.left) / r.width) * span(), 0, dur);
};
const seek = (t) => { v.currentTime = clamp(t, 0, dur); layout(); };

track.addEventListener('pointerdown', (e) => {
  if (exporting || !dur) return;
  v.pause();
  const t = timeAt(e), el = e.target;
  if (el.dataset.k) { active = el.dataset.k; drag = { k: el.dataset.k }; }
  else if (el === sel) drag = { k: 'move', off: t - a, len: b - a };
  else { drag = { k: 'seek' }; seek(t); }
  track.setPointerCapture(e.pointerId);
  layout();
});
track.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const t = timeAt(e);
  if (drag.k === 'a') { a = clamp(t, 0, b - minSel()); seek(a); }
  else if (drag.k === 'b') { b = clamp(t, a + minSel(), dur); seek(b); }
  else if (drag.k === 'move') { a = clamp(t - drag.off, 0, dur - drag.len); b = a + drag.len; seek(a); }
  else seek(t);
});
const endDrag = () => { drag = null; };
track.addEventListener('pointerup', endDrag);
track.addEventListener('pointercancel', endDrag);

function setHandle(k, t) {
  if (k === 'a') a = clamp(t, 0, b - minSel()); else b = clamp(t, a + minSel(), dur);
  active = k;
  const at = k === 'a' ? a : b;
  if (at < vs || at > ve) setView(at - span() / 2, span()); // keep it in view
  seek(at);
}

// Type exact times: "0:03.217", "3.217" or "3".
function parseT(s) {
  s = s.trim().replace(',', '.');
  const m = s.match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  return m ? (+(m[1] || 0)) * 60 + parseFloat(m[2]) : NaN;
}
for (const [input, k] of [[inA, 'a'], [inB, 'b']]) {
  input.addEventListener('focus', () => { input.select(); active = k; layout(); });
  const commit = () => { const t = parseT(input.value); if (!isNaN(t)) setHandle(k, t); input.value = fmtT(k === 'a' ? a : b); };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { commit(); input.blur(); }
    if (e.key === 'Escape') { input.value = fmtT(k === 'a' ? a : b); input.blur(); }
    e.stopPropagation();
  });
}

// ---------- playback ----------
function loop() {
  if (!exporting && !v.paused && (v.currentTime >= b || v.currentTime < a - 0.05)) v.currentTime = a;
  if (!exporting && dur && Math.abs(v.playbackRate - effSpeed()) > 0.001) v.playbackRate = effSpeed(); // preview at export speed
  if (dur) {
    const t = v.currentTime;
    if (!v.paused && !drag && (t > ve || t < vs)) setView(t - span() * 0.1, span()); // follow playhead
    head.style.left = xOf(t) + '%';
  }
  requestAnimationFrame(loop);
}

// Estimate the real frame rate from presented frames (for 1-frame nudges).
function trackFps() {
  if (!('requestVideoFrameCallback' in v)) return;
  let last = null; const gaps = [];
  const cb = (_now, meta) => {
    if (last != null && !v.paused) {
      const d = meta.mediaTime - last;
      if (d > 0.005 && d < 0.1) { gaps.push(d); if (gaps.length > 30) gaps.shift(); }
      if (gaps.length >= 8) {
        const g = [...gaps].sort((x, y) => x - y)[gaps.length >> 1];
        fps = clamp(Math.round(1 / g), 12, 120);
      }
    }
    last = meta.mediaTime;
    v.requestVideoFrameCallback(cb);
  };
  v.requestVideoFrameCallback(cb);
}

function ensureAudio() {
  // Route sound through WebAudio once, so it can be both heard and recorded.
  if (!audio) {
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(v);
    const dest = ctx.createMediaStreamDestination();
    const gain = ctx.createGain();
    src.connect(gain).connect(ctx.destination);
    src.connect(dest);
    audio = { ctx, dest, gain };
  }
  audio.gain.gain.value = muted ? 0 : 1;
  v.muted = false; // sound is now controlled by the gain node
  if (audio.ctx.state === 'suspended') audio.ctx.resume();
}

function togglePlay() {
  if (exporting || !dur) return;
  ensureAudio();
  if (v.paused) {
    if (v.currentTime < a || v.currentTime >= b - 0.01) v.currentTime = a;
    v.play();
  } else v.pause();
}
playBtn.onclick = togglePlay;
v.onclick = togglePlay;
const setIcon = (playing) => { $('icoPlay').style.display = playing ? 'none' : ''; $('icoPause').style.display = playing ? '' : 'none'; };
v.addEventListener('play', () => setIcon(true));
v.addEventListener('pause', () => setIcon(false));
setIcon(false);
v.addEventListener('seeked', () => { head.style.left = xOf(v.currentTime) + '%'; });

document.addEventListener('keydown', (e) => {
  if (exporting || !dur || e.target instanceof HTMLInputElement) return;
  const k = e.key;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (k === 'ArrowLeft' || k === 'ArrowRight') {
    e.preventDefault();
    v.pause();
    const step = (e.altKey ? 0.001 : frame()) * (k === 'ArrowLeft' ? -1 : 1);
    setHandle(active, (active === 'a' ? a : b) + step);
  }
  else if (k === 'Tab') { e.preventDefault(); active = active === 'a' ? 'b' : 'a'; seek(active === 'a' ? a : b); }
  else if (k === 'i' || k === 'I') setHandle('a', v.currentTime);
  else if (k === 'o' || k === 'O') setHandle('b', v.currentTime);
  else if (k === '+' || k === '=') zoomAt(2, zoomCenter());
  else if (k === '-' || k === '_') zoomAt(0.5, zoomCenter());
  else if (k === '0') setView(0, dur);
  else if (k === 'm' || k === 'M') setMuted(!muted);
  else if (k === 's' || k === 'S') screenshot();
});
addEventListener('resize', () => { layout(); scheduleThumbs(); });

// ---------- export ----------
function pickType() {
  const opts = [
    ['video/mp4;codecs="avc1.640028,mp4a.40.2"', 'mp4'],
    ['video/mp4;codecs=avc1,mp4a', 'mp4'],
    ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9,opus', 'webm'],
    ['video/webm', 'webm'],
  ];
  return opts.find(([m]) => MediaRecorder.isTypeSupported(m)) || ['', 'webm'];
}

async function exportClip() {
  if (exporting || !dur) return;
  exporting = true;
  document.body.classList.add('busy');
  dlBtn.disabled = playBtn.disabled = true;
  try {
    ensureAudio();
    v.pause();
    v.currentTime = a;
    await once(v, 'seeked');

    const [mime, ext] = pickType();
    const sp = effSpeed();
    v.playbackRate = sp;
    const stream = new MediaStream([...v.captureStream().getVideoTracks(), ...(muted ? [] : audio.dest.stream.getAudioTracks())]);
    const rec = new MediaRecorder(stream, { ...(mime && { mimeType: mime }), videoBitsPerSecond: 10_000_000, audioBitsPerSecond: 192_000 });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));

    rec.start(250);
    await v.play();
    // Stop on the exact frame where the selection ends.
    const endAt = Math.min(b, dur - 0.001);
    await new Promise((resolve) => {
      let finished = false;
      const finish = () => { if (finished) return; finished = true; v.pause(); v.removeEventListener('ended', finish); clearTimeout(watchdog); resolve(); };
      v.addEventListener('ended', finish);
      const watchdog = setTimeout(finish, ((b - a) / sp) * 1000 + 2000); // never hang
      const progress = (t) => { dlBtn.textContent = `Exporting… ${Math.round(clamp((t - a) / (b - a), 0, 1) * 100)}%`; };
      if ('requestVideoFrameCallback' in v) {
        const cb = (_now, meta) => {
          progress(meta.mediaTime);
          if (meta.mediaTime + frame() >= endAt || v.ended) finish(); else v.requestVideoFrameCallback(cb);
        };
        v.requestVideoFrameCallback(cb);
      } else {
        const tick = () => { if (finished) return; progress(v.currentTime); if (v.currentTime >= endAt || v.ended) finish(); else requestAnimationFrame(tick); };
        tick();
      }
    });
    rec.stop();
    await stopped;

    const out = new Blob(chunks, { type: (mime || 'video/webm').split(';')[0] });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(out);
    link.download = `${NAME}_${fileT(a)}s-${fileT(b)}s${sp < 0.999 ? `_${+sp.toFixed(3)}x` : ''}${muted ? '_mute' : ''}.${ext}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    dlBtn.textContent = 'Downloaded ✓';
    dlBtn.dataset.flash = '1';
    setTimeout(() => { delete dlBtn.dataset.flash; layout(); }, 1800);
  } catch (e) {
    status.textContent = 'Export failed: ' + e.message;
  } finally {
    exporting = false;
    document.body.classList.remove('busy');
    playBtn.disabled = false;
    v.currentTime = a;
    layout();
  }
}
dlBtn.onclick = exportClip;

// ---------- screenshot of the current frame ----------
function screenshot() {
  if (!dur || !v.videoWidth) return;
  const c = document.createElement('canvas');
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
  const png = new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('empty frame'))), 'image/png'));
  const btn = $('shot');
  navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    .then(() => { btn.title = 'Copied ✓ — paste with ⌘V'; btn.style.background = 'var(--accent)'; })
    .catch((e) => { btn.title = 'Copy failed: ' + e.message; btn.style.background = '#555'; })
    .finally(() => {
      btn.style.opacity = '1';
      setTimeout(() => { btn.style.opacity = ''; btn.style.background = ''; btn.title = 'Copy this frame (S)'; }, 600);
    });
}
$('shot').onclick = (e) => { e.stopPropagation(); screenshot(); };

// ---------- thumbnail strip (redrawn sharp for the visible window) ----------
let thumbTimer = 0, thumbJob = 0, tv = null;
function scheduleThumbs(delay = 220) {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(drawThumbs, delay);
}
async function drawThumbs() {
  if (!blobUrl) return;
  const job = ++thumbJob;
  try {
    if (!tv) {
      tv = document.createElement('video');
      tv.muted = true; tv.preload = 'auto'; tv.src = blobUrl;
      await once(tv, 'loadeddata');
    }
    const dpr = devicePixelRatio || 1;
    const w = track.clientWidth, h = track.clientHeight;
    const n = Math.max(4, Math.round(w / (h * 0.6)));
    const s0 = vs, s1 = ve;
    const c = document.createElement('canvas');
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const g = c.getContext('2d');
    const cw = c.width / n, cr = cw / c.height;
    for (let i = 0; i < n; i++) {
      if (job !== thumbJob) return; // a newer zoom/pan superseded this one
      const t = clamp(s0 + ((i + 0.5) * (s1 - s0)) / n, 0, dur - 0.001);
      if (Math.abs(tv.currentTime - t) > 0.0005) { tv.currentTime = t; await once(tv, 'seeked'); }
      const vr = tv.videoWidth / tv.videoHeight;
      let sw, sh, sx, sy;
      if (vr > cr) { sh = tv.videoHeight; sw = sh * cr; sx = (tv.videoWidth - sw) / 2; sy = 0; }
      else { sw = tv.videoWidth; sh = sw / cr; sx = 0; sy = (tv.videoHeight - sh) / 2; }
      g.drawImage(tv, sx, sy, sw, sh, i * cw, 0, cw + 1, c.height);
    }
    if (job !== thumbJob) return;
    strip.width = c.width; strip.height = c.height;
    strip.getContext('2d').drawImage(c, 0, 0);
    strip.dataset.s = s0; strip.dataset.e = s1;
    layout();
  } catch {}
}

// ---------- speed / ≥2s guard / mute ----------
const speedSel = $('speed'), guardBtn = $('guard'), muteBtn = $('mute');
const save = () => { try { chrome.storage.local.set({ edSpeed: speedMode, edGuard: guard, edMuted: muted }); } catch {} };
function setMuted(m) {
  muted = m;
  $('icoSound').style.display = muted ? 'none' : '';
  $('icoMuted').style.display = muted ? '' : 'none';
  muteBtn.title = muted ? 'Unmute (M)' : 'Mute (M)';
  muteBtn.style.color = muted ? 'var(--accent)' : '';
  if (audio) audio.gain.gain.value = muted ? 0 : 1;
  else v.muted = muted;
  save();
}
function applySettings() {
  speedSel.value = String(speedMode);
  guardBtn.classList.toggle('on', guard);
  if (dur) { fixSel(); layout(); }
  save();
}
speedSel.onchange = () => { speedMode = speedSel.value === 'auto' ? 'auto' : +speedSel.value; applySettings(); };
guardBtn.onclick = () => { guard = !guard; applySettings(); };
muteBtn.onclick = () => setMuted(!muted);
try {
  chrome.storage.local.get(['edSpeed', 'edGuard', 'edMuted']).then((st) => {
    if (st.edSpeed != null) speedMode = st.edSpeed;
    if (st.edGuard != null) guard = st.edGuard;
    setMuted(!!st.edMuted);
    applySettings();
  });
} catch {}
setMuted(false);
applySettings();

// Start: popup mode passes the video in the URL; side panel mode gets it via session storage.
trackFps();
requestAnimationFrame(loop);
// A clip is either a reel URL (✂ on Instagram) or a video saved in notes ("Open in editor" → { blob: image id }).
let savedUrl = null;
async function initClip(clip) {
  if (!clip?.blob) return init(clip?.url, clip?.name);
  try {
    const db = await openDb();
    const rec = await wait(db.transaction('images').objectStore('images').get(clip.blob)).finally(() => db.close());
    if (!rec) { status.textContent = 'This saved video is missing.'; return; }
    if (savedUrl) URL.revokeObjectURL(savedUrl);
    savedUrl = URL.createObjectURL(rec.blob);
    return init(savedUrl, clip.name);
  } catch (e) { status.textContent = `Couldn’t load the saved video (${e.message}).`; }
}
if (params.get('url')) init(params.get('url'), params.get('name'));
else {
  chrome.storage.session.get('clip').then(({ clip }) => initClip(clip)).catch(() => init());
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'session' && ch.clip?.newValue) initClip(ch.clip.newValue);
  });
}
