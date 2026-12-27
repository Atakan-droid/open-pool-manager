import { lstatSync } from 'node:fs';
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

/** Shares one in-flight call and keeps its result for `ms`. */
export function cached(ms, load) {
  let value;
  let at = 0;
  let pending = null;
  const get = () => {
    if (at && Date.now() - at < ms) return Promise.resolve(value);
    if (!pending) {
      const mine = load()
        .then((v) => { if (pending === mine) { value = v; at = Date.now(); } return v; })
        .finally(() => { if (pending === mine) pending = null; });
      pending = mine;
    }
    return pending;
  };
  // Also drops a call in flight: it may have read the data just before it changed.
  get.clear = () => { at = 0; pending = null; };
  return get;
}
