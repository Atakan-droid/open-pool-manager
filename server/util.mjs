import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

/** An error whose message is safe and useful to show in the panel. */
export class PanelError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const clip = (text, max = 220) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
};

export const block = (value, max = 20000) => {
  const text = typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value, null, 2);
  return text.length > max ? text.slice(0, max) + '\n… (kısaltıldı)' : text;
};

/** One line that says what a tool call is doing. */
export function describeInput(input) {
  if (input == null) return '';
  if (typeof input === 'string') {
    try { return describeInput(JSON.parse(input)); } catch { return clip(input, 160); }
  }
  for (const key of ['description', 'command', 'path', 'file_path', 'pattern', 'query', 'url', 'prompt', 'code', 'id']) {
    if (typeof input[key] === 'string' && input[key]) return clip(input[key], 160);
  }
  return clip(JSON.stringify(input), 160);
}

// Store apps such as wt.exe are links that existsSync cannot follow, so look at the entry itself.
const present = (path) => Boolean(lstatSync(path, { throwIfNoEntry: false }));

export function which(name) {
  const names = process.platform === 'win32' ? [`${name}.exe`] : [name];
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    for (const file of names) {
      if (dir && present(join(dir, file))) return join(dir, file);
    }
  }
  return null;
}

/** Runs a program without a shell, so arguments are never interpreted. */
export function run(bin, args, { cwd, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!bin) return reject(new PanelError('Program bulunamadı', 503));
    const child = spawn(bin, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new PanelError('Komut zaman aşımına uğradı', 504));
    }, timeout);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(new PanelError(e.message, 500)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new PanelError(clip(err || out || `Çıkış kodu ${code}`, 400), 502));
    });
  });
}

/** Parses the last `bytes` of a JSONL file; transcripts here reach 100 MB. */
export async function tailJsonl(path, bytes = 512 * 1024) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    if (size > length) lines.shift(); // the first line is cut
    const rows = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch { /* a line still being written */ }
    }
    return rows;
  } finally {
    await file.close();
  }
}

/**
 * Shares one in-flight call and keeps its result for `ms`.
 * Up to `stale` ms it answers with the old value at once and reloads behind it.
 */
export function cached(ms, load, stale = 0) {
  let value;
  let at = 0;
  let pending = null;
  const get = () => {
    if (at && Date.now() - at < ms) return Promise.resolve(value);
    pending ??= load()
      .then((v) => { value = v; at = Date.now(); return v; })
      .finally(() => { pending = null; });
    if (at && Date.now() - at < stale) {
      pending.catch(() => {});
      return Promise.resolve(value);
    }
    return pending;
  };
  get.clear = () => { at = 0; };
  return get;
}
