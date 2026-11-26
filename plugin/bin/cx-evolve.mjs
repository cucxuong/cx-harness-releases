import { readFileSync } from 'node:fs';
import { findWorkspace, signals } from '../lib/signals.mjs';
import { digest } from '../lib/digest.mjs';
import { mine, mineFailures } from '../lib/mine.mjs';
import { findBackupRoot } from '../lib/backup.mjs';
import { revertMigration } from '../lib/migrate.mjs';
import { cxHome } from '../lib/paths.mjs';
import { learnSessions } from '../lib/learnRecord.mjs';
import { applyProposal, listProposals, requireClassification, revertProposalByPr, watchProposal, writeProposal } from '../lib/proposals.mjs';

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const fail = (error) => {
  out({ ok: false, error });
  process.exit(1);
};

const [cmd, ...rest] = process.argv.slice(2);
const flags = {};
const args = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--dry-run' || rest[i] === '--force') flags[rest[i].slice(2)] = true;
  else if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[++i];
  else args.push(rest[i]);
}
const ref = () => flags.id ?? args[0];

function ws() {
  const w = findWorkspace(flags.project);
  if (!w) fail('project not found (use --project <name|path>)');
  return w;
}

try {
  switch (cmd) {
    case 'signals': {
      const w = ws();
      const window = {};
      if (flags.since) window.since = flags.since;
      else if (flags.days) window.since = new Date(Date.now() - Number(flags.days) * 864e5).toISOString();
      if (flags.until) window.until = flags.until;
      out({ ok: true, workspace: w.name, ...signals(w.path, window) });
      break;
    }
    case 'propose': {
      const w = ws();
      if (!flags.spec) fail('usage: propose --project <w> --spec <file.json|json>');
      const raw = flags.spec.trim().startsWith('{') ? flags.spec : readFileSync(flags.spec, 'utf8');
      const spec = JSON.parse(raw);
      requireClassification(spec);
      out({ ok: true, ...writeProposal(w.path, spec) });
      break;
    }
    case 'apply': {
      const w = ws();
      const sid = process.env.CLAUDE_CODE_SESSION_ID;
      if (sid && learnSessions().has(sid)) fail('a learning session does not apply proposals: the user approves each one in a session of their own');
      if (!ref()) fail('usage: apply <P> --project <w> [--repo <path>] [--runs 5]');
      const r = applyProposal(w.path, ref(), { repo: flags.repo, runs: flags.runs ? Number(flags.runs) : undefined });
      out({ ok: true, workspace: w.name, ...r });
      break;
    }
    case 'watch': {
      const w = ws();
      const opts = { repo: flags.repo, runs: flags.runs ? Number(flags.runs) : undefined };
      const ids = ref() ? [ref()] : listProposals(w.path).filter((p) => p.status === 'applied').map((p) => p.id);
      out({ ok: true, workspace: w.name, results: ids.map((id) => watchProposal(w.path, id, opts)) });
      break;
    }
    case 'revert-pr': {
      const w = ws();
      if (!ref()) fail('usage: revert-pr <P> --project <w> [--repo <path>]');
      const r = revertProposalByPr(w.path, ref(), { repo: flags.repo });
      out({ ok: r.state === 'revert_pr', workspace: w.name, ...r });
      if (r.state !== 'revert_pr') {
        process.stderr.write(`cx-evolve: no pull request for ${r.id}: ${r.error ?? r.state}\n`);
        process.exit(1);
      }
      break;
    }
    case 'revert': {
      if (!ref()) fail('usage: revert <backup-id> [--project <w>] [--force]');
      const root = findBackupRoot(ref(), [findWorkspace(flags.project)?.path, cxHome()]);
      if (!root) fail(`backup not found: ${ref()}`);
      const r = revertMigration(root, ref(), { force: !!flags.force });
      out({ ...r, root });
      if (!r.ok) process.exit(1);
      break;
    }
    case 'digest': {
      const w = ws();
      out({ ok: true, workspace: w.name, ...digest(w.path, w.name, { days: flags.days ? Number(flags.days) : 7, lang: flags.lang }) });
      break;
    }
    case 'mine': {
      const w = ws();
      const r = await mine(w.path, {
        days: flags.days ? Number(flags.days) : 14,
        limit: flags.limit ? Number(flags.limit) : undefined,
        dryRun: !!flags['dry-run'],
        dir: flags['projects-dir'],
      });
      out({ ok: true, workspace: w.name, ...r });
      break;
    }
    case 'mine-failures': {
      const w = ws();
      const r = await mineFailures(w.path, { days: flags.since ? Number(flags.since) : 14, dryRun: !!flags['dry-run'], dir: flags['projects-dir'] });
      out({ ok: true, workspace: w.name, ...r });
      break;
    }
    default:
      fail('usage: cx-evolve signals|propose|apply|watch|revert|mine|mine-failures|digest');
  }
} catch (e) {
  fail(e.message);
}
