import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { defaultProject, projectPath } from './project.mjs';
import { normPath } from './paths.mjs';
import { TOPICS_DIR, ledgerFiles } from './topic.mjs';
import { costUnits, emptyUsage } from './usage.mjs';
import { closingUsage, usageIndex } from './closingUsage.mjs';
import TESTER_TIERS from '../catalog/tester.json' with { type: 'json' };

function readJsonl(file) {
  const out = [];
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try {
      const e = JSON.parse(l);
      if (e && typeof e === 'object') Object.defineProperty(e, '_src', { value: file, enumerable: false });
      out.push(e);
    } catch { }
  }
  return out;
}

export function findWorkspace(ref) {
  const name = ref || defaultProject();
  if (name && projectPath(name)) return { name, path: projectPath(name) };
  if (ref && existsSync(ref)) return { name: ref, path: normPath(ref) };
  return null;
}

export function loadEvents(wsPath, { since, until } = {}) {
  const files = [];
  const dir = join(wsPath, 'ledger');
  if (existsSync(dir)) for (const f of readdirSync(dir)) if (f.endsWith('.jsonl')) files.push(join(dir, f));
  files.push(...ledgerFiles(wsPath));
  const lo = since ? Date.parse(since) : -Infinity;
  const hi = until ? Date.parse(until) : Infinity;
  return files.flatMap(readJsonl).filter((e) => {
    const t = Date.parse(e.ts);
    return Number.isNaN(t) || (t >= lo && t <= hi);
  });
}

export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const tierOf = (e) => (e.model ? (e.effort ? `${e.model}/${e.effort}` : String(e.model)) : 'unknown');
const isBatched = (e) => e.batch != null && e.batch_tokens != null;

function tokensByTier(events) {
  const ends = events.filter((e) => e.type === 'task.end');
  const batchSize = {};
  for (const e of ends) if (isBatched(e)) batchSize[e.batch] = (batchSize[e.batch] ?? 0) + 1;
  const counted = new Set();
  const per = {};
  for (const e of ends) {
    let share;
    if (isBatched(e)) share = Number(e.batch_tokens) / batchSize[e.batch];
    else if (e.tokens != null) share = Number(e.tokens);
    else continue;
    if (!Number.isFinite(share)) continue;
    const t = tierOf(e);
    const row = (per[t] ??= { tasks: 0, total: 0, shares: [] });
    row.tasks++;
    row.shares.push(share);
    if (isBatched(e)) {
      const k = `${t}|${e.batch}`;
      if (!counted.has(k)) { counted.add(k); row.total += Number(e.batch_tokens); }
    } else row.total += share;
  }
  const out = {};
  for (const [t, r] of Object.entries(per)) {
    out[t] = { tasks: r.tasks, total_tokens: Math.round(r.total), median_tokens_per_task: Math.round(median(r.shares)) };
  }
  return out;
}

export function usageByKindTier(events) {
  const seen = new Set();
  const acc = {};
  const idx = usageIndex(events);
  for (const e of events.filter((x) => x.type === 'task.end')) {
    const cu = closingUsage(e, idx);
    if (!cu) continue;
    if (e.batch != null) {
      const bk = `${e._src ?? ''}|${e.batch}`;
      if (seen.has(bk)) continue;
      seen.add(bk);
    }
    const key = `${e.kind ?? 'agent'}|${e.tier ?? tierOf(e)}`;
    const a = (acc[key] ??= { tasks: 0, tickets: 0, u: emptyUsage(), model: e.model ?? null, effort: e.effort ?? null, cost: [], raw: [], share: [], peak: [] });
    a.tickets++;
    if (cu.usage) a.tasks++;
    if (cu.usage) for (const f of Object.keys(a.u)) a.u[f] += Number(cu.usage[f]) || 0;
    if (Number.isFinite(Number(cu.cost))) a.cost.push(Number(cu.cost));
    if (Number.isFinite(Number(cu.raw))) a.raw.push(Number(cu.raw));
    if (cu.usage) {
      const all = (Number(cu.usage.input) || 0) + (Number(cu.usage.cache_read) || 0) + (Number(cu.usage.cache_write_5m) || 0) + (Number(cu.usage.cache_write_1h) || 0);
      if (all) a.share.push((Number(cu.usage.cache_read) || 0) / all);
    }
    if (Number.isFinite(Number(cu.peak_context))) a.peak.push(Number(cu.peak_context));
  }
  const out = {};
  for (const [key, a] of Object.entries(acc)) {
    const u = a.u;
    const all = u.input + u.cache_read + u.cache_write_5m + u.cache_write_1h;
    const m = median(a.share);
    out[key] = {
      tasks: a.tasks, tickets: a.tickets, model: a.model, effort: a.effort, ...u,
      cache_read_share: all ? Number((u.cache_read / all).toFixed(3)) : null,
      cost_units: Math.round(costUnits(u) * 100) / 100,
      median_cost: median(a.cost), median_raw: median(a.raw),
      median_cache_read_share: m == null ? null : Number(m.toFixed(3)), median_peak_context: median(a.peak),
    };
  }
  return out;
}

const count = (xs, key) => xs.reduce((m, x) => ((m[key(x)] = (m[key(x)] ?? 0) + 1), m), {});

function overrides(events) {
  const decisions = new Map(events.filter((e) => e.point && e.id).map((e) => [e.id, e]));
  const pending = new Map(events.filter((e) => e.type === 'decision.pending').map((e) => [e.ref, e]));
  const refs = [];
  for (const r of events.filter((e) => e.type === 'decision.resolved' && !String(e.by ?? '').startsWith('llm:'))) {
    const base = decisions.get(r.ref) ?? pending.get(r.ref);
    const was = base?.label ?? base?.recommended ?? null;
    if (was != null && r.label != null && was !== r.label) refs.push(r.ref);
  }
  return refs;
}

const pct = (xs, q) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(q * s.length) - 1)];
};

export function pointSignals(events) {
  const by = {};
  for (const e of events.filter((x) => x.point && x.latencyMs != null)) (by[e.point] ??= []).push(e);
  const resolved = new Map();
  for (const r of events.filter((e) => e.type === 'decision.resolved' && e.label != null)) resolved.set(r.ref, r.label);
  const out = {};
  for (const [p, rs] of Object.entries(by)) {
    const sh = rs.filter((r) => r.shadow?.label != null && resolved.has(r.id));
    const lat = rs.map((r) => Number(r.latencyMs)).filter(Number.isFinite);
    let jevCalls = 0, jevTok = 0, answers = 0, settled = 0;
    const models = {};
    for (const r of rs) {
      const calls = Array.isArray(r.llmCalls) ? r.llmCalls : r.backend === 'llm' || r.usage ? [{ model: 'haiku', usage: r.usage }] : [];
      for (const c of calls) {
        const m = (models[c.model ?? 'unknown'] ??= { calls: 0, errors: 0, input_tokens: 0, output_tokens: 0 });
        m.calls++;
        if (c.error) m.errors++;
        m.input_tokens += Number(c.usage?.inputTokens) || 0;
        m.output_tokens += Number(c.usage?.outputTokens) || 0;
      }
    }
    for (const r of rs) {
      if (r.jev || r.shadow?.jev) jevCalls++;
      if (typeof r.jevSettled === 'boolean') { answers++; if (r.jevSettled) settled++; }
      else if (!('jevSettled' in r) && r.answers && (r.backend === 'jev' || (r.backend === 'inline' && r.reason === 'unsettled'))) {
        answers++;
        if (r.backend === 'jev' && r.settled === true) settled++;
      }
      if (r.shadow?.answers && !r.shadow.error) { answers++; if (r.shadow.label != null) settled++; }
      if (r.jev) jevTok += Number(r.jev.inTok) || 0;
      if (r.shadow?.jev) jevTok += Number(r.shadow.jev.inTok) || 0;
    }
    out[p] = {
      calls: rs.length,
      settled_share: Number((rs.filter((r) => r.settled === true).length / rs.length).toFixed(3)),
      shadow_agreement: sh.length ? Number((sh.filter((r) => r.shadow.label === resolved.get(r.id)).length / sh.length).toFixed(3)) : null,
      p50_ms: pct(lat, 0.5),
      p90_ms: pct(lat, 0.9),
      errors: rs.filter((r) => r.warning || r.shadow?.error).length,
      jev_calls: jevCalls,
      jev_in_tokens: jevTok,
      jev_usd: Number((jevTok * 0.042 / 1e6).toFixed(6)),
      settle_rate: answers ? Number((settled / answers).toFixed(3)) : null,
      ...(Object.keys(models).length && { models }),
    };
  }
  return out;
}

const TOK = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens'];

function loopCheck(events) {
  const out = {};
  for (const e of events.filter((x) => x.point === 'loop.check')) {
    const b = (out[e.backend ?? 'unknown'] ??= { calls: 0, labels: {}, haiku_calls: 0, tokens: Object.fromEntries(TOK.map((k) => [k, 0])) });
    b.calls++;
    const l = e.label ?? 'none';
    b.labels[l] = (b.labels[l] ?? 0) + 1;
    if (e.backend === 'llm' || e.usage) b.haiku_calls++;
    if (e.usage) for (const k of TOK) b.tokens[k] += Number(e.usage[k]) || 0;
  }
  return out;
}

function redirectUsefulness(events) {
  const labels = new Map();
  for (const r of events.filter((e) => e.type === 'decision.resolved')) labels.set(r.ref, r.label);
  const out = { useful: 0, wrong: 0, unlabelled: 0 };
  for (const r of events.filter((e) => e.type === 'loop.redirect')) {
    const l = r.decision != null ? labels.get(r.decision) : null;
    out[l === 'useful' || l === 'wrong' ? l : 'unlabelled']++;
  }
  return out;
}

function tokensAroundGuard(events) {
  const ts = events.filter((e) => e.type === 'loop.redirect' || e.point === 'loop.check').map((e) => e.ts).filter((t) => !Number.isNaN(Date.parse(t)));
  if (!ts.length) return { guard_on: null, before: {}, after: {} };
  const on = ts.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
  const t0 = Date.parse(on);
  const span = 14 * 864e5;
  const at = (e) => Date.parse(e.ts);
  return {
    guard_on: on,
    before: tokensByTier(events.filter((e) => at(e) >= t0 - span && at(e) < t0)),
    after: tokensByTier(events.filter((e) => at(e) >= t0 && at(e) <= t0 + span)),
  };
}

function convergeRate(events) {
  const specsOf = (type) => new Set(events.filter((e) => e.type === type && (e._src ?? e.spec)).map((e) => e._src ?? e.spec));
  const fin = specsOf('git.finish');
  if (!fin.size) return null;
  const conv = specsOf('converge');
  return Number(([...conv].filter((s) => fin.has(s)).length / fin.size).toFixed(3));
}

function specKey(e) {
  if (typeof e.spec === 'string' && e.spec) return e.spec;
  const m = typeof e._src === 'string' && new RegExp(`(?:^|[\\\\/])${TOPICS_DIR}[\\\\/]([^\\\\/]+)[\\\\/]ledger\\.jsonl$`).exec(e._src);
  return m ? m[1] : null;
}

function countRetries(events) {
  const per = new Map();
  for (const e of events) {
    const start = e.type === 'task.start';
    const old = e.type === 'task.retry' || (e.type === 'task.verdict' && e.label === 'retry');
    const ended = e.type === 'task.end' && Number(e.attempt) > 1;
    if (!start && !old && !ended) continue;
    const key = `${specKey(e) ?? ''}\u0000${e.task ?? e.id ?? ''}`;
    const r = per.get(key) ?? per.set(key, { starts: 0, old: 0, ended: 0 }).get(key);
    if (start) r.starts++; else if (old) r.old++; else r.ended++;
  }
  let n = 0;
  for (const r of per.values()) n += r.starts ? Math.max(r.starts - 1, r.old) : r.old + r.ended;
  return n;
}


function testerTier(e) {
  if (e.tier) return String(e.tier);
  const hit = Object.entries(TESTER_TIERS).find(([, v]) => v.model === e.model && v.effort === e.effort);
  return hit ? hit[0] : 'unknown';
}

function testerSignals(events) {
  const runs = events.filter((e) => e.type === 'tester.tests');
  const perTicket = new Map();
  for (const e of runs) {
    if (e.tokens == null) continue;
    const tokens = Number(e.tokens);
    if (!Number.isFinite(tokens)) continue;
    const tier = testerTier(e);
    const key = `${specKey(e) ?? ''}\u0000${e.task ?? ''}\u0000${tier}`;
    const row = perTicket.get(key) ?? perTicket.set(key, { tier, tokens: 0 }).get(key);
    row.tokens += tokens;
  }
  const byTier = {};
  for (const r of perTicket.values()) (byTier[r.tier] ??= []).push(r.tokens);
  const med = {};
  for (const [t, xs] of Object.entries(byTier)) med[t] = Math.round(median(xs));
  return {
    runs: runs.length,
    median_tokens_per_ticket_by_tier: med,
    amends: events.filter((e) => e.type === 'tester.amend').length,
    disputes: events.filter((e) => e.type === 'tester.dispute').length,
  };
}

export function computeSignals(events, allEvents = events) {
  const retries = countRetries(events);
  const cap = events.filter((e) => Number(e.estimate) > 0 && Number.isFinite(Number(e.actual)));
  const errs = cap.map((e) => Math.abs(Number(e.actual) - Number(e.estimate)) / Number(e.estimate));
  const refs = overrides(events);
  return {
    events: events.length,
    points: pointSignals(events),
    tokens_per_task_by_tier: tokensByTier(events),
    tester: testerSignals(events),
    usage_by_kind_tier: usageByKindTier(events),
    retries,
    escalations: events.filter((e) => e.point && e.escalated === true).length,
    user_overrides: refs.length,
    override_refs: refs,
    spikes: events.filter((e) => e.type === 'spike.end').length,
    converge_rate: convergeRate(events),
    stalls: events.filter((e) => e.type === 'driver.stalled').length,
    driver_caps: events.filter((e) => e.type === 'driver.cap').length,
    loop_redirects_by_rule: count(events.filter((e) => e.type === 'loop.redirect'), (e) => e.rule ?? 'unknown'),
    loop_stops: events.filter((e) => e.type === 'task.stopped' && e.reason === 'loop').length,
    loop_check: loopCheck(events),
    redirect_usefulness: redirectUsefulness(events),
    tokens_per_task_by_tier_guard: tokensAroundGuard(allEvents),
    guard_asks_by_rule: count(events.filter((e) => e.type === 'guard'), (e) => e.rule ?? 'unknown'),
    capacity_error: { samples: errs.length, mean_abs_rel: errs.length ? Number((errs.reduce((a, b) => a + b, 0) / errs.length).toFixed(3)) : null },
  };
}

export const projectsRoot = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

export function classifyCommand(cmd) {
  const c = String(cmd ?? '');
  if (/(^|;|&&|\|\||\n)\s*(until|while|sleep|Start-Sleep)\b/i.test(c)) return 'polling';
  if (/e2e|playwright|ui-gallery|overflow-audit/.test(c)) return 'e2e';
  if (/vitest|npm (run )?test|node --test/.test(c)) return 'unit';
  if (/\btsc\b|typecheck/.test(c)) return 'typecheck';
  if (/run build|electron-vite build/.test(c)) return 'build';
  return 'other';
}

const CLASSES = ['e2e', 'unit', 'typecheck', 'build', 'polling', 'other'];

function transcriptTime(file) {
  const es = readJsonl(file);
  const first = es.find((e) => e.type === 'user');
  const content = first?.message?.content;
  const txt = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => p?.text ?? '').join('\n') : '';
  if (!txt.includes('Context pack')) return null;
  const spec = /"spec"\s*:\s*"([^"]+)"/.exec(txt)?.[1];
  if (!spec) return null;
  const t = (e) => Date.parse(e.timestamp);
  const stamped = es.filter((e) => !Number.isNaN(t(e)));
  if (stamped.length < 2) return null;
  const secs = Object.fromEntries(CLASSES.map((c) => [c, 0]));
  for (let i = 0; i < stamped.length; i++) {
    const e = stamped[i];
    const parts = e.type === 'assistant' && Array.isArray(e.message?.content) ? e.message.content : [];
    const uses = parts.filter((p) => p?.type === 'tool_use' && (p.name === 'Bash' || p.name === 'PowerShell'));
    if (!uses.length) continue;
    const next = stamped.slice(i + 1).find((x) => x.type === 'assistant');
    if (!next) continue;
    const cls = uses.map((u) => classifyCommand(u.input?.command));
    const cl = ['polling', ...CLASSES].find((c) => cls.includes(c));
    secs[cl] += Math.max(0, (t(next) - t(e)) / 1000);
  }
  return { spec, wall: (t(stamped[stamped.length - 1]) - t(stamped[0])) / 1000, secs };
}

export function workerWallTime(root = projectsRoot()) {
  const acc = {};
  if (!existsSync(root)) return {};
  for (const proj of readdirSync(root)) {
    const pd = join(root, proj);
    let sessions;
    try { sessions = readdirSync(pd); } catch { continue; }
    for (const s of sessions) {
      const sd = join(pd, s, 'subagents');
      if (!existsSync(sd)) continue;
      for (const f of readdirSync(sd)) {
        if (!/^agent-.*\.jsonl$/.test(f)) continue;
        const r = transcriptTime(join(sd, f));
        if (!r) continue;
        const a = (acc[r.spec] ??= { wall: 0, secs: Object.fromEntries(CLASSES.map((c) => [c, 0])) });
        a.wall += r.wall;
        for (const c of CLASSES) a.secs[c] += r.secs[c];
      }
    }
  }
  const out = {};
  for (const [spec, a] of Object.entries(acc)) {
    out[spec] = {
      wall_h: Number((a.wall / 3600).toFixed(3)),
      share: Object.fromEntries(CLASSES.map((c) => [c, a.wall ? Number((a.secs[c] / a.wall).toFixed(3)) : 0])),
    };
  }
  return out;
}

export function signals(wsPath, window = {}) {
  const events = loadEvents(wsPath, window);
  return { window, ...computeSignals(events, window.since || window.until ? loadEvents(wsPath) : events), worker_time: workerWallTime() };
}
