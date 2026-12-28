import { PanelError } from '../util.mjs';
import { catalog, prepare } from './recipes.js';
import { history } from './store.js';
import { launch } from './runner.js';

function stream(res, run, active) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  const send = (type, data) => {
    if (res.destroyed) return;
    if (res.writableLength > 1024 * 1024) return res.destroy();
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    if (type === 'run:end') res.end();
  };
  // Replay the retained tail once, then attach synchronously without a gap.
  for (const step of run.steps) {
    if (!step.startedAt) break;
    const stepId = step.id;
    send('step:start', { stepId, startedAt: step.startedAt });
    if (step.log) send('log', { stepId, text: step.log });
    if (step.status === 'awaiting_approval') send('approval', { stepId, message: step.message });
    if (step.endedAt) send('step:end', { stepId, status: step.status, exitCode: step.exitCode });
  }
  if (!active || run.endedAt) return send('run:end', { status: run.status, error: run.error });
  active.events.on('event', send);
  const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
  res.on('close', () => {
    clearInterval(heartbeat);
    active.events.off('event', send);
  });
}

export function workflowRoutes({ source, readBody, dir, recipes = catalog(), resolveRecipe = prepare }) {
  const active = new Map();
  let store;
  return async (req, res, path, reply) => {
    const get = req.method === 'GET';
    const post = req.method === 'POST';
    if (get && path === '/api/recipes') {
      return reply(200, recipes.map(({ id, title, cwd, steps }) => ({ id, title, cwd, steps: steps.map(s => s.id) })));
    }
    store ??= history(dir);
    const { runs, save } = store;
    if (get && path === '/api/runs') {
      return reply(200, [...runs.values()].sort((a, b) => b.startedAt - a.startedAt).map(({ steps, ...meta }) => meta));
    }
    if (post && path === '/api/runs') {
      const body = await readBody(req);
      const recipe = recipes.find(r => r.id === body?.recipeId);
      if (!recipe || Object.keys(body).length !== 1) throw new PanelError('Geçersiz tarif');
      if ([...active.values()].some(job => job.run.cwd === recipe.cwd)) throw new PanelError('Bu klasörde çalışma sürüyor', 409);
      const job = launch(resolveRecipe(recipe), { source, save });
      const runId = job.run.id;
      active.set(runId, job);
      job.done.catch(error => {
        job.run.status = 'failed';
        job.run.endedAt = Date.now();
        job.run.error = 'Geçmiş kaydedilemedi';
        job.events.emit('event', 'run:end', { status: 'failed', error: job.run.error });
        console.error('Workflow storage:', error.code);
      }).finally(() => active.delete(runId));
      return reply(202, { runId });
    }
    const match = /^\/api\/runs\/([a-f0-9-]+)(?:\/(events|approve|reject|cancel))?$/.exec(path);
    const id = match?.[1], action = match?.[2];
    const run = runs.get(id);
    if (!run) throw new PanelError('Çalışma bulunamadı', 404);
    if (get && !action) return reply(200, run);
    if (get && action === 'events') return stream(res, run, active.get(id));
    if (!post || !['approve', 'reject', 'cancel'].includes(action)) throw new PanelError('Geçersiz işlem', 405);
    const body = await readBody(req);
    const job = active.get(id);
    if (!job) throw new PanelError('Çalışma sona erdi', 409);
    if (action === 'cancel') job.cancel();
    else job.decide(body?.stepId, action === 'approve');
    reply(200, { ok: true });
  };
}
