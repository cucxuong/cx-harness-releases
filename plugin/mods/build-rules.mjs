import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const CATALOG = new URL('../catalog/guard-rules.json', import.meta.url);
const OUT = new URL('./guard-rules.generated.js', import.meta.url);
const CATEGORIES = new Set(['spend', 'merge', 'delete', 'egress']);

export function render(catalog = JSON.parse(readFileSync(CATALOG, 'utf8'))) {
  const rules = catalog.rules
    .filter((r) => CATEGORIES.has(r.category) && (r.on ?? 'command') === 'command' && !r.check)
    .map((r) => ({ id: r.id, category: r.category, why: r.why, re: r.re, flags: r.flags ?? 'i' }));
  return `export const GUARD_RULES = ${JSON.stringify(rules, null, 2)};\n`;
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const text = render();
  if (process.argv.includes('--check')) {
    process.exit(existsSync(OUT) && readFileSync(OUT, 'utf8') === text ? 0 : 1);
  }
  writeFileSync(OUT, text);
}
