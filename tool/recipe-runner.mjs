import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { catalog, directory, prepare } from '../server/workflows/recipes.js';
import { launch } from '../server/workflows/runner.js';
import { opencode } from '../server/opencode.mjs';

async function main([file, mode]) {
  const recipe = catalog().find(r => file && join(directory, `${r.id}.yaml`) === resolve(file));
  if (!recipe || (mode && !['--run', '--check'].includes(mode))) {
    throw new Error('node tool/recipe-runner.mjs recipes/sync-vault.yaml [--check | --run]');
  }
  const spec = prepare(recipe);
  if (mode !== '--run') {
    if (recipe.id !== 'sync-vault' || !spec.steps[0].run?.includes('--check')) throw new Error('Bu tarif için --run gerekli');
    spec.steps.length = 1;
  }
  console.log(spec.title, spec.cwd, spec.target || '');
  const job = launch(spec, { source: opencode, onEvent(type, data) {
    if (type === 'log') process.stdout.write(data.text);
    if (type === 'approval') {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      rl.question(`${data.message} [e/H] `).then(answer => job.decide(data.stepId, /^e$/i.test(answer)))
        .catch(() => {}).finally(() => rl.close());
      job.done.finally(() => rl.close());
      rl.on('close', () => { if (job.run.status === 'awaiting_approval') {
        try { job.decide(data.stepId, false); } catch { /* already decided */ }
      } });
    }
  } });
  process.once('SIGINT', () => job.cancel());
  const result = await job.done;
  console.table(result.steps.map(({ id, status, exitCode }) => ({ id, status, exitCode })));
  if (result.error) console.error(result.error);
  process.exitCode = result.status === 'succeeded' ? 0 : result.steps.find(s => s.exitCode > 0)?.exitCode || 1;
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
