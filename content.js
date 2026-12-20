(() => {
  // Only one live instance per page (handles re-injection after extension reloads).
  const TOKEN = Math.random().toString(36).slice(2);
  document.documentElement.dataset.outlier = TOKEN;
  const alive = () => document.documentElement.dataset.outlier === TOKEN && !!chrome.runtime?.id;

  // ---------- config ----------
  const APP_ID = '936619743392459'; // Instagram's public web app id (sent by instagram.com itself)
  const OUTLIER_X = 3;              // outlier = ≥3× the median of nearby reels
  const WINDOW = 7;                 // nearby = 7 reels either side, in posting order
  const RESERVED = new Set([
    'explore', 'reels', 'reel', 'p', 'tv', 'direct', 'accounts', 'stories', 'about', 'developer',
    'legal', 'challenge', 'emails', 'web', 'api', 'graphql', 'oauth', 'session', 'privacy', 'terms',
    'directory', 'your_activity', 'notifications', 'lite', 'ar', 'create', 'topics', 'locations',
  ]);

  const fresh = (user) => ({
    user, profileId: null, items: [], byCode: new Map(),
    apiOk: false, apiCursor: null, apiMore: false, apiTried: false, apiStalled: false,
    scanning: false, domEnd: false, autoScanned: false, cols: 3, ratio: 3 / 4,
  });
  const state = { ...fresh(null), sort: 'default', filter: 0, period: 0, native: false };
  // Data captured passively from Instagram's own responses (inject.js), kept across navigation.
  const known = new Map();    // username -> numeric id
  const captured = new Map(); // username or id -> Map(code -> raw media)
  const feed = new Map();     // code -> raw media for every reel Instagram loaded (any owner), in load order
  let feedSeq = 0;

  // ---------- utils ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const cookie = (n) => (document.cookie.match(new RegExp('(?:^|; )' + n + '=([^;]*)')) || [])[1];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => {
    if (n == null || isNaN(n)) return '–';
    const a = Math.abs(n), f = (v, big) => v.toFixed(big ? 0 : 1).replace(/\.0$/, '');
    if (a >= 1e9) return f(n / 1e9, a >= 1e10) + 'B';
    if (a >= 1e6) return f(n / 1e6, a >= 1e7) + 'M';
    if (a >= 1e3) return f(n / 1e3, a >= 1e4) + 'K';
    return String(Math.round(n));
  };
  const xfmt = (s) => (s >= 10 ? Math.round(s) : s.toFixed(1)) + '×';
  const age = (ts) => {
    const d = (Date.now() - ts) / 864e5;
    if (d < 1) return Math.max(1, Math.round(d * 24)) + 'h';
    if (d < 14) return Math.round(d) + 'd';
    if (d < 60) return Math.round(d / 7) + 'w';
    if (d < 365) return Math.round(d / 30) + 'mo';
    return (d / 365).toFixed(1).replace(/\.0$/, '') + 'y';
  };
  const median = (arr) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const codeOf = (href) => ((href || '').match(/\/(?:reel|p)\/([^/?#]+)/) || [])[1];

  // "9.5m" → 9500000, "7,010" → 7010, "1,2 M" → 1200000
  function parseCount(t) {
    const m = t.replace(/ /g, ' ').trim().match(/^(\d[\d.,\s]*?)\s*([kmb])?$/i);
    if (!m) return null;
    const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] || '').toLowerCase()] || 1;
    if (mult > 1) return Math.round(parseFloat(m[1].replace(/\s/g, '').replace(',', '.')) * mult);
    return parseInt(m[1].replace(/[.,\s]/g, ''), 10);
  }

  function profileFromPath() {
    const seg = location.pathname.split('/').filter(Boolean);
    if (!seg.length || seg.length > 2) return null;
    if (seg.length === 2 && !['reels', 'tagged'].includes(seg[1])) return null;
    const u = seg[0].toLowerCase();
    if (RESERVED.has(u) || !/^[a-z0-9._]{1,30}$/.test(u)) return null;
    return u;
  }
  const onReelsTab = () => /^\/[^/]+\/reels\/?$/.test(location.pathname);

  function toast(text) {
    const t = document.createElement('div');
    t.textContent = text;
    t.style.cssText = 'position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:2147483647;background:#111;color:#fff;font:600 13px -apple-system,system-ui,sans-serif;padding:10px 16px;border-radius:99px;box-shadow:0 6px 24px rgba(0,0,0,.25)';
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }

  // ---------- data store ----------
  function upsert(code, patch) {
    let it = state.byCode.get(code);
    if (!it) {
      it = { code, url: `https://www.instagram.com/reel/${code}/`, views: 0, exact: false, likes: null, comments: null,
        ts: null, thumb: '', caption: '', pinned: false, order: Infinity, score: 1 };
      state.items.push(it); state.byCode.set(code, it);
    }
    for (const [k, v] of Object.entries(patch)) {
      if (v == null || v === '') continue;
      if (k === 'views' && it.exact && !patch.exact) continue; // keep exact API numbers over rounded "9.5m"
      if (k === 'thumb' && it.thumb) continue;
      it[k] = v;
    }
    return it;
  }

  // From API / captured media objects (exact numbers + likes + dates).
  function ingestMedia(m) {
    const code = m && (m.code || m.shortcode);
    if (!code) return;
    const cands = m.thumbs || (m.image_versions2?.candidates || []).map((c) => ({ w: c.width, url: c.url }));
    const thumb = (cands.filter((c) => c.url && c.w >= 320).sort((a, b) => a.w - b.w)[0] || cands[0] || {}).url;
    const views = m.play_count ?? m.ig_play_count ?? m.video_play_count ?? m.view_count ?? m.video_view_count;
    upsert(code, {
      views, exact: views != null ? true : null,
      likes: m.like_count, comments: m.comment_count,
      ts: m.taken_at ? m.taken_at * 1000 : null, thumb, video: m.video || bestVideo(m.video_versions) || m.video_url,
      caption: (typeof m.caption === 'string' ? m.caption : m.caption?.text || '').slice(0, 300),
    });
  }

  // ---------- download ----------
  const bestVideo = (vv) => (Array.isArray(vv) && vv.length ? [...vv].sort((a, b) => (b.width || 0) - (a.width || 0))[0].url : null);

  // Shortcode → numeric media id (Instagram's base64 alphabet).
  function codeToPk(code) {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let n = 0n;
    for (const c of code.slice(0, 11)) n = n * 64n + BigInt(A.indexOf(c));
    return n.toString();
  }

  // Finds the video of the media whose code is `code` (responses often contain other, preloaded reels too).
  function findVideo(o, code, depth = 0) {
    if (!o || typeof o !== 'object' || depth > 40) return null;
    if (Array.isArray(o)) { for (const v of o) { const r = findVideo(v, code, depth + 1); if (r) return r; } return null; }
    const own = o.code || o.shortcode;
    if (!code || own === code) {
      const v = bestVideo(o.video_versions) || (typeof o.video_url === 'string' ? o.video_url : null);
      if (v) return v;
    }
    for (const k in o) if (o[k] && typeof o[k] === 'object') { const r = findVideo(o[k], code, depth + 1); if (r) return r; }
    return null;
  }

  // Try several routes to the video file, because Instagram changes them often.
  // Full details of one reel (exact views, likes, comments, date, video) — one request, cached.
  const icache = new Map(); // code -> Promise<media|null>
  function mediaInfo(code) {
    if (!icache.has(code)) {
      icache.set(code, ig(`/api/v1/media/${codeToPk(code)}/info/`).then((r) => {
        const m = r?.items?.[0];
        if (!m) return null;
        minfo.set(code, m);
        if (state.byCode.has(code)) { ingestMedia(m); scoreAll(); }
        return m;
      }).catch((e) => { console.debug('[Outlier] info:', e.message); icache.delete(code); return null; }));
    }
    return icache.get(code);
  }
  const vcache = new Map(); // code -> Promise<url|null>
  function videoUrl(code) {
    const cached = state.byCode.get(code)?.video || feed.get(code)?.video;
    if (cached) return Promise.resolve(cached);
    if (!vcache.has(code)) vcache.set(code, lookupVideo(code).then((u) => { if (!u) vcache.delete(code); return u; }));
    return vcache.get(code);
  }
  async function lookupVideo(code) {
    const tries = [
      async () => findVideo(await mediaInfo(code), code),
      async () => findVideo(await ig(`/p/${code}/?__a=1&__d=dis`), code),
      async () => {
        const html = await (await fetch(`${location.origin}/reel/${code}/`, { credentials: 'include' })).text();
        // The page embeds JSON for this reel *and* preloaded ones — only accept the one with our code.
        for (const m of html.matchAll(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
          try { const u = findVideo(JSON.parse(m[1]), code); if (u) return u; } catch {}
        }
        const og = html.match(/<meta[^>]+property="og:video(?::secure_url)?"[^>]+content="([^"]+)"/);
        return og ? og[1].replace(/&amp;/g, '&') : null;
      },
    ];
    for (const t of tries) {
      try { const u = await t(); if (u) return u; } catch (e) { console.debug('[Outlier] video lookup:', e.message); }
    }
    return null;
  }

  const downloading = new Set();
  async function downloadReel(code) {
    if (!code || downloading.has(code)) return;
    downloading.add(code);
    toast('Preparing download…');
    try {
      const url = await videoUrl(code);
      if (!url) return toast('Couldn’t get this video — open the reel and try again');
      const owner = state.user || 'reel';
      const res = await chrome.runtime.sendMessage({ type: 'download', url, filename: `Outlier/${owner}-${code}.mp4` });
      toast(res?.ok ? 'Downloading to Downloads/Outlier' : 'Download failed: ' + (res?.error || 'unknown'));
    } catch (e) {
      toast('Download failed: ' + e.message);
    } finally { downloading.delete(code); }
  }

  // ---------- 🎵 music extractor ----------
  // Licensed songs: Instagram ships the clean full track (progressive_download_url) with every reel.
  // Original sounds: the creator's audio track. Neither? Fall back to the audio-only stream of the
  // reel's DASH manifest — no ffmpeg needed, it's already a separate .m4a on Instagram's CDN.
  const NOTE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
  const minfo = new Map(); // code -> full media item from /info/

  function musicOf(m) {
    if (!m) return null;
    const cm = m.clips_metadata || {};
    const song = cm.music_info?.music_asset_info || m.music_metadata?.music_info?.music_asset_info;
    if (song) return {
      kind: 'song', title: song.title || 'Unknown song', artist: song.display_artist || '',
      url: song.progressive_download_url || song.fast_start_progressive_download_url || null,
      page: song.audio_cluster_id || song.id ? `https://www.instagram.com/reels/audio/${song.audio_cluster_id || song.id}/` : null,
    };
    const os = cm.original_sound_info;
    if (os) return {
      kind: 'original', title: os.original_audio_title || 'Original audio', artist: os.ig_artist?.username || m.user?.username || '',
      url: os.progressive_download_url || null,
      page: os.audio_asset_id ? `https://www.instagram.com/reels/audio/${os.audio_asset_id}/` : null,
    };
    return null;
  }

  // Best audio-only stream in the reel's DASH manifest.
  function dashAudio(m) {
    if (!m?.video_dash_manifest) return null;
    try {
      const doc = new DOMParser().parseFromString(m.video_dash_manifest, 'application/xml');
      const isAudio = (r) => /audio/i.test([r.getAttribute('mimeType'), r.parentElement?.getAttribute('mimeType'),
        r.parentElement?.getAttribute('contentType')].join(' '));
      const reps = [...doc.getElementsByTagName('Representation')].filter(isAudio)
        .sort((a, b) => (+b.getAttribute('bandwidth') || 0) - (+a.getAttribute('bandwidth') || 0));
      return reps[0]?.getElementsByTagName('BaseURL')[0]?.textContent.trim() || null;
    } catch { return null; }
  }

  const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

  async function downloadMusic(code) {
    if (!code || downloading.has('♪' + code)) return;
    downloading.add('♪' + code);
    toast('Finding the music…');
    try {
      const m = await mediaInfo(code);
      if (!m) return toast('Couldn’t read this reel’s music — open the reel and try again');
      const mu = musicOf(m), owner = slug(m.user?.username || state.user) || 'reel';
      let url = mu?.url, name, label;
      if (url) {
        name = [slug(mu.artist), slug(mu.title)].filter(Boolean).join('-') || code;
        label = mu.kind === 'song' ? `${mu.title}${mu.artist ? ' — ' + mu.artist : ''}` : 'original audio';
      } else {
        url = dashAudio(m);
        name = `${owner}-${code}-reel-audio`;
        label = 'reel audio';
      }
      if (!url) return toast('No separate audio for this reel — use Download for the full video');
      const res = await chrome.runtime.sendMessage({ type: 'download', url, filename: `Outlier/music/${name}.m4a` });
      toast(res?.ok ? `🎵 Saving ${label} → Downloads/Outlier/music` : 'Download failed: ' + (res?.error || 'unknown'));
    } catch (e) {
      toast('Download failed: ' + e.message);
    } finally { downloading.delete('♪' + code); }
  }

  // ---------- 🔖 Add to Burner: saves the reel into the Inspiration folder of the notes ----------
  const SAVE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12v18l-6-5-6 5z"/></svg>';
  async function addToBurner(code) {
    if (!code) return toast('Couldn’t tell which reel this is — try reloading the page');
    if (downloading.has('+' + code)) return;
    downloading.add('+' + code);
    toast('Adding to Burner…');
    try {
      const [url, m] = await Promise.all([videoUrl(code), mediaInfo(code)]);
      if (!url) return toast('Couldn’t get this video — open the reel and try again');
      const res = await chrome.runtime.sendMessage({ type: 'burner-save', code, url, user: m?.user?.username || state.user, caption: m?.caption?.text || '' });
      toast(!res?.ok ? 'Couldn’t save: ' + (res?.error || 'unknown') : res.already ? 'Already in Burner' : `Saved to ${res.folder} ✓`);
    } catch (e) {
      toast('Couldn’t save: ' + e.message);
    } finally { downloading.delete('+' + code); }
  }

  // Native-grid download buttons: styling for hover + click handling (capture phase, before Instagram's).
  if (!document.getElementById('outlier-style')) {
    const st = document.createElement('style');
    st.id = 'outlier-style';
    st.textContent = `[data-outlier-dl]{position:absolute;right:8px;bottom:8px;z-index:4;width:32px;height:32px;border-radius:50%;border:0;
      background:rgba(0,0,0,.65);color:#fff;display:grid;place-items:center;cursor:pointer;opacity:0;transition:opacity .12s}
      a:hover>[data-outlier-dl]{opacity:1}[data-outlier-dl]:hover{background:#ff3b5c}[data-outlier-dl] svg{width:16px;height:16px}
      [data-outlier-pv]{position:absolute;right:46px;bottom:8px;z-index:4;width:32px;height:32px;border-radius:50%;border:0;
      background:rgba(0,0,0,.65);color:#fff;display:grid;place-items:center;cursor:pointer;opacity:0;transition:opacity .12s}
      a:hover>[data-outlier-pv]{opacity:1}[data-outlier-pv]:hover{background:#ff3b5c}[data-outlier-pv] svg{width:16px;height:16px}
      main a[href*="/reel/"] span,main a[href*="/p/"] span{white-space:nowrap!important;word-break:normal!important;overflow-wrap:normal!important}`;
    (document.head || document.documentElement).appendChild(st);
  }
  const swallow = (e) => {
    const b = e.target.closest?.('[data-outlier-dl],[data-outlier-pv]');
    if (!b) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.type !== 'click' || !alive()) return;
    if (b.matches('[data-outlier-pv]')) openPreview(b.dataset.code);
    else downloadReel(b.dataset.code);
  };
  ['click', 'mousedown', 'pointerdown', 'mouseup', 'pointerup'].forEach((t) => document.addEventListener(t, swallow, true));

  // The view count is the number in the bottom part of the thumbnail, next to the ▶/👁 icon.
  // The hover overlay (♥ likes, 💬 comments) sits in the middle, so anything not near the bottom
  // — or labelled as likes/comments — is ignored.
  function readViews(a) {
    const box = a.getBoundingClientRect();
    if (!box.height) return null;
    const tw = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n; (n = tw.nextNode());) {
      const v = parseCount(n.textContent);
      if (v == null) continue;
      if (n.parentElement?.closest('[data-outlier-badge],[data-outlier-dl],[data-outlier-pv]')) continue;
      const labelled = n.parentElement?.closest('*:has(> svg[aria-label])')?.querySelector(':scope > svg[aria-label]');
      if (labelled && /like|comment|heart|j.aime|me gusta|comentario|commentaire/i.test(labelled.getAttribute('aria-label'))) continue;
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (!r.width || !r.height) continue; // hidden
      const cy = (r.top + r.bottom) / 2;
      if (cy > box.top + box.height * 0.7) return v;
    }
    return null;
  }

  // Read the reels grid Instagram has drawn: view counts are printed on every thumbnail.
  function scanDom() {
    if (!state.user || !onReelsTab()) return false;
    const links = [...document.querySelectorAll('main a[href*="/reel/"]')];
    if (!links.length) return false;
    // Keep posting order stable even if Instagram unloads rows above.
    let base = 0;
    for (let i = 0; i < links.length; i++) {
      const seen = state.byCode.get(codeOf(links[i].getAttribute('href')));
      if (seen && Number.isFinite(seen.order)) { base = seen.order - i; break; }
    }
    let changed = false;
    links.forEach((a, i) => {
      const code = codeOf(a.getAttribute('href'));
      if (!code) return;
      const views = readViews(a);
      if (views == null) return; // e.g. reel is hovered: Instagram swaps views for likes/comments
      const img = a.querySelector('img');
      let thumb = img?.currentSrc || img?.src || '';
      if (!thumb) {
        const bg = [...a.querySelectorAll('div')].map((d) => d.style.backgroundImage).find(Boolean);
        thumb = (bg?.match(/url\("?(.*?)"?\)/) || [])[1] || '';
      }
      const prev = state.byCode.get(code);
      if (!prev || (!prev.exact && prev.views !== views) || !Number.isFinite(prev.order)) changed = true;
      upsert(code, {
        views, thumb, order: prev && Number.isFinite(prev.order) ? prev.order : base + i,
        pinned: !!a.querySelector('svg[aria-label*="pin" i], svg[aria-label*="épingl" i], svg[aria-label*="fijad" i]') || null,
        caption: img?.alt?.slice(0, 300),
      });
    });
    // Match our grid to Instagram's layout.
    const r0 = links[0].getBoundingClientRect();
    if (r0.width > 0 && r0.height > 0) {
      state.cols = Math.min(6, Math.max(2, links.filter((a) => Math.abs(a.getBoundingClientRect().top - r0.top) < 3).length));
      state.ratio = r0.width / r0.height;
    }
    if (changed) scoreAll();
    return changed;
  }

  // Posting order: grid position when we have it, otherwise date.
  const chron = (x) => (Number.isFinite(x.order) ? x.order : 1e6 - (x.ts || 0) / 1e12);

  // Score = views ÷ median views of the reels posted around it (pinned reels vs. the overall median).
  function scoreAll() {
    const seq = state.items.filter((x) => !x.pinned && x.views > 0).sort((a, b) => chron(a) - chron(b));
    const globalMed = median(seq.map((x) => x.views)) || median(state.items.map((x) => x.views)) || 1;
    seq.forEach((it, i) => {
      const near = [];
      for (let j = Math.max(0, i - WINDOW); j < Math.min(seq.length, i + WINDOW + 1); j++) if (j !== i) near.push(seq[j].views);
      it.score = it.views / Math.max(1, median(near) || globalMed);
    });
    state.items.forEach((it) => { if (it.pinned || !it.views) it.score = it.views / globalMed; });
  }

  // ---------- Instagram API (bonus: exact numbers, likes, dates — may be blocked) ----------
  async function ig(path, body) {
    const headers = { 'x-ig-app-id': APP_ID, 'x-requested-with': 'XMLHttpRequest', 'x-asbd-id': '129477' };
    const csrf = cookie('csrftoken');
    if (csrf) headers['x-csrftoken'] = csrf;
    try { const c = sessionStorage.getItem('www-claim-v2'); if (c) headers['x-ig-www-claim'] = c; } catch {}
    const opts = { headers, credentials: 'include' };
    if (body) {
      opts.method = 'POST';
      headers['content-type'] = 'application/x-www-form-urlencoded';
      opts.body = new URLSearchParams(body).toString();
    }
    const res = await fetch(location.origin + path, opts);
    if (!res.ok) throw new Error(`${path.split('?')[0]} → ${res.status}`);
    if (!(res.headers.get('content-type') || '').includes('json')) throw new Error(`${path.split('?')[0]} → not JSON`);
    return res.json();
  }

  async function profileId(username) {
    if (known.get(username)) return known.get(username);
    try {
      const r = await ig(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`);
      if (r?.data?.user?.id) return r.data.user.id;
    } catch (e) { console.debug('[Outlier]', e.message); }
    try {
      const r = await ig(`/web/search/topsearch/?context=blended&query=${encodeURIComponent(username)}`);
      const hit = (r.users || []).map((x) => x.user).find((u) => u?.username?.toLowerCase() === username);
      if (hit?.pk || hit?.pk_id) return String(hit.pk || hit.pk_id);
    } catch (e) { console.debug('[Outlier]', e.message); }
    return null;
  }

  async function apiPage() {
    const user = state.user;
    try {
      if (!state.profileId) state.profileId = await profileId(user);
      if (!state.profileId || state.user !== user) return false;
      const body = { target_user_id: state.profileId, page_size: '12', include_feed_video: 'true' };
      if (state.apiCursor) body.max_id = state.apiCursor;
      const r = await ig('/api/v1/clips/user/', body);
      if (state.user !== user) return false;
      (r.items || []).forEach((x) => ingestMedia(x.media));
      state.apiOk = true;
      state.apiCursor = r.paging_info?.max_id || null;
      state.apiMore = !!(r.paging_info?.more_available && state.apiCursor);
      scoreAll();
      return true;
    } catch (e) {
      console.debug('[Outlier] API unavailable, using on-page data:', e.message);
      return false;
    } finally { state.apiTried = true; }
  }

  // Keep paging through the creator's reels (12 per request) until Instagram
  // says there are no more, so analysis covers the whole profile, not just the
  // first 12. A short pause between requests avoids Instagram rate limits.
  const MAX_REELS = 600;
  const PAGE_DELAY_MS = 900;
  // A failed request is retried with growing pauses (Instagram often rate-limits for a few seconds)
  // before we give up. If we do give up with reels still missing, state.apiStalled makes the page
  // fall back to Instagram's own grid, so scrolling still shows every reel.
  const RETRY_MS = [2000, 5000, 10000, 20000];
  async function pageWithRetry(user) {
    for (let i = 0; i <= RETRY_MS.length; i++) {
      if (state.user !== user || !alive()) return false;
      if (await apiPage()) return true;
      if (i < RETRY_MS.length) await sleep(RETRY_MS[i]);
    }
    return false;
  }
  async function loadAllPages(user) {
    state.apiStalled = false;
    if (!(await pageWithRetry(user))) { if (state.user === user) state.apiStalled = true; return render(); }
    render();
    while (state.user === user && state.apiMore && state.items.length < MAX_REELS && alive()) {
      await sleep(PAGE_DELAY_MS);
      if (!(await pageWithRetry(user))) { if (state.user === user) state.apiStalled = true; break; }
      render();
    }
    if (state.user === user && state.apiMore) state.apiStalled = true; // hit MAX_REELS
    render();
  }

  // Passive capture from inject.js.
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data?.__outlier || !alive()) return;
    for (const u of e.data.users || []) if (u.username && u.id) known.set(u.username, u.id);
    let mine = false;
    for (const raw of e.data.media || []) {
      if (raw.code) feed.set(raw.code, { ...feed.get(raw.code), ...raw, seq: feed.get(raw.code)?.seq ?? feedSeq++ });
      for (const key of [raw.owner, raw.ownerId].filter(Boolean)) {
        if (!captured.has(key)) captured.set(key, new Map());
        captured.get(key).set(raw.code, raw);
      }
      const myId = state.profileId || known.get(state.user);
      if (state.user && (raw.owner === state.user || (raw.ownerId && raw.ownerId === myId))) {
        ingestMedia(raw); mine = true;
      }
    }
    if (mine) { scoreAll(); render(); }
  });

  function pullCaptured() {
    for (const k of [state.user, known.get(state.user)].filter(Boolean)) captured.get(k)?.forEach(ingestMedia);
    scoreAll();
  }

  // ---------- view model ----------
  const hasDates = () => state.items.some((x) => x.ts);
  const hasLikes = () => state.items.some((x) => x.likes != null);
  const eff = () => {
    const needLikes = ['likes', 'comments', 'eng'].includes(state.sort);
    return {
      sort: needLikes && !hasLikes() ? 'score' : state.sort,
      period: hasDates() ? state.period : 0,
      filter: state.filter,
    };
  };
  const wantsCustom = () => { const e = eff(); return e.sort !== 'default' || e.filter > 0 || e.period > 0; };
  // Our sorted grid replaces Instagram's only when a sort/filter is active, we have data, and we're not scanning.
  // Never when the full list couldn't be loaded (then Instagram's grid stays, so scrolling shows every
  // reel) or when the person switched to Instagram's grid themselves.
  const customMode = () => wantsCustom() && state.items.length > 0 && !state.scanning &&
    !state.native && state.apiOk && !state.apiStalled;

  function visible() {
    const e = eff();
    const cutoff = e.period ? Date.now() - e.period * 864e5 : 0;
    const inPeriod = state.items.filter((x) => x.views > 0 && (!cutoff || (x.ts && x.ts >= cutoff)));
    const shown = inPeriod.filter((x) => x.score >= e.filter);
    const key = {
      default: (x) => -chron(x), new: (x) => -chron(x),
      score: (x) => x.score, views: (x) => x.views,
      likes: (x) => x.likes ?? -1, comments: (x) => x.comments ?? -1,
      eng: (x) => (x.views && x.likes != null ? (x.likes + (x.comments || 0)) / x.views : -1),
    }[e.sort];
    shown.sort((a, b) => key(b) - key(a));
    return { inPeriod, shown };
  }

  // ---------- inline UI ----------
  const CSS = `
  :host { display: block; width: 100%; flex-basis: 100%; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  .wrap { --fg: #0f1419; --mute: #737373; --line: #dbdbdb; --chip: #efefef; --accent: #ff3b5c;
    font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: var(--fg); }
  .wrap.dark { --fg: #f5f5f5; --mute: #a8a8a8; --line: #363636; --chip: #262626; }
  .bar { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; padding: 12px 4px; border-bottom: 1px solid var(--line); }
  .stats { display: flex; gap: 18px; flex: 1; min-width: 0; color: var(--mute); font-size: 13px; white-space: nowrap; align-items: center; }
  .stats b { color: var(--fg); font-weight: 600; font-variant-numeric: tabular-nums; margin-right: 4px; }
  .stats .hot b { color: var(--accent); }
  .link { background: none; border: 0; font: inherit; color: var(--fg); font-weight: 600; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
  .ctl { display: flex; gap: 6px; align-items: center; }
  select { appearance: none; font: inherit; font-size: 13px; font-weight: 600; color: var(--fg); cursor: pointer;
    background: var(--chip) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%23888' fill='none' stroke-width='1.5'/%3E%3C/svg%3E") no-repeat right 9px center;
    border: 0; border-radius: 8px; padding: 7px 26px 7px 12px; }
  select:disabled { opacity: .4; cursor: default; }
  .icon { background: none; border: 0; color: var(--mute); cursor: pointer; width: 32px; height: 32px; border-radius: 8px; display: grid; place-items: center; }
  .icon:hover { background: var(--chip); color: var(--fg); }
  .icon svg { width: 16px; height: 16px; }
  .grid { display: grid; grid-template-columns: repeat(var(--cols, 3), 1fr); gap: 2px; padding-top: 2px; }
  .grid[hidden], .foot[hidden] { display: none; }
  .card { position: relative; display: block; aspect-ratio: var(--ratio, .75); overflow: hidden; background: var(--chip); color: #fff; text-decoration: none; }
  .card img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .card::after { content: ""; position: absolute; inset: 60% 0 0; background: linear-gradient(transparent, rgba(0,0,0,.6)); }
  .views { position: absolute; left: 12px; bottom: 10px; z-index: 1; font-weight: 700; font-size: 15px; display: flex; align-items: center; gap: 5px; }
  .views svg { width: 12px; height: 12px; }
  .sub { position: absolute; right: 12px; bottom: 11px; z-index: 1; font-size: 12px; opacity: .85; }
  .x { position: absolute; top: 10px; left: 10px; z-index: 1; background: rgba(0,0,0,.6); font-size: 14px; font-weight: 700; padding: 3px 9px; border-radius: 99px; }
  .x.mid { background: #111; }
  .x.hot { background: var(--accent); }
  .dl { position: absolute; right: 8px; bottom: 8px; z-index: 2; width: 32px; height: 32px; border-radius: 50%; border: 0;
    background: rgba(0,0,0,.65); color: #fff; display: grid; place-items: center; cursor: pointer; opacity: 0; transition: opacity .12s; }
  .dl svg { width: 16px; height: 16px; }
  .card:hover .dl { opacity: 1; }
  .card:hover .sub { opacity: 0; }
  .dl:hover, .pv:hover { background: var(--accent); }
  .pv { position: absolute; right: 46px; bottom: 8px; z-index: 2; width: 32px; height: 32px; border-radius: 50%; border: 0;
    background: rgba(0,0,0,.65); color: #fff; display: grid; place-items: center; cursor: pointer; opacity: 0; transition: opacity .12s; }
  .pv svg { width: 16px; height: 16px; }
  .card:hover .pv { opacity: 1; }
  .mode { font: inherit; font-size: 13px; font-weight: 600; color: var(--fg); background: var(--chip); border: 0; border-radius: 8px; padding: 7px 12px; cursor: pointer; white-space: nowrap; }
  .mode.on { background: var(--accent); color: #fff; }
  .note { padding: 10px 4px; font-size: 13px; color: var(--mute); border-bottom: 1px solid var(--line); }
  .note[hidden] { display: none; }
  .note .link { font-size: 13px; }
  .foot { padding: 20px 0 28px; text-align: center; color: var(--mute); font-size: 13px; }
  .more { font: inherit; font-size: 13px; font-weight: 600; color: var(--fg); background: var(--chip); border: 0; border-radius: 8px; padding: 9px 18px; cursor: pointer; }
  `;
  const ICON = {
    dl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12m0 0l-5-5m5 5l5-5M5 20h14"/></svg>',
    play: '<svg viewBox="0 0 10 10" fill="currentColor"><path d="M1 0l9 5-9 5z"/></svg>',
    pv: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
  };

  let host, root, $;
  function build() {
    host = document.createElement('div');
    host.className = 'outlier-ext';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style>
      <div class="wrap">
        <div class="bar">
          <div class="stats" data-k="stats"></div>
          <div class="ctl">
            <select data-s="sort" title="Sort">
              <option value="default">Default order</option>
              <option value="score">Outlier score</option>
              <option value="views">Most views</option>
              <option value="new">Newest</option>
              <option value="eng" data-likes>Engagement</option>
              <option value="likes" data-likes>Most likes</option>
              <option value="comments" data-likes>Most comments</option>
            </select>
            <select data-s="filter" title="Minimum outlier score">
              <option value="0">All</option>
              <option value="1.5">1.5×+</option>
              <option value="2">2×+</option>
              <option value="3">3×+</option>
              <option value="5">5×+</option>
              <option value="10">10×+</option>
            </select>
            <select data-s="period" title="Posted within">
              <option value="0">All time</option>
              <option value="7">7d</option>
              <option value="30">30d</option>
              <option value="90">90d</option>
              <option value="365">1y</option>
            </select>
            <button class="mode" data-a="native" title="Switch between the extension's sorted grid and Instagram's own grid (shows every reel)"></button>
            <button class="icon" data-a="csv" title="Export CSV">${ICON.dl}</button>
          </div>
        </div>
        <div class="note" data-k="note" hidden></div>
        <div class="grid" data-k="grid" hidden></div>
        <div class="foot" data-k="foot" hidden></div>
      </div>`;
    $ = (k) => root.querySelector(`[data-k="${k}"]`);

    root.querySelectorAll('select').forEach((sel) => {
      sel.value = String(state[sel.dataset.s]);
      sel.onchange = () => {
        const k = sel.dataset.s;
        state[k] = k === 'sort' ? sel.value : Number(sel.value);
        try { chrome.storage.local.set({ [k]: state[k] }); } catch {}
        render();
      };
    });
    root.querySelector('[data-a="csv"]').onclick = exportCsv;
    root.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'reels') location.assign(`/${state.user}/reels/`);
      if (a === 'native') {
        state.native = !state.native;
        try { chrome.storage.local.set({ native: state.native }); } catch {}
        render();
      }
      if (a === 'retry') { const u = state.user; state.apiStalled = false; state.apiMore = true; render(); loadAllPages(u); }
      if (a === 'dl') { e.preventDefault(); e.stopPropagation(); downloadReel(e.target.closest('[data-a]').dataset.code); }
      if (a === 'pv') { e.preventDefault(); e.stopPropagation(); openPreview(e.target.closest('[data-a]').dataset.code); }
    });
  }

  function anchor() {
    return document.querySelector('main [role="tablist"]') || document.querySelector('main header');
  }

  function ensureMounted() {
    if (!state.user) { host?.remove(); return; }
    const a = anchor();
    if (!a) return;
    if (!host) build();
    if (!host.isConnected || host.previousElementSibling !== a) { a.after(host); render(); }
    const bg = getComputedStyle(document.body).backgroundColor.match(/\d+/g) || [255, 255, 255];
    root.querySelector('.wrap').classList.toggle('dark', (+bg[0] + +bg[1] + +bg[2]) / 3 < 100);
  }

  // Instagram's own grid: the branch next to our bar that holds the reel links.
  function nativeGrid() {
    if (!host?.isConnected) return null;
    const link = document.querySelector('main a[href*="/reel/"], main a[href*="/p/"]');
    if (!link) return null;
    let el = link;
    while (el.parentElement && !el.parentElement.contains(host)) el = el.parentElement;
    return el.contains(host) ? null : el;
  }

  function badgeStyle(s) {
    const bg = s >= OUTLIER_X ? '#ff3b5c' : s >= 1.5 ? '#111' : 'rgba(0,0,0,.6)';
    return `position:absolute;top:10px;left:10px;z-index:3;pointer-events:none;color:#fff;font:700 14px -apple-system,system-ui,sans-serif;padding:3px 9px;border-radius:99px;background:${bg};box-shadow:0 1px 4px rgba(0,0,0,.3)`;
  }

  function syncNative() {
    const custom = customMode();
    const g = nativeGrid();
    if (g && custom && !g.dataset.outlierHidden) { g.dataset.outlierHidden = '1'; g.style.display = 'none'; }
    document.querySelectorAll('[data-outlier-hidden]').forEach((el) => {
      if (!custom || el !== g) { delete el.dataset.outlierHidden; el.style.display = ''; }
    });
    if (custom) return;
    // Score badge on every one of Instagram's own reel thumbnails.
    document.querySelectorAll('main a[href*="/reel/"]').forEach((a) => {
      const code = codeOf(a.getAttribute('href'));
      if (code && !a.querySelector(':scope > [data-outlier-dl]')) {
        const d = document.createElement('button');
        d.dataset.outlierDl = ''; d.dataset.code = code; d.title = 'Download reel'; d.innerHTML = ICON.dl;
        if (getComputedStyle(a).position === 'static') a.style.position = 'relative';
        a.appendChild(d);
      }
      if (code && !a.querySelector(':scope > [data-outlier-pv]')) {
        const p = document.createElement('button');
        p.dataset.outlierPv = ''; p.dataset.code = code; p.title = 'Preview (no need to leave the page)'; p.innerHTML = ICON.pv;
        a.appendChild(p);
      }
      const it = state.byCode.get(code);
      let b = a.querySelector(':scope > [data-outlier-badge]');
      if (!it || !it.views) { b?.remove(); return; }
      if (!b) {
        b = document.createElement('span');
        b.dataset.outlierBadge = '';
        if (getComputedStyle(a).position === 'static') a.style.position = 'relative';
        a.appendChild(b);
      }
      const txt = xfmt(it.score);
      if (b.textContent !== txt) { b.textContent = txt; b.style.cssText = badgeStyle(it.score); }
    });
  }

  function render() {
    if (!root) return;
    const { inPeriod, shown } = visible();
    const views = inPeriod.map((x) => x.views);

    // Disable controls that need data we don't have.
    const likesOk = hasLikes(), datesOk = hasDates();
    root.querySelectorAll('option[data-likes]').forEach((o) => { o.disabled = !likesOk; });
    const per = root.querySelector('[data-s="period"]');
    per.disabled = !datesOk;
    per.title = datesOk ? 'Posted within' : 'Post dates aren’t available for this profile';

    let stats;
    if (views.length) stats =
      `<span><b>${fmt(median(views))}</b>median</span><span><b>${fmt(mean(views))}</b>avg</span>` +
      `<span class="hot"><b>${inPeriod.filter((x) => x.score >= OUTLIER_X).length}</b>outliers</span>` +
      `<span><b>${inPeriod.length}</b>reels</span>`;
    else if (!onReelsTab()) stats = `<span>Open the <button class="link" data-a="reels">Reels tab</button> to analyze views</span>`;
    else stats = '<span>Reading reels…</span>';
    $('stats').innerHTML = stats;

    const custom = customMode();
    const mode = root.querySelector('[data-a="native"]');
    mode.textContent = state.native ? 'Instagram grid' : 'Sorted grid';
    mode.classList.toggle('on', state.native);
    const note = $('note');
    const blocked = wantsCustom() && !state.native && state.apiTried && (!state.apiOk || state.apiStalled);
    note.hidden = !blocked;
    if (blocked) note.innerHTML = `Instagram stopped sending the full reel list after ${state.items.length} reels, ` +
      `so sorting is paused and Instagram's own grid is shown: scroll to see every reel. ` +
      `<button class="link" data-a="retry">Try again</button>`;
    const grid = $('grid'), foot = $('foot');
    grid.hidden = !custom; foot.hidden = !custom;
    if (custom) {
      grid.style.setProperty('--cols', state.cols);
      grid.style.setProperty('--ratio', state.ratio);
      grid.innerHTML = shown.map((x) => {
        const cls = x.score >= OUTLIER_X ? 'hot' : x.score >= 1.5 ? 'mid' : '';
        const sub = x.ts ? age(x.ts) : x.likes != null ? '♥ ' + fmt(x.likes) : '';
        const tip = [x.likes != null && `${fmt(x.likes)} likes`, x.comments != null && `${fmt(x.comments)} comments`, x.caption].filter(Boolean).join(' · ');
        return `<a class="card" href="${esc(x.url)}" title="${esc(tip)}">
          ${x.thumb ? `<img src="${esc(x.thumb)}" loading="lazy" alt="">` : ''}
          <span class="x ${cls}">${xfmt(x.score)}</span>
          <span class="views">${ICON.play}${fmt(x.views)}</span>${sub ? `<span class="sub">${sub}</span>` : ''}
          <button class="pv" data-a="pv" data-code="${esc(x.code)}" title="Preview (no need to leave the page)">${ICON.pv}</button>
          <button class="dl" data-a="dl" data-code="${esc(x.code)}" title="Download reel">${ICON.dl}</button></a>`;
      }).join('');
      foot.innerHTML =
        (!shown.length ? '<p style="margin-bottom:12px">No reels match these filters.</p>' : '') +
        (state.apiMore && state.items.length < MAX_REELS ? `${state.items.length} reels analyzed · loading more…` : `${state.items.length} reels analyzed`);
    }
    syncNative();
  }

  function exportCsv() {
    const { shown } = visible();
    if (!shown.length) return toast('Nothing to export yet');
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['url', 'views', 'outlier_x', 'likes', 'comments', 'engagement_pct', 'posted', 'pinned', 'caption']]
      .concat(shown.map((x) => [x.url, x.views, x.score.toFixed(2), x.likes, x.comments,
        x.views && x.likes != null ? (((x.likes + (x.comments || 0)) / x.views) * 100).toFixed(2) : '',
        x.ts ? new Date(x.ts).toISOString().slice(0, 10) : '', x.pinned ? 'yes' : '', (x.caption || '').replace(/\s+/g, ' ')]));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(q).join(',')).join('\n')], { type: 'text/csv' }));
    a.download = `${state.user}-reels.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }



  // ---------- 🔊 always sound on ----------
  // Instagram mutes reels by default. Unmute every video unless *you* muted one (we remember that choice).
  // Browsers only allow sound after you've clicked/pressed a key on the page once, so we wait for that.
  let soundOn = true, lastInput = 0;
  try { chrome.storage.local.get(['soundOn'], (s) => { if (s?.soundOn != null) soundOn = s.soundOn; }); } catch {}
  const markInput = (e) => { if (e.isTrusted) lastInput = Date.now(); };
  const canSound = () => navigator.userActivation?.hasBeenActive !== false;
  // Instagram's own speaker button sitting on this video, if it currently says "muted".
  const MUTED_RE = /audio is muted|sound is off|sound off|unmute|muted|stumm|silenci|coupé|disattivat/i;
  function igMutedButton(v) {
    const r = v.getBoundingClientRect();
    for (const svg of document.querySelectorAll('svg[aria-label]')) {
      if (!MUTED_RE.test(svg.getAttribute('aria-label')) || /playing/i.test(svg.getAttribute('aria-label'))) continue;
      const b = svg.closest('button,[role="button"]') || svg.parentElement;
      const br = b.getBoundingClientRect();
      if (br.width && br.left >= r.left - 8 && br.right <= r.right + 8 && br.top >= r.top - 8 && br.bottom <= r.bottom + 8) return b;
    }
    return null;
  }
  function unmute(v) {
    if (!soundOn || !v.muted || !canSound()) return;
    if (Date.now() - (v.__outlierTried || 0) < 1500) return; // one attempt at a time per video
    v.__outlierTried = Date.now();
    const wasPlaying = !v.paused;
    // Prefer Instagram's own button: Instagram then keeps sound on for the next reels too, and its icon stays right.
    const b = v.getRootNode() === document && !v.dataset.outlierHover && igMutedButton(v);
    if (b) b.click();
    setTimeout(() => {
      if (v.muted) { v.muted = false; if (v.volume === 0) v.volume = 1; }
      // If the browser still refuses sound, it pauses the video — keep it playing muted instead.
      setTimeout(() => { if (wasPlaying && v.paused) { v.muted = true; v.play().catch(() => {}); } }, 120);
    }, b ? 250 : 0);
  }
  function onVolume(e) {
    const v = e.target;
    if (!(v instanceof HTMLVideoElement)) return;
    if (Date.now() - lastInput < 600 && v.currentTime > 0.5 && !v.dataset.outlierHover) { // you clicked mute/unmute → remember it
      const want = !v.muted && v.volume > 0;
      if (want !== soundOn) { soundOn = want; try { chrome.storage.local.set({ soundOn }); } catch {} }
    } else unmute(v); // Instagram muted it on its own → undo
  }
  const onPlay = (e) => { if (e.target instanceof HTMLVideoElement) unmute(e.target); };
  const unmuteAll = () => document.querySelectorAll('video').forEach((v) => { if (!v.paused) unmute(v); });
  ['pointerdown', 'keydown'].forEach((t) => document.addEventListener(t, markInput, true));
  document.addEventListener('volumechange', onVolume, true);
  document.addEventListener('play', onPlay, true);
  // Your first click or key press on a fresh tab is what lets the browser play sound → turn it on right then.
  const onActivate = (e) => { if (e.isTrusted) setTimeout(unmuteAll, 0); };
  ['pointerup', 'keyup'].forEach((t) => document.addEventListener(t, onActivate, true));

  // ---------- 👀 preview: hover to play, or open a popup player without leaving the grid ----------
  const HOVER_DELAY = 350;
  let hov = null;
  function stopHover() {
    if (!hov) return;
    clearTimeout(hov.timer);
    if (hov.v) { hov.v.pause(); hov.v.removeAttribute('src'); hov.v.load(); hov.v.remove(); }
    hov = null;
  }
  // Finds the reel thumbnail under the pointer — on Instagram's grid or inside our own (shadow DOM) grid.
  const reelAnchor = (e) => e.composedPath().find((el) => el.tagName === 'A' && codeOf(el.getAttribute('href')));
  function onHover(e) {
    if (!alive() || pvOpen()) return;
    const a = reelAnchor(e);
    if (a === hov?.a) return;
    stopHover();
    if (!a || !state.user) return;
    const code = codeOf(a.getAttribute('href'));
    const h = hov = { a, code };
    h.timer = setTimeout(async () => {
      const url = await videoUrl(code).catch(() => null);
      if (hov !== h || !url || !a.isConnected) return;
      const v = document.createElement('video');
      v.dataset.outlierHover = '';
      v.muted = !(soundOn && canSound()); v.loop = true; v.playsInline = true; v.src = url;
      v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
      v.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:1;pointer-events:none;background:#000;opacity:0;transition:opacity .15s';
      v.onplaying = () => { v.style.opacity = '1'; };
      if (getComputedStyle(a).position === 'static') a.style.position = 'relative';
      a.insertBefore(v, a.querySelector(':scope > .x')); // our grid: keep the score badge above the video
      h.v = v;
    }, HOVER_DELAY);
  }
  document.addEventListener('mouseover', onHover, true);

  const PV_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  [hidden] { display: none !important; }
  .bg { position: fixed; inset: 0; z-index: 2147483647; background: rgba(0,0,0,.88); display: flex; align-items: center; justify-content: center; gap: 20px;
    font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #f5f5f5; }
  .stage { position: relative; height: min(88vh, 900px); aspect-ratio: 9 / 16; background: #000; border-radius: 12px; overflow: hidden; }
  video { width: 100%; height: 100%; object-fit: contain; display: block; cursor: pointer; }
  .msg { position: absolute; inset: 0; display: grid; place-items: center; color: #ccc; font-size: 13px; text-align: center; padding: 20px;
    background: rgba(0,0,0,.35); pointer-events: none; }
  .big { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); width: 72px; height: 72px; border-radius: 50%; border: 0;
    background: rgba(0,0,0,.55); color: #fff; display: grid; place-items: center; cursor: pointer; }
  .big svg { width: 30px; height: 30px; margin-left: 4px; }
  .ctrl { position: absolute; left: 0; right: 0; bottom: 0; padding: 28px 12px 10px; background: linear-gradient(transparent, rgba(0,0,0,.8));
    display: flex; flex-direction: column; gap: 6px; opacity: 0; transition: opacity .15s; }
  .stage:hover .ctrl, .stage.paused .ctrl { opacity: 1; }
  .bar { position: relative; height: 16px; cursor: pointer; display: flex; align-items: center; touch-action: none; }
  .bar::before { content: ""; position: absolute; left: 0; right: 0; height: 4px; border-radius: 2px; background: rgba(255,255,255,.3); }
  .fill { position: absolute; left: 0; height: 4px; border-radius: 2px; background: #ff3b5c; }
  .knob { position: absolute; width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; background: #fff; }
  .row { display: flex; align-items: center; gap: 4px; }
  .b { width: 32px; height: 32px; border: 0; border-radius: 8px; background: none; color: #fff; display: grid; place-items: center; cursor: pointer; font-family: inherit; font-weight: 700; font-size: 12px; }
  .b:hover { background: rgba(255,255,255,.18); }
  .b svg { width: 18px; height: 18px; }
  .b.sp { width: auto; padding: 0 8px; }
  .time { font-size: 12px; font-variant-numeric: tabular-nums; color: #ddd; margin: 0 4px; white-space: nowrap; }
  .gap { flex: 1; }
  input[type=range] { width: 64px; accent-color: #fff; cursor: pointer; }
  .side { width: 300px; max-height: min(88vh, 900px); overflow: auto; display: flex; flex-direction: column; gap: 14px; }
  .x { align-self: flex-start; font-weight: 700; font-size: 15px; padding: 3px 11px; border-radius: 99px; background: rgba(255,255,255,.15); }
  .x.mid { background: #333; } .x.hot { background: #ff3b5c; }
  .nums { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .nums div { background: #1c1c1c; border-radius: 10px; padding: 10px 12px; }
  .nums b { display: block; font-size: 18px; font-variant-numeric: tabular-nums; }
  .nums span { color: #a8a8a8; font-size: 12px; }
  .cap { color: #d0d0d0; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
  .btns { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .btn { font: inherit; font-weight: 600; font-size: 13px; color: #fff; background: #262626; border: 0; border-radius: 8px; padding: 9px 12px; cursor: pointer; text-align: center; text-decoration: none; }
  .btn:hover { background: #ff3b5c; }
  .pos { color: #a8a8a8; font-size: 12px; }
  .music { background: #1c1c1c; border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
  .music span { color: #a8a8a8; font-size: 12px; }
  .music b { font-size: 15px; word-break: break-word; }
  .music .btns { margin-top: 4px; }
  .nav, .close { position: fixed; border: 0; background: rgba(255,255,255,.12); color: #fff; border-radius: 50%; cursor: pointer; display: grid; place-items: center; }
  .nav:hover, .close:hover { background: rgba(255,255,255,.25); }
  .nav { top: 50%; transform: translateY(-50%); width: 44px; height: 44px; font-size: 22px; }
  .nav[disabled] { opacity: .2; cursor: default; }
  .prev { left: 24px; } .next { right: 24px; }
  .close { top: 20px; right: 24px; width: 40px; height: 40px; font-size: 20px; }
  .hint { position: fixed; bottom: 14px; left: 50%; transform: translateX(-50%); color: #777; font-size: 12px; white-space: nowrap; }
  @media (max-width: 900px) { .side { display: none; } }
  `;
  const PI = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
    vol: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 8.5a5 5 0 010 7M19 5.5a9 9 0 010 13"/></svg>',
    mute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>',
  };
  let pvHost = null, pvRoot = null, pvRaf = 0, pv = { list: [], i: 0, token: 0 };
  const pvOpen = () => pvHost?.isConnected && !pvRoot.querySelector('.bg').hidden;
  const pq = (sel) => pvRoot.querySelector(sel);
  const clock = (t) => { t = Math.max(0, t || 0); return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); };
  const SPEEDS = [1, 1.5, 2, 0.5];

  function buildPreview() {
    pvHost = document.createElement('div');
    pvHost.id = 'outlier-preview';
    pvRoot = pvHost.attachShadow({ mode: 'open' });
    pvRoot.innerHTML = `<style>${PV_CSS}</style>
      <div class="bg" hidden>
        <button class="close" data-p="close" title="Close (Esc)">✕</button>
        <button class="nav prev" data-p="prev" title="Previous reel (←)">‹</button>
        <div class="stage paused">
          <video playsinline loop></video>
          <div class="msg" hidden></div>
          <button class="big" data-p="toggle" title="Play (space)">${PI.play}</button>
          <div class="ctrl">
            <div class="bar" data-p="seek"><div class="fill"></div><div class="knob"></div></div>
            <div class="row">
              <button class="b" data-p="toggle" data-k="pp" title="Play / pause (space)">${PI.play}</button>
              <span class="time">0:00 / 0:00</span>
              <span class="gap"></span>
              <button class="b sp" data-p="speed" title="Playback speed">1×</button>
              <button class="b" data-p="mute" data-k="mute" title="Mute (M)">${PI.vol}</button>
              <input type="range" min="0" max="1" step="0.05" value="1" title="Volume">
              <button class="b" data-p="shot" title="Copy this frame (S)">${CAMERA}</button>
              <button class="b" data-p="trim" title="Trim in editor (T)">${SCISSORS}</button>
              <button class="b" data-p="music" title="Download music (A)">${NOTE}</button>
              <button class="b" data-p="dl" title="Download (D)">${ICON.dl}</button>
            </div>
          </div>
        </div>
        <div class="side"></div>
        <button class="nav next" data-p="next" title="Next reel (→)">›</button>
        <div class="hint">← → reels · space play/pause · , . step frame · J / L ∓5s · M mute · S screenshot · T trim · A music · Esc close</div>
      </div>`;
    const bg = pq('.bg'), v = pq('video'), stage = pq('.stage'), vol = pq('input[type=range]');
    bg.addEventListener('click', (e) => {
      if (e.target === v) return pvToggle();
      const p = e.target.closest('[data-p]')?.dataset.p;
      if (p === 'close' || e.target === bg) closePreview();
      else if (p) pvAction(p);
    });
    const syncPlay = () => {
      stage.classList.toggle('paused', v.paused);
      pq('.big').hidden = !v.paused || !v.src;
      pq('[data-k="pp"]').innerHTML = v.paused ? PI.play : PI.pause;
    };
    v.addEventListener('play', syncPlay); v.addEventListener('pause', syncPlay); v.addEventListener('emptied', syncPlay);
    v.addEventListener('waiting', () => { if (v.src) { pq('.msg').hidden = false; pq('.msg').textContent = 'Loading…'; } });
    v.addEventListener('playing', () => { pq('.msg').hidden = true; });
    v.addEventListener('canplay', () => { pq('.msg').hidden = true; });
    v.addEventListener('volumechange', () => {
      pq('[data-k="mute"]').innerHTML = v.muted || !v.volume ? PI.mute : PI.vol;
      vol.value = v.muted ? 0 : v.volume;
    });
    vol.addEventListener('input', () => { v.volume = +vol.value; v.muted = +vol.value === 0; });
    // Drag to seek.
    const bar = pq('.bar');
    const seekTo = (e) => {
      const r = bar.getBoundingClientRect();
      if (v.duration) v.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * v.duration;
    };
    bar.addEventListener('pointerdown', (e) => { bar.setPointerCapture(e.pointerId); seekTo(e); });
    bar.addEventListener('pointermove', (e) => { if (bar.hasPointerCapture(e.pointerId)) seekTo(e); });
    document.documentElement.appendChild(pvHost);
  }

  // Smooth progress bar while the popup is open.
  function pvTick() {
    if (!pvOpen()) { pvRaf = 0; return; }
    const v = pq('video'), f = v.duration ? (v.currentTime / v.duration) * 100 : 0;
    pq('.fill').style.width = f + '%';
    pq('.knob').style.left = f + '%';
    pq('.time').textContent = `${clock(v.currentTime)} / ${clock(v.duration)}`;
    pvRaf = requestAnimationFrame(pvTick);
  }

  const pvToggle = () => { const v = pq('video'); if (!v.src) return; v.paused ? v.play().catch(() => {}) : v.pause(); };
  function pvAction(p) {
    const v = pq('video'), code = pv.list[pv.i];
    if (p === 'prev') stepPreview(-1);
    else if (p === 'next') stepPreview(1);
    else if (p === 'toggle') pvToggle();
    else if (p === 'mute') { v.muted = !v.muted; if (!v.muted && !v.volume) v.volume = 1; }
    else if (p === 'speed') {
      v.playbackRate = SPEEDS[(SPEEDS.indexOf(v.playbackRate) + 1) % SPEEDS.length];
      pq('[data-p="speed"]').textContent = v.playbackRate + '×';
    }
    else if (p === 'shot') takeShot(v, code);
    else if (p === 'trim') { v.pause(); openEditor(code); }
    else if (p === 'dl') downloadReel(code);
    else if (p === 'save') addToBurner(code);
    else if (p === 'music') downloadMusic(code);
    else if (p === 'music-copy') {
      const mu = musicOf(minfo.get(code));
      if (mu) navigator.clipboard.writeText(mu.artist ? `${mu.title} — ${mu.artist}` : mu.title)
        .then(() => toast('Song name copied'), () => toast('Couldn’t copy'));
    }
  }

  // The reels in the order you see them on screen, so ←/→ walks the grid.
  function previewList() {
    if (customMode()) return visible().shown.map((x) => x.code);
    return [...new Set([...document.querySelectorAll('main a[href*="/reel/"]')].map((a) => codeOf(a.getAttribute('href'))).filter(Boolean))];
  }

  function openPreview(code) {
    if (!code) return;
    stopHover();
    if (!pvHost?.isConnected) buildPreview();
    pv.list = previewList();
    if (!pv.list.includes(code)) pv.list.unshift(code);
    pv.i = pv.list.indexOf(code);
    pq('.bg').hidden = false;
    document.addEventListener('keydown', pvKeys, true);
    if (!pvRaf) pvRaf = requestAnimationFrame(pvTick);
    showPreview();
  }

  function closePreview() {
    if (!pvRoot) return;
    const v = pq('video');
    v.pause(); v.removeAttribute('src'); v.load();
    pq('.bg').hidden = true;
    pv.token++;
    document.removeEventListener('keydown', pvKeys, true);
  }

  function stepPreview(d) {
    const i = pv.i + d;
    if (i < 0 || i >= pv.list.length) return;
    pv.i = i;
    showPreview();
  }

  function pvKeys(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return; // leave ⌘C etc. alone
    const v = pq('video'), k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const frame = 1 / 30;
    if (k === 'Escape') closePreview();
    else if (k === 'ArrowRight' || k === 'ArrowDown') stepPreview(1);
    else if (k === 'ArrowLeft' || k === 'ArrowUp') stepPreview(-1);
    else if (k === ' ' || k === 'k') pvToggle();
    else if (k === 'm') pvAction('mute');
    else if (k === 's') pvAction('shot');
    else if (k === 't') pvAction('trim');
    else if (k === 'd') pvAction('dl');
    else if (k === 'a') pvAction('music');
    else if (k === 'j') v.currentTime = Math.max(0, v.currentTime - 5);
    else if (k === 'l') v.currentTime = Math.min(v.duration || 0, v.currentTime + 5);
    else if (k === ',') { v.pause(); v.currentTime = Math.max(0, v.currentTime - frame); }
    else if (k === '.') { v.pause(); v.currentTime = Math.min(v.duration || 0, v.currentTime + frame); }
    else return;
    e.preventDefault(); e.stopImmediatePropagation(); // keep Instagram from reacting too
  }

  function renderSide(code) {
    const it = state.byCode.get(code) || {};
    const raw = feed.get(code) || {};
    const views = it.views || raw.play_count || raw.ig_play_count || raw.view_count;
    const likes = it.likes ?? raw.like_count, comments = it.comments ?? raw.comment_count;
    const ts = it.ts || (raw.taken_at ? raw.taken_at * 1000 : null);
    const cls = it.score >= OUTLIER_X ? 'hot' : it.score >= 1.5 ? 'mid' : '';
    const eng = views && likes != null ? (((likes + (comments || 0)) / views) * 100).toFixed(1) + '%' : null;
    const posted = ts ? new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : null;
    const cap = it.caption || raw.caption;
    const full = minfo.get(code), mu = musicOf(full);
    const music = !full ? '<div class="music"><span>🎵 Loading music…</span></div>'
      : mu ? `<div class="music">
          <span>🎵 ${mu.kind === 'song' ? 'Song' : 'Original audio'}</span>
          <b>${esc(mu.title)}</b>${mu.artist ? `<span>${esc(mu.artist)}</span>` : ''}
          <div class="btns">
            <button class="btn" data-p="music">Download music</button>
            ${mu.page ? `<a class="btn" href="${esc(mu.page)}" target="_blank" rel="noopener">Audio page ↗</a>`
              : '<button class="btn" data-p="music-copy">Copy name</button>'}
          </div>
          ${mu.page ? '<button class="btn" data-p="music-copy">Copy song name</button>' : ''}
        </div>`
      : `<div class="music"><span>🎵 No music tag on this reel</span>
          <button class="btn" data-p="music">Extract reel audio</button></div>`;
    pq('.side').innerHTML = `
      ${it.views ? `<span class="x ${cls}">${xfmt(it.score)} outlier</span>` : ''}
      <div class="nums">
        <div><b>${fmt(views)}</b><span>views</span></div>
        <div><b>${fmt(likes)}</b><span>likes</span></div>
        <div><b>${fmt(comments)}</b><span>comments</span></div>
        <div><b>${eng || '–'}</b><span>engagement</span></div>
        <div style="grid-column:span 2"><b>${posted || '–'}</b><span>${ts ? age(ts) + ' ago' : 'posted'}</span></div>
      </div>
      <div class="btns">
        <a class="btn" href="https://www.instagram.com/reel/${esc(code)}/" target="_blank" rel="noopener">Open reel ↗</a>
        <button class="btn" data-p="dl">Download</button>
        <button class="btn" data-p="shot">Screenshot</button>
        <button class="btn" data-p="trim">Trim / edit</button>
        <button class="btn" data-p="save" style="grid-column:1/-1">Add to Burner</button>
      </div>
      ${music}
      <p class="pos">${pv.i + 1} of ${pv.list.length}</p>
      ${cap ? `<p class="cap">${esc(cap)}</p>` : ''}`;
  }

  async function showPreview() {
    const code = pv.list[pv.i];
    const token = ++pv.token;
    const v = pq('video'), msg = pq('.msg');
    pq('.prev').disabled = pv.i === 0;
    pq('.next').disabled = pv.i >= pv.list.length - 1;
    renderSide(code);
    // The grid only shows views — fetch likes, comments and date for this reel.
    mediaInfo(code).then(() => { if (token === pv.token) renderSide(code); });

    v.pause(); v.removeAttribute('src'); v.load();
    v.poster = state.byCode.get(code)?.thumb || '';
    msg.hidden = false; msg.textContent = 'Loading…';
    const url = await videoUrl(code).catch(() => null);
    if (token !== pv.token) return;
    if (!url) { msg.textContent = 'Couldn’t load this video — use “Open reel”.'; return; }
    v.src = url;
    v.playbackRate = +pq('[data-p="speed"]').textContent.replace('×', '') || 1;
    v.muted = !soundOn;
    v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
    // Warm up the neighbours so ←/→ is instant.
    [pv.list[pv.i + 1], pv.list[pv.i - 1]].filter(Boolean).forEach((c) => videoUrl(c).catch(() => {}));
  }

  // ---------- ✂ trim button on the reel you're watching ----------
  const SCISSORS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12"/></svg>';
  let clipBtn = null;

  const feedCode = () => (location.pathname.match(/\/(?:reels?|p)\/([A-Za-z0-9_-]{5,})/) || [])[1] || null;

  // The address bar can lag behind / jump ahead of the reel you're actually looking at (Instagram
  // switches it as soon as the next reel peeks in). Check the URL's reel against the length of the video
  // on screen; if they don't match, pick the loaded reel next to it in the feed whose length does.
  function onScreenCode(v) {
    const urlCode = feedCode();
    const d = v?.duration;
    if (!urlCode || !isFinite(d) || d <= 0) return urlCode;
    const fits = (m) => m?.duration && Math.abs(m.duration - d) < 0.75;
    const cur = feed.get(urlCode);
    if (!cur?.duration || fits(cur)) return urlCode;
    const near = [...feed.values()].filter(fits)
      .sort((a, b) => Math.abs(a.seq - cur.seq) - Math.abs(b.seq - cur.seq) || b.seq - a.seq);
    return near[0]?.code || urlCode;
  }

  // Ask inject.js (page world) which reel this exact <video> element belongs to.
  function codeOfVideo(v) {
    if (!v) return Promise.resolve(null);
    const id = Math.random().toString(36).slice(2);
    v.dataset.outlierWhich = id;
    return new Promise((resolve) => {
      const done = (code) => { removeEventListener('message', on); delete v.dataset.outlierWhich; resolve(code || null); };
      const on = (e) => { if (e.source === window && e.data?.__outlierWhichReply === id) done(e.data.code); };
      addEventListener('message', on);
      setTimeout(() => done(null), 500);
      window.postMessage({ __outlierWhich: id }, location.origin);
    });
  }

  // The video taking up most of the screen.
  function mainVideo() {
    let best = null, area = 0;
    document.querySelectorAll('video').forEach((v) => {
      const r = v.getBoundingClientRect();
      const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      if (w * h > area) { area = w * h; best = v; }
    });
    return area > 40000 ? best : null;
  }

  function placeClip() {
    const code = feedCode();
    const v = code && mainVideo();
    placeShot(v);
    placeMusic(v, code);
    placeSave(v, code);
    if (!v) { if (clipBtn) clipBtn.style.display = 'none'; return; }
    if (!clipBtn) {
      clipBtn = document.createElement('button');
      clipBtn.id = 'outlier-clip';
      clipBtn.title = 'Trim & download';
      clipBtn.innerHTML = SCISSORS;
      clipBtn.style.cssText = 'position:fixed;z-index:2147483646;width:36px;height:36px;border-radius:50%;border:0;padding:0;' +
        'background:rgba(0,0,0,.55);color:#fff;display:grid;place-items:center;cursor:pointer;backdrop-filter:blur(6px);transition:background .12s';
      clipBtn.onmouseenter = () => { clipBtn.style.background = '#ff3b5c'; };
      clipBtn.onmouseleave = () => { clipBtn.style.background = 'rgba(0,0,0,.55)'; };
      clipBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openEditor(); };
      document.documentElement.appendChild(clipBtn);
    }
    const r = v.getBoundingClientRect();
    clipBtn.dataset.code = code;
    clipBtn.style.display = 'grid';
    clipBtn.style.top = Math.max(8, r.top + 12) + 'px';
    clipBtn.style.left = Math.max(8, r.left + 12) + 'px';
  }

  let musicBtn = null;
  function placeMusic(v, code) {
    if (!v) { if (musicBtn) musicBtn.style.display = 'none'; return; }
    if (!musicBtn) {
      musicBtn = document.createElement('button');
      musicBtn.id = 'outlier-music';
      musicBtn.title = 'Download the music';
      musicBtn.innerHTML = NOTE;
      musicBtn.style.cssText = 'position:fixed;z-index:2147483646;width:36px;height:36px;border-radius:50%;border:0;padding:0;' +
        'background:rgba(0,0,0,.55);color:#fff;display:grid;place-items:center;cursor:pointer;backdrop-filter:blur(6px);transition:background .12s';
      musicBtn.onmouseenter = () => { musicBtn.style.background = '#ff3b5c'; };
      musicBtn.onmouseleave = () => { musicBtn.style.background = 'rgba(0,0,0,.55)'; };
      musicBtn.onclick = async (e) => {
        e.preventDefault(); e.stopPropagation();
        const mv = mainVideo();
        downloadMusic((await codeOfVideo(mv)) || onScreenCode(mv) || musicBtn.dataset.code);
      };
      document.documentElement.appendChild(musicBtn);
    }
    const r = v.getBoundingClientRect();
    musicBtn.dataset.code = code;
    musicBtn.style.display = 'grid';
    musicBtn.style.top = Math.max(52, r.top + 56) + 'px';
    musicBtn.style.left = Math.max(8, r.left + 12) + 'px';
  }

  let saveBtn = null;
  function placeSave(v, code) {
    if (!v) { if (saveBtn) saveBtn.style.display = 'none'; return; }
    if (!saveBtn) {
      saveBtn = document.createElement('button');
      saveBtn.id = 'outlier-save';
      saveBtn.ariaLabel = 'Add to Burner';
      saveBtn.innerHTML = SAVE + '<span style="display:none">Add to Burner</span>'; // the label shows on hover
      saveBtn.style.cssText = 'position:fixed;z-index:2147483646;height:36px;min-width:36px;border-radius:18px;border:0;padding:0 9px;gap:6px;' +
        'background:rgba(0,0,0,.55);color:#fff;font:600 13px -apple-system,system-ui,sans-serif;align-items:center;cursor:pointer;backdrop-filter:blur(6px);transition:background .12s';
      const hover = (on) => { saveBtn.style.background = on ? '#ff3b5c' : 'rgba(0,0,0,.55)'; saveBtn.lastChild.style.display = on ? '' : 'none'; };
      saveBtn.onmouseenter = () => hover(true);
      saveBtn.onmouseleave = () => hover(false);
      saveBtn.onclick = async (e) => {
        e.preventDefault(); e.stopPropagation();
        const mv = mainVideo();
        addToBurner((await codeOfVideo(mv)) || onScreenCode(mv) || saveBtn.dataset.code);
      };
      document.documentElement.appendChild(saveBtn);
    }
    const r = v.getBoundingClientRect();
    saveBtn.dataset.code = code;
    saveBtn.style.display = 'flex';
    saveBtn.style.top = Math.max(96, r.top + 100) + 'px';
    saveBtn.style.left = Math.max(8, r.left + 12) + 'px';
  }

  let opening = false;
  async function openEditor(knownCode) {
    if (opening) return;
    opening = true;
    const v = knownCode ? null : mainVideo();
    v?.pause();
    // Open the side panel right away (Chrome only allows it straight after a click), then load the video into it.
    chrome.runtime.sendMessage({ type: 'editor-open' }).catch(() => {});
    try {
      // The reel under the button, not whatever the address bar says.
      const code = knownCode || (await codeOfVideo(v)) || onScreenCode(v) || clipBtn?.dataset.code;
      console.debug('[Outlier] trim →', code, '(url:', feedCode() + ')');
      if (!code) return toast('Couldn’t tell which reel this is — try reloading the page');
      const url = await videoUrl(code);
      if (!url) return toast('Couldn’t get this video — try reloading the page');
      await chrome.runtime.sendMessage({ type: 'editor-load', url, name: `${state.user || 'reel'}-${code}` });
    } catch (e) {
      toast('Couldn’t open editor: ' + e.message);
    } finally { opening = false; }
  }

  // ---------- 📷 screenshot of the current frame ----------
  const CAMERA = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
  let shotBtn = null;

  // Draws a <video> frame at full resolution as a PNG blob. Throws if the frame can't be read (cross-origin source).
  function frameToBlob(video) {
    const c = document.createElement('canvas');
    c.width = video.videoWidth; c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
    c.toDataURL('image/png').length; // throws now if tainted
    return new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('empty frame'))), 'image/png'));
  }

  // Fallback: load the reel's MP4 with CORS and grab the same moment from it.
  async function frameFromUrl(url, t) {
    const tv = document.createElement('video');
    tv.crossOrigin = 'anonymous'; tv.muted = true; tv.preload = 'auto'; tv.src = url;
    await new Promise((ok, bad) => { tv.onloadeddata = ok; tv.onerror = () => bad(new Error('load failed')); setTimeout(() => bad(new Error('timeout')), 15000); });
    tv.currentTime = Math.min(t, tv.duration - 0.001);
    await new Promise((ok) => { tv.onseeked = ok; });
    const blob = await frameToBlob(tv);
    tv.removeAttribute('src'); tv.load();
    return blob;
  }

  async function grabFrame(v, knownCode) {
    const t = v.currentTime;
    try { return await frameToBlob(v); } catch {}
    const code = knownCode || (await codeOfVideo(v)) || onScreenCode(v);
    const url = code && await videoUrl(code);
    if (!url) throw new Error('no video file');
    return frameFromUrl(url, t);
  }

  // Copies the frame to the clipboard. ClipboardItem gets the promise right away, inside the click,
  // so Chrome still counts it as a user action even if grabbing the frame takes a moment.
  async function takeShot(video, knownCode) {
    const v = video || mainVideo();
    if (!v || !v.videoWidth) return toast('No video to screenshot');
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': grabFrame(v, knownCode) })]);
      toast('Screenshot copied — paste with ⌘V');
    } catch (e) {
      console.debug('[Outlier] shot:', e);
      toast('Couldn’t copy this frame');
    }
  }

  function placeShot(v) {
    if (!v) { if (shotBtn) shotBtn.style.display = 'none'; return; }
    if (!shotBtn) {
      shotBtn = document.createElement('button');
      shotBtn.id = 'outlier-shot';
      shotBtn.title = 'Copy this frame';
      shotBtn.innerHTML = CAMERA;
      shotBtn.style.cssText = 'position:fixed;z-index:2147483646;width:30px;height:30px;border-radius:50%;border:0;padding:0;' +
        'background:rgba(0,0,0,.25);color:#fff;display:grid;place-items:center;cursor:pointer;opacity:.35;transition:opacity .12s,background .12s';
      shotBtn.onmouseenter = () => { shotBtn.style.opacity = '1'; shotBtn.style.background = 'rgba(0,0,0,.6)'; };
      shotBtn.onmouseleave = () => { shotBtn.style.opacity = '.35'; shotBtn.style.background = 'rgba(0,0,0,.25)'; };
      shotBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); takeShot(); };
      document.documentElement.appendChild(shotBtn);
    }
    const r = v.getBoundingClientRect();
    shotBtn.style.display = 'grid';
    shotBtn.style.top = Math.max(8, r.top + 15) + 'px';
    shotBtn.style.left = Math.min(innerWidth - 38, r.right - 42) + 'px';
  }

  let clipRaf = 0;
  const onScrollClip = () => { if (!clipRaf) clipRaf = requestAnimationFrame(() => { clipRaf = 0; if (alive()) placeClip(); }); };
  addEventListener('scroll', onScrollClip, { capture: true, passive: true });
  addEventListener('resize', onScrollClip, { passive: true });

  // ---------- navigation + main loop ----------
  function onRoute() {
    const u = profileFromPath();
    if (u === state.user) return;
    Object.assign(state, fresh(u));
    document.querySelectorAll('[data-outlier-badge]').forEach((b) => b.remove());
    if (u) {
      pullCaptured();
      window.postMessage({ __outlierRescan: 1 }, location.origin);
      setTimeout(() => { if (state.user === u && !state.apiTried) loadAllPages(u); }, 800);
    }
    render();
  }

  // ---------- keyword search (mobile-style) ----------
  // Desktop search only lists accounts. Enter (or the pill under the box) opens Instagram's own
  // keyword page instead: a grid of posts + reels for the words, like search on the phone.
  const isSearchBox = (el) => el?.tagName === 'INPUT' && !el.closest('.outlier-ext') &&
    (el.getAttribute('aria-label') === 'Search input' || /^(search|suche|rechercher|cerca|buscar|pesquisar)/i.test(el.placeholder || ''));
  const keywordUrl = (q) => '/explore/search/keyword/?q=' + encodeURIComponent(q);
  let kwPill = null, kwInput = null;
  function placeKwPill() {
    const q = kwInput?.value.trim();
    if (!q || !kwInput.isConnected || document.activeElement !== kwInput) { if (kwPill) kwPill.hidden = true; return; }
    if (!kwPill) {
      kwPill = document.createElement('button');
      kwPill.dataset.outlierKw = '1';
      kwPill.style.cssText = 'position:fixed;z-index:2147483646;padding:7px 14px;border:0;border-radius:999px;' +
        'background:#0095f6;color:#fff;font:600 13px -apple-system,system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25)';
      kwPill.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the box
      kwPill.addEventListener('click', () => { const v = kwInput?.value.trim(); if (v) location.assign(keywordUrl(v)); });
      document.body.appendChild(kwPill);
    }
    const r = kwInput.getBoundingClientRect();
    kwPill.textContent = '🔎 Posts & reels  ⏎';
    kwPill.title = `Show posts + reels for “${q}” (like search on the phone)`;
    kwPill.hidden = false;
    // Inside the box on the right, just left of Instagram's clear (x) button.
    kwPill.style.top = r.top + (r.height - kwPill.offsetHeight) / 2 + 'px';
    kwPill.style.left = r.right - kwPill.offsetWidth - 44 + 'px';
  }
  function onKwKey(e) {
    if (!isSearchBox(e.target)) return;
    kwInput = e.target;
    if (e.key === 'Enter' && !e.isComposing && kwInput.value.trim()) {
      e.preventDefault(); e.stopImmediatePropagation();
      location.assign(keywordUrl(kwInput.value.trim()));
    }
  }
  function onKwInput(e) { if (isSearchBox(e.target)) { kwInput = e.target; placeKwPill(); } }
  function onKwBlur() { setTimeout(placeKwPill, 150); }
  document.addEventListener('keydown', onKwKey, true);
  document.addEventListener('input', onKwInput, true);
  document.addEventListener('focusin', onKwInput, true);
  document.addEventListener('focusout', onKwBlur, true);

  function teardown() {
    document.removeEventListener('keydown', onKwKey, true);
    document.removeEventListener('input', onKwInput, true);
    document.removeEventListener('focusin', onKwInput, true);
    document.removeEventListener('focusout', onKwBlur, true);
    kwPill?.remove();
    clearInterval(tick);
    host?.remove();
    clipBtn?.remove();
    shotBtn?.remove();
    musicBtn?.remove();
    saveBtn?.remove();
    stopHover(); closePreview(); pvHost?.remove();
    ['pointerdown', 'keydown'].forEach((t) => document.removeEventListener(t, markInput, true));
    document.removeEventListener('volumechange', onVolume, true);
    document.removeEventListener('play', onPlay, true);
    ['pointerup', 'keyup'].forEach((t) => document.removeEventListener(t, onActivate, true));
    document.removeEventListener('mouseover', onHover, true);
    removeEventListener('scroll', onScrollClip, { capture: true });
    document.querySelectorAll('[data-outlier-badge],[data-outlier-dl],[data-outlier-pv],[data-outlier-hover],#outlier-style').forEach((b) => b.remove());
    ['click', 'mousedown', 'pointerdown', 'mouseup', 'pointerup'].forEach((t) => document.removeEventListener(t, swallow, true));
    document.querySelectorAll('[data-outlier-hidden]').forEach((el) => { el.style.display = ''; delete el.dataset.outlierHidden; });
  }

  try {
    chrome.storage.local.get(['sort', 'filter', 'period', 'native'], (s) => {
      for (const k of ['sort', 'filter', 'period', 'native']) if (s?.[k] != null) state[k] = s[k];
      root?.querySelectorAll('select').forEach((sel) => { sel.value = String(state[sel.dataset.s]); });
      render();
    });
  } catch {}

  const tick = setInterval(() => {
    if (!alive()) return teardown();
    onRoute();
    placeClip();
    unmuteAll();
    ensureMounted();
    if (!customMode() && scanDom()) render();
    else syncNative();
  }, 700);
  onRoute();
})();
