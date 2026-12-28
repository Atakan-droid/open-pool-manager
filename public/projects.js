// Pure grouping logic, shared by the page and the tests.

const STAR_COLORS = ['#ffb545', '#4fa8ff', '#ff6f4d', '#3fd6c4', '#ff8fa8', '#a8dd55', '#e9e2d0', '#c08cff'];

export const hash = (text) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
};

/** Keep actionable sessions visible even when their last message is old. */
export function recentSessions(rows, days, pinned, now = Date.now()) {
  if (!days) return rows;
  const cutoff = now - days * 86400000;
  return rows.filter((s) => s.live || s.status === 'running' || s.status === 'waiting'
    || pinned.has(s.id) || !s.updatedAt || Math.max(s.updatedAt, s.finishedAt || 0) >= cutoff);
}

/** The id of a folder's project: the same folder always gives the same id. */
export const projectId = (path) => path.replace(/\//g, '\\').replace(/\\+$/, '').toLocaleLowerCase('en');
export const folderName = (path) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;

// A question stays in the inbox until answered. Finished work leaves when viewed.
export function inboxPriority(s) {
  if (s.status === 'waiting') return 1;
  if (!s.unseen || s.status === 'running') return 0;
  return s.status === 'failed' ? 2 : 3;
}

// Match Turkish titles and English model identifiers with the same keyboard.
const searchText = (value) => value.toLocaleLowerCase('tr').replaceAll('ı', 'i');

export function matchesSession(s, project, meta, query) {
  if (!query.trim()) return true;
  const text = searchText([s.title, meta?.title, ...(meta?.tags || []), project, s.model, s.provider, s.agent, s.activity].join(' '));
  return searchText(query).trim().split(/\s+/).every((word) => text.includes(word));
}

export const sessionNeedsAlert = (session, readAlerts) => {
  if (!session) return false;
  if (readAlerts?.has(session.id)) return false;
  return session.status === 'waiting' || session.status === 'failed' || Boolean(session.unseen);
};

/**
 * Groups sessions by folder. A session inside a folder the user added belongs to that project;
 * otherwise its own folder is the project. Subagents always follow their parent.
 */
export function groupProjects(sessions, added = []) {
  const projects = new Map();
  const ensure = (cwd, isAdded = false) => {
    const id = projectId(cwd);
    if (!projects.has(id)) projects.set(id, { id, cwd, name: folderName(cwd), added: isAdded, sessions: [] });
    return projects.get(id);
  };
  const roots = added.map((cwd) => ensure(cwd, true)).sort((a, b) => b.id.length - a.id.length);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const rootOf = (session) => {
    const seen = new Set();
    while (byId.has(session.parentID) && !seen.has(session.id)) {
      seen.add(session.id);
      session = byId.get(session.parentID);
    }
    return session;
  };
  for (const session of sessions) {
    const cwd = rootOf(session).cwd;
    const path = projectId(cwd);
    const home = roots.find((p) => path === p.id || path.startsWith(p.id + '\\'));
    (home || ensure(cwd)).sessions.push(session);
  }
  const list = [...projects.values()];
  // Two folders with the same name need their parent folder to tell them apart.
  for (const p of list) {
    if (list.some((q) => q !== p && q.name === p.name && q.cwd !== p.cwd)) p.label = p.cwd.split(/[\\/]/).filter(Boolean).slice(-2).join('/');
    else p.label = p.name;
  }
  list.sort((a, b) => a.id.localeCompare(b.id));
  // A project's name picks its colour; when that one is taken, the next free colour is used.
  let free = new Set(STAR_COLORS);
  for (const p of list) {
    if (!free.size) free = new Set(STAR_COLORS);
    let slot = hash(p.id) % STAR_COLORS.length;
    while (!free.has(STAR_COLORS[slot])) slot = (slot + 1) % STAR_COLORS.length;
    p.color = STAR_COLORS[slot];
    free.delete(p.color);
  }
  return list;
}
