// One-time mic permission for the extension (the side panel can't show Chrome's permission prompt).
document.getElementById('go').onclick = async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    document.getElementById('ok').hidden = false;
    document.getElementById('go').hidden = true;
  } catch (e) {
    document.getElementById('ok').hidden = false;
    document.getElementById('ok').style.color = '#ff8a8a';
    document.getElementById('ok').textContent = 'The mic was blocked. Click the icon at the right of the address bar → allow the microphone, then try again.';
  }
};
