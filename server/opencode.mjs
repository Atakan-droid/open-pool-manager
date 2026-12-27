import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PanelError, block, cached, clip, describeInput, which } from './util.mjs';

const registration = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'opencode', 'service.json');

async function api(method, path, body) {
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
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new PanelError('OpenCode servisine ulaşılamadı', 503);
  }
  const text = await response.text();
  if (!response.ok) throw new PanelError(`OpenCode: ${clip(text, 300) || response.status}`, 502);
  return text ? JSON.parse(text) : null;
}

const at = (id) => `/api/session/${encodeURIComponent(id)}`;

export function toMessages(rows) {
  const out = [];
  for (const row of rows) {
    const time = row.time?.created;
    if (row.type === 'user') out.push({ id: row.id, role: 'user', text: block(row.text), at: time });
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
    .filter((m) => !m.type || m.type === 'chat')
    .map((m) => ({ id: m.id, provider: m.providerID, name: m.name || m.id }));
});

export const opencode = {
  models,

  async list() {
    const [active, recent] = await Promise.all([
      api('GET', '/api/session/active'),
      api('GET', '/api/session?limit=200&order=desc'),
    ]);
    const running = new Set(Object.keys(active.data));
    const rows = new Map(recent.data.map((s) => [s.id, s]));
    // Active sessions and their parents must show even when they are not in the recent page.
    const need = [...running, ...recent.data.filter((s) => running.has(s.id) && s.parentID).map((s) => s.parentID)];
    await Promise.all(need.filter((id) => !rows.has(id)).map(async (id) => {
      try { rows.set(id, (await api('GET', at(id))).data); } catch { /* deleted meanwhile */ }
    }));
    return Promise.all([...rows.values()].map(async (s) => {
      const on = running.has(s.id);
      let activity = '';
      let action = null;
      let approvals = [];
      let forms = [];
      if (on) {
        const [messages, permission, form] = await Promise.all([
          readMessages(s.id, 3).catch(() => []),
          api('GET', `${at(s.id)}/permission`).catch(() => ({ data: [] })),
          api('GET', `${at(s.id)}/form`).catch(() => ({ data: [] })),
        ]);
        activity = lastActivity(messages);
        const last = messages.at(-1);
        action = last?.role === 'tool' ? last.name : null;
        approvals = permission.data.map((p) => ({ id: p.id, text: p.message || `${p.action}: ${p.resources.join(', ')}` }));
        forms = form.data;
      }
      return {
        id: s.id, parentID: s.parentID || null, title: s.title || 'Adsız oturum', agent: s.agent, cwd: s.location.directory,
        provider: s.model?.providerID, model: s.model?.id,
        status: approvals.length || forms.length ? 'waiting' : on ? 'running' : s.outcome === 'failed' ? 'failed' : 'idle',
        activity: forms.length ? `Soru: ${clip(forms[0].fields[0].description || forms[0].fields[0].title || forms[0].title)}` : activity, action,
        forms: forms.map((f) => ({ id: f.id, title: f.metadata?.kind === 'question' ? '' : f.title, fields: f.fields })),
        startedAt: s.time.created, updatedAt: s.time.updated, busySince: on ? s.time.busy : null,
        tokens: s.tokens.input + s.tokens.output + s.tokens.reasoning + s.tokens.cache.read, cost: s.cost || 0,
        approvals, live: on,
      };
    }));
  },

  messages: (session) => readMessages(session.id, 60),

  prompt: (session, text) => api('POST', `${at(session.id)}/prompt`, { text, delivery: 'steer' }),

  async stop(session) {
    const { interrupted } = await api('POST', `${at(session.id)}/interrupt`);
    if (!interrupted) throw new PanelError('Oturum zaten durmuştu', 409);
  },

  approve: (session, requestID, allow) =>
    api('POST', `${at(session.id)}/permission/${encodeURIComponent(requestID)}/reply`, { decision: allow ? 'once' : 'reject' }),

  answer: (session, formID, answer) => api('POST', `${at(session.id)}/form/${encodeURIComponent(formID)}/reply`, { answer }),

  dismiss: (session, formID) => api('DELETE', `${at(session.id)}/form/${encodeURIComponent(formID)}`),

  async create({ cwd, text, provider, model }) {
    const body = { location: { directory: cwd } };
    if (provider && model) body.model = { id: model, providerID: provider };
    const { data } = await api('POST', '/api/session', body);
    await api('POST', `${at(data.id)}/prompt`, { text });
    return data.id;
  },

  terminal: (session) => [which('opencode'), '--session', session.id],
};
