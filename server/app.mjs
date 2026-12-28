import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { PanelError, cached, which } from './util.mjs';
import { workflowRoutes } from './workflows/routes.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const three = fileURLToPath(new URL('../node_modules/three/', import.meta.url));
const JS = 'text/javascript; charset=utf-8';

// The browser cannot resolve the bare name "three", and an import map would need an inline script.
const bareThree = (code) => code.replace(/from 'three'/g, "from '/vendor/three.module.js'");
const VENDOR = {
  '/vendor/three.module.js': { path: join(three, 'build', 'three.module.js') },
  '/vendor/three.core.js': { path: join(three, 'build', 'three.core.js') },
  '/vendor/OrbitControls.js': { path: join(three, 'examples', 'jsm', 'controls', 'OrbitControls.js'), edit: bareThree },
};

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', JS],
  '/recipes.js': ['recipes.js', JS],
  '/workflow-view.js': ['workflow-view.js', JS],
  '/universe.js': ['universe.js', JS],
  '/projects.js': ['projects.js', JS],
  '/schedules.js': ['schedules.js', JS],
  '/forms.js': ['forms.js', JS],
  '/notices.js': ['notices.js', JS],
  '/icons.svg': ['icons.svg', 'image/svg+xml'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const MAX_BODY = 200 * 1024;

const same = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

async function readBody(req) {
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new PanelError('JSON bekleniyor', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new PanelError('İstek çok büyük', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new PanelError('Geçersiz JSON'); }
}

const needText = (value) => {
  if (typeof value !== 'string' || !value.trim()) throw new PanelError('Komut boş olamaz');
  return value.trim();
};

const checkModel = (...values) => {
  for (const value of values) {
    if (value && (typeof value !== 'string' || !/^[\w.:/@-]+$/.test(value))) throw new PanelError('Geçersiz model adı');
  }
};

/** Only the timers the panel offers; OpenCode itself checks that the time or cron makes sense. */
const needTrigger = (value) => {
  const field = { at: 'at', every: 'every', cron: 'cron' }[value?.type];
  if (!field || typeof value[field] !== 'string' || !value[field].trim() || value[field].length > 100) throw new PanelError('Geçersiz zamanlama');
  if (value.tz !== undefined && (typeof value.tz !== 'string' || value.tz.length > 60)) throw new PanelError('Geçersiz saat dilimi');
  return { type: value.type, [field]: value[field].trim(), ...(value.tz ? { tz: value.tz } : {}) };
};

function openTerminal(command, cwd) {
  if (!command[0]) throw new PanelError('Program bulunamadı', 503);
  const wt = which('wt');
  if (!wt) throw new PanelError('Windows Terminal bulunamadı', 501);
  // wt treats ";" as a command separator.
  if ([...command, cwd].some((part) => part.includes(';'))) throw new PanelError('Klasör yolunda ";" var, terminal açılamıyor');
  spawn(wt, ['-w', '0', 'new-tab', '-d', cwd, ...command], { detached: true, stdio: 'ignore' })
    .on('error', () => {})
    .unref();
}

const isPaths = (value) => Array.isArray(value) && value.length <= 500 && value.every((x) => typeof x === 'string' && x.length < 1000);

/**
 * `settings` is the file that remembers which projects the user added or removed.
 * `next` keeps each project's queue of next work: findProject, list, claim, handOver, release and finish.
 */
export function createApp({ source, token, port, settings, limits = async () => [], terminal = openTerminal, next = null, workflows }) {
  const workflow = workflowRoutes({ source, readBody, ...workflows });
  let sessions = new Map();

  const loadProjects = async () => {
    try {
      const { added, hidden } = JSON.parse(await readFile(settings, 'utf8'));
      if (isPaths(added) && isPaths(hidden)) return { added, hidden };
    } catch { /* first run, or an unreadable file: show everything */ }
    return { added: [], hidden: [] };
  };

  const fresh = new Map(); // session id -> its latest single read, newer than a list that started earlier
  const load = cached(3000, async () => {
    const started = Date.now();
    const next = new Map((await source.list()).map((s) => [s.id, s]));
    for (const [id, { at, session }] of fresh) {
      if (at < started) fresh.delete(id);
      else if (session) next.set(id, session);
      else next.delete(id);
    }
    sessions = next;
  });
  const schedules = cached(3000, async () => source.schedules());
  const state = async () => {
    // Schedules are an extra: when OpenCode cannot list them, null tells the page and the sessions still show.
    const [plans] = await Promise.all([schedules().catch(() => null), load()]);
    return { sessions: [...sessions.values()], schedules: plans };
  };

  /* Live updates. One subscription to OpenCode serves every open page and stops with the last one. */
  const pages = new Set();
  const writing = new Map(); // session id -> the text the model is writing right now
  let subscription = null;
  const broadcast = (message) => {
    const line = JSON.stringify(message) + '\n';
    for (const page of pages) page.write(line);
  };
  /** Re-reads only the session that changed. Events come in bursts, so one read covers several. */
  const reading = new Map();
  const touch = async (id, urgent) => {
    if (reading.has(id)) {
      const job = reading.get(id);
      job.again = true;
      if (urgent) job.wake?.();
      return;
    }
    const job = { again: true, wake: null };
    reading.set(id, job);
    let pause = urgent ? 0 : 40;
    while (job.again && pages.size) {
      await new Promise((r) => { job.wake = r; setTimeout(r, pause); });
      job.again = false;
      const started = Date.now();
      try {
        const session = await source.read(id);
        fresh.set(id, { at: Date.now(), session });
        if (session) {
          sessions.set(id, session);
          if (session.parentID) {
            const parent = await source.read(session.parentID);
            if (parent) {
              fresh.set(parent.id, { at: Date.now(), session: parent });
              sessions.set(parent.id, parent);
            }
          }
        } else sessions.delete(id);
        broadcast({ id, session });
      } catch { /* the regular full read will catch up */ }
      pause = Math.max(150, (Date.now() - started) * 2); // a slow session is read less often
    }
    reading.delete(id);
  };
  const onEvent = ({ type, data }) => {
    const id = data?.sessionID;
    if (!id || !/^(session|form|permission|task|agent)\./.test(type)) return;
    if (type === 'session.text.delta') {
      const key = `${data.assistantMessageID}:${data.ordinal}`;
      const now = writing.get(id)?.key === key ? writing.get(id) : { key, text: '' };
      broadcast({ id, key, at: now.text.length, delta: data.delta });
      writing.set(id, { key, text: now.text + data.delta });
      return;
    }
    if (type.endsWith('.delta')) return;
    if (/^session\.(text\.ended|step\.|execution\.|deleted)/.test(type)) writing.delete(id);
    touch(id, /^(form|permission)\.|^session\.(execution\.|created|viewed)/.test(type));
  };
  const watch = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.write('{}\n');
    pages.add(res);
    const beat = setInterval(() => res.write('{}\n'), 15000);
    if (!subscription) {
      subscription = new AbortController();
      source.subscribe(onEvent, subscription.signal);
    }
    res.on('close', () => {
      clearInterval(beat);
      pages.delete(res);
      if (pages.size) return;
      subscription.abort();
      subscription = null;
      writing.clear();
    });
  };

  // Commands only ever target sessions this server listed itself.
  const find = async (id) => {
    if (!sessions.has(id)) await state();
    const session = sessions.get(id);
    if (!session) throw new PanelError('Oturum bulunamadı', 404);
    return session;
  };

  const folder = async (cwd) => {
    if (typeof cwd !== 'string' || !isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory()) {
      throw new PanelError('Klasör bulunamadı. Tam yol yazın.');
    }
    return resolve(cwd);
  };

  /* Next work. Agents change the same queue, so every change goes through the module's lock. */
  const places = new Map(); // folder -> the queue it belongs to; finding it reads many notes
  const queueOf = async (cwd) => {
    if (!next) throw new PanelError('Sıradaki işler bağlı değil', 501);
    const directory = await folder(cwd);
    if (!(places.get(directory)?.until > Date.now())) places.set(directory, { until: Date.now() + 60000, project: next.findProject(directory) });
    return places.get(directory).project;
  };
  /** Runs one change; what the queue refuses is for the user to read, not a crash. */
  const queued = (work) => {
    try { return work(); } catch (error) {
      if (['taken', 'missing', 'locked', 'invalid'].includes(error.code)) throw new PanelError(error.message, 409);
      throw error;
    }
  };

  const actions = {
    async model({ id, provider, model }) {
      if (!provider || !model) throw new PanelError('Sağlayıcı ve model seçin');
      checkModel(provider, model);
      const session = await find(id);
      await source.setModel(session, provider, model);
    },
    prompt: async ({ id, text, provider, model }) => {
      checkModel(provider, model);
      void await source.prompt(await find(id), needText(text), provider && model ? { provider, id: model } : null);
    },
    async stop({ id }) {
      const session = await find(id);
      if (!session.live) throw new PanelError('Oturum zaten durmuştu', 409);
      await source.stop(session);
    },
    async approve({ id, request, allow }) {
      const session = await find(id);
      if (typeof allow !== 'boolean' || typeof request !== 'string') throw new PanelError('Eksik onay bilgisi');
      await source.approve(session, request, allow);
    },
    async viewed({ ids }) {
      if (!isPaths(ids)) throw new PanelError('Eksik oturum bilgisi');
      const targets = await Promise.all(ids.map(find));
      await Promise.all(targets.filter((s) => s.unseen).map((s) => source.view(s)));
    },
    async answer({ id, form, answer }) {
      const session = await find(id);
      const valid = (v) => ['string', 'number', 'boolean'].includes(typeof v) || (Array.isArray(v) && v.every((x) => typeof x === 'string'));
      if (typeof form !== 'string' || !answer || typeof answer !== 'object' || !Object.values(answer).every(valid)) throw new PanelError('Eksik yanıt bilgisi');
      await source.answer(session, form, answer);
    },
    async dismiss({ id, form }) {
      const session = await find(id);
      if (typeof form !== 'string') throw new PanelError('Eksik yanıt bilgisi');
      await source.dismiss(session, form);
    },
    async terminal({ id }) {
      const session = await find(id);
      terminal(source.terminal(session), session.cwd);
    },
    async projects({ added, hidden }) {
      if (!isPaths(added) || !isPaths(hidden)) throw new PanelError('Geçersiz proje listesi');
      await writeFile(settings, JSON.stringify({ added, hidden }, null, 2));
    },
    folder: async ({ cwd }) => ({ cwd: await folder(cwd) }),
    /** `task` starts an item of the queue: it is claimed first, so two starts cannot both get it. */
    async create({ cwd, text, provider, model, task }) {
      const directory = await folder(cwd);
      checkModel(provider, model);
      const input = { cwd: directory, text: needText(text), provider, model };
      if (task === undefined) return { id: await source.create(input) };
      const queue = await queueOf(directory);
      if (typeof task !== 'string' || !queue) throw new PanelError('Sıradaki iş bulunamadı', 404);
      const panel = `panel-${randomUUID().slice(0, 8)}`;
      queued(() => next.claim(queue, task, panel));
      let id;
      try {
        id = await source.create({ ...input, text: `${input.text}\n\nBu iş projenin sıradaki işler kuyruğundan alındı (${task}) ve bu oturuma ayrıldı. Bitince kuyrukta kapat.` });
      } catch (error) {
        queued(() => next.release(queue, task, panel));
        throw error;
      }
      queued(() => next.handOver(queue, task, panel, id));
      return { id };
    },
    /** The user may finish or free any item, also one a session holds. */
    async 'next-change'({ cwd, id, change }) {
      const queue = await queueOf(cwd);
      if (typeof id !== 'string' || !['finish', 'release'].includes(change)) throw new PanelError('Geçersiz işlem');
      if (!queue) throw new PanelError('Sıradaki iş bulunamadı', 404);
      queued(() => next[change](queue, id, 'panel', true));
    },
    /** With `id` the prompt goes to that session, otherwise to a new one in the folder. */
    async schedule({ id, cwd, name, trigger, text, provider, model }) {
      if (typeof name !== 'string' || !name.trim() || name.length > 120) throw new PanelError('İşe bir ad verin');
      checkModel(provider, model);
      const target = id ? { session: await find(id) } : { cwd: await folder(cwd), provider, model };
      return { schedule: await source.schedule({ ...target, name: name.trim(), trigger: needTrigger(trigger), text: needText(text) }) };
    },
    async 'schedule-change'({ id, change }) {
      if (!['pause', 'resume', 'run', 'delete'].includes(change)) throw new PanelError('Geçersiz işlem');
      schedules.clear();
      if (!(await schedules()).some((s) => s.id === id)) throw new PanelError('Zamanlanmış iş bulunamadı', 404);
      await source.changeSchedule(id, change);
    },
  };

  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  return createServer(async (req, res) => {
    const reply = (status, body, type = 'application/json; charset=utf-8', cache = 'no-store') => {
      res.writeHead(status, {
        'content-type': type,
        'cache-control': cache,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    try {
      // The Host check blocks DNS rebinding; the token blocks other local pages and users.
      if (!hosts.has(req.headers.host)) throw new PanelError('Geçersiz adres', 403);
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'GET' && url.pathname === '/health') return reply(200, { ok: true });
      if (req.method === 'GET' && Object.hasOwn(FILES, url.pathname)) {
        const [name, type] = FILES[url.pathname];
        return reply(200, await readFile(join(publicDir, name)), type);
      }
      if (req.method === 'GET' && Object.hasOwn(VENDOR, url.pathname)) {
        const { path, edit = (code) => code } = VENDOR[url.pathname];
        return reply(200, edit(await readFile(path, 'utf8')), JS, 'private, max-age=86400');
      }
      if (!same(req.headers['x-panel-token'], token)) throw new PanelError('Panel anahtarı geçersiz', 401);
      if (/^\/api\/(?:recipes|runs)(?:\/|$)/.test(url.pathname)) return await workflow(req, res, url.pathname, reply);
      if (req.method === 'GET' && url.pathname === '/api/state') return reply(200, { ...await state(), projects: await loadProjects() });
      if (req.method === 'GET' && url.pathname === '/api/models') {
        return reply(200, await source.models());
      }
      if (req.method === 'GET' && url.pathname === '/api/mcp') {
        return reply(200, typeof source.mcp === 'function' ? await source.mcp() : []);
      }
      if (req.method === 'POST' && url.pathname === '/api/open-config') {
        const body = await readBody(req);
        if (body.scope !== 'opencode') throw new PanelError('Geçersiz config kapsamı');
        const config = join(process.env.USERPROFILE || homedir(), '.config', 'opencode', 'opencode.json');
        const code = which('code');
        const program = code || which('notepad.exe') || 'notepad.exe';
        spawn(program, code ? [config] : [config], { detached: true, stdio: 'ignore' }).unref();
        return reply(200, { ok: true, path: config });
      }
      if (req.method === 'GET' && url.pathname === '/api/messages') {
        const session = await find(url.searchParams.get('id'));
        const messages = await source.messages(session);
        return reply(200, { messages, writing: writing.get(session.id) || null });
      }
      if (req.method === 'GET' && url.pathname === '/api/next') {
        if (!next) return reply(200, { linked: false, project: null, tasks: [] });
        const queue = await queueOf(url.searchParams.get('cwd'));
        return reply(200, { linked: true, project: queue?.name || null, tasks: queue ? next.list(queue) : [] });
      }
      // Open-task counts per folder, so the project list can show a badge without loading each queue.
      if (req.method === 'POST' && url.pathname === '/api/next/counts') {
        if (!next) return reply(200, {});
        const { cwds } = await readBody(req);
        if (!isPaths(cwds)) throw new PanelError('Geçersiz klasör listesi');
        const counts = {};
        // `list` answers only the open items, so its length is the count the badge shows.
        await Promise.all(cwds.map(async (cwd) => {
          try { const queue = await queueOf(cwd); counts[cwd] = queue ? next.list(queue).length : 0; } catch { counts[cwd] = null; }
        }));
        return reply(200, counts);
      }
      if (req.method === 'GET' && url.pathname === '/api/last-prompt') {
        return reply(200, { prompt: await source.lastPrompt(await find(url.searchParams.get('id'))) });
      }
      if (req.method === 'GET' && url.pathname === '/api/events') return watch(req, res);
      if (req.method === 'GET' && url.pathname === '/api/limits') return reply(200, await limits(url.searchParams.has('force')));
      const name = url.pathname.replace('/api/', '');
      if (req.method === 'POST' && Object.hasOwn(actions, name)) {
        const result = await actions[name](await readBody(req));
        load.clear();
        schedules.clear();
        return reply(200, { ok: true, ...result });
      }
      throw new PanelError('Bulunamadı', 404);
    } catch (error) {
      if (!(error instanceof PanelError)) console.error(error);
      reply(error.status || 500, { error: error.message || 'Beklenmeyen hata' });
    }
  });
}
