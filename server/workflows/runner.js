import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PanelError } from '../util.mjs';
import { execute, redactor } from './executors.js';

function clean(value) {
  let result = '';
  redactor(text => { result += text; })(String(value), true);
  return result;
}

export function launch(recipe, { source, save = () => {}, onEvent } = {}) {
  const run = {
    id: randomUUID(), recipeId: recipe.id, title: recipe.title, target: recipe.target,
    cwd: recipe.cwd, startedAt: Date.now(), status: 'queued',
    steps: recipe.steps.map(({ id, type, message }) => ({ id, type, message, status: 'queued', log: '' })),
  };
  const events = new EventEmitter();
  if (onEvent) events.on('event', onEvent);
  const controller = new AbortController();
  let gate, checkpoint;
  save(run);
  function publish(type, data) {
    if (type !== 'log') {
      clearTimeout(checkpoint);
      checkpoint = null;
      save(run);
    } else if (!checkpoint) {
      checkpoint = setTimeout(() => {
        checkpoint = null;
        try { save(run); } catch (error) { controller.abort(error); }
      }, 500);
    }
    events.emit('event', type, data);
  }
  function cancel(reason = 'İptal edildi') {
    if (run.endedAt || controller.signal.aborted) throw new PanelError('Çalışma sona erdi', 409);
    controller.abort(new Error(reason));
  }
  function decide(stepId, accepted) {
    if (!gate || gate.id !== stepId || controller.signal.aborted) throw new PanelError('Onay artık geçerli değil', 409);
    const current = gate;
    gate = null;
    if (!accepted) return cancel('Onay reddedildi');
    current.resolve(0);
  }
  async function loop() {
    let step;
    try {
      for (const [i, spec] of recipe.steps.entries()) {
        controller.signal.throwIfAborted();
        step = run.steps[i];
        run.status = 'running';
        Object.assign(step, { status: 'running', startedAt: Date.now() });
        publish('step:start', { stepId: step.id, startedAt: step.startedAt });
        const timeout = new AbortController();
        const timer = spec.timeoutSec && setTimeout(() => timeout.abort(new Error('Süre doldu')), spec.timeoutSec * 1000);
        const signal = AbortSignal.any([controller.signal, timeout.signal]);
        const log = (value, stream = 'stdout') => {
          const text = clean(value);
          step.log = (step.log + text).slice(-32768);
          publish('log', { stepId: step.id, stream, text });
        };
        const approve = () => new Promise((resolve, reject) => {
          signal.throwIfAborted();
          gate = { id: step.id, resolve };
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          run.status = step.status = 'awaiting_approval';
          publish('approval', { stepId: step.id, message: step.message });
        });
        try {
          step.exitCode = await execute(spec, { cwd: run.cwd, source, signal, log, approve });
          signal.throwIfAborted();
          if (step.exitCode !== 0) throw new Error(`Çıkış kodu: ${step.exitCode}`);
          step.status = 'succeeded';
        } catch (error) {
          throw signal.reason || error;
        } finally {
          clearTimeout(timer);
          gate = null;
        }
        step.endedAt = Date.now();
        run.status = 'running';
        publish('step:end', { stepId: step.id, status: step.status, exitCode: step.exitCode });
      }
      run.status = 'succeeded';
    } catch (error) {
      run.status = controller.signal.aborted ? 'cancelled' : 'failed';
      run.error = clean(error.message);
      if (step && !step.endedAt) {
        Object.assign(step, { status: run.status, endedAt: Date.now() });
        publish('step:end', { stepId: step.id, status: step.status, exitCode: step.exitCode, error: run.error });
      }
    }
    run.endedAt = Date.now();
    publish('run:end', { status: run.status, error: run.error });
    return run;
  }
  return { run, events, cancel, decide, done: Promise.resolve().then(loop) };
}
