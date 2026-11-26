import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { sectionBody, ticketFile, topicFm, topicText } from '../topic.mjs';
import { loadEnv } from '../env.mjs';
import { normPath } from '../paths.mjs';
import { hit as kbHit, isTriggered, search, tiersFor } from '../knowledge.mjs';
import { BANDS, bandLimit, maxTier, workerKind } from '../kind.mjs';
import { currentBand, loadStats, readSessionLimits } from '../capacity.mjs';
import { bandFolder } from '../profiles.mjs';
import { evidenceConf } from '../evidence.mjs';
import { needsTester, testerRecord, testerTier } from '../tester.mjs';
import { TIERS, TIER_ORDER, clip, expectedFiles, fail, out, read, specDir, ticketOrFail } from './common.mjs';

const PACK_MAX = 6000;
const REPORT_CAP = 'Your final message is the report block only, at most 1,500 characters; put longer detail in NOTES, at most three lines.';
export function loadModelPrompts(path = new URL('../../catalog/model-prompts.json', import.meta.url)) {
  try { return JSON.parse(readFileSync(path, 'utf8')) ?? {}; } catch { return {}; }
}
const MODEL_PROMPTS = loadModelPrompts();
const asInput = (n) => (n === 'fable' ? 'max' : n);

function resolveTier(name, effort) {
  const t = TIERS[name];
  if (!t) return { name, model: null, effort: null, next: null };
  return { name, model: t.model, effort: effort ?? t.effort, next: TIER_ORDER.includes(name) ? TIER_ORDER[TIER_ORDER.indexOf(name) + 1] ?? null : null };
}

function buildPack(head, tail, tasks, reqs, knowledge, cap, addenda = []) {
  return {
    ...head,
    conventions: clip(head.conventions, cap.conv),
    requirements: reqs.map((r) => ({ id: r.id, text: clip(r.text, cap.req) })),
    knowledge,
    tier: tail.tier,
    prompt_addenda: addenda,
    ...tail,
    tasks: tasks.map((t) => ({ ...t, detail: clip(t.detail, cap.detail) })),
  };
}

export async function packKnowledge(tasks, cwd) {
  try {
    const tiers = tiersFor({ cwd, sessionId: process.env.CLAUDE_CODE_SESSION_ID });
    const text = tasks.map((t) => `${t.title} ${t.detail}`).join('\n');
    const hits = search({ tiers, text, paths: tasks.flatMap((t) => t.files), limit: 3, skip: isTriggered });
    const share = Math.floor(1200 / Math.max(1, hits.length));
    const items = hits.map((h) => {
      const title = clip(h.title, Math.min(100, share));
      return { ref: h.ref, title, body: clip(h.body, share - title.length) };
    });
    hits.forEach((h) => kbHit(h.dir, h.id));
    return items;
  } catch {
    return [];
  }
}

function failedTasks(dir) {
  const open = new Set();
  const failed = new Set();
  for (const l of read(join(dir, 'ledger.jsonl')).split('\n')) {
    let e;
    try { e = JSON.parse(l); } catch { continue; }
    if (!e?.task) continue;
    if (e.type === 'task.start') {
      if (e.role === 'tester') continue;
      if (open.has(e.task)) failed.add(e.task);
      open.add(e.task);
    } else if (e.type === 'task.end') {
      if (e.status !== 'done') failed.add(e.task);
      open.delete(e.task);
    } else if (e.type === 'task.failed' || e.type === 'task.stopped') failed.add(e.task);
  }
  return failed;
}

export async function cmdPack({ pos, flags }) {
  const [dirArg, ...ids] = pos;
  if (!dirArg || !ids.length) fail('usage: pack <spec-dir> <task-id> [<task-id>...] [--tier <name>] [--coord-model <m>] [--coord-ctx <tokens>] [--band green|yellow|red]');
  if (flags.band !== undefined && !BANDS.includes(flags.band)) fail(`unknown band: ${flags.band} (${BANDS.join('|')})`);
  const dir = specDir(dirArg, flags);
  const index = topicText(dir);

  const hardIds = new Set();
  const testerFirst = [];
  const tested = new Map();
  const tasks = ids.map((id) => {
    const r = ticketOrFail(dir, id);
    const body = r.plan;
    if (needsTester(dir, r)) {
      const rec = testerRecord(dir, id);
      if (rec) tested.set(id, rec);
      else testerFirst.push(r);
    }
    if (/^yes$/i.test(r.hard) || /^[ \t]*[-*]?[ \t]*hard:[ \t]*yes\b/im.test(body)) hardIds.add(id);
    return {
      detail_file: body && resolve(ticketFile(dir, id)), detail_heading: body && '## Plan',
      id, title: r.title, covers: [...new Set(r.requirements.map((x) => x.id))], depends: r.depends, requirements: r.requirements,
      tier: r.tier, tdd: r.tdd, ctx: r.ctx, budget: r.budget, evidence: r.evidence, status: r.status, files: expectedFiles(body), detail: body,
    };
  });
  if (testerFirst.length) {
    if (ids.length > 1) fail(`${testerFirst.map((t) => t.id).join(', ')} needs the tester first (tester: yes, no tester record): pack it alone, not in a batch`);
    return testerPack(dir, testerFirst[0], tasks[0], flags);
  }

  if (flags.tier && !TIERS[flags.tier]) fail(`unknown tier: ${flags.tier} (${TIER_ORDER.join('|')})`);
  const tierName = asInput(flags.tier ?? tasks.map((t) => asInput(t.tier)).sort((a, b) => TIER_ORDER.indexOf(b) - TIER_ORDER.indexOf(a))[0]);

  const reqs = [];
  for (const t of tasks) {
    for (const r of t.requirements) if (!reqs.some((x) => x.id === r.id)) reqs.push({ id: r.id, text: r.text });
    delete t.requirements;
  }

  const fm = topicFm(dir);
  const env = loadEnv({ cwd: dir, sessionId: process.env.CLAUDE_CODE_SESSION_ID }).values;
  let band = flags.band;
  if (band === undefined) { try { band = currentBand({ env, sessions: readSessionLimits(), usage: loadStats().usage, configDir: bandFolder(dirname(dirname(dir))) }); } catch { } }
  const failed = failedTasks(dir);
  let sig;
  if (flags.signals) { try { sig = JSON.parse(readFileSync(flags.signals, 'utf8')); } catch { fail(`unreadable --signals file: ${flags.signals}`); } }
  const finalTier = (name, group) => {
    const named = asInput(name);
    if (named !== 'max') return { tier: resolveTier(named) };
    const m = maxTier('max', { hard: group.some((t) => hardIds.has(t.id)), failedBefore: group.every((t) => failed.has(t.id)), taskKind: 'agent', signals: sig });
    return { tier: m.tier === 'fable' ? resolveTier('fable', m.effort) : resolveTier('max') };
  };
  const { tier } = finalTier(tierName, tasks);
  const level = String(fm.level ?? '');
  const kindOpts = { level, coordModel: flags['coord-model'], coordCtx: flags['coord-ctx'], group: tasks, env };
  for (const t of tasks) {
    const own = finalTier(flags.tier ?? t.tier, [t]).tier;
    const k = workerKind(t, { ...kindOpts, tierModel: own.model, tierEffort: own.effort });
    t.kind = k.kind;
    t.kind_reason = k.reason;
    if (k.batch) t.batch = true;
    if (k.ctx_file) t.ctx_file = normPath(join(dir, 'evidence', `${t.id}.ctx.md`));
  }
  const limit = bandLimit(band, env.CX_WORKERS_PER_TOPIC || env.CX_MAX_WORKERS);
  const head = {
    ok: true,
    spec: fm.spec || fm.id || basename(dir),
    dir: normPath(dir),
    repo: fm.code_repo ?? null,
    conventions: sectionBody(index, 'Conventions'),
    evidence: evidenceConf(index).conf,
  };
  const knowledge = await packKnowledge(tasks, flags.cwd ?? process.cwd());
  const tail = { tier, max_workers: limit.workers, band: limit.band };
  const family = /fable/i.test(tier.model ?? '') ? 'fable' : null;
  const testerAddenda = [...tested].map(([id, rec]) => testerAddendum(id, rec));
  const addenda = [...(family ? MODEL_PROMPTS[family]?.worker ?? [] : []), REPORT_CAP, ...testerAddenda];
  if (tested.size && tasks.length === 1) tail.tester = testerBlock(tested.get(tasks[0].id));
  else for (const t of tasks) if (tested.has(t.id)) t.tester = testerBlock(tested.get(t.id));
  const caps = [
    { conv: 1200, detail: 4000, req: 1200 },
    { conv: 1200, detail: 1600, req: 700 },
    { conv: 1200, detail: 1000, req: 400 },
    { conv: 1200, detail: 600, req: 220 },
    { conv: 1200, detail: 300, req: 120 },
    { conv: 1200, detail: 150, req: 60 },
    { conv: 1200, detail: 150, req: 60, noKnowledge: true },
    { conv: 1200, detail: 40, req: 20, noKnowledge: true },
    { conv: 800, detail: 40, req: 20, noKnowledge: true },
    { conv: 500, detail: 40, req: 20, noKnowledge: true },
    { conv: 300, detail: 40, req: 20, noKnowledge: true },
    { conv: 200, detail: 40, req: 20, noKnowledge: true },
    { conv: 0, detail: 40, req: 20, noKnowledge: true },
  ];
  let pack;
  for (const cap of caps) {
    pack = buildPack(head, tail, tasks, reqs, cap.noKnowledge ? [] : knowledge, cap, addenda);
    pack.tasks.forEach((t, i) => {
      if (t.detail.length < tasks[i].detail.length) {
        t.detail_truncated = true;
        t.detail_ref = { file: tasks[i].detail_file, heading: tasks[i].detail_heading };
      }
      delete t.detail_file;
      delete t.detail_heading;
    });
    if (JSON.stringify(pack).length + 1 < PACK_MAX) break;
  }
  if (JSON.stringify(pack).length + 1 >= PACK_MAX) pack.prompt_addenda = [REPORT_CAP, ...testerAddenda];
  out(pack);
}

function planLine(body, name) {
  const m = new RegExp(`^\\s*-\\s*${name}:[ \\t]*(.*)$`, 'im').exec(String(body ?? ''));
  return m ? m[1].trim() : '';
}

function testerBlock(rec) {
  return { files: rec.files.map((f) => f.path), red: rec.red?.command ?? '', red_kind: rec.red?.kind ?? 'assert' };
}

function testerAddendum(id, rec) {
  const { files, red, red_kind } = testerBlock(rec);
  const own = red_kind === 'load'
    ? 'but it failed to load (red_kind load): stub the interface first, then record your own EVIDENCE-RED run through cx-exec run'
    : 'so you report no EVIDENCE-RED of your own';
  return `Tester-first ticket ${id}: the test files ${files.join(', ')} are locked. Never edit, move or delete them. `
    + `When a test is wrong, stop with STATUS: blocked and one line per test: TEST-DISPUTE: <path> <why>. The tester's red run (${red}) is the ticket's red run, ${own}.`;
}

async function testerPack(dir, r, task, flags) {
  const fm = topicFm(dir);
  const index = topicText(dir);
  const knowledge = await packKnowledge([task], flags.cwd ?? process.cwd());
  const t = { id: r.id, title: r.title, covers: task.covers, tdd: r.tdd, interface: planLine(r.plan, 'interface'), tests: planLine(r.plan, 'tests') };
  const caps = [{ conv: 1200, req: 1200 }, { conv: 1200, req: 400 }, { conv: 1200, req: 120, noKnowledge: true }, { conv: 300, req: 40, noKnowledge: true }];
  let pack;
  for (const cap of caps) {
    pack = {
      ok: true, role: 'tester', spec: fm.spec || fm.id || basename(dir), dir: normPath(dir), repo: fm.code_repo ?? null,
      tier: testerTier(r.tier), conventions: clip(sectionBody(index, 'Conventions'), cap.conv), evidence: evidenceConf(index).conf,
      knowledge: cap.noKnowledge ? [] : knowledge, requirements: task.requirements.map((x) => ({ id: x.id, text: clip(x.text, cap.req) })), tasks: [t],
    };
    if (JSON.stringify(pack).length + 1 < PACK_MAX) break;
  }
  out(pack);
}
