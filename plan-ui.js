// Plan in the notes: hover a to-do → ↗ "Send to Claude" (right away or at a set time). The chat shows up in the
// Hub's Claude panel; Claude ticks the to-dos / adds sub-to-dos back, collected from the Hub and applied here.
// Also the 🎤 mic (header + the Send box): speech → text through the Hub (Gemini Flash), English / Nepali / mixed.
// Uses notes.js globals: lines, note, mark, render, changed, save, store, write, wait, bus, toast, sel, insert, endOfNote.
(() => {
  const $ = (id) => document.getElementById(id);
  const HUB = 'https://organichub.agency';
  const ACTIVE = ['scheduled', 'sent', 'needs_you'];
  const send = (msg) => chrome.runtime.sendMessage(msg);

  // ---------- jobs from the Hub → badges on the to-dos ----------
  let tasks = [];
  function setTasks(list) {
    tasks = list || [];
    planInfo = new Map(tasks.filter((t) => t.noteId === note?.id).map((t) => [t.todoId, t]));
    paintBadges();
    if (!$('plan').hidden && box) fillBox();
  }
  chrome.storage.local.get('planTasks').then(({ planTasks }) => setTasks(planTasks));
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.planTasks) setTasks(ch.planTasks.newValue); });
  bus.addEventListener('message', () => setTimeout(() => setTasks(tasks), 50)); // another note opened / changed
  const _load = load; // keep badges right when switching notes
  load = (n) => { _load(n); setTasks(tasks); };

  // ---------- Claude's changes → the notes ----------
  async function applyOps(ops) {
    if (!ops?.length) return;
    const byNote = new Map();
    for (const o of ops) byNote.set(o.noteId, [...(byNote.get(o.noteId) || []), { ...o.op, opId: o.id }]);
    for (const [id, list] of byNote) {
      if (note?.id === id) {
        const before = JSON.stringify(lines);
        const probe = structuredClone(lines);
        if (!applyPlanOps(probe, list)) continue;
        mark();
        applyPlanOps(lines, list);
        const s = sel();
        render(); changed();
        if (s && document.activeElement === ed && before !== JSON.stringify(lines)) caret(...s.a);
      } else {
        const n = (await wait(store('notes').get(id))) || planNewNote(id, list);
        if (n && applyPlanOps(n.lines, list)) { n.updated = Date.now(); await write('notes', (st) => st.put(n)); bus.postMessage({ id }); drawList(); }
      }
    }
    await send({ type: 'plan-ack', ids: ops.map((o) => o.id) });
  }

  let pulling = false, pullT = 0, lastOpsAt = 0;
  async function pull() {
    clearTimeout(pullT);
    if (document.visibilityState === 'visible' && !pulling) {
      pulling = true;
      try { const r = await send({ type: 'plan-pull' }); if (r?.ok) { if (r.ops?.length) lastOpsAt = Date.now(); await applyOps(r.ops); } } catch {} finally { pulling = false; }
    }
    // Claude working (a job open, or it wrote something in the last 10 min) → every 30 s while you look; otherwise every 2 min
    const busy = tasks.some((t) => ACTIVE.includes(t.status)) || Date.now() - lastOpsAt < 600_000;
    pullT = setTimeout(pull, busy ? 30_000 : 120_000);
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pull(); });
  setTimeout(pull, 1500);

  // ---------- ↗ on the to-do under the mouse ----------
  const act = $('todoAct');
  let hoverIdx = -1;
  ed.addEventListener('mousemove', (e) => {
    const el = e.target.closest?.('.ln');
    const i = el ? [...ed.children].indexOf(el) : -1, l = lines[i];
    if (!l || l.t !== 'todo' || !l.x.trim()) return;
    hoverIdx = i;
    const r = el.getBoundingClientRect();
    act.style.top = r.top + 2 + 'px';
    act.style.left = Math.min(r.right - 26, innerWidth - 34) + 'px';
    act.hidden = false;
  });
  const hideAct = () => { if (!act.matches(':hover')) act.hidden = true; };
  ed.addEventListener('mouseleave', () => setTimeout(hideAct, 150));
  addEventListener('scroll', () => { act.hidden = true; }, true);
  act.onmousedown = (e) => e.preventDefault(); // keep the caret
  act.onclick = () => { act.hidden = true; if (lines[hoverIdx]?.t === 'todo') openBox(lines[hoverIdx]); };

  // ---------- the Send box ----------
  let box = null; // the to-do line it's for
  const subsOf = (l) => {
    const i = lines.indexOf(l), d = l.d || 0, out = [];
    for (let k = i + 1; k < lines.length && (lines[k].d || 0) > d; k++) if (lines[k].t === 'todo') out.push(lines[k]);
    return out;
  };
  const pad = (n) => String(n).padStart(2, '0');
  const localInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

  function fillBox() {
    const l = box, j = planInfo.get(l.id), subs = subsOf(l);
    $('planTodo').textContent = l.x.trim() + (subs.length ? `  · ${subs.filter((t) => t.c).length}/${subs.length} sub-tasks done` : '');
    const st = j ? { scheduled: `Scheduled: ${badgeText(j).slice(2)}`, sent: 'Claude is on it', needs_you: 'Claude needs you', done: 'Claude finished' }[j.status] : '';
    $('planState').textContent = [st, j?.lastNote].filter(Boolean).join(' · ');
    $('planState').hidden = !$('planState').textContent;
    $('planOpen').hidden = !j?.chatId;
    $('planCancel').hidden = j?.status !== 'scheduled';
    $('planNow').textContent = j && j.status !== 'scheduled' ? 'Send again' : 'Run now';
  }
  function openBox(l) {
    box = l;
    $('planBrief').value = l.b || '';
    const soon = new Date(Date.now() + 60 * 60_000); soon.setMinutes(0, 0, 0);
    $('planAt').value = planInfo.get(l.id)?.runAt ? localInput(new Date(planInfo.get(l.id).runAt)) : localInput(soon);
    $('planAt').min = localInput(new Date());
    fillBox();
    $('plan').hidden = false;
    $('planBrief').focus();
  }
  function closeBox() { $('plan').hidden = true; box = null; stopMic(true); }
  $('planClose').onclick = closeBox;
  $('plan').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeBox(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(null); }
  });
  $('planBrief').oninput = () => { // the brief stays on the to-do (saved with the note)
    if (!box || !lines.includes(box)) return;
    box.b = $('planBrief').value.slice(0, 8000);
    if (!box.b) delete box.b;
    changed();
  };

  async function go(runAt) {
    if (!box || !lines.includes(box)) return closeBox();
    const l = box, buttons = [$('planNow'), $('planSchedule')];
    buttons.forEach((b) => (b.disabled = true));
    try {
      await save();
      const r = await send({ type: 'plan-send', noteId: note.id, todoId: l.id, brief: $('planBrief').value, runAt });
      if (!r?.ok) return toast(r?.error || 'Couldn’t send it to Claude.');
      closeBox();
      toast(runAt ? `Scheduled for ${new Date(runAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}. Coffee keeps your Mac awake till then.` : 'Sent to Claude: the chat opens in the Hub.');
      setTimeout(pull, 1200);
    } catch (e) { toast('Couldn’t send it: ' + (e?.message || 'error')); }
    finally { buttons.forEach((b) => (b.disabled = false)); }
  }
  $('planNow').onclick = () => go(null);
  $('planSchedule').onclick = () => {
    const v = $('planAt').value, at = v && new Date(v);
    if (!at || Number.isNaN(at.getTime()) || at.getTime() < Date.now() + 60_000) return toast('Pick a time in the future.');
    go(at.toISOString());
  };
  $('planCancel').onclick = async () => {
    if (!box) return;
    await send({ type: 'plan-cancel', noteId: note.id, todoId: box.id });
    toast('Schedule cancelled.');
    closeBox();
  };
  $('planOpen').onclick = () => { const j = box && planInfo.get(box.id); if (j?.chatId) send({ type: 'plan-open-chat', chatId: j.chatId }); };

  // ---------- 🎤 mic ----------
  let rec = null, chunks = [], target = null, micT = 0, started = 0;
  const micBtns = [$('mic'), $('planMic')];
  function micUi(on) {
    for (const b of micBtns) b.classList.toggle('rec', on && b === target.btn);
    clearInterval(micT);
    if (on) micT = setInterval(() => { const s = Math.round((Date.now() - started) / 1000); target.btn.dataset.t = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }, 500);
    else for (const b of micBtns) delete b.dataset.t;
  }
  async function startMic(btn, into) {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) {
      // the side panel can't ask for the mic itself: allow it once in a tab, then it works here
      if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') { chrome.tabs.create({ url: chrome.runtime.getURL('mic.html') }); toast('Allow the mic in the tab that opened, then try again.'); }
      else toast('No microphone found.');
      return;
    }
    target = { btn, into, at: into === 'note' ? sel() : null, noteId: note?.id };
    chunks = [];
    rec = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '' });
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => stream.getTracks().forEach((t) => t.stop());
    rec.start();
    started = Date.now();
    micUi(true);
    setTimeout(() => { if (rec?.state === 'recording' && Date.now() - started >= 590_000) stopMic(); }, 600_000); // ~10 min max
  }
  async function stopMic(discard) {
    if (!rec || rec.state !== 'recording') return;
    const r = rec, t = target;
    await new Promise((ok) => { r.addEventListener('stop', ok, { once: true }); r.stop(); });
    rec = null;
    micUi(false);
    if (discard || !chunks.length) return;
    t.btn.classList.add('busy');
    try {
      const form = new FormData();
      form.append('audio', new Blob(chunks, { type: r.mimeType || 'audio/webm' }), 'voice.webm');
      const res = await fetch(HUB + '/api/extension/transcribe', { method: 'POST', body: form, credentials: 'include' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.text) return toast(body.error || (res.status === 401 ? 'Sign in to organichub.agency in this browser first.' : 'Couldn’t turn that into text.'));
      const text = body.text.trim();
      if (t.into === 'brief') {
        const el = $('planBrief');
        el.value = (el.value.trim() ? el.value.trimEnd() + ' ' : '') + text;
        el.dispatchEvent(new Event('input'));
        el.focus();
      } else if (note?.id === t.noteId) {
        mark(); insert(t.at && t.at.b[0] < lines.length ? t.at : endOfNote(), text);
      }
    } catch (e) { toast('Mic: ' + (e?.message || 'error')); }
    finally { t.btn.classList.remove('busy'); }
  }
  const toggle = (btn, into) => (rec ? (target?.btn === btn ? stopMic() : null) : startMic(btn, into));
  $('mic').onmousedown = (e) => e.preventDefault(); // keep the caret where the text goes
  $('mic').onclick = () => toggle($('mic'), 'note');
  $('planMic').onclick = () => toggle($('planMic'), 'brief');
})();
