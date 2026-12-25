// Plan: the changes Claude makes from a Hub chat (MCP update_plan_todo) applied to a note's lines.
// Shared by notes.html (the open note) and background.js (notes nobody has open).
// op: { type: 'check', todoId, done } | { type: 'add', todoId, texts } | { type: 'note', todoId, text }, opId = its Hub id.
const shortId = () => Math.random().toString(36).slice(2, 10);

/** Changes `lines` in place. Returns true if anything changed. Safe to run twice (adds are marked with their op id). */
function applyPlanOps(lines, ops) {
  let changed = false;
  for (const op of ops) {
    const i = lines.findIndex((l) => l.t === 'todo' && l.id === op.todoId);
    if (i < 0) continue; // to-do deleted meanwhile
    const l = lines[i], d = l.d || 0;
    if (op.type === 'check') {
      const c = op.done ? 1 : 0;
      if ((l.c || 0) !== c) { l.c = c; changed = true; }
      continue;
    }
    if (op.opId && lines.some((x) => x.op === op.opId)) continue; // already in
    let end = i + 1; // after the to-do's own sub-to-dos / lines
    while (end < lines.length && (lines[end].d || 0) > d) end++;
    const add = op.type === 'add'
      ? (op.texts || []).map((x) => ({ t: 'todo', x: String(x), in: l.in || 0, d: d + 1, id: shortId(), op: op.opId }))
      : op.type === 'note' && op.text ? [{ t: 'text', x: '↳ ' + String(op.text), in: l.in || 0, d: d + 1, op: op.opId }] : [];
    if (add.length) { lines.splice(end, 0, ...add); changed = true; }
  }
  return changed;
}

/** Note → its to-dos for the Hub: [{ id, text, done, depth }]. */
function noteTodos(n) {
  return (n.lines || []).filter((l) => l.t === 'todo' && l.id).map((l) => ({ id: l.id, text: l.x || '', done: !!l.c, depth: l.d || 0 }));
}
