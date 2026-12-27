import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { describeInput, tailJsonl } from '../server/util.mjs';
import { toMessages as claudeMessages, claudeStatus, projectFolder, startedId } from '../server/claude.mjs';
import { toMessages as codexMessages } from '../server/codex.mjs';
import { toMessages as opencodeMessages, lastActivity } from '../server/opencode.mjs';

const TOKEN = 't'.repeat(64);

async function panel(t, overrides = {}) {
  const calls = [];
  const session = (id, extra) => ({
    key: `fake:${id}`, id, tool: 'fake', cwd: tmpdir(), pid: 1, file: 'secret', note: null,
    can: { prompt: true, stop: true, terminal: true }, ...extra,
  });
  const adapter = {
    tool: 'fake',
    list: async () => [session('a'), session('locked', { can: { prompt: false, stop: false, terminal: false }, note: 'Kilitli' })],
    messages: async (s) => [{ id: s.id }],
    prompt: async (s, text) => { calls.push(['prompt', s.id, text]); },
    stop: async (s) => { calls.push(['stop', s.id]); },
    approve: async (s, id, allow) => { calls.push(['approve', s.id, id, allow]); },
    create: async (input) => { calls.push(['create', input]); return 'new'; },
    terminal: (s) => ['prog', s.id],
    ...overrides,
  };
  const broken = { tool: 'broken', list: async () => { throw new Error('kapalı'); } };
  const probe = createApp({ adapters: [], token: TOKEN, port: 0 }).listen(0, '127.0.0.1');
  await new Promise((r) => probe.once('listening', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const server = createApp({ adapters: [adapter, broken], token: TOKEN, port, terminal: (...a) => calls.push(['terminal', ...a]) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => server.close());
  const call = (method, path, { body, token = TOKEN, host = `127.0.0.1:${port}`, type = 'application/json' } = {}) =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path, headers: { host, 'x-panel-token': token, ...(body ? { 'content-type': type } : {}) } }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text }));
      });
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  return { call, calls };
}

test('rejects a wrong token, a foreign host and non-JSON posts', async (t) => {
  const { call, calls } = await panel(t);
  assert.equal((await call('GET', '/api/state', { token: 'x' })).status, 401);
  assert.equal((await call('GET', '/api/state', { host: 'evil.example' })).status, 403);
  assert.equal((await call('GET', '/', { host: 'evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/stop', { body: { key: 'fake:a' }, type: 'text/plain' })).status, 415);
  assert.deepEqual(calls, []);
});

test('one broken tool does not hide the others, and private fields stay on the server', async (t) => {
  const { call } = await panel(t);
  const { body } = await call('GET', '/api/state');
  assert.equal(body.sessions.length, 2);
  assert.deepEqual(body.tools.map((x) => x.ok), [true, false]);
  assert.equal(body.sessions[0].pid, undefined);
  assert.equal(body.sessions[0].file, undefined);
});

test('commands reach the chosen session only when it allows them', async (t) => {
  const { call, calls } = await panel(t);
  assert.equal((await call('POST', '/api/prompt', { body: { key: 'fake:a', text: ' --help; rm ' } })).status, 200);
  assert.equal((await call('POST', '/api/stop', { body: { key: 'fake:a' } })).status, 200);
  assert.equal((await call('POST', '/api/approve', { body: { key: 'fake:a', request: '7', allow: false } })).status, 200);
  assert.equal((await call('POST', '/api/terminal', { body: { key: 'fake:a' } })).status, 200);
  assert.deepEqual(calls, [['prompt', 'a', '--help; rm'], ['stop', 'a'], ['approve', 'a', '7', false], ['terminal', ['prog', 'a'], tmpdir()]]);
  calls.length = 0;
  for (const name of ['prompt', 'stop', 'terminal']) {
    const r = await call('POST', `/api/${name}`, { body: { key: 'fake:locked', text: 'x' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'Kilitli');
  }
  assert.equal((await call('POST', '/api/stop', { body: { key: 'fake:none' } })).status, 404);
  assert.equal((await call('POST', '/api/prompt', { body: { key: 'fake:a', text: '  ' } })).status, 400);
  assert.equal((await call('POST', '/api/approve', { body: { key: 'fake:a', request: '7' } })).status, 400);
  assert.deepEqual(calls, []);
});

test('new sessions need a real folder and a plain model name', async (t) => {
  const { call, calls } = await panel(t);
  const create = (body) => call('POST', '/api/create', { body: { tool: 'fake', cwd: tmpdir(), text: 'x', ...body } });
  assert.equal((await create({ cwd: join(tmpdir(), 'no-such-folder-9') })).status, 400);
  assert.equal((await create({ cwd: 'relative' })).status, 400);
  assert.equal((await create({ model: '--dangerously-skip-permissions' })).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await create({ model: 'tencent/hy4.1-flash' })).status, 200);
  assert.equal(calls.length, 1);
});

test('reads only whole lines from the end of a transcript', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'panel-')), 'a.jsonl');
  await writeFile(path, Array.from({ length: 50 }, (_, n) => JSON.stringify({ n })).join('\n') + '\n{"half":');
  const rows = await tailJsonl(path, 60);
  assert.equal(rows.at(-1).n, 49);
  assert.ok(rows.length < 50);
  assert.equal((await tailJsonl(path)).length, 50);
});

test('Claude transcripts join a tool call with its result', () => {
  const rows = [
    { type: 'user', uuid: 'u', message: { content: 'selam' } },
    { type: 'user', uuid: 'm', isMeta: true, message: { content: 'gizli' } },
    { type: 'assistant', uuid: 'a', message: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } },
  ];
  assert.equal(claudeMessages(rows).at(-1).status, 'running');
  rows.push({ type: 'user', uuid: 'r', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'yok' }] }] } });
  const out = claudeMessages(rows);
  assert.deepEqual(out.map((m) => m.role), ['user', 'tool']);
  assert.deepEqual([out[1].status, out[1].summary, out[1].text], ['error', 'ls', 'yok']);
  assert.equal(projectFolder('C:\\Users\\a\\.claude-mem\\x'), 'C--Users-a--claude-mem-x');
});

test('Claude states map to panel states', () => {
  const of = (row) => claudeStatus(row);
  assert.equal(of({ kind: 'background', state: 'blocked' }), 'waiting');
  assert.equal(of({ kind: 'background', state: 'done' }), 'idle');
  assert.equal(of({ kind: 'background', state: 'working' }), 'running');
  assert.equal(claudeStatus({ kind: 'background', state: 'working' }, { state: 'done', tempo: 'idle' }), 'idle');
  assert.equal(claudeStatus({ kind: 'background', state: 'working' }, { state: 'working', tempo: 'active' }), 'running');
  assert.equal(startedId('\x1b[2mbackgrounded\x1b[0m · \x1b[36m712b6a44\x1b[0m · PANEL'), '712b6a44');
  assert.equal(of({ kind: 'interactive', status: 'busy' }), 'running');
  assert.equal(of({ kind: 'interactive', status: 'idle' }), 'idle');
});

test('Codex and OpenCode messages use the same shape', () => {
  const codex = codexMessages([{ id: 't', items: [
    { type: 'userMessage', id: '1', content: [{ type: 'text', text: 'yap' }] },
    { type: 'commandExecution', id: '2', command: 'npm test', status: 'inProgress', aggregatedOutput: null },
  ] }]);
  assert.deepEqual(codex.map((m) => [m.role, m.status]), [['user', undefined], ['tool', 'running']]);
  assert.equal(lastActivity(codex), 'komut: npm test');
  const oc = opencodeMessages([{ type: 'assistant', id: 'a', content: [
    { type: 'reasoning', text: 'x' },
    { type: 'tool', name: 'read', state: { status: 'completed', input: { path: 'a.txt' }, content: [{ type: 'text', text: 'içerik' }] } },
  ] }]);
  assert.deepEqual([oc.length, oc[0].summary, oc[0].text], [1, 'a.txt', 'içerik']);
  assert.equal(describeInput('{"command":"dir"}'), 'dir');
});
