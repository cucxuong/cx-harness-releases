import { readFileSync } from 'node:fs';
import { decide,resolve as resolveDecision } from '../lib/decide.mjs';
import { resolveProject } from '../lib/project.mjs';
import { hit, rebuildIndex, readEntries, resolveRef, search, tiersFor, writeEntry, PREFIX } from '../lib/knowledge.mjs';

import { queueStale } from '../lib/kb-derot.mjs';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const fail = (error) => {
  out({ ok: false, error });
  process.exit(1);
};

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
    else pos.push(argv[i]);
  }
  return { pos, flags };
}

const list = (v) => {
  if (v === undefined) return [];
  try {
    const j = JSON.parse(v);
    if (Array.isArray(j)) return j.map(String);
  } catch {}
  return String(v).split(',').map((s) => s.trim()).filter(Boolean);
};
const brief = (e) => ({ ref: `${PREFIX[e.tier]}:${e.id}`, id: e.id, tier: e.tier, type: e.type, title: e.title, confidence: e.confidence, hits: e.hits, last_used: e.last_used });

const STALE_DAYS = 30;
async function shadowDecide(point, input, ws) {
  try {
    return await decide({ point, input, workspace: ws });
  } catch (e) {
    return { error: e.message };
  }
}

const [cmd, ...rest] = process.argv.slice(2);
const { pos, flags } = parseArgs(rest);
const tiers = tiersFor({ cwd: flags.cwd ?? process.cwd(), sessionId: flags.session ?? process.env.CLAUDE_CODE_SESSION_ID });
const pickTier = (name) => {
  const t = tiers.find((x) => x.tier === name);
  if (!t) fail(`tier not available here: ${name} (${tiers.map((x) => x.tier).join('|')})`);
  return t;
};

switch (cmd) {
  case 'add': {
    const addOne = async (f) => {
      if (!f.title || !f.body) throw new Error('usage: add --title <t> --body <b> [--tier project|group|workspace|global] [--type lesson|fact|rule|pattern] '
        + '[--stack a,b] [--paths a,b] [--cc-version <range>] [--confidence 0.5] [--source <s>] [--supersedes K1,K2] '
        + '[--applies-when <one line>] [--evidence <ledger event ids>] [--model <m>] [--model-tier <t>] | add --file <entries.json>');
      const t = f.tier ? tiers.find((x) => x.tier === f.tier) : tiers[0];
      if (!t) throw new Error(`tier not available here: ${f.tier} (${tiers.map((x) => x.tier).join('|')})`);
      const type = f.type ?? 'lesson';
      if (!['lesson', 'fact', 'rule', 'pattern'].includes(type)) throw new Error(`bad type: ${type}`);
      const applies_to = {};
      if (f.stack) applies_to.stack = list(f.stack);
      if (f.paths) applies_to.paths = list(f.paths);
      if (f['cc-version']) applies_to.cc_version = f['cc-version'];
      const ws = resolveProject({ cwd: flags.cwd ?? process.cwd(), sessionId: flags.session ?? process.env.CLAUDE_CODE_SESSION_ID })?.path;
      const lesson = { title: f.title, body: f.body };
      const near = search({ tiers, text: `${f.title} ${f.body}`, limit: 3 });
      const dupeD = near.length
        ? await shadowDecide('memory.dupe', { ...lesson, hits: near.map((h) => ({ ref: h.ref, title: h.title, body: h.body })) }, ws)
        : null;
      const e = writeEntry(t.dir, {
        type, tier: t.tier, title: f.title, body: f.body, applies_to,
        confidence: f.confidence === undefined ? 0.5 : Number(f.confidence),
        source: f.source, supersedes: list(f.supersedes),
        applies_when: f['applies-when'] === undefined ? undefined : String(f['applies-when']).replace(/\r?\n/g, ' ').trim(),
        evidence: f.evidence === undefined ? undefined : list(f.evidence),
        model: f.model,
        model_tier: f['model-tier'],
      });
      if (dupeD?.id) resolveDecision(dupeD.id, 'new', ws);
      return { ok: true, ...brief(e), file: e.file, decisions: { dupe: dupeD?.id ?? null } };
    };
    if (flags.file !== undefined) {
      let entries;
      try {
        entries = JSON.parse(readFileSync(flags.file, 'utf8'));
      } catch (e) {
        fail(`cannot read ${flags.file}: ${e.message}`);
      }
      if (!Array.isArray(entries)) fail('--file must hold a JSON array of { title, body, type, tier, source, applies_when }');
      const results = [];
      for (let index = 0; index < entries.length; index++) {
        const x = entries[index];
        try {
          if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('entry must be an object');
          results.push({ index, ...(await addOne({ ...x, 'applies-when': x.applies_when })) });
        } catch (e) {
          results.push({ index, ok: false, error: e.message });
        }
      }
      const ok = results.every((r) => r.ok);
      out({ ok, results });
      if (!ok) process.exitCode = 1;
      break;
    }
    try {
      out(await addOne(flags));
    } catch (e) {
      fail(e.message);
    }
    break;
  }
  case 'stale': {
    const days = Number(flags.days) || STALE_DAYS;
    const ws = resolveProject({ cwd: flags.cwd ?? process.cwd(), sessionId: flags.session ?? process.env.CLAUDE_CODE_SESSION_ID })?.path;
    const checked = await queueStale({ tiers: flags.tier ? [pickTier(flags.tier)] : tiers, workspace: ws, days });
    out({ ok: true, days, checked });
    break;
  }
  case 'list': {
    const ts = flags.tier ? [pickTier(flags.tier)] : tiers;
    out({ ok: true, entries: ts.flatMap((t) => readEntries(t.dir).map((e) => brief({ ...e, tier: t.tier }))) });
    break;
  }
  case 'search': {
    const text = pos.join(' ');
    if (!text && !flags.stack && !flags.paths) fail('usage: search <text> [--stack a,b] [--paths a,b] [--limit 5]');
    const hits = search({ tiers, text, stack: list(flags.stack), paths: list(flags.paths), limit: Number(flags.limit) || 5 });
    out({ ok: true, hits: hits.map((h) => ({ ...brief(h), score: h.score, applies_when: h.applies_when ?? null, body: h.body })) });
    break;
  }
  case 'hit': {
    const r = resolveRef(pos[0], tiers);
    if (!r) fail('usage: hit <ref> (g:K3 | w:K12 | grp:K2 | p:K7), tier must apply here');
    const e = hit(r.dir, r.id);
    if (!e) fail(`not found: ${pos[0]}`);
    out({ ok: true, ...brief(e) });
    break;
  }
  case 'index': {
    const ts = flags.tier ? [pickTier(flags.tier)] : tiers;
    out({ ok: true, indexes: ts.map((t) => ({ tier: t.tier, dir: t.dir, entries: rebuildIndex(t.dir) })) });
    break;
  }
  case 'derot': {
    const { run } = await import('../lib/kb-derot.mjs');
    if (!run(rest).ok) process.exit(1);
    break;
  }
  case 'promote': {
    const { run } = await import('../lib/kb-promote.mjs');
    process.exitCode = run(['promote', ...rest]);
    break;
  }
  case 'platform': {
    const { run } = await import('../lib/platform.mjs');
    if (!(await run(rest)).ok) process.exitCode = 1;
    break;
  }
  default:
    fail('usage: cx-kb add|list|search|hit|index|stale');
}
