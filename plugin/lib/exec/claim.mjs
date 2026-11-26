import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { cxHome } from '../paths.mjs';
import { recordMerge, remindersFor } from '../postmerge.mjs';
import { fail, jsonl, out, specDir } from './common.mjs';

export function cmdPostmerge({ pos, flags }) {
  const [dirArg] = pos;
  if (!dirArg || !flags.repo) fail('usage: postmerge <spec-dir> --repo <path> [--pr <number>] [--rerun]');
  const dir = specDir(dirArg, flags);
  const opened = jsonl(join(dir, 'ledger.jsonl')).filter((e) => e.type === 'git.finish' && e.pr_url).at(-1)?.pr_url;
  const pr = flags.pr ?? /\/pull\/(\d+)/.exec(opened ?? '')?.[1];
  if (!pr) fail('postmerge: no pull request known for this topic (cx-git finish opened none): pass --pr <number>');
  let seen;
  const merged = () => (seen = claim('pr-merged', String(pr), { cwd: flags.repo }));
  let res;
  try { res = recordMerge(dir, flags.repo, { merged, pr: Number(pr), rerun: flags.rerun === true }); } catch (e) { fail(e.message); }
  if (res.refused) {
    process.stderr.write(`cx-exec: postmerge --rerun: ${res.detail}\n`);
    process.exit(1);
  }
  if (!res.merged) {
    out({ ok: false, merged: false, pr: Number(pr), detail: seen?.detail ?? res.detail });
    process.stderr.write(`cx-exec: postmerge: pull request ${pr} is not merged, nothing recorded (${seen?.detail ?? res.detail})\n`);
    process.exit(1);
  }
  out({ ok: true, pr: Number(pr), ...res, remind: remindersFor(dir, pr, flags.repo) });
}

const CLAIM_KINDS = { 'pr-merged': '<number>', pushed: '<branch>', 'plugin-synced': '', 'commit-on-main': '<sha>' };
const claimRun = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const pluginVersion = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')).version ?? null; } catch { return null; } };
export function claim(kind, arg, { run = claimRun, cwd = process.cwd(), installedJson, repoJson } = {}) {
  if (!(kind in CLAIM_KINDS)) throw new Error(`unknown claim kind '${kind}' (kind: ${Object.keys(CLAIM_KINDS).join(' | ')})`);
  if (CLAIM_KINDS[kind] && !arg) throw new Error(`usage: claim ${kind} ${CLAIM_KINDS[kind]}`);
  if (arg !== undefined && String(arg).startsWith('-')) throw new Error(`invalid argument '${arg}': must not start with '-'`);
  if (kind === 'pr-merged' && !/^\d+$/.test(arg)) throw new Error(`invalid PR number '${arg}'`);
  if (kind === 'commit-on-main' && !/^[0-9a-f]{4,40}$/i.test(arg)) throw new Error(`invalid sha '${arg}' (4-40 hex chars)`);
  const res = (verified, detail) => ({ ok: true, kind, verified, detail });
  if (kind === 'pr-merged') {
    const r = run('gh', ['pr', 'view', String(arg), '--json', 'state,mergeCommit'], cwd);
    if (r.status !== 0) return res(false, `gh pr view failed: ${(r.stderr || '').trim()}`);
    let j;
    try { j = JSON.parse(r.stdout); } catch { return res(false, 'gh pr view returned unparseable output'); }
    return j.state === 'MERGED' ? res(true, `PR ${arg} merged${j.mergeCommit?.oid ? ` as ${j.mergeCommit.oid}` : ''}`) : res(false, `PR ${arg} state ${j.state}`);
  }
  if (kind === 'pushed') {
    const ref = `refs/heads/${arg}`;
    const remote = run('git', ['ls-remote', 'origin', ref], cwd);
    if (remote.status !== 0) return res(false, `git ls-remote failed: ${(remote.stderr || '').trim()}`);
    const rsha = (remote.stdout || '').split('\n').map((l) => l.trim().split(/\s+/)).find((p) => p[1] === ref)?.[0];
    if (!rsha) return res(false, `branch ${arg} not on origin`);
    const local = run('git', ['rev-parse', '--verify', `${ref}^{commit}`], cwd);
    const lsha = (local.stdout || '').trim();
    if (local.status !== 0 || !lsha) return res(false, `no local branch ${arg}`);
    return rsha === lsha ? res(true, `origin/${arg} at ${rsha}`) : res(false, `origin ${rsha} != local ${lsha}`);
  }
  if (kind === 'commit-on-main') {
    const f = run('git', ['fetch', 'origin', 'main'], cwd);
    if (f.status !== 0) return res(false, `git fetch failed: ${(f.stderr || '').trim()}`);
    const v = run('git', ['rev-parse', '--verify', `${arg}^{commit}`], cwd);
    const full = (v.stdout || '').trim();
    if (v.status !== 0 || !full) return res(false, `commit ${arg} does not exist`);
    const r = run('git', ['merge-base', '--is-ancestor', full, 'origin/main'], cwd);
    if (r.status === 0) return res(true, `${arg} is on origin/main`);
    return res(false, r.status === 1 ? `${arg} is not on origin/main` : `git merge-base failed: ${(r.stderr || '').trim()}`);
  }
  const installed = pluginVersion(installedJson ?? join(cxHome(), 'plugin', 'marketplace', 'plugin', '.claude-plugin', 'plugin.json'));
  let repoFile = repoJson;
  if (!repoFile) {
    const top = run('git', ['rev-parse', '--show-toplevel'], cwd);
    if (top.status !== 0 || !(top.stdout || '').trim()) return res(false, `not in a git work tree (${cwd}): cannot locate repo plugin`);
    repoFile = join((top.stdout).trim(), 'plugin', '.claude-plugin', 'plugin.json');
    if (!existsSync(repoFile)) return res(false, `repo plugin.json missing: ${repoFile}`);
  }
  const repo = pluginVersion(repoFile);
  if (!installed || !repo) return res(false, `plugin version unreadable (installed ${installed}, repo ${repo})`);
  return installed === repo ? res(true, `installed plugin ${installed} equals repo`) : res(false, `installed ${installed} != repo ${repo}`);
}
export function cmdClaim({ pos }) {
  const [kind, arg] = pos;
  if (!kind) fail(`usage: claim <${Object.keys(CLAIM_KINDS).join('|')}> [arg]  (pr-merged <number> | pushed <branch> | plugin-synced | commit-on-main <sha>)`);
  let r;
  try { r = claim(kind, arg); } catch (e) { fail(e.message); }
  out(r);
  if (!r.verified) process.exit(1);
}
