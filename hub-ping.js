// Tells the Organic Hub page that this extension is installed and which version it is,
// so Hub → Tools can show "InstaBurner v1.4.2 · up to date" or "update needed".
(() => {
  const version = chrome.runtime.getManifest().version;
  const hello = () => {
    document.documentElement.dataset.instaburner = version;
    window.postMessage({ type: 'instaburner:hello', version }, location.origin);
  };
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data?.type === 'instaburner:ask') hello();
  });
  hello();
  document.addEventListener('DOMContentLoaded', hello);
})();
