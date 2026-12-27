// JSON-RPC client for the running Codex app-server daemon.
// `codex app-server proxy` pipes bytes to the daemon's control socket, which speaks WebSocket.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

export function findCodex() {
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
  const root = join(homedir(), '.codex', 'packages', 'app-server-daemon', 'releases');
  if (existsSync(root)) {
    const releases = readdirSync(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const name of releases) {
      for (const file of ['codex.exe', 'codex']) {
        const path = join(root, name, 'bin', file);
        if (existsSync(path)) return path;
      }
    }
  }
  return process.platform === 'win32' ? null : 'codex';
}

export class CodexRpc extends EventEmitter {
  #ws = null;
  #child = null;
  #connecting = null;
  #nextId = 1;
  #waiting = new Map();

  connect() {
    if (this.#ws?.readyState === WebSocket.OPEN) return Promise.resolve();
    this.#connecting ??= this.#open().finally(() => { this.#connecting = null; });
    return this.#connecting;
  }

  async #open() {
    const bin = findCodex();
    if (!bin) throw new Error('Codex app-server bulunamadı');
    const child = spawn(bin, ['app-server', 'proxy'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.#child = child;
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-400); });
    child.stdin.on('error', () => {});
    const socket = Duplex.from({ readable: child.stdout, writable: child.stdin });
    // http.ClientRequest and ws expect net.Socket helpers on the stream.
    socket.setTimeout = () => socket;
    socket.setNoDelay = () => socket;
    socket.setKeepAlive = () => socket;
    socket.ref = () => socket;
    socket.unref = () => socket;
    socket.on('error', () => {});

    const ws = new WebSocket('ws://localhost/', {
      createConnection: () => socket,
      perMessageDeflate: false,
      handshakeTimeout: 8000,
      maxPayload: 256 * 1024 * 1024,
    });
    try {
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
        child.once('error', reject);
        child.once('exit', () => reject(new Error(stderr.trim() || 'Codex proxy kapandı')));
      });
    } catch (error) {
      child.kill();
      throw error;
    }
    this.#ws = ws;
    ws.on('error', () => {});
    ws.on('message', (data) => this.#receive(data));
    const down = () => this.#drop(ws);
    ws.on('close', down);
    child.once('exit', down);
    await this.#send('initialize', {
      clientInfo: { name: 'agent-panel', title: 'Agent Panel', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }));
  }

  #drop(ws) {
    if (this.#ws !== ws) return;
    this.#ws = null;
    this.#child?.kill();
    for (const { reject, timer } of this.#waiting.values()) {
      clearTimeout(timer);
      reject(new Error('Codex bağlantısı koptu'));
    }
    this.#waiting.clear();
    this.emit('down');
  }

  #receive(data) {
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (message.method && message.id !== undefined) return void this.emit('request', message);
    if (message.method) return void this.emit('notification', message);
    const waiting = this.#waiting.get(message.id);
    if (!waiting) return;
    this.#waiting.delete(message.id);
    clearTimeout(waiting.timer);
    if (message.error) waiting.reject(new Error(message.error.message));
    else waiting.resolve(message.result);
  }

  #send(method, params, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Error(`Codex yanıt vermedi: ${method}`));
      }, timeout);
      this.#waiting.set(id, { resolve, reject, timer });
      this.#ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  async call(method, params = {}) {
    await this.connect();
    return this.#send(method, params);
  }

  respond(id, result) {
    if (this.#ws?.readyState !== WebSocket.OPEN) throw new Error('Codex bağlantısı kapalı');
    this.#ws.send(JSON.stringify({ jsonrpc: '2.0', id, result }));
  }

  close() {
    this.#ws?.close();
    this.#child?.kill();
  }
}
