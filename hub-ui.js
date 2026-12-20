// Hub sync box in the notes drawer (the syncing itself runs in hub-sync.js, in the background).
(() => {
  const $ = (id) => document.getElementById(id);
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; };
  const send = (msg) => chrome.runtime.sendMessage(msg);

  async function show() {
    const { hubKey, hubState: s = {} } = await chrome.storage.local.get(['hubKey', 'hubState']);
    const st = $('hubStatus');
    st.className = !hubKey ? '' : s.error ? 'err' : 'on';
    st.textContent = !hubKey ? 'off' : s.error ? 'error' : `on${s.at ? ' · ' + ago(s.at) : ''}`;
    $('hubKey').hidden = $('hubGo').hidden = $('hubHelp').hidden = !!hubKey;
    $('hubNow').hidden = $('hubOff').hidden = !hubKey;
    const msg = $('hubMsg');
    msg.className = s.error ? 'err' : '';
    msg.textContent = !hubKey ? '' : s.error ? s.error : `Connected${s.name ? ' as ' + s.name : ''}. ${s.count ?? 0} notes synced (text + reel links; images stay here). Claude Code reads them with the Hub tools.`;
  }

  $('hubBtn').onclick = () => { $('hubForm').hidden = !$('hubForm').hidden; show(); };
  $('hubForm').onsubmit = async (e) => {
    e.preventDefault();
    $('hubMsg').className = ''; $('hubMsg').textContent = 'Connecting…';
    const r = await send({ type: 'hub-connect', key: $('hubKey').value });
    $('hubKey').value = '';
    if (!r?.ok) { $('hubMsg').className = 'err'; $('hubMsg').textContent = r?.error || 'Could not connect'; return; }
    show();
  };
  $('hubNow').onclick = async () => { $('hubMsg').textContent = 'Syncing…'; await send({ type: 'hub-sync-now', full: true }); show(); };
  $('hubOff').onclick = async () => { await send({ type: 'hub-disconnect' }); show(); };
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && (ch.hubState || ch.hubKey)) show(); });
  show();
  setInterval(show, 60000);
})();
