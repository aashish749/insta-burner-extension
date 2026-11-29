// Runs in Instagram's own page context. Instagram already downloads reel stats
// (views, likes, dates) to draw the page — this reads those responses and hands
// the relevant bits to content.js. No extra requests are made here.
(() => {
  if (window.__outlierHook) return;
  window.__outlierHook = true;

  const VIEW_KEYS = ['play_count', 'ig_play_count', 'view_count', 'video_view_count', 'video_play_count'];
  const HINT = /"(play_count|ig_play_count|video_view_count|follower_count|edge_followed_by|profilePage_\d+)"/;

  const pickMedia = (o) => {
    const c = o.image_versions2?.candidates;
    return {
      code: o.code || o.shortcode,
      play_count: o.play_count, ig_play_count: o.ig_play_count, view_count: o.view_count,
      video_view_count: o.video_view_count, video_play_count: o.video_play_count,
      like_count: o.like_count ?? o.edge_liked_by?.count ?? o.edge_media_preview_like?.count,
      comment_count: o.comment_count ?? o.edge_media_to_comment?.count,
      taken_at: o.taken_at ?? o.taken_at_timestamp,
      duration: o.video_duration ?? null,
      video: Array.isArray(o.video_versions) && o.video_versions.length
        ? [...o.video_versions].sort((x, y) => (y.width || 0) - (x.width || 0))[0].url : o.video_url,
      thumbs: c ? c.map((x) => ({ w: x.width, url: x.url })) : [{ w: 640, url: o.thumbnail_src || o.display_url }],
      caption: typeof o.caption === 'string' ? o.caption
        : (o.caption?.text ?? o.edge_media_to_caption?.edges?.[0]?.node?.text ?? ''),
      owner: String(o.user?.username || o.owner?.username || '').toLowerCase(),
      ownerId: String(o.user?.pk || o.user?.id || o.owner?.id || ''),
    };
  };

  function walk(o, out, depth) {
    if (!o || typeof o !== 'object' || depth > 60) return;
    if (Array.isArray(o)) { for (const v of o) walk(v, out, depth + 1); return; }
    if ((o.code || o.shortcode) && (o.taken_at || o.taken_at_timestamp) && VIEW_KEYS.some((k) => o[k] != null)) {
      out.media.push(pickMedia(o));
    }
    const id = o.pk ?? o.pk_id ?? o.id;
    if (typeof o.username === 'string' && id != null && /^\d+$/.test(String(id))) {
      out.users.push({
        username: o.username.toLowerCase(), id: String(id),
        followers: o.follower_count ?? o.edge_followed_by?.count ?? null,
      });
    }
    for (const k in o) if (o[k] && typeof o[k] === 'object') walk(o[k], out, depth + 1);
  }

  function emit(obj) {
    const out = { media: [], users: [] };
    walk(obj, out, 0);
    if (out.media.length || out.users.length) window.postMessage({ __outlier: 1, ...out }, location.origin);
  }

  function scanText(text) {
    if (!text || !HINT.test(text)) return;
    text = text.replace(/^for \(;;\);/, '');
    try { emit(JSON.parse(text)); return; } catch {}
    for (const line of text.split('\n')) { try { emit(JSON.parse(line)); } catch {} } // streamed responses
  }

  const watched = (url) => /\/(graphql|api\/v1|ajax\/bulk-route-definitions)\b/.test(url || '') || /\/api\/graphql/.test(url || '');

  const origFetch = window.fetch;
  window.fetch = function (...args) {
    const p = origFetch.apply(this, args);
    p.then((r) => { if (watched(r.url)) r.clone().text().then(scanText).catch(() => {}); }).catch(() => {});
    return p;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__outlierUrl = String(url);
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (watched(this.__outlierUrl)) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') scanText(this.responseText);
          else if (this.responseType === 'json') emit(this.response);
        } catch {}
      });
    }
    return origSend.apply(this, args);
  };

  // Data embedded in the initial page HTML.
  function scanPage() {
    document.querySelectorAll('script[type="application/json"]').forEach((s) => scanText(s.textContent));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanPage);
  else scanPage();
  window.addEventListener('message', (e) => { if (e.source === window && e.data?.__outlierRescan) scanPage(); });

  // Which reel does this <video> belong to? Walk up React's component tree from the element and return
  // the nearest media code in the props — exact, unlike the address bar (which on tall screens can point
  // at the next reel peeking in below).
  const CODE_RE = /^[A-Za-z0-9_-]{8,}$/;
  function codeIn(o, depth, seen) {
    if (!o || typeof o !== 'object' || depth > 4 || seen.has(o)) return null;
    seen.add(o);
    if (o instanceof Node || o.$$typeof) return null; // DOM nodes / React elements
    if (Array.isArray(o)) {
      if (o.length > 3) return null; // a list of many reels — too high up the tree
      for (const v of o) { const r = codeIn(v, depth + 1, seen); if (r) return r; }
      return null;
    }
    const c = o.code ?? o.shortcode;
    if (typeof c === 'string' && CODE_RE.test(c) && (o.pk || o.id || o.media_type || o.video_versions || o.taken_at)) return c;
    for (const k in o) {
      if (k === 'children' || k === 'return' || k === '_owner') continue;
      const v = o[k];
      if (v && typeof v === 'object') { const r = codeIn(v, depth + 1, seen); if (r) return r; }
    }
    return null;
  }
  function codeForElement(el) {
    for (let node = el; node; node = node.parentElement) {
      const key = Object.keys(node).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (!key) continue;
      for (let f = node[key], i = 0; f && i < 80; f = f.return, i++) {
        const r = codeIn(f.memoizedProps, 0, new Set());
        if (r) return r;
      }
      return null;
    }
    return null;
  }
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data?.__outlierWhich) return;
    const id = e.data.__outlierWhich;
    let code = null;
    try { code = codeForElement(document.querySelector(`[data-outlier-which="${id}"]`)); } catch {}
    window.postMessage({ __outlierWhichReply: id, code }, location.origin);
  });
})();
