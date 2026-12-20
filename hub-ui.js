// Hub sync status in the notes drawer (the syncing itself runs in hub-sync.js, in the background).
// No login here: it uses whoever is signed in to the Organic Hub in this browser.
// Hidden while everything works; only shows up when signed out, failing for 15+ min, or paused.
(() => {
  const $ = (id) => document.getElementById(id);
  const HUB = 'https://organichub.agency';
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; };
  const send = (msg) => chrome.runtime.sendMessage(msg);

  async function show() {
    const { hubOff, hubState: s = {} } = await chrome.storage.local.get(['hubOff', 'hubState']);
    const st = $('hubStatus'), msg = $('hubMsg');
    const out = !hubOff && s.signedOut;
    const err = !hubOff && !out && s.error && Date.now() - (s.at || 0) > 15 * 60000; // one failed sync (e.g. offline for a moment) isn't worth showing
    $('hub').hidden = !(out || err || hubOff);
    $('hubForm').hidden = false;
    st.className = hubOff ? '' : out || err ? 'err' : s.at ? 'on' : '';
    st.textContent = hubOff ? 'paused' : out ? 'sign in to the Hub' : err ? 'error' : s.at ? 'on · ' + ago(s.at) : 'starting…';
    msg.className = out || err ? 'err' : '';
    msg.textContent = hubOff ? 'Paused. Your notes are not sent to the Hub.'
      : out ? 'Sign in to organichub.agency in this browser, then it syncs by itself.'
      : err ? s.error
      : s.at ? `Synced as ${s.user || '…'}: ${s.count ?? 0} notes (text + reel links; images stay here). Your Claude Code can read them.`
      : 'Syncing…';
    $('hubLogin').hidden = !out;
    $('hubNow').hidden = !!hubOff || out;
    $('hubOff').textContent = hubOff ? 'Turn on' : 'Pause';
  }

  $('hubLogin').onclick = () => chrome.tabs.create({ url: HUB + '/login' });
  $('hubNow').onclick = async () => { $('hubMsg').textContent = 'Syncing…'; await send({ type: 'hub-sync-now', full: true }); show(); };
  $('hubOff').onclick = async () => { const { hubOff } = await chrome.storage.local.get('hubOff'); await send({ type: 'hub-pause', off: !hubOff }); show(); };
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && (ch.hubState || ch.hubOff)) show(); });
  addEventListener('focus', () => send({ type: 'hub-sync-soon' })); // e.g. after signing in to the Hub in another tab
  show();
  setInterval(show, 60000);
})();
