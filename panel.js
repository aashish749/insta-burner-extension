// The side panel shows one of two pages: notes.html (toolbar icon) or editor.html (✂ on a reel).
// background.js writes the wanted page for a window to session storage; the open page switches itself.
// Pages can set beforePanelSwitch: an async function that saves work, or returns false to stay put.
let beforePanelSwitch = null;
(async () => {
  if (new URLSearchParams(location.search).get('url')) return; // trim editor in its own popup window
  const here = location.pathname.slice(1);
  const key = 'panel:' + (await chrome.windows.getCurrent()).id;
  const go = async (want) => {
    if (!want || Date.now() - want.at > 5000) return; // old requests don't count
    // Toolbar icon clicked while this page was already showing: close the panel.
    const close = want.page === here && want.toggle && want.at > performance.timeOrigin;
    if (want.page === here && !close) return;
    if ((await beforePanelSwitch?.()) === false) return;
    if (close) window.close(); else location.replace(want.page);
  };
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'session') go(ch[key]?.newValue); });
  go((await chrome.storage.session.get(key))[key]);
})();
