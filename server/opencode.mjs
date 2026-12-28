import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PanelError, block, cached, clip, describeInput, which } from './util.mjs';

const registration = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'opencode', 'service.json');

/** OpenCode wraps its errors in JSON; people only need the message. */
const reason = (text) => { try { return JSON.parse(text).message || text; } catch { return text; } };

async function api(method, path, body, timeout = 20000, signal) {
  let service;
  try { service = JSON.parse(await readFile(registration, 'utf8')); } catch {
    throw new PanelError('OpenCode servisi çalışmıyor', 503);
  }
  let response;
  try {
    response = await fetch(new URL(path, service.url), {
      method,
      headers: {
        authorization: 'Basic ' + Buffer.from(`opencode:${service.password}`).toString('base64'),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    });
  } catch (error) {
    throw new PanelError(error.name === 'TimeoutError' ? 'OpenCode zamanında yanıt vermedi' : 'OpenCode servisine ulaşılamadı', 503);
  }
  const text = await response.text();
  if (!response.ok) throw Object.assign(new PanelError(`OpenCode: ${clip(reason(text), 300) || response.status}`, 502), { missing: response.status === 404 });
  return text ? JSON.parse(text) : null;
}

/** Calls `onEvent` for every OpenCode event until the signal aborts; reconnects by itself. */
async function subscribe(onEvent, signal) {
  while (!signal.aborted) {
    try {
      const service = JSON.parse(await readFile(registration, 'utf8'));
      const response = await fetch(new URL('/api/event', service.url), {
        headers: { authorization: 'Basic ' + Buffer.from(`opencode:${service.password}`).toString('base64') }, signal,
      });
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop();
        for (const text of blocks) {
          const data = text.match(/^data: ?(.*)$/m)?.[1];
          if (data) onEvent(JSON.parse(data));
        }
      }
    } catch { /* service stopped or restarting */ }
    if (!signal.aborted) await new Promise((r) => setTimeout(r, 1500));
  }
}

const DAY = 86400000;

export function panelStatus({ active, approvalCount = 0, formCount = 0, session }) {
  if (approvalCount || formCount) return 'waiting';
  if (active) return 'running';
  if (session?.outcome === 'failed') return 'failed';
  if (session?.time?.idle && Date.now() - session.time.idle < DAY) {
    if (!session.parentID && session.time.idle > (session.time.viewed || 0)) return 'done';
  }
  return 'idle';
}

/** What the panel shows for a session that is not working right now. */
export function restingStatus(session, now = Date.now()) {
  const { idle, viewed } = session.time;
  const unseen = Boolean(!session.parentID && idle && session.outcome !== 'interrupted' && idle > (viewed || 0) && now - idle < DAY);
  return { unseen, status: session.outcome === 'failed' ? 'failed' : unseen ? 'done' : 'idle' };
}

const at = (id) => `/api/session/${encodeURIComponent(id)}`;

/** Scheduled prompts are stored as notes from the system, yet they are what the user asked for. */
const isScheduled = (row) => row.type === 'synthetic' && row.metadata?.source === 'automation';

export function toMessages(rows) {
  const out = [];
  for (const row of rows) {
    const time = row.time?.created;
    if (row.type === 'user' || isScheduled(row)) out.push({ id: row.id, role: 'user', text: block(row.text), at: time });
    if (row.type !== 'assistant') continue;
    (row.content || []).forEach((part, i) => {
      const id = `${row.id}:${i}`;
      if (part.type === 'text' && part.text?.trim()) out.push({ id, role: 'assistant', text: block(part.text), at: time });
      if (part.type === 'tool') {
        const state = part.state || {};
        const output = state.output ?? state.content ?? state.error;
        out.push({
          id, role: 'tool', name: part.name, status: state.status, at: time,
          summary: describeInput(state.input), input: block(state.input, 6000),
          text: block(Array.isArray(output) ? output.map((o) => o.text ?? `[${o.type}]`).join('\n') : output, 6000),
        });
      }
    });
    if (row.finish === 'error' && row.error?.message) out.push({ id: `${row.id}:error`, role: 'assistant', text: `Hata: ${block(row.error.message, 2000)}`, at: time });
  }
  return out;
}

export function lastActivity(messages) {
  const last = messages.findLast((m) => m.role !== 'user');
  if (!last) return '';
  return last.role === 'tool' ? `${last.name}: ${last.summary}` : clip(last.text);
}

const readMessages = async (id, limit) =>
  toMessages((await api('GET', `${at(id)}/message?limit=${limit}&order=desc`)).data.reverse());

const models = cached(60000, async () => {
  const result = await api('GET', '/api/model');
  return (result.data || result)
    .filter((m) => m.enabled !== false && (!m.type || m.type === 'chat'))
    .map((m) => ({ id: m.id, provider: m.providerID, name: m.name || m.id }));
});

/**
 * The latest messages of a working session. A long turn takes OpenCode a while to send, so after
 * a moment this answers with what it read last time and leaves the new answer for the next look.
 */
const latest = new Map();
async function glance(id) {
  const entry = latest.get(id) || { messages: [], reading: null };
  latest.set(id, entry);
  entry.reading ??= readMessages(id, 3)
    .then((messages) => { entry.messages = messages; }, () => {})
    .finally(() => { entry.reading = null; });
  let timer;
  await Promise.race([entry.reading, new Promise((r) => { timer = setTimeout(r, 400); })]);
  clearTimeout(timer);
  return entry.messages;
}

/** Turns an OpenCode session into what the panel shows; `on` says whether it is working. */
async function describe(s, on) {
  let activity = '';
  let action = null;
  let approvals = [];
  let forms = [];
  const messages = await readMessages(s.id, 10).catch(() => glance(s.id));
  activity = lastActivity(messages);
  const last = messages.at(-1);
  action = last?.role === 'tool' ? last.name : null;
  const lastTool = messages.findLast((m) => m.role === 'tool');
  const now = Date.now();
  if (!on && (lastTool?.status === 'running' || lastTool?.status === 'pending') && lastTool.at && now - lastTool.at < 60000) on = true;
  if (on) {
    const [permission, form] = await Promise.all([
      api('GET', `${at(s.id)}/permission`).catch(() => ({ data: [] })),
      api('GET', `${at(s.id)}/form`).catch(() => ({ data: [] })),
    ]);
    approvals = permission.data.map((p) => ({ id: p.id, text: p.message || `${p.action}: ${p.resources.join(', ')}` }));
    forms = form.data;
  }
  const resting = restingStatus(s);
  return {
    id: s.id, parentID: s.parentID || null, title: s.title || 'Adsız oturum', agent: s.agent, cwd: s.location.directory,
    provider: s.model?.providerID, model: s.model?.id,
    status: panelStatus({ active: on, approvalCount: approvals.length, formCount: forms.length, session: s }),
    unseen: !on && resting.unseen, finishedAt: on ? null : s.time.idle || null, outcome: on ? null : s.outcome || null,
    activity: forms.length ? `Soru: ${clip(forms[0].fields[0].description || forms[0].fields[0].title || forms[0].title)}` : activity, action,
    forms: forms.map((f) => ({ id: f.id, title: f.metadata?.kind === 'question' ? '' : f.title, fields: f.fields })),
    startedAt: s.time.created, updatedAt: s.time.updated, busySince: s.time.busy || null,
    tokens: s.tokens.input + s.tokens.output + s.tokens.reasoning + s.tokens.cache.read, cost: s.cost || 0,
    approvals, live: on,
  };
}

const mcp = cached(10000, async () => {
  const result = await api('GET', '/api/mcp');
  const rows = Array.isArray(result) ? result : (result.data || []);
  return rows.map((row) => ({
    name: row.name,
    status: row.status?.status || 'unknown',
    error: row.status?.error ? clip(row.status.error, 300) : null,
  }));
});

export function promptBody(text, model) {
  return {
    text,
    delivery: 'steer',
    ...(model?.provider && model?.id ? { model: { providerID: model.provider, id: model.id } } : {}),
  };
}

const AUTOMATION = '/api/experimental/automation';

/** What the panel shows for one of OpenCode's automations. */
export function toSchedule(a) {
  return {
    id: a.id, name: a.name, sessionID: a.sessionID || null, cwd: a.directory, trigger: a.trigger,
    text: block(a.action.prompt ?? a.action.command ?? a.action.code, 2000), status: a.status, running: Boolean(a.running),
    nextAt: a.nextDueAt || null, lastAt: a.lastRunAt || null, outcome: a.lastOutcome || null, runs: a.runCount,
  };
}

export const opencode = {
  models,
  mcp,
  subscribe,

  /** Connected providers and their secrets; these never leave the server. */
  async credentials() {
    const { data } = await api('GET', '/api/credential');
    return new Map(data.filter((c) => c.active !== false).map((c) => [c.integrationID, c.value]));
  },

  view: (session) => api('POST', `${at(session.id)}/view`, { idle: session.finishedAt }),

  async list() {
    const [active, recent] = await Promise.all([
      api('GET', '/api/session/active'),
      api('GET', '/api/session?limit=200&order=desc'),
    ]);
    const running = new Set(Object.keys(active.data));
    const rows = new Map(recent.data.map((s) => [s.id, s]));
    // Active sessions and their parents must show even when they are not in the recent page.
    const need = [...running];
    await Promise.all(need.map(async (id) => {
      if (rows.has(id)) return;
      try { rows.set(id, (await api('GET', at(id))).data); } catch { /* deleted meanwhile */ }
    }));
    const loaded = [...running].map((id) => rows.get(id)).filter(Boolean);
    await Promise.all(loaded.filter((s) => s.parentID).map(async (s) => {
      if (rows.has(s.parentID)) return;
      try { rows.set(s.parentID, (await api('GET', at(s.parentID))).data); } catch { /* deleted meanwhile */ }
    }));
    return Promise.all([...rows.values()].map((s) => describe(s, running.has(s.id))));
  },

  /** One session as it is right now, or null when it no longer exists. */
  async read(id) {
    const [active, session] = await Promise.all([
      api('GET', '/api/session/active'),
      api('GET', at(id)).catch((error) => { if (error.missing) return null; throw error; }),
    ]);
    return session && describe(session.data, Object.hasOwn(active.data, id));
  },

  messages: (session) => readMessages(session.id, 60),

  /** The last thing the user asked for. It can be far behind the latest messages, so it is read by type. */
  async lastPrompt(session) {
    const read = async (type, limit) => (await api('GET', `${at(session.id)}/message?type=${type}&limit=${limit}&order=desc`)).data;
    const [typed, notes] = await Promise.all([read('user', 1), read('synthetic', 5)]);
    const [row] = [...typed, ...notes.filter(isScheduled)].sort((a, b) => b.time.created - a.time.created);
    return row ? { text: clip(row.text, 600), at: row.time.created } : null;
  },

  schedules: async () => (await api('GET', AUTOMATION)).data.map(toSchedule),

  /** OpenCode sends scheduled prompts to a session, so a schedule without one gets its own in the folder. */
  async schedule({ session, cwd, name, trigger, text, provider, model }) {
    let id = session?.id;
    if (!id) {
      const body = { title: name, location: { directory: cwd } };
      if (provider && model) body.model = { id: model, providerID: provider };
      id = (await api('POST', '/api/session', body, 120000)).data.id;
    }
    try {
      const { data } = await api('POST', AUTOMATION, { sessionID: id, name, trigger, action: { type: 'prompt', prompt: text } });
      return toSchedule(data);
    } catch (error) {
      if (!session) await api('DELETE', at(id)).catch(() => {}); // the empty session has no use without its schedule
      throw error;
    }
  },

  changeSchedule: (id, change) => (change === 'delete'
    ? api('DELETE', `${AUTOMATION}/${encodeURIComponent(id)}`)
    : api('POST', `${AUTOMATION}/${encodeURIComponent(id)}/${change}`)),

  setModel: (session, providerID, id) => api('POST', `${at(session.id)}/model`, { model: { providerID, id } }),
  prompt: (session, text, model) => api('POST', `${at(session.id)}/prompt`, promptBody(text, model)),

  async stop(session) {
    const { interrupted } = await api('POST', `${at(session.id)}/interrupt`);
    if (!interrupted) throw new PanelError('Oturum zaten durmuştu', 409);
  },

  approve: (session, requestID, allow) =>
    api('POST', `${at(session.id)}/permission/${encodeURIComponent(requestID)}/reply`, { decision: allow ? 'once' : 'reject' }),

  answer: (session, formID, answer) => api('POST', `${at(session.id)}/form/${encodeURIComponent(formID)}/reply`, { answer }),

  dismiss: (session, formID) => api('DELETE', `${at(session.id)}/form/${encodeURIComponent(formID)}`),

  async create({ cwd, text, provider, model, signal }) {
    const body = { location: { directory: cwd } };
    if (provider && model) body.model = { id: model, providerID: provider };
    // OpenCode starts its plugins on the first use of a folder, which can take a while.
    const { data } = await api('POST', '/api/session', body, 120000, signal);
    try {
      await api('POST', `${at(data.id)}/prompt`, { text }, 120000, signal);
    } catch (error) {
      if (signal?.aborted) await api('POST', `${at(data.id)}/interrupt`).catch(() => {});
      throw error;
    }
    return data.id;
  },

  terminal: (session) => [which('opencode'), '--session', session.id],
};
