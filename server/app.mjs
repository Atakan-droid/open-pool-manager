import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PanelError, cached, which } from './util.mjs';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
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

export function createApp({ adapters, token, port, terminal = openTerminal }) {
  const byTool = new Map(adapters.map((a) => [a.tool, a]));
  let sessions = new Map();

  const state = cached(1500, async () => {
    const results = await Promise.allSettled(adapters.map((a) => a.list()));
    const all = [];
    const tools = results.map((result, i) => {
      if (result.status === 'fulfilled') all.push(...result.value);
      return {
        tool: adapters[i].tool,
        ok: result.status === 'fulfilled',
        error: result.status === 'rejected' ? result.reason.message : null,
      };
    });
    sessions = new Map(all.map((s) => [s.key, s]));
    return { at: Date.now(), tools, sessions: all.map(({ file, pid, shortId, ...open }) => open) };
  });

  // Commands only ever target sessions this server listed itself.
  const find = async (key) => {
    if (!sessions.has(key)) await state();
    const session = sessions.get(key);
    if (!session) throw new PanelError('Oturum bulunamadı', 404);
    return [byTool.get(session.tool), session];
  };

  const actions = {
    async prompt({ key, text }) {
      const [adapter, session] = await find(key);
      if (!session.can.prompt) throw new PanelError(session.note || 'Bu oturuma komut gönderilemiyor', 409);
      return adapter.prompt(session, needText(text));
    },
    async stop({ key }) {
      const [adapter, session] = await find(key);
      if (!session.can.stop) throw new PanelError(session.note || 'Bu oturum durdurulamıyor', 409);
      await adapter.stop(session);
    },
    async approve({ key, request, allow }) {
      const [adapter, session] = await find(key);
      if (typeof allow !== 'boolean' || typeof request !== 'string') throw new PanelError('Eksik onay bilgisi');
      if (!adapter.approve) throw new PanelError('Bu araçta onay panelden verilemiyor', 409);
      await adapter.approve(session, request, allow);
    },
    async terminal({ key }) {
      const [adapter, session] = await find(key);
      if (!session.can.terminal) throw new PanelError(session.note || 'Terminalde açılamıyor', 409);
      terminal(adapter.terminal(session), session.cwd);
    },
    async create({ tool, cwd, text, provider, model }) {
      const adapter = byTool.get(tool);
      if (!adapter) throw new PanelError('Bilinmeyen araç');
      if (typeof cwd !== 'string' || !isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory()) {
        throw new PanelError('Klasör bulunamadı. Tam yol yazın.');
      }
      for (const value of [provider, model]) {
        if (value && (typeof value !== 'string' || !/^[\w.:/@-]+$/.test(value) || value.startsWith('-'))) throw new PanelError('Geçersiz model adı');
      }
      return { id: await adapter.create({ cwd, text: needText(text), provider, model }) };
    },
  };

  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  return createServer(async (req, res) => {
    const reply = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, {
        'content-type': type,
        'cache-control': 'no-store',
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
      if (!same(req.headers['x-panel-token'], token)) throw new PanelError('Panel anahtarı geçersiz', 401);
      if (req.method === 'GET' && url.pathname === '/api/state') return reply(200, await state());
      if (req.method === 'GET' && url.pathname === '/api/models') {
        return reply(200, await byTool.get('opencode')?.models?.() ?? []);
      }
      if (req.method === 'GET' && url.pathname === '/api/messages') {
        const [adapter, session] = await find(url.searchParams.get('key'));
        return reply(200, await adapter.messages(session));
      }
      const name = url.pathname.replace('/api/', '');
      if (req.method === 'POST' && Object.hasOwn(actions, name)) {
        const result = await actions[name](await readBody(req));
        state.clear();
        return reply(200, { ok: true, ...(result && typeof result === 'object' ? { message: result.message, id: result.id } : {}) });
      }
      throw new PanelError('Bulunamadı', 404);
    } catch (error) {
      if (!(error instanceof PanelError)) console.error(error);
      reply(error.status || 500, { error: error.message || 'Beklenmeyen hata' });
    }
  });
}
