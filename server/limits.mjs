// How much of each provider's allowance is left. Every source is read-only and uses no model tokens.
import { execFile, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { which } from './util.mjs';

const MINUTE = 60000;
const left = (used) => Math.max(0, Math.min(100, 100 - used));

async function getJson(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20000) })
    .catch((error) => { throw new Error(`Sağlayıcıya ulaşılamadı (${error.cause?.code || error.name})`); });
  if (!response.ok) throw new Error(`Sağlayıcı ${response.status} yanıtı verdi`);
  return response.json();
}

export function openrouterMeters({ data }, credits) {
  const meters = [];
  const free = data.free_model_daily_requests;
  if (free) meters.push({ label: 'Günlük ücretsiz', left: (free.remaining / free.limit) * 100, text: `${free.remaining} / ${free.limit} istek` });
  const balance = credits?.data ? credits.data.total_credits - credits.data.total_usage : null;
  if (credits?.data?.total_credits > 0) meters.push({ label: 'Kredi', left: (balance / credits.data.total_credits) * 100, text: `$${Math.max(0, balance).toFixed(2)}` });
  if (data.limit) meters.push({ label: 'Anahtar sınırı', left: (data.limit_remaining / data.limit) * 100, text: `$${data.limit_remaining.toFixed(2)}` });
  return meters;
}

export function copilotMeters(user) {
  const quota = user.quota_snapshots?.premium_interactions;
  if (!quota) return [];
  return [{
    label: 'Aylık premium', left: quota.unlimited ? 100 : quota.percent_remaining,
    text: quota.unlimited ? 'Sınırsız' : `${quota.remaining} / ${quota.entitlement} istek`, resetsAt: Date.parse(user.quota_reset_date_utc) || null,
  }];
}

const windowName = (minutes) => (minutes >= 10080 ? 'Haftalık' : `${Math.round(minutes / 60)} saatlik`);

export function codexMeters({ rateLimits }) {
  return [rateLimits.primary, rateLimits.secondary].filter(Boolean)
    .map((w) => ({ label: windowName(w.windowDurationMins), left: left(w.usedPercent), resetsAt: w.resetsAt * 1000 }));
}

/** Reads "Dec 27, 1:30pm" as local time; the CLI prints the zone of this computer. */
function claudeDate(text, now) {
  const m = text?.match(/^(?:([A-Z][a-z]{2}) (\d+),? (?:at )?)?(\d+)(?::(\d+))?(am|pm)/);
  if (!m) return null;
  const date = new Date(now);
  if (m[1]) date.setMonth('JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[1]) / 3, Number(m[2]));
  date.setHours((Number(m[3]) % 12) + (m[5] === 'pm' ? 12 : 0), Number(m[4] || 0), 0, 0);
  if (m[1] && date < now - 30 * 1440 * MINUTE) date.setFullYear(date.getFullYear() + 1);
  if (!m[1] && date < now) date.setDate(date.getDate() + 1);
  return date.getTime();
}

export function claudeMeters(text, now = Date.now()) {
  return [...text.matchAll(/^Current (session|week)(?: \(([^)]+)\))?: (\d+)% used(.*)$/gm)].map(([, kind, scope, used, rest]) => ({
    label: kind === 'session' ? '5 saatlik' : scope && scope !== 'all models' ? `Haftalık, ${scope}` : 'Haftalık',
    left: left(Number(used)), resetsAt: claudeDate(rest.match(/resets (.+)$/)?.[1], now),
  }));
}

function claude() {
  const program = which('claude');
  if (!program) throw new Error('Claude Code bulunamadı');
  return new Promise((resolve, reject) => {
    const child = execFile(program, ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', ''],
      { cwd: tmpdir(), timeout: 3 * MINUTE, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(new Error('Claude Code yanıt vermedi'));
        try { resolve(claudeMeters(JSON.parse(stdout).result)); } catch { reject(new Error('Claude Code yanıtı okunamadı')); }
      });
    child.stdin.end();
  });
}

function codex() {
  return new Promise((resolve, reject) => {
    // codex is a .cmd file on Windows, which only a shell can start; the command is a constant.
    const child = spawn('codex app-server', { shell: true, cwd: tmpdir(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const send = (message) => child.stdin.write(JSON.stringify(message) + '\n');
    let buffer = '';
    const finish = (error, value) => {
      clearTimeout(timer);
      child.stdin.end(); // the server exits when its input closes
      if (error) reject(new Error(error)); else resolve(value);
    };
    const timer = setTimeout(() => finish('Codex yanıt vermedi'), 30000);
    child.stdin.on('error', () => {});
    child.on('error', () => finish('Codex bulunamadı'));
    child.on('exit', () => finish('Codex yanıt vermedi'));
    child.stdout.on('data', (data) => {
      buffer += data;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read' }); }
        if (message.id === 2) {
          if (message.error) finish('Codex oturumu açık değil'); else finish(null, codexMeters(message.result));
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-panel', title: 'Agent Panel', version: '1' } } });
  });
}

const SOURCES = {
  'claude-agent': { name: 'Claude', every: 10 * MINUTE, read: claude },
  openai: { name: 'OpenAI (Codex)', every: 3 * MINUTE, read: codex },
  'github-copilot': {
    name: 'GitHub Copilot', every: 3 * MINUTE,
    read: async ({ refresh }) => copilotMeters(await getJson('https://api.github.com/copilot_internal/user', { authorization: `token ${refresh}` })),
  },
  openrouter: {
    name: 'OpenRouter', every: MINUTE,
    async read({ key }) {
      const headers = { authorization: `Bearer ${key}` };
      const [info, credits] = await Promise.all([
        getJson('https://openrouter.ai/api/v1/key', headers), getJson('https://openrouter.ai/api/v1/credits', headers).catch(() => null),
      ]);
      return openrouterMeters(info, credits);
    },
  },
  google: { name: 'Google' },
  nvidia: { name: 'NVIDIA' },
};

/**
 * Answers at once with the last known values and refreshes old ones in the background,
 * because asking Claude Code takes close to a minute. `file` keeps the values between runs.
 */
export function createLimits({ credentials, file, sources = SOURCES }) {
  let known = {};
  try { known = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
  const running = new Map();
  const tried = new Map();

  const refresh = (id, credential) => {
    if (running.has(id)) return;
    tried.set(id, Date.now());
    const work = (async () => sources[id].read(credential || {}))()
      .then((meters) => {
        known[id] = { at: Date.now(), meters };
        try { writeFileSync(file, JSON.stringify(known)); } catch { /* shown now, asked again next time */ }
      }, (error) => { known[id] = { ...known[id], error: error.message }; })
      .finally(() => running.delete(id));
    running.set(id, work);
  };

  return async (force = false) => {
    const connected = await credentials();
    return Object.entries(sources).filter(([id]) => connected.has(id)).map(([id, { name, every, read }]) => {
      if (!read) return { id, name, unsupported: true, meters: [] };
      const age = Date.now() - Math.max(tried.get(id) || 0, known[id]?.at || 0);
      if (age > (force ? 10000 : every)) refresh(id, connected.get(id));
      const { at = null, meters = [], error = null } = known[id] || {};
      return { id, name, at, meters, error, loading: running.has(id) };
    });
  };
}
