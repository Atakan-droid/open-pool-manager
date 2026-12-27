import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createApp } from '../server/app.mjs';
import { describeInput } from '../server/util.mjs';
import { toMessages, lastActivity } from '../server/opencode.mjs';
import { buildAnswer, visibleFields } from '../public/forms.js';
import { groupProjects } from '../public/projects.js';

const TOKEN = 't'.repeat(64);

async function panel(t) {
  const calls = [];
  const dir = mkdtempSync(join(tmpdir(), 'panel-'));
  const settings = join(dir, 'projects.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = {
    list: async () => [{ id: 'a', cwd: tmpdir(), live: true }, { id: 'idle', cwd: tmpdir(), live: false }],
    models: async () => [{ id: 'm', provider: 'p' }],
    messages: async (s) => [{ id: s.id }],
    prompt: async (s, text) => { calls.push(['prompt', s.id, text]); },
    stop: async (s) => { calls.push(['stop', s.id]); },
    approve: async (s, id, allow) => { calls.push(['approve', s.id, id, allow]); },
    answer: async (s, id, answer) => { calls.push(['answer', s.id, id, answer]); },
    dismiss: async (s, id) => { calls.push(['dismiss', s.id, id]); },
    create: async (input) => { calls.push(['create', input]); return 'new'; },
    terminal: (s) => ['prog', s.id],
  };
  const probe = createApp({ source, token: TOKEN, port: 0 }).listen(0, '127.0.0.1');
  await new Promise((r) => probe.once('listening', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const server = createApp({ source, token: TOKEN, port, settings, terminal: (...a) => calls.push(['terminal', ...a]) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => server.close());
  const call = (method, path, { body, token = TOKEN, host = `127.0.0.1:${port}`, type = 'application/json' } = {}) =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path, headers: { host, 'x-panel-token': token, ...(body ? { 'content-type': type } : {}) } }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; });
        res.on('end', () => resolve({ status: res.statusCode, body: /json/.test(res.headers['content-type']) ? JSON.parse(text) : text }));
      });
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  return { call, calls, settings };
}

test('rejects a wrong token, a foreign host and non-JSON posts', async (t) => {
  const { call, calls } = await panel(t);
  assert.equal((await call('GET', '/api/state', { token: 'x' })).status, 401);
  assert.equal((await call('GET', '/api/state', { host: 'evil.example' })).status, 403);
  assert.equal((await call('GET', '/', { host: 'evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/stop', { body: { id: 'a' }, type: 'text/plain' })).status, 415);
  assert.deepEqual(calls, []);
});

test('commands reach the chosen session', async (t) => {
  const { call, calls } = await panel(t);
  const post = async (name, body) => (await call('POST', `/api/${name}`, { body })).status;
  assert.equal(await post('prompt', { id: 'a', text: ' selam ' }), 200);
  assert.equal(await post('stop', { id: 'a' }), 200);
  assert.equal(await post('approve', { id: 'a', request: '7', allow: false }), 200);
  assert.equal(await post('terminal', { id: 'a' }), 200);
  assert.deepEqual(calls, [['prompt', 'a', 'selam'], ['stop', 'a'], ['approve', 'a', '7', false], ['terminal', ['prog', 'a'], tmpdir()]]);
  calls.length = 0;
  assert.equal(await post('stop', { id: 'idle' }), 409);
  assert.equal(await post('stop', { id: 'none' }), 404);
  assert.equal(await post('prompt', { id: 'a', text: '  ' }), 400);
  assert.equal(await post('approve', { id: 'a', request: '7' }), 400);
  assert.deepEqual(calls, []);
});

test('answers to questions reach the session', async (t) => {
  const { call, calls } = await panel(t);
  const post = async (name, body) => (await call('POST', `/api/${name}`, { body })).status;
  assert.equal(await post('answer', { id: 'a', form: 'frm_1', answer: { q0: 'Red', q1: ['Fig'] } }), 200);
  assert.equal(await post('dismiss', { id: 'a', form: 'frm_1' }), 200);
  assert.equal(await post('answer', { id: 'a', form: 'frm_1', answer: { q0: { x: 1 } } }), 400);
  assert.equal(await post('answer', { id: 'a', form: 'frm_1' }), 400);
  assert.deepEqual(calls, [['answer', 'a', 'frm_1', { q0: 'Red', q1: ['Fig'] }], ['dismiss', 'a', 'frm_1']]);
});

test('answers follow the rules of the form', () => {
  const fields = [
    { key: 'kind', type: 'string', options: [{ value: 'a', label: 'A' }] },
    { key: 'n', type: 'integer', title: 'Adet', required: true, when: [{ key: 'kind', op: 'eq', value: 'a' }] },
    { key: 'ok', type: 'boolean' },
  ];
  assert.deepEqual(visibleFields(fields, {}).map((f) => f.key), ['kind', 'ok']);
  assert.match(buildAnswer(fields, {}).error, /En az bir/);
  assert.deepEqual(buildAnswer(fields, { ok: false, n: '4' }), { answer: { ok: false } });
  assert.match(buildAnswer(fields, { kind: 'a' }).error, /Adet/);
  assert.match(buildAnswer(fields, { kind: 'a', n: '1.5' }).error, /sayı/);
  assert.deepEqual(buildAnswer(fields, { kind: 'a', n: '4' }), { answer: { kind: 'a', n: 4 } });
});

test('new sessions and added projects need a real folder', async (t) => {
  const { call, calls } = await panel(t);
  const create = (body) => call('POST', '/api/create', { body: { cwd: tmpdir(), text: 'x', ...body } });
  assert.equal((await create({ cwd: join(tmpdir(), 'no-such-folder-9') })).status, 400);
  assert.equal((await create({ cwd: 'relative' })).status, 400);
  assert.equal((await create({ model: 'a b' })).status, 400);
  assert.equal((await call('POST', '/api/folder', { body: { cwd: 'relative' } })).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await create({ provider: 'openrouter', model: 'z-ai/glm-5.3:free' })).body.id, 'new');
  assert.equal((await call('POST', '/api/folder', { body: { cwd: tmpdir() } })).body.cwd, tmpdir());
});

test('added and removed projects are remembered', async (t) => {
  const { call, settings } = await panel(t);
  const read = async () => (await call('GET', '/api/state')).body.projects;
  assert.deepEqual(await read(), { added: [], hidden: [] });
  const next = { added: ['D:\\a'], hidden: ['c:\\b'] };
  assert.equal((await call('POST', '/api/projects', { body: next })).status, 200);
  assert.deepEqual(await read(), next);
  assert.equal((await call('POST', '/api/projects', { body: { added: 'x', hidden: [] } })).status, 400);
  assert.deepEqual(await read(), next);
  writeFileSync(settings, '{broken');
  assert.deepEqual(await read(), { added: [], hidden: [] });
});

test('the page gets Three.js with an import path a browser can follow', async (t) => {
  const { call } = await panel(t);
  for (const path of ['/vendor/three.module.js', '/vendor/three.core.js', '/vendor/OrbitControls.js', '/universe.js', '/projects.js', '/forms.js', '/icons.svg']) {
    const { status, body } = await call('GET', path, { token: '' });
    assert.equal(status, 200, path);
    assert.doesNotMatch(body, /from ['"]three['"]/, path);
  }
  assert.equal((await call('GET', '/vendor/../../package.json')).status, 404);
});

test('every icon the page uses exists', () => {
  const read = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');
  const have = new Set([...read('icons.svg').matchAll(/symbol id="([^"]+)"/g)].map((m) => m[1]));
  const app = read('app.js');
  const used = [
    ...[...read('index.html').matchAll(/icons\.svg#([\w-]+)/g)].map((m) => m[1]),
    ...[...app.matchAll(/(?:icon|fact)\('([\w-]+)'/g)].map((m) => m[1]),
    ...[...app.matchAll(/return '([\w-]+)';/g)].map((m) => m[1]).filter((x) => x !== 'şimdi'),
    'hourglass', 'circle-alert', 'bot', 'moon', 'sparkles',
  ];
  assert.ok(used.length > 20);
  assert.deepEqual(used.filter((name) => !have.has(name)), []);
});

test('sessions group by folder, and subagents follow their parent', () => {
  const s = (id, cwd, parentID = null) => ({ id, cwd, parentID });
  const list = [s('1', 'D:\\Work\\app'), s('2', 'd:/work/APP/'), s('3', 'D:\\Work\\app\\sub'), s('4', 'D:\\Work\\application'), s('5', 'C:\\tmp', '1')];
  const sizes = (added) => Object.fromEntries(groupProjects(list, added).map((p) => [p.id, p.sessions.map((x) => x.id).join('')]));
  assert.deepEqual(sizes([]), { 'd:\\work\\app': '125', 'd:\\work\\app\\sub': '3', 'd:\\work\\application': '4' });
  assert.deepEqual(sizes(['D:\\Work\\app', 'D:\\Empty']), { 'd:\\empty': '', 'd:\\work\\app': '1235', 'd:\\work\\application': '4' });
  const colors = groupProjects(Array.from({ length: 8 }, (_, i) => s(`${i}`, `D:\\p${i}`))).map((p) => p.color);
  assert.equal(new Set(colors).size, 8);
  assert.deepEqual(groupProjects([s('1', 'D:\\a\\web'), s('2', 'D:\\b\\web')]).map((p) => p.label), ['a/web', 'b/web']);
});

test('OpenCode messages become text and tool rows', () => {
  const rows = toMessages([
    { type: 'user', id: 'u', text: 'yap' },
    { type: 'assistant', id: 'a', content: [
      { type: 'reasoning', text: 'x' },
      { type: 'tool', name: 'read', state: { status: 'completed', input: { path: 'a.txt' }, content: [{ type: 'text', text: 'içerik' }] } },
    ] },
  ]);
  assert.deepEqual(rows.map((m) => m.role), ['user', 'tool']);
  assert.deepEqual([rows[1].summary, rows[1].text], ['a.txt', 'içerik']);
  assert.equal(lastActivity(rows), 'read: a.txt');
  assert.equal(describeInput('{"command":"dir"}'), 'dir');
});
