// Decides what is worth telling the user, by comparing two looks at the sessions.

/** `before` is the previous list, or null on the first look, when nothing counts as news. */
export function news(before, after) {
  if (!before) return [];
  const old = new Map(before.map((s) => [s.id, s]));
  const latest = Math.max(0, ...before.map((s) => Math.max(s.finishedAt || 0, s.updatedAt || 0)));
  const out = [];
  for (const s of after) {
    const was = old.get(s.id);
    if (s.status === 'waiting') {
      if (was?.status !== 'waiting') out.push({ kind: 'waiting', session: s });
      continue;
    }
    // Subagents report to their parent, and a stopped session was stopped by the user.
    if (s.live || s.parentID || !s.finishedAt || s.outcome === 'interrupted') continue;
    const finished = was ? was.live || s.finishedAt > (was.finishedAt || 0) : s.finishedAt > latest;
    if (finished) out.push({ kind: s.outcome === 'failed' ? 'failed' : 'done', session: s });
  }
  return out;
}
