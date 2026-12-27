import { CodexRpc, findCodex } from './codex-rpc.mjs';
import { PanelError, block, clip, describeInput } from './util.mjs';
import { lastActivity } from './opencode.mjs';

const rpc = new CodexRpc();
const SOURCES = ['cli', 'vscode', 'exec', 'appServer', 'subAgent', 'unknown'];

// Codex asks the client that started a turn, so requests for turns started here arrive here.
const pending = new Map();
rpc.on('request', (message) => pending.set(String(message.id), message));
rpc.on('notification', (message) => {
  if (message.method === 'serverRequest/resolved') pending.delete(String(message.params?.requestId));
  if (message.method === 'turn/completed') {
    for (const [id, request] of pending) if (request.params?.threadId === message.params?.threadId) pending.delete(id);
  }
});
rpc.on('down', () => pending.clear());

const APPROVALS = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']);

function approvalsFor(threadId) {
  return [...pending.values()]
    .filter((r) => r.params?.threadId === threadId && APPROVALS.has(r.method))
    .map((r) => ({ id: String(r.id), text: clip(r.params.command || r.params.reason || 'Dosya değişikliği', 400) }));
}

export function toMessages(turns) {
  const out = [];
  for (const turn of turns) {
    for (const item of turn.items || []) {
      const base = { id: item.id, at: item.startedAtMs || (turn.startedAt ? turn.startedAt * 1000 : null) };
      const tool = (name, summary, text, input) => out.push({
        ...base, role: 'tool', name, summary: clip(summary, 160), text: block(text, 6000), input: block(input, 6000),
        status: item.status === 'inProgress' ? 'running' : item.status === 'failed' ? 'error' : 'completed',
      });
      if (item.type === 'userMessage') {
        const text = item.content.map((c) => c.text ?? `[${c.type}]`).join('\n');
        out.push({ ...base, role: 'user', text: block(text) });
      } else if (item.type === 'agentMessage' || item.type === 'plan') {
        if (item.text?.trim()) out.push({ ...base, role: 'assistant', text: block(item.text) });
      } else if (item.type === 'commandExecution') tool('komut', item.command, item.aggregatedOutput, item.command);
      else if (item.type === 'fileChange') tool('dosya', item.changes.map((c) => c.path).join(', '), item.changes.map((c) => c.diff || '').join('\n'));
      else if (item.type === 'mcpToolCall') tool(`${item.server}.${item.tool}`, describeInput(item.arguments), item.result || item.error, item.arguments);
      else if (item.type === 'dynamicToolCall') tool(item.tool, describeInput(item.arguments), item.contentItems, item.arguments);
      else if (item.type === 'collabAgentToolCall') tool('alt ajan', item.prompt || item.tool, '', item.prompt);
      else if (item.type === 'webSearch') tool('web araması', item.query, '');
    }
    if (turn.error?.message) out.push({ id: `${turn.id}:error`, role: 'tool', name: 'hata', status: 'error', summary: clip(turn.error.message), text: block(turn.error.message), at: null });
  }
  return out;
}

const turnsOf = async (threadId, limit, itemsView = 'full') =>
  (await rpc.call('thread/turns/list', { threadId, limit, itemsView })).data;

async function activeTurn(threadId) {
  const [turn] = await turnsOf(threadId, 1, 'notLoaded');
  return turn?.status === 'inProgress' ? turn : null;
}

const input = (text) => [{ type: 'text', text, text_elements: [] }];

export const codex = {
  tool: 'codex',

  async list() {
    let threads;
    try {
      // Without useStateDbOnly Codex rescans its transcripts on every call, which takes seconds.
      threads = (await rpc.call('thread/list', { limit: 60, sortKey: 'updated_at', sourceKinds: SOURCES, useStateDbOnly: true })).data;
    } catch (error) {
      throw new PanelError(`Codex: ${error.message}`, 503);
    }
    return Promise.all(threads.map(async (t) => {
      const active = t.status.type === 'active';
      const approvals = approvalsFor(t.id);
      const waiting = approvals.length > 0 || (active && t.status.activeFlags.length > 0);
      let activity = '';
      let busySince = null;
      if (active) {
        const [turn] = await turnsOf(t.id, 1).catch(() => []);
        if (turn) {
          activity = lastActivity(toMessages([turn]));
          busySince = turn.startedAt ? turn.startedAt * 1000 : null;
        }
      }
      const isChild = Boolean(t.parentThreadId);
      const direct = t.canAcceptDirectInput !== false;
      return {
        key: `codex:${t.id}`, tool: 'codex', id: t.id, parentKey: isChild ? `codex:${t.parentThreadId}` : null,
        title: t.name || clip(t.preview, 80) || '(başlıksız)', agent: t.agentNickname || t.agentRole, cwd: t.cwd,
        provider: t.modelProvider, model: t.model,
        status: waiting ? 'waiting' : active ? 'running' : t.status.type === 'systemError' ? 'failed' : 'idle',
        activity, startedAt: t.createdAt * 1000, updatedAt: t.updatedAt * 1000, busySince, approvals, live: active,
        internal: /[\\/]\.claude-mem[\\/]/.test(t.cwd),
        can: { prompt: direct, stop: active, terminal: !isChild },
        note: waiting && !approvals.length ? 'Codex başka bir pencerede onay ya da yanıt bekliyor.'
          : direct ? null : 'Codex bu alt ajana doğrudan komut kabul etmiyor.',
      };
    }));
  },

  async messages(session) {
    return toMessages((await turnsOf(session.id, 12)).reverse()).slice(-150);
  },

  async prompt(session, text) {
    const turn = await activeTurn(session.id);
    if (turn) return void await rpc.call('turn/steer', { threadId: session.id, expectedTurnId: turn.id, input: input(text) });
    await rpc.call('thread/resume', { threadId: session.id, excludeTurns: true });
    await rpc.call('turn/start', { threadId: session.id, input: input(text) });
  },

  async stop(session) {
    const turn = await activeTurn(session.id);
    if (!turn) throw new PanelError('Oturum zaten durmuştu', 409);
    await rpc.call('turn/interrupt', { threadId: session.id, turnId: turn.id });
  },

  approve(session, requestId, allow) {
    const request = pending.get(requestId);
    if (!request || request.params?.threadId !== session.id) throw new PanelError('Bu onay isteği artık geçerli değil', 409);
    rpc.respond(request.id, { decision: allow ? 'accept' : 'decline' });
    pending.delete(requestId);
  },

  async create({ cwd, text, model }) {
    const { thread } = await rpc.call('thread/start', { cwd, ...(model ? { model } : {}) });
    await rpc.call('turn/start', { threadId: thread.id, input: input(text) });
    return thread.id;
  },

  terminal: (session) => [findCodex(), 'resume', session.id],
  close: () => rpc.close(),
};
