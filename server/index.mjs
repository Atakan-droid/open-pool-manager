import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import tls from 'node:tls';
import { createApp } from './app.mjs';
import { createLimits } from './limits.mjs';
import { opencode } from './opencode.mjs';

// Antivirus programs that inspect HTTPS add their root to the Windows store; trust what the system trusts.
if (tls.setDefaultCACertificates) {
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]);
}

const port = Number(process.env.PANEL_PORT || 4517);
const home = join(homedir(), '.agent-panel');

// The panel often runs without a visible console, so a crash must leave a trace.
process.on('uncaughtException', (error) => {
  console.error(error);
  try { appendFileSync(join(home, 'crash.log'), `${new Date().toISOString()} ${error?.stack || error}\n`); } catch { /* nothing left to do */ }
  process.exit(1);
});

async function loadToken() {
  const path = join(home, 'token');
  const saved = (await readFile(path, 'utf8').catch(() => '')).trim();
  if (saved.length >= 32) return saved;
  const token = randomBytes(32).toString('hex');
  await mkdir(home, { recursive: true });
  await writeFile(path, token, { mode: 0o600 });
  return token;
}

/** The queue of next work lives outside the panel; config.json names the module that keeps it. */
async function loadNext() {
  try {
    const { nextTasks } = JSON.parse(await readFile(join(home, 'config.json'), 'utf8'));
    return nextTasks ? await import(pathToFileURL(nextTasks).href) : null;
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Sıradaki işler açılamadı:', error.message);
    return null;
  }
}

const token = await loadToken();
const server = createApp({ source: opencode, token, port, settings: join(home, 'projects.json'), limits: createLimits({ credentials: opencode.credentials, file: join(home, 'limits.json') }), next: await loadNext() });

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `${port} portu dolu. Panel zaten açık olabilir; değilse PANEL_PORT ile başka port verin.` : error.message);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`Agent Panel: http://127.0.0.1:${port}`);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    // The token travels in the URL fragment, which browsers never send to a server.
    spawn('rundll32', ['url.dll,FileProtocolHandler', `http://127.0.0.1:${port}/#${token}`], { detached: true, stdio: 'ignore' }).unref();
  } else {
    console.log(`Anahtar: ${join(home, 'token')}`);
  }
});

