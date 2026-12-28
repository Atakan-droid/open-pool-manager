import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function history(dir = fileURLToPath(new URL('../../data/runs/', import.meta.url))) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const runs = new Map();
  function save(run) {
    const file = join(dir, `${run.id}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(run), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    runs.set(run.id, run);
  }
  for (const name of readdirSync(dir).filter(n => /^[a-f0-9-]{36}\.json$/.test(n))) {
    const run = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    if (name !== `${run.id}.json`) continue;
    // Never repeat a publication after a process restart.
    if (!run.endedAt) {
      run.status = 'failed';
      run.error = 'Panel yeniden başlatıldı; işlemin sonucunu kontrol edin.';
      run.endedAt = Date.now();
      for (const step of run.steps) {
        if (step.startedAt && !step.endedAt) Object.assign(step, { status: 'failed', endedAt: run.endedAt });
      }
      save(run);
    } else runs.set(run.id, run);
  }
  return { runs, save };
}
