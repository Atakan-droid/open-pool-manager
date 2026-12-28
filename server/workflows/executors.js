import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { which } from '../util.mjs';

// Hold back a possible secret prefix even when a pipe splits it across writes.
export function redactor(emit, env = process.env) {
  const secrets = Object.entries(env).filter(([key, value]) => value && /_(KEY|TOKEN|SECRET)$/i.test(key))
    .map(([, value]) => value).sort((a, b) => b.length - a.length);
  if (!secrets.length) return chunk => { if (chunk) emit(chunk); };
  let pending = '';
  return (chunk, final = false) => {
    const data = pending + chunk;
    let output = '', i = 0;
    while (i < data.length) {
      const match = secrets.find(value => data.startsWith(value, i));
      if (!final && secrets.some(value => value.length > data.length - i && value.startsWith(data.slice(i)))) break;
      if (match) { output += '[REDACTED]'; i += match.length; }
      else output += data[i++];
    }
    pending = data.slice(i);
    if (output) emit(output);
  };
}

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    child.kill();
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
  }
}

function shell([command, ...args], { cwd, signal, log }) {
  const bin = command === 'node' ? process.execPath : command === 'python' ? which('python') : resolve(cwd, command);
  if (!bin) throw new Error(`${command} bulunamadı`);
  return new Promise((resolveExit, reject) => {
    const windows = process.platform === 'win32';
    const launcher = windows ? which('python') : bin;
    if (!launcher) throw new Error('Windows iş denetimi için Python gerekli');
    const argv = windows ? ['-I', fileURLToPath(new URL('./windows-job.py', import.meta.url)), bin, ...args] : args;
    const child = spawn(launcher, argv, {
      cwd, shell: false, windowsHide: true, detached: !windows,
      stdio: [windows ? 'pipe' : 'ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });
    const stop = () => killTree(child);
    signal.addEventListener('abort', stop, { once: true });
    for (const stream of ['stdout', 'stderr']) {
      const write = redactor(text => log(text, stream));
      child[stream].setEncoding('utf8').on('data', chunk => write(chunk)).on('end', () => write('', true));
    }
    child.once('error', reject);
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      resolveExit(code ?? -1);
    });
  });
}

async function agent(step, { source, cwd, signal, log }) {
  const id = await source.create({ cwd, text: step.prompt, signal });
  const stop = () => source.stop({ id }).catch(() => {});
  if (signal.aborted) { await stop(); signal.throwIfAborted(); }
  signal.addEventListener('abort', stop, { once: true });
  try {
    log(`OpenCode: ${id}\n`);
    let previous;
    for (;;) {
      signal.throwIfAborted();
      const session = await source.read(id);
      if (!session) throw new Error('Oturum bulunamadı');
      if (session.activity && session.activity !== previous) log(`${session.activity}\n`);
      previous = session.activity;
      if (!session.live && session.finishedAt) return ['failed', 'cancelled', 'interrupted'].includes(session.outcome) ? 1 : 0;
      await delay(800, undefined, { signal });
    }
  } finally { signal.removeEventListener('abort', stop); }
}

export async function execute(step, context) {
  context.signal.throwIfAborted();
  switch (step.type) {
    case 'shell': return shell(step.run, context);
    case 'approval': return context.approve();
    case 'opencode': return agent(step, context);
    case 'http': {
      const response = await fetch(step.url, { signal: context.signal, redirect: 'error' });
      await response.body?.cancel();
      context.log(`HTTP ${response.status}\n`);
      return response.ok ? 0 : 1;
    }
    default: throw new Error('Geçersiz adım');
  }
}
