import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PanelError, block, cached, clip, describeInput, run, tailJsonl, which } from './util.mjs';
import { lastActivity } from './opencode.mjs';

const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const bin = () => which('claude');
const SUBAGENT_WINDOW = 30 * 60 * 1000;

/** Claude stores a project's transcripts in a folder named after its path. */
export const projectFolder = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

const transcripts = new Map();
async function transcriptPath(id, cwd) {
  if (transcripts.has(id)) return transcripts.get(id);
  const base = join(root, 'projects');
  const candidates = [projectFolder(cwd), ...(await readdir(base).catch(() => []))];
  for (const folder of candidates) {
    const path = join(base, folder, `${id}.jsonl`);
    if (existsSync(path)) {
      transcripts.set(id, path);
      return path;
    }
  }
  return null;
}

export function toMessages(rows) {
  const out = [];
  const calls = new Map();
  rows.forEach((row, r) => {
    const content = row.message?.content;
    if (!content || row.isMeta || (row.type !== 'user' && row.type !== 'assistant')) return;
    const time = Date.parse(row.timestamp) || null;
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    parts.forEach((part, i) => {
      const id = `${row.uuid || r}:${i}`;
      if (part.type === 'text' && part.text?.trim()) out.push({ id, role: row.type, text: block(part.text), at: time });
      if (part.type === 'tool_use') {
        const item = {
          id, role: 'tool', name: part.name, status: 'running', at: time,
          summary: describeInput(part.input), input: block(part.input, 6000), text: '',
        };
        calls.set(part.id, item);
        out.push(item);
      }
      if (part.type === 'tool_result') {
        const call = calls.get(part.tool_use_id);
        if (!call) return;
        call.status = part.is_error ? 'error' : 'completed';
        const result = part.content;
        call.text = block(Array.isArray(result) ? result.map((x) => x.text ?? `[${x.type}]`).join('\n') : result, 6000);
      }
    });
  });
  return out;
}

const readJson = async (path) => {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
};

const agents = cached(3000, async () => JSON.parse(await run(bin(), ['agents', '--json', '--all'])), 15000);
const readJob = (row) => (row.kind === 'background' ? readJson(join(root, 'jobs', row.id, 'state.json')) : null);

/** Last model and activity, re-read only when the transcript changed. */
const digests = new Map();
async function digest(path) {
  const { mtimeMs } = await stat(path);
  const known = digests.get(path);
  if (known?.mtimeMs === mtimeMs) return known;
  const rows = await tailJsonl(path, 256 * 1024);
  const value = {
    mtimeMs,
    model: rows.findLast((r) => r.message?.model && r.message.model !== '<synthetic>')?.message.model,
    activity: lastActivity(toMessages(rows)),
  };
  digests.set(path, value);
  return value;
}

async function subagents(parent, path) {
  const folder = join(path.replace(/\.jsonl$/, ''), 'subagents');
  const names = (await readdir(folder).catch(() => [])).filter((n) => n.endsWith('.meta.json'));
  const rows = await Promise.all(names.map(async (name) => {
    const file = join(folder, name.replace('.meta.json', '.jsonl'));
    const meta = await readJson(join(folder, name));
    const info = await stat(file).catch(() => null);
    if (!meta || !info) return null;
    const recent = Date.now() - info.mtimeMs < SUBAGENT_WINDOW;
    if (!recent && (meta.finished || parent.status !== 'running')) return null;
    const { model, activity } = await digest(file);
    const running = parent.live && !meta.finished && recent;
    const id = name.replace('.meta.json', '');
    return {
      key: `claude:${parent.id}/${id}`, tool: 'claude', id, parentKey: parent.key, file,
      title: meta.description || id, agent: meta.agentType, cwd: parent.cwd,
      provider: 'anthropic', model: model || meta.model,
      status: running ? 'running' : 'idle', activity, approvals: [], live: running,
      startedAt: info.birthtimeMs, updatedAt: info.mtimeMs, busySince: running ? info.birthtimeMs : null,
      can: { prompt: false, stop: false, terminal: false },
      note: 'Claude alt ajanlarına dışarıdan komut verilemiyor. Üst oturumu yönetin.',
    };
  }));
  return rows.filter(Boolean);
}

/** `job` is the background job's own state file. */
export function claudeStatus(row, job) {
  if (row.kind === 'background') {
    // The listing keeps saying "working" while exit hooks run; the job file already knows the turn ended.
    const state = row.state === 'working' && job && job.tempo !== 'active' ? job.state : row.state;
    if (state === 'blocked') return 'waiting';
    if (state === 'failed') return 'failed';
    return state === 'done' || state === 'stopped' ? 'idle' : 'running';
  }
  if (row.status === 'waiting') return 'waiting';
  return row.status === 'busy' ? 'running' : 'idle';
}

/** `claude --bg` prints "backgrounded · <id>". */
export const startedId = (out) => out.replace(/\x1b\[[0-9;]*m/g, '').match(/backgrounded\s+\S+\s+([0-9a-f]{8})/)?.[1] || null;

/** `claude stop` returns while exit hooks still run, so wait for the process itself. */
async function exited(pid, timeout = 20000) {
  for (const end = Date.now() + timeout; Date.now() < end;) {
    try { process.kill(pid, 0); } catch { return; }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new PanelError('Claude süreci hâlâ kapanıyor. Birazdan yeniden gönderin.', 409);
}

const refresh = async (session) => {
  agents.clear();
  const row = (await agents()).find((a) => a.sessionId === session.id);
  if (!row) throw new PanelError('Claude oturumu artık açık değil', 409);
  return row;
};

export const claude = {
  tool: 'claude',

  async list() {
    const rows = await agents();
    const lists = await Promise.all(rows.map(async (row) => {
      const background = row.kind === 'background';
      const [path, live, job] = await Promise.all([
        transcriptPath(row.sessionId, row.cwd),
        row.pid ? readJson(join(root, 'sessions', `${row.pid}.json`)) : null,
        readJob(row),
      ]);
      const info = path ? await digest(path).catch(() => null) : null;
      const status = claudeStatus(row, job);
      const hosted = live?.entrypoint === 'opencode';
      const helper = /[\\/]\.claude-mem[\\/]/.test(row.cwd);
      const session = {
        key: `claude:${row.sessionId}`, tool: 'claude', id: row.sessionId, shortId: row.id, pid: row.pid,
        kind: row.kind, parentKey: null, file: path, title: row.name || '(başlıksız)', agent: null, cwd: row.cwd,
        provider: 'anthropic', model: info?.model, status, live: !background || status === 'running',
        activity: clip(job?.needs ? `Sizden bekliyor: ${job.needs}` : job?.detail || info?.activity),
        startedAt: row.startedAt, updatedAt: info?.mtimeMs || row.startedAt,
        busySince: status === 'running' ? live?.statusUpdatedAt || null : null, approvals: [],
        internal: hosted || helper,
        can: {
          prompt: !hosted && !helper && !(background && status === 'running'),
          stop: !hosted && !helper && (!background || status === 'running'),
          terminal: background,
        },
        promptMode: background ? 'resume' : 'fork',
        note: hosted ? 'Bu süreç bir OpenCode oturumuna ait. OpenCode satırından yönetin.'
          : helper ? 'claude-mem eklentisinin yardımcı süreci.'
          : background ? (status === 'running' ? 'Çalışırken komut almaz. Önce durdurun ya da terminalde açın.' : null)
          : 'Bu oturum başka bir terminalde açık. Komutunuz, konuşmanın arka planda çalışan bir kopyasına gider.',
      };
      return [session, ...(path && !helper ? await subagents(session, path) : [])];
    }));
    return lists.flat();
  },

  async messages(session) {
    if (!session.file) return [];
    return toMessages(await tailJsonl(session.file, 1024 * 1024)).slice(-150);
  },

  async prompt(session, text) {
    const row = await refresh(session);
    const args = ['--bg', '--resume', session.id];
    if (row.kind === 'background') {
      const status = claudeStatus(row, await readJob(row));
      if (status === 'running') throw new PanelError('Oturum çalışıyor. Önce durdurun.', 409);
      // A finished turn can leave its process alive; resuming then would start a copy instead.
      if (row.pid) {
        await run(bin(), ['stop', row.id]);
        await exited(row.pid);
      }
    } else {
      args.push('--fork-session');
    }
    const out = await run(bin(), [...args, '--', text], { cwd: session.cwd, timeout: 60000 });
    agents.clear();
    const id = startedId(out);
    return id && id !== row.id ? { message: `Komut, ${id} kimlikli yeni bir kopyada çalışıyor` } : {};
  },

  async stop(session) {
    const row = await refresh(session);
    if (row.kind === 'background') {
      await run(bin(), ['stop', row.id]);
      if (row.pid) await exited(row.pid);
    }
    // pid comes from a fresh `claude agents` listing matched by session id, so it cannot be a reused one.
    else if (process.platform === 'win32') await run('taskkill', ['/PID', String(row.pid), '/T', '/F']);
    else process.kill(row.pid, 'SIGINT');
    agents.clear();
  },

  async create({ cwd, text, model }) {
    const args = ['--bg', ...(model ? ['--model', model] : []), '--', text];
    const out = await run(bin(), args, { cwd, timeout: 60000 });
    agents.clear();
    return startedId(out);
  },

  terminal: (session) => [bin(), 'attach', session.shortId],
};
