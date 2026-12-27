// Builds public/icons.svg from lucide-static (ISC). Run: npm run icons
import { readFileSync, writeFileSync } from 'node:fs';

const NAMES = ['search', 'folder', 'folder-plus', 'orbit', 'terminal', 'square', 'send', 'plus', 'x', 'hourglass', 'circle-check', 'circle-alert', 'moon', 'bot', 'file-pen', 'file-text', 'globe', 'wrench', 'maximize', 'shield-check', 'user', 'sparkles', 'rocket', 'arrow-left', 'clock', 'coins', 'refresh-cw', 'bell-ring', 'bell-off', 'gauge', 'calendar-clock', 'play', 'pause', 'trash-2'];
const dir = new URL('../node_modules/lucide-static/icons/', import.meta.url);
const symbols = NAMES.map((name) => {
  const inner = readFileSync(new URL(`${name}.svg`, dir), 'utf8').replace(/<!--[\s\S]*?-->/g, '').match(/<svg[^>]*>([\s\S]*)<\/svg>/)[1];
  return `<symbol id="${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${inner.replace(/\s+/g, ' ').trim()}</symbol>`;
});
writeFileSync(new URL('../public/icons.svg', import.meta.url), `<!-- Icons: Lucide, ISC License, https://lucide.dev/license -->\n<svg xmlns="http://www.w3.org/2000/svg">\n${symbols.join('\n')}\n</svg>\n`);
