import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createApp } from '../server/app.mjs';
import { launch } from '../server/workflows/runner.js';
import { catalog, validate } from '../server/workflows/recipes.js';
import { history } from '../server/workflows/store.js';
import { redactor } from '../server/workflows/executors.js';

const recipe = (...steps) => ({ id: 'test', title: 'Test', cwd: process.cwd(), steps });
const node = code => ({ id: 'shell', type: 'shell', run: ['node', '-e', code] });
const gate = { id: 'gate', type: 'approval', message: 'Continue?' };
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'workflows-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('shipped recipes pass; arbitrary argv, wrong cwd, missing gate and remote checks fail', () => {
  const all = catalog();
  assert.equal(all.length, 3);
  const sync = all.find(r => r.id === 'sync-vault');
  assert.throws(() => validate(recipe(node('process.exit()'))));
  assert.throws(() => validate({ ...sync, cwd: '/tmp' }));
  assert.throws(() => validate({ ...sync, steps: sync.steps.filter(s => s.type !== 'approval') }));
  assert.throws(() => validate(recipe({ id: 'probe', type: 'http', url: 'https://example.com' })));
});

test('split secrets are withheld before streaming', () => {
  const seen = [];
  const write = redactor(text => seen.push(text), { A_TOKEN: 'abcde', B_KEY: 'abcd', C_SECRET: '123' });
  write('start ab');
  write('cd');
  assert.deepEqual(seen, ['start ']);
  write('e 12');
  write('3 ok', true);
  assert.equal(seen.join(''), 'start [REDACTED] [REDACTED] ok');
});

test('failure preserves truncated stderr, exit code and skips later steps', async t => {
  const dir = temp(t);
  const job = launch(recipe(node(`process.stderr.write('x'.repeat(50000)+'tail');process.exitCode=7`), gate), history(dir));
  const result = await job.done;
  assert.equal(result.status, 'failed');
  assert.equal(result.steps[0].exitCode, 7);
  assert.equal(result.steps[0].log.length, 32768);
  assert.equal(result.steps[1].startedAt, undefined);
  assert.ok(history(dir).runs.get(result.id).steps[0].log.endsWith('tail'));
});

test('cancellation stops a live process tree within two seconds', { timeout: 30000 }, async t => {
  const job = launch(recipe(node(`require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},10000)'],{stdio:'inherit'});console.log(process.pid);setTimeout(()=>{},10000)`)));
  t.after(() => { if (!job.run.endedAt) job.cancel(); });
  const [pid] = await new Promise(resolve => job.events.on('event', (type, data) => {
    if (type === 'log') resolve([Number(data.text)]);
  }));
  const start = Date.now();
  job.cancel();
  assert.equal((await job.done).status, 'cancelled');
  assert.ok(Date.now() - start < 2000);
  assert.throws(() => process.kill(pid, 0));
});

test('timeout fails the step; rejection cancels and cannot release the gate', async () => {
  const result = await launch(recipe({ ...gate, timeoutSec: 1 })).done;
  assert.equal(result.status, 'failed');
  const job = launch(recipe(gate, node('process.exit(1)')));
  await once(job.events, 'event');
  job.decide('gate', false);
  assert.throws(() => job.decide('gate', true));
  assert.equal((await job.done).status, 'cancelled');
  assert.equal(job.run.steps[1].startedAt, undefined);
});

test('OpenCode reports activity and propagates failed outcomes', async () => {
  const source = {
    create: async () => 'session',
    read: async () => ({ finishedAt: Date.now(), activity: 'agent output', outcome: 'failed' }),
  };
  const run = await launch(recipe({ type: 'opencode', id: 'prompt', prompt: 'check' }), { source }).done;
  assert.match(run.steps[0].log, /agent output/);
  assert.equal(run.status, 'failed');
});

test('an interrupted agent cannot release the following step', async () => {
  const source = {
    create: async () => 'session',
    read: async () => ({ finishedAt: Date.now(), outcome: 'interrupted' }),
  };
  const run = await launch(recipe({ type: 'opencode', id: 'prompt', prompt: 'check' }, node('')), { source }).done;
  assert.equal(run.status, 'failed');
  assert.equal(run.steps[1].startedAt, undefined);
});

test('restart records interrupted runs without executing them', t => {
  const dir = temp(t);
  const state = history(dir);
  const run = { id: crypto.randomUUID(), status: 'awaiting_approval', steps: [{ startedAt: Date.now(), status: 'awaiting_approval' }] };
  state.save(run);
  const recovered = history(dir).runs.get(run.id);
  assert.equal(recovered.status, 'failed');
  assert.ok(recovered.steps[0].endedAt);
});

test('authenticated API replays SSE through approval, health check and persisted completion', async t => {
  const dir = temp(t);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const spec = recipe(node(`console.log('hello')`), gate, { type: 'http', id: 'health', url: `${base}/health` });
  const server = createApp({ port, token: 'test', workflows: { dir, recipes: [spec], resolveRecipe: r => r } });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const api = (path, body) => fetch(`${base}/api/${path}`, {
    headers: { 'x-panel-token': 'test', 'content-type': 'application/json' },
    method: body ? 'POST' : 'GET', body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
  });
  assert.equal((await fetch(`${base}/api/recipes`)).status, 401);
  assert.equal((await api('runs', { recipeId: 'test', cwd: '/' })).status, 400);
  const { runId } = await (await api('runs', { recipeId: 'test' })).json();
  const path = `runs/${runId}`;
  const events = await api(`${path}/events`);
  let text = '';
  for await (const chunk of events.body.pipeThrough(new TextDecoderStream())) {
    text += chunk;
    if (text.includes('event: approval')) break;
  }
  assert.match(text, /step:start.*log.*hello.*step:end.*approval/s);
  assert.equal((await api('runs', { recipeId: 'test' })).status, 409);
  assert.equal((await api(`${path}/approve`, { stepId: 'stale' })).status, 409);
  const replay = await api(`${path}/events`);
  assert.ok((await api(`${path}/approve`, { stepId: 'gate' })).ok);
  assert.match(await replay.text(), /hello.*approval.*HTTP 200.*run:end.*succeeded/s);
  assert.equal(JSON.parse(readFileSync(join(dir, `${runId}.json`))).status, 'succeeded');
  assert.equal((await (await api('runs')).json())[0].id, runId);
});
