import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PanelError, cached, which } from './util.mjs';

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
  '/universe.js': ['universe.js', JS],
  '/projects.js': ['projects.js', JS],
  '/forms.js': ['forms.js', JS],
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

/** `settings` is the file that remembers which projects the user added or removed. */
export function createApp({ source, token, port, settings, terminal = openTerminal }) {
  let sessions = new Map();

  const loadProjects = async () => {
    try {
      const { added, hidden } = JSON.parse(await readFile(settings, 'utf8'));
      if (isPaths(added) && isPaths(hidden)) return { added, hidden };
    } catch { /* first run, or an unreadable file: show everything */ }
    return { added: [], hidden: [] };
  };

  const state = cached(1000, async () => {
    const list = await source.list();
    sessions = new Map(list.map((s) => [s.id, s]));
    return { at: Date.now(), sessions: list };
  });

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

  const actions = {
    prompt: async ({ id, text }) => void await source.prompt(await find(id), needText(text)),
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
    async create({ cwd, text, provider, model }) {
      const directory = await folder(cwd);
      for (const value of [provider, model]) {
        if (value && (typeof value !== 'string' || !/^[\w.:/@-]+$/.test(value))) throw new PanelError('Geçersiz model adı');
      }
      return { id: await source.create({ cwd: directory, text: needText(text), provider, model }) };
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
      if (req.method === 'GET' && Object.hasOwn(FILES, url.pathname)) {
        const [name, type] = FILES[url.pathname];
        return reply(200, await readFile(join(publicDir, name)), type);
      }
      if (req.method === 'GET' && Object.hasOwn(VENDOR, url.pathname)) {
        const { path, edit = (code) => code } = VENDOR[url.pathname];
        return reply(200, edit(await readFile(path, 'utf8')), JS, 'private, max-age=86400');
      }
      if (!same(req.headers['x-panel-token'], token)) throw new PanelError('Panel anahtarı geçersiz', 401);
      if (req.method === 'GET' && url.pathname === '/api/state') return reply(200, { ...await state(), projects: await loadProjects() });
      if (req.method === 'GET' && url.pathname === '/api/models') {
        return reply(200, await source.models());
      }
      if (req.method === 'GET' && url.pathname === '/api/messages') {
        return reply(200, await source.messages(await find(url.searchParams.get('id'))));
      }
      const name = url.pathname.replace('/api/', '');
      if (req.method === 'POST' && Object.hasOwn(actions, name)) {
        const result = await actions[name](await readBody(req));
        state.clear();
        return reply(200, { ok: true, ...result });
      }
      throw new PanelError('Bulunamadı', 404);
    } catch (error) {
      if (!(error instanceof PanelError)) console.error(error);
      reply(error.status || 500, { error: error.message || 'Beklenmeyen hata' });
    }
  });
}
