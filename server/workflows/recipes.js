import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { PanelError } from '../util.mjs';

export const directory = fileURLToPath(new URL('../../recipes/', import.meta.url));
const vault = 'D:/Obsidian/AI-Operations-Vault';
const sync = ['python', '$HOME/.codex/skills/obsidian-second-brain/scripts/sync_brain.py', '--vault', vault];
const publish = ['node', 'tool/publish_illustrated_batch.mjs'];
// Exact argv policies also pin the working directory and prerequisite steps.
const policies = [
  [vault, [...sync, '--check']],
  [vault, [...sync, '--message', 'vault sync'], [...sync, '--check']],
  ...['prepare', 'dry-run', 'apply', 'verify'].map(phase =>
    ['D:/Projects/vibe/crossword-unlimited', [...publish, phase, '$CROSSWORD_BATCH'],
      phase === 'apply' ? [...publish, 'dry-run', '$CROSSWORD_BATCH'] : null]),
  ['D:/Projects/vibe/short-stories', ['.venv-tts/Scripts/python.exe', 'scripts/qa_story.py', '$STORY_ID']],
  ['D:/Projects/vibe/short-stories', ['python', 'scripts/render_story.py', '$STORY_ID'],
    ['.venv-tts/Scripts/python.exe', 'scripts/qa_story.py', '$STORY_ID']],
];
const slug = s => typeof s === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(s);
const text = s => typeof s === 'string' && s.trim().length > 0;
function requireValid(ok, message) {
  if (!ok) throw new PanelError(message);
}

export function validate(recipe) {
  requireValid(slug(recipe?.id) && text(recipe.title) && text(recipe.cwd) &&
    /^(?:[A-Za-z]:\/|\/)/.test(recipe.cwd) && Array.isArray(recipe.steps) &&
    recipe.steps.length && recipe.steps.length <= 50, 'Geçersiz tarif');
  const ids = new Set();
  for (const [i, step] of recipe.steps.entries()) {
    requireValid(slug(step?.id) && !ids.has(step.id), 'Geçersiz adım kimliği');
    ids.add(step.id);
    const { timeoutSec, type } = step;
    if (timeoutSec !== undefined) requireValid(Number.isInteger(timeoutSec) && timeoutSec > 0 && timeoutSec < 2147484, 'Geçersiz süre');
    if (type === 'shell') {
      const policy = policies.find(([cwd, argv]) => cwd === recipe.cwd && JSON.stringify(argv) === JSON.stringify(step.run));
      requireValid(policy, 'Komuta izin verilmiyor');
      if (policy[2]) {
        const before = recipe.steps[i - 2];
        requireValid(recipe.steps[i - 1]?.type === 'approval' && before?.type === 'shell' &&
          JSON.stringify(before.run) === JSON.stringify(policy[2]), 'Ön kontrol ve onay gerekli');
      }
    } else if (type === 'http') {
      requireValid(/^http:\/\/127\.0\.0\.1:\d{1,5}\/health$/.test(step.url), 'Sağlık adresine izin verilmiyor');
    } else if (type === 'approval') requireValid(text(step.message), 'Onay metni gerekli');
    else requireValid(type === 'opencode' && text(step.prompt) && recipe.steps[i - 1]?.type === 'approval', 'Geçersiz adım veya eksik onay');
  }
  return recipe;
}

export function catalog(dir = directory) {
  return readdirSync(dir).filter(name => name.endsWith('.yaml')).map(name => {
    const recipe = validate(parse(readFileSync(join(dir, name), 'utf8'), { maxAliasCount: 0 }));
    requireValid(name === `${recipe.id}.yaml`, 'Tarif adı uyuşmuyor');
    return recipe;
  });
}

export function prepare(recipe, env = process.env) {
  validate(recipe);
  const { cwd } = recipe;
  requireValid(statSync(cwd, { throwIfNoEntry: false })?.isDirectory() &&
    realpathSync.native(cwd) === resolve(cwd), `Çalışma klasörü bulunamadı veya yönlendirilmiş: ${cwd}`);
  const result = structuredClone(recipe);
  for (const step of result.steps) {
    if (step.type !== 'shell') continue;
    step.run = step.run.map(arg => {
      if (arg === sync[1]) return join(homedir(), arg.slice('$HOME/'.length));
      if (arg === '$STORY_ID') {
        requireValid(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(env.STORY_ID || ''), 'STORY_ID gerekli');
        return result.target = env.STORY_ID;
      }
      if (arg === '$CROSSWORD_BATCH') {
        requireValid(/^assets\/content\/[a-zA-Z0-9_-]+\.json$/.test(env.CROSSWORD_BATCH || ''), 'CROSSWORD_BATCH gerekli');
        return result.target = env.CROSSWORD_BATCH;
      }
      return arg;
    });
  }
  return result;
}
