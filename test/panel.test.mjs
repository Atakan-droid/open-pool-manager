import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createApp } from '../server/app.mjs';
import { describeInput } from '../server/util.mjs';
import { claudeMeters, codexMeters, copilotMeters, createLimits, openrouterMeters } from '../server/limits.mjs';
import { news } from '../public/notices.js';
import { panelStatus, promptBody, restingStatus, toMessages, lastActivity } from '../server/opencode.mjs';
import { buildAnswer, visibleFields } from '../public/forms.js';
import { groupProjects, recentSessions, sessionNeedsAlert } from '../public/projects.js';
import { buildTrigger, describeTrigger, projectOfSchedule } from '../public/schedules.js';

const TOKEN = 't'.repeat(64);

async function panel(t, next) {
  const calls = [];
  const dir = mkdtempSync(join(tmpdir(), 'panel-'));
  const settings = join(dir, 'projects.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = {
    list: async () => [{ id: 'a', cwd: tmpdir(), live: true }, { id: 'idle', cwd: tmpdir(), live: false, unseen: true }],
    read: async (id) => (id === 'gone' ? null : { id, cwd: tmpdir(), live: true, fresh: true }),
    models: async () => [{ id: 'm', provider: 'p' }],
    setModel: async (s, provider, model) => { calls.push(['model', s.id, provider, model]); },
    messages: async (s) => [{ id: s.id }],
    view: async (s) => { calls.push(['view', s.id]); },
    subscribe: (onEvent, signal) => { source.emit = onEvent; signal.addEventListener('abort', () => { source.emit = null; }); },
    prompt: async (s, text, model) => { calls.push(['prompt', s.id, text, model]); },
    stop: async (s) => { calls.push(['stop', s.id]); },
    approve: async (s, id, allow) => { calls.push(['approve', s.id, id, allow]); },
    answer: async (s, id, answer) => { calls.push(['answer', s.id, id, answer]); },
    dismiss: async (s, id) => { calls.push(['dismiss', s.id, id]); },
    create: async (input) => { calls.push(['create', input]); return 'new'; },
    terminal: (s) => ['prog', s.id],
    lastPrompt: async (s) => ({ text: `son ${s.id}`, at: 1 }),
    schedules: async () => [{ id: 'aut_1' }],
    schedule: async (input) => { calls.push(['schedule', input]); return { id: 'aut_2' }; },
    changeSchedule: async (id, change) => { calls.push(['change', id, change]); },
  };
  const probe = createApp({ source, token: TOKEN, port: 0 }).listen(0, '127.0.0.1');
  await new Promise((r) => probe.once('listening', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const server = createApp({ source, token: TOKEN, port, settings, next, terminal: (...a) => calls.push(['terminal', ...a]) });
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
  return { call, calls, settings, source, port };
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
  assert.deepEqual(calls, [['prompt', 'a', 'selam', null], ['stop', 'a'], ['approve', 'a', '7', false], ['terminal', ['prog', 'a'], tmpdir()]]);
  calls.length = 0;
  assert.equal(await post('stop', { id: 'idle' }), 409);
  assert.equal(await post('stop', { id: 'none' }), 404);
  assert.equal(await post('prompt', { id: 'a', text: '  ' }), 400);
  assert.equal(await post('approve', { id: 'a', request: '7' }), 400);
  assert.deepEqual(calls, []);
});

test('changing a session model reloads OpenCode state without sending a prompt', async (t) => {
  const { call, calls, source } = await panel(t);
  const change = (body) => call('POST', '/api/model', { body });
  assert.equal((await change({ id: 'a', provider: 'p' })).status, 400);
  assert.equal((await change({ id: 'a', provider: 'p', model: 'bad name' })).status, 400);
  assert.equal((await change({ id: 'missing', provider: 'p', model: 'm' })).status, 404);
  source.list = async () => [{ id: 'a', cwd: tmpdir(), live: true, provider: 'p', model: 'm' }];
  assert.equal((await change({ id: 'a', provider: 'p', model: 'm' })).status, 200);
  assert.deepEqual(calls, [['model', 'a', 'p', 'm']]);
  const session = (await call('GET', '/api/state')).body.sessions.find((s) => s.id === 'a');
  assert.deepEqual([session.provider, session.model], ['p', 'm']);
});

test('history hides stale sessions while retaining live, waiting, pinned and recently finished work', () => {
  const now = Date.UTC(2026, 11, 28);
  const cutoff = now - 30 * 86400000;
  const rows = [
    { id: 'old' }, { id: 'pin' }, { id: 'ask', status: 'waiting' }, { id: 'live', live: true },
    { id: 'running', status: 'running' }, { id: 'boundary', updatedAt: cutoff }, { id: 'done', finishedAt: now },
  ].map((s) => ({ updatedAt: cutoff - 1, ...s }));
  const pinned = new Set(['pin']);
  assert.deepEqual(recentSessions(rows, 30, pinned, now), rows.slice(1));
  assert.deepEqual(recentSessions(rows, 0, pinned, now), rows);
});

test('model overrides reach the prompt call', async (t) => {
  const { call, calls } = await panel(t);
  const result = await call('POST', '/api/prompt', { body: { id: 'a', text: 'codex kullan', provider: 'github-copilot', model: 'gpt-5.2-codex' } });
  assert.equal(result.status, 200);
  assert.deepEqual(calls, [['prompt', 'a', 'codex kullan', { provider: 'github-copilot', id: 'gpt-5.2-codex' }]]);
});

test('live events reach the page, and the subscription ends with it', async (t) => {
  const { call, calls, source, port } = await panel(t);
  assert.equal((await call('GET', '/api/events', { token: 'x' })).status, 401);
  const lines = [];
  const page = request({ host: '127.0.0.1', port, path: '/api/events', headers: { host: `127.0.0.1:${port}`, 'x-panel-token': TOKEN } }, (res) => {
    res.on('data', (d) => lines.push(...String(d).trim().split('\n').map((l) => JSON.parse(l))));
    res.on('error', () => {});
  });
  page.on('error', () => {});
  page.end();
  const until = async (check) => { for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(check()); };
  await until(() => lines.length === 1 && source.emit);
  const text = (delta) => source.emit({ type: 'session.text.delta', data: { sessionID: 'a', assistantMessageID: 'm', ordinal: 0, delta } });
  text('Mer');
  text('haba');
  source.emit({ type: 'session.reasoning.delta', data: { sessionID: 'a', delta: 'x' } });
  source.emit({ type: 'server.connected', data: {} });
  assert.deepEqual((await call('GET', '/api/messages?id=a')).body.writing, { key: 'm:0', text: 'Merhaba' });
  source.emit({ type: 'session.text.ended', data: { sessionID: 'a' } });
  assert.equal((await call('GET', '/api/messages?id=a')).body.writing, null);
  await until(() => lines.length === 4);
  source.emit({ type: 'session.deleted', data: { sessionID: 'gone' } });
  await until(() => lines.length === 5);
  assert.deepEqual(lines.pop(), { id: 'gone', session: null });
  assert.equal((await call('GET', '/api/state')).body.sessions.find((s) => s.id === 'a').fresh, true);
  assert.deepEqual(lines.slice(1), [{ id: 'a', key: 'm:0', at: 0, delta: 'Mer' }, { id: 'a', key: 'm:0', at: 3, delta: 'haba' }, { id: 'a', session: { id: 'a', cwd: tmpdir(), live: true, fresh: true } }]);
  page.destroy();
  await until(() => source.emit === null);
  assert.equal((await call('POST', '/api/viewed', { body: { ids: ['a', 'idle'] } })).status, 200);
  assert.deepEqual(calls, [['view', 'idle']]);
});

test('prompt bodies include session model overrides', () => {
  assert.deepEqual(promptBody('kodla', { provider: 'github-copilot', id: 'gpt-5.2-codex' }), {
    text: 'kodla', delivery: 'steer', model: { providerID: 'github-copilot', id: 'gpt-5.2-codex' },
  });
  assert.deepEqual(promptBody('kodla', null), { text: 'kodla', delivery: 'steer' });
});

test('session status follows active and waiting signals first', () => {
  const session = { parentID: null, outcome: 'succeeded', time: { idle: Date.now() - 1000, viewed: Date.now() - 5000 } };
  assert.equal(panelStatus({ active: true, approvalCount: 0, formCount: 0, session }), 'running');
  assert.equal(panelStatus({ active: true, approvalCount: 1, formCount: 0, session }), 'waiting');
  assert.equal(panelStatus({ active: false, approvalCount: 0, formCount: 1, session }), 'waiting');
  assert.equal(panelStatus({ active: false, approvalCount: 0, formCount: 0, session }), 'done');
});

test('completed tool history does not keep a session running', async () => {
  assert.equal(restingStatus({ parentID: null, outcome: 'succeeded', time: { idle: null, viewed: null } }).status, 'idle');
});

test('finished and waiting sessions keep readable planet alerts', () => {
  assert.equal(sessionNeedsAlert({ id: 'done', status: 'done', unseen: true }, new Set()), true);
  assert.equal(sessionNeedsAlert({ id: 'waiting', status: 'waiting', unseen: false }, new Set()), true);
  assert.equal(sessionNeedsAlert({ id: 'done', status: 'done', unseen: true }, new Set(['done'])), false);
  assert.equal(sessionNeedsAlert({ id: 'idle', status: 'idle', unseen: false }, new Set()), false);
});

test('only real news is announced', () => {
  const s = (id, o) => ({ id, parentID: null, status: 'idle', live: false, finishedAt: null, outcome: 'succeeded', updatedAt: 5, ...o });
  const run = s('a', { status: 'running', live: true });
  const end = s('a', { finishedAt: 10, status: 'done' });
  const kinds = (before, after) => news(before, after).map((n) => `${n.kind}:${n.session.id}`);
  assert.deepEqual(kinds(null, [end]), []);
  assert.deepEqual(kinds([run], [end]), ['done:a']);
  assert.deepEqual(kinds([end], [end]), []);
  assert.deepEqual(kinds([end], [{ ...end, finishedAt: 20 }]), ['done:a']); // ran between two looks
  assert.deepEqual(kinds([run], [{ ...end, outcome: 'failed' }]), ['failed:a']);
  assert.deepEqual(kinds([run], [{ ...end, outcome: 'interrupted' }]), []);
  assert.deepEqual(kinds([{ ...run, parentID: 'p' }], [{ ...end, parentID: 'p' }]), []);
  assert.deepEqual(kinds([run], [{ ...run, status: 'waiting' }]), ['waiting:a']);
  assert.deepEqual(kinds([run], [run, s('old', { finishedAt: 3 }), s('new', { finishedAt: 9 })]), ['done:new']);
});

test('a finished session stays new until it is seen', () => {
  const now = 1e12;
  const status = (time, o = {}) => restingStatus({ outcome: 'succeeded', time, ...o }, now);
  assert.deepEqual(status({ idle: now - 1000, viewed: now - 5000 }), { unseen: true, status: 'done' });
  assert.deepEqual(status({ idle: now - 1000, viewed: now - 1000 }), { unseen: false, status: 'idle' });
  assert.equal(status({ idle: now - 2 * 86400000 }).unseen, false);
  assert.equal(status({ idle: now - 1000 }, { parentID: 'p' }).unseen, false);
  assert.deepEqual(status({ idle: now - 1000 }, { outcome: 'failed' }), { unseen: true, status: 'failed' });
});

test('allowances are read as what is left', async () => {
  const now = new Date(2026, 11, 27, 9).getTime();
  const text = 'Current session: 32% used · 58m of 5h · resets Dec 27, 1pm (Europe/Istanbul)\nCurrent week (all models): 83% used · resets Jan 2, 6:30pm (Europe/Istanbul)\n  76%  Start fresh';
  assert.deepEqual(claudeMeters(text, now), [
    { label: '5 saatlik', left: 68, resetsAt: new Date(2026, 11, 27, 13).getTime() },
    { label: 'Haftalık', left: 17, resetsAt: new Date(2027, 0, 2, 18, 30).getTime() },
  ]);
  assert.deepEqual(codexMeters({ rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 5 }, secondary: null } }), [{ label: '5 saatlik', left: 90, resetsAt: 5000 }]);
  const key = { data: { limit: null, free_model_daily_requests: { used: 28, limit: 50, remaining: 22 } } };
  assert.deepEqual(openrouterMeters(key, { data: { total_credits: 0, total_usage: 0.003 } }).map((m) => [m.left, m.text]), [[44, '22 / 50 istek']]);
  assert.equal(copilotMeters({ quota_snapshots: { premium_interactions: { remaining: 200, entitlement: 200, percent_remaining: 100 } } })[0].text, '200 / 200 istek');

  const dir = mkdtempSync(join(tmpdir(), 'limits-'));
  const sources = { x: { name: 'X', every: 1e6, read: async ({ key: k }) => [{ label: k, left: 1 }] }, y: { name: 'Y', every: 1e6, read: async () => { throw new Error('bozuk'); } }, z: { name: 'Z' }, off: { name: 'Off' } };
  const limits = createLimits({ credentials: async () => new Map([['x', { key: 'gizli-degil' }], ['y'], ['z']]), file: join(dir, 'l.json'), sources });
  assert.deepEqual((await limits()).map((p) => [p.id, Boolean(p.loading)]), [['x', true], ['y', true], ['z', false]]);
  await new Promise((r) => setTimeout(r, 30));
  const [x, y] = await limits();
  assert.equal(x.meters[0].left, 1);
  assert.deepEqual([y.error, y.loading], ['bozuk', false]);
  rmSync(dir, { recursive: true });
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
  for (const path of ['/vendor/three.module.js', '/vendor/three.core.js', '/vendor/OrbitControls.js', '/universe.js', '/projects.js', '/forms.js', '/notices.js', '/icons.svg']) {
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

test('schedules reach a session or a folder, and only listed ones change', async (t) => {
  const { call, calls, source } = await panel(t);
  const post = async (name, body) => (await call('POST', `/api/${name}`, { body })).status;
  const trigger = { type: 'cron', cron: '0 9 * * *', tz: 'Europe/Istanbul' };
  assert.equal(await post('schedule', { cwd: tmpdir(), name: ' Rapor ', trigger: { ...trigger, extra: 1 }, text: 'yaz', provider: 'p', model: 'm' }), 200);
  assert.deepEqual(calls.pop(), ['schedule', { cwd: tmpdir(), provider: 'p', model: 'm', name: 'Rapor', trigger, text: 'yaz' }]);
  assert.equal(await post('schedule', { id: 'a', cwd: 'yok', name: 'x', trigger, text: 'yaz' }), 200);
  assert.equal(calls.pop()[1].session.id, 'a');
  assert.equal(await post('schedule', { cwd: 'goreli', name: 'x', trigger, text: 'yaz' }), 400);
  assert.equal(await post('schedule', { cwd: tmpdir(), name: ' ', trigger, text: 'yaz' }), 400);
  assert.equal(await post('schedule', { cwd: tmpdir(), name: 'x', trigger: { type: 'event', server: 's', event: 'e' }, text: 'yaz' }), 400);
  assert.equal(await post('schedule', { cwd: tmpdir(), name: 'x', trigger, text: '' }), 400);
  assert.equal(await post('schedule-change', { id: 'aut_1', change: 'explode' }), 400);
  assert.equal(await post('schedule-change', { id: 'aut_9', change: 'delete' }), 404);
  assert.deepEqual(calls, []);
  assert.equal(await post('schedule-change', { id: 'aut_1', change: 'pause' }), 200);
  assert.deepEqual(calls, [['change', 'aut_1', 'pause']]);
  assert.deepEqual((await call('GET', '/api/state')).body.schedules, [{ id: 'aut_1' }]);
  source.schedules = async () => { throw new Error('kapalı'); };
  assert.equal(await post('schedule', { id: 'a', name: 'x', trigger, text: 'yaz' }), 200); // drops the kept list
  const state = await call('GET', '/api/state');
  assert.equal(state.body.schedules, null);
  assert.equal(state.body.sessions.length, 2);
});

test('the last prompt is read for a listed session', async (t) => {
  const { call } = await panel(t);
  assert.deepEqual((await call('GET', '/api/last-prompt?id=a')).body, { prompt: { text: 'son a', at: 1 } });
  assert.equal((await call('GET', '/api/last-prompt?id=none')).status, 404);
});

test('form fields become triggers, and triggers become words', () => {
  const words = (fields) => describeTrigger(buildTrigger(fields, 'Europe/Istanbul').trigger);
  assert.deepEqual(buildTrigger({ kind: 'weekdays', time: '09:05' }, 'Europe/Istanbul').trigger, { type: 'cron', cron: '5 9 * * 1-5', tz: 'Europe/Istanbul' });
  assert.equal(words({ kind: 'daily', time: '18:30' }), 'Her gün 18:30');
  assert.equal(words({ kind: 'weekdays', time: '09:05' }), 'Hafta içi 09:05');
  assert.equal(words({ kind: 'weekly', time: '08:00', day: '0' }), 'Her Pazar 08:00');
  assert.equal(words({ kind: 'every', every: '1', unit: 'hours' }), 'Saatte bir');
  assert.equal(words({ kind: 'every', every: '15', unit: 'minutes' }), '15 dakikada bir');
  assert.equal(words({ kind: 'cron', cron: ' */5 * * * * ' }), 'Cron: */5 * * * *');
  assert.equal(words({ kind: 'at', at: '2027-01-05T09:00' }), 'Bir kez');
  for (const bad of [{ kind: 'at' }, { kind: 'daily', time: '' }, { kind: 'every', every: '0' }, { kind: 'cron', cron: ' ' }]) assert.ok(buildTrigger(bad).error);
});

test('a schedule belongs to the project of its session, or else of its folder', () => {
  const projects = groupProjects([{ id: 'a', cwd: 'C:\\x\\sub' }, { id: 'b', cwd: 'C:\\y' }], ['C:\\x']);
  const name = (schedule) => projectOfSchedule(projects, schedule)?.name;
  assert.equal(name({ sessionID: 'b', cwd: 'C:\\x' }), 'y');
  assert.equal(name({ sessionID: null, cwd: 'C:/X/sub/deep' }), 'x');
  assert.equal(name({ sessionID: null, cwd: 'C:\\xy' }), undefined);
});

test('scheduled prompts read as commands, and a failed turn says why', () => {
  const messages = toMessages([
    { id: '1', type: 'synthetic', text: 'rapor yaz', metadata: { source: 'automation' }, time: { created: 1 } },
    { id: '2', type: 'synthetic', text: 'iç not', time: { created: 2 } },
    { id: '3', type: 'assistant', content: [], finish: 'error', error: { message: 'model yok' }, time: { created: 3 } },
  ]);
  assert.deepEqual(messages.map((m) => [m.role, m.text]), [['user', 'rapor yaz'], ['assistant', 'Hata: model yok']]);
  assert.equal(lastActivity(messages), 'Hata: model yok');
});

test('a queue item is claimed before its session starts, and freed when the start fails', async (t) => {
  const log = [];
  const refuse = () => { throw Object.assign(new Error('başkası aldı'), { code: 'taken' }); };
  const next = {
    findProject: () => ({ name: 'P' }),
    list: () => [{ id: 'n-1', title: 'iş' }],
    claim: (q, id, by) => { if (id === 'n-2') refuse(); log.push(['claim', id, by]); },
    handOver: (q, id, from, to) => log.push(['handOver', id, from, to]),
    release: (q, id, by, force) => log.push(['release', id, by, force]),
    finish: (q, id, by, force) => log.push(['finish', id, by, force]),
  };
  const { call, calls, source } = await panel(t, next);
  const cwd = tmpdir();
  const post = async (name, body) => (await call('POST', `/api/${name}`, { body })).status;
  assert.deepEqual((await call('GET', `/api/next?cwd=${encodeURIComponent(cwd)}`)).body, { linked: true, project: 'P', tasks: [{ id: 'n-1', title: 'iş' }] });
  assert.equal(await post('create', { cwd, text: 'yap', task: 'n-1' }), 200);
  const by = log[0][2];
  assert.match(by, /^panel-/);
  assert.deepEqual(log.splice(0), [['claim', 'n-1', by], ['handOver', 'n-1', by, 'new']]);
  assert.match(calls.pop()[1].text, /^yap\n\n.*n-1/s);
  assert.equal(await post('create', { cwd, text: 'yap', task: 'n-2' }), 409);
  assert.deepEqual(calls, []); // no session for an item someone else holds
  source.create = async () => { throw new Error('servis kapalı'); };
  t.mock.method(console, 'error', () => {});
  assert.equal(await post('create', { cwd, text: 'yap', task: 'n-1' }), 500);
  assert.deepEqual(log.splice(0).map((x) => x[0]), ['claim', 'release']);
  assert.equal(await post('next-change', { cwd, id: 'n-1', change: 'finish' }), 200);
  assert.deepEqual(log.splice(0), [['finish', 'n-1', 'panel', true]]);
  assert.equal(await post('next-change', { cwd, id: 'n-1', change: 'findProject' }), 400);
});

test('without a queue the panel says so and works on', async (t) => {
  const { call } = await panel(t);
  assert.deepEqual((await call('GET', '/api/next?cwd=x')).body, { linked: false, project: null, tasks: [] });
  assert.equal((await call('POST', '/api/create', { body: { cwd: tmpdir(), text: 'yap' } })).status, 200);
  assert.equal((await call('POST', '/api/create', { body: { cwd: tmpdir(), text: 'yap', task: 'n-1' } })).status, 501);
});

test('the next-work counts endpoint reports the open items per folder', async (t) => {
  const next = { findProject: () => ({ name: 'Q' }), list: () => [{ id: 'a' }, { id: 'b' }] };
  const { call } = await panel(t, next);
  const dir = tmpdir();
  assert.equal((await call('POST', '/api/next/counts', { body: { cwds: [dir] } })).body[dir], 2);
  // A folder that cannot be read never breaks the batch; it simply has no count.
  assert.deepEqual((await call('POST', '/api/next/counts', { body: { cwds: ['x'] } })).body, { x: null });
  assert.equal((await call('POST', '/api/next/counts', { body: { cwds: 'nope' } })).status, 400);
});

test('without a queue module the counts endpoint answers empty', async (t) => {
  const { call } = await panel(t);
  assert.deepEqual((await call('POST', '/api/next/counts', { body: { cwds: [tmpdir()] } })).body, {});
});
