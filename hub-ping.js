// On organichub.agency: tells the Hub page this extension is installed and which version it is
// (Hub → Tools and the update bar), opens chats sent from the plan ("Send to Claude") in the Hub's Claude panel,
// and lets the Hub's "Reload extension" button reload us after an update.
(() => {
  const version = chrome.runtime.getManifest().version;
  const hello = () => {
    document.documentElement.dataset.instaburner = version;
    window.postMessage({ type: 'instaburner:hello', version }, location.origin);
  };
  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    if (e.data?.type === 'instaburner:ask') hello();
    if (e.data?.type === 'organichub:reload-extension') chrome.runtime.sendMessage({ type: 'reload-self' }).catch(() => {});
  });
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== 'open-chat' || !msg.chatId) return;
    window.postMessage({ type: 'organichub:open-chat', chatId: msg.chatId }, location.origin);
    reply({ ok: true });
  });
  hello();
  document.addEventListener('DOMContentLoaded', hello);
})();
