import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
  const j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  for (const c of j.cases) {
    const runs = c.arms?.with ?? [];
    const pass = runs.filter((r) => r.passed).length;
    const errs = runs.filter((r) => r.error).length;
    const failed = {};
    for (const r of runs) for (const g of r.graders ?? []) if (!g.passed) failed[g.name] = (failed[g.name] ?? 0) + 1;
    console.log(
      `${f.replace('.json', '')}: pass ${pass}/${runs.length}, errors ${errs}, scores [${runs.map((r) => r.score.toFixed(2)).join(' ')}], `
        + `turns [${runs.map((r) => r.turns).join(' ')}], cost $${(j.costUsd ?? 0).toFixed(2)}`,
    );
    console.log(`   failed graders: ${JSON.stringify(failed)}`);
    const e = runs.find((r) => r.error);
    if (e) console.log(`   first error: ${String(e.error).slice(0, 300)}`);
    if (process.argv[3] === '--why') for (const r of runs) for (const g of r.graders ?? []) if (!g.passed) console.log(`   - ${g.name}: ${String(g.explanation).slice(0, 260)}`);
  }
}
