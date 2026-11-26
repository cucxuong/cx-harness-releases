import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WIN = process.platform === 'win32';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function loadRules(file = new URL('../catalog/loop-rules.json', import.meta.url)) {
  const r = JSON.parse(readFileSync(file, 'utf8'));
  return {
    ...r,
    shell: new Set(r.shellTools),
    edit: new Set(r.editTools),
    read: new Set(r.readTools),
    readCmd: new Set(r.readOnlyCommands),
    readSub: Object.fromEntries(Object.entries(r.readOnlySubcommands).map(([k, v]) => [k, new Set(v)])),
    writeRx: new RegExp(r.writeArgs, 'i'),
    checkRx: new RegExp(r.checkCommand, 'i'),
    interactiveRx: new RegExp(r.interactiveCommand, 'i'),
    promptRx: new RegExp(r.inputPrompt, 'i'),
  };
}

let RULES;
export const defaultRules = () => (RULES ??= loadRules());


const NORM = [
  [/(?<!\w)(?:"[^"\n]*"|'[^'\n]*'|`[^`\n]*`)(?!\w)/g, '<q>'],
  [/\b[a-z][\w+.-]*:\/\/[^\s'"<>()]+/gi, '<path>'],
  [/(?:\b[A-Za-z]:|\\\\[\w.$-]+)[\\/][^\s'"<>|:*?()]*/g, '<path>'],
  [/(?<![\w<])(?:~|\.\.?)?(?:\/[\w.@+-]+)+\/?/g, '<path>'],
  [/(?<![\w<>/\\])[\w.@+-]+(?:[\\/][\w.@+-]+)+/g, '<path>'],
  [/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '<hex>'],
  [/\b0x[0-9a-f]+\b/gi, '<hex>'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/gi, '<hex>'],
  [/\b\d+(?:\.\d+)*(?:ms|s|m|h|kb|mb|gb)?\b/gi, '<n>'],
  [/\s+/g, ' '],
];

export function normalizeError(text, max = 300) {
  let s = String(text ?? '').slice(0, 4000);
  for (const [rx, to] of NORM) s = s.replace(rx, to);
  return s.trim().slice(0, max);
}

const ERRLINE = /error|fail|exception|not found|denied|cannot|can't|unable|invalid|refused|timed? ?out|fatal|panic|not ok|✖|traceback/i;

export function errorLines(raw) {
  const lines = String(raw ?? '').slice(-20000).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hits = lines.filter((l) => ERRLINE.test(l));
  return hits.length ? hits.slice(0, 3) : lines.slice(-3);
}

function rawError(input, resp) {
  if (typeof input.error === 'string' && input.error) return input.error;
  if (!isObj(resp)) return typeof resp === 'string' ? resp : '';
  if (typeof resp.stderr === 'string' && resp.stderr) return resp.stderr;
  if (typeof resp.error === 'string') return resp.error;
  if (Array.isArray(resp.content)) return resp.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n');
  return typeof resp.content === 'string' ? resp.content : JSON.stringify(resp).slice(0, 2000);
}


const cmdName = (w) => basename(String(w).replace(/^["']|["']$/g, '').replace(/\\/g, '/')).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');
const ASSIGN = /^[A-Za-z_]\w*=/;
const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const WORD = /^[a-z][\w:.-]*$/i;

function shellSegments(command) {
  const out = [];
  for (const part of String(command).split(/&&|\|\||[;|&\n]/)) {
    const words = part.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    let i = 0;
    while (i < words.length && ASSIGN.test(words[i])) i++;
    if (i >= words.length) continue;
    out.push({ cmd: cmdName(words[i]), args: words.slice(i + 1), text: part });
  }
  return out;
}

function subcommand(seg) {
  let { args } = seg;
  if (seg.cmd === 'git') {
    let j = 0;
    while (j < args.length && args[j].startsWith('-')) j += /^-[Cc]$/.test(args[j]) ? 2 : 1;
    args = args.slice(j);
  }
  return args[0] && WORD.test(args[0]) ? args[0].toLowerCase() : '';
}

const filePath = (p, cwd) => {
  const s = typeof cwd === 'string' && cwd ? resolve(cwd, p) : resolve(p);
  const f = s.replace(/\\/g, '/');
  return WIN ? f.toLowerCase() : f;
};

const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export function signature(tool, input, cwd) {
  const ti = isObj(input) ? input : {};
  const p = FILE_TOOLS.has(tool) ? ti.file_path ?? ti.notebook_path : null;
  if (typeof p === 'string' && p) return filePath(p, cwd);
  if (typeof ti.command === 'string' && (tool === 'Bash' || tool === 'PowerShell')) {
    const seg = shellSegments(ti.command).find((s) => !CD.has(s.cmd));
    if (!seg) return tool;
    const sub = subcommand(seg);
    return sub ? `${seg.cmd} ${sub}` : seg.cmd;
  }
  return String(tool);
}

const SAFE_REDIRECT = /\d?>&\d|\d?>>?\s*(?:\/dev\/null|\$null|nul)\b/gi;

function readOnlyShell(command, R) {
  if (/[<>]/.test(command.replace(SAFE_REDIRECT, ''))) return false;
  const segs = shellSegments(command);
  return segs.length > 0 && segs.every((s) => {
    if (R.writeRx.test(` ${s.args.join(' ')} `)) return false;
    if (R.readCmd.has(s.cmd)) return true;
    return !!R.readSub[s.cmd]?.has(subcommand(s));
  });
}

function hash(v) {
  let s;
  try {
    s = JSON.stringify(v) ?? '';
  } catch {
    s = '';
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < Math.min(s.length, 4000); i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

export function toEntry(input, R = defaultRules(), now = Date.now()) {
  const tool = String(input?.tool_name ?? '');
  const ti = isObj(input?.tool_input) ? input.tool_input : {};
  const resp = input?.tool_response;
  const command = R.shell.has(tool) && typeof ti.command === 'string' ? ti.command : null;
  const failed = input?.hook_event_name === 'PostToolUseFailure' || (isObj(resp) && (resp.is_error === true || resp.isError === true));
  let kind = 'other';
  if (R.edit.has(tool)) kind = failed ? 'other' : 'edit';
  else if (R.read.has(tool)) kind = 'read';
  else if (command !== null) kind = R.checkRx.test(command) ? 'check' : readOnlyShell(command, R) ? 'read' : 'other';
  const e = { t: now, tool, sig: signature(tool, ti, input?.cwd), ok: !failed, kind, args: hash(ti) };
  if (!failed) return e;
  const raw = rawError(input, resp);
  const lines = errorLines(raw);
  e.err = normalizeError(lines.join(' | '), R.maxError);
  if (command !== null && (input.is_timeout === true || /\btimed? ?out\b/i.test(raw))) {
    e.timeout = true;
    const tail = String(raw).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/\btimed? ?out\b/i.test(l)).slice(-3);
    if (R.interactiveRx.test(command.trim()) || tail.some((l) => R.promptRx.test(l))) e.input = true;
  }
  return e;
}


const CHECKS = {
  'stdin-wait'(w, r) {
    const e = w.at(-1);
    if (!e.timeout) return null;
    if (e.input) return { verdict: 'stuck', detail: `${e.sig} timed out waiting for input` };
    return r.grey?.anyTimeout ? { verdict: 'grey', detail: `${e.sig} timed out` } : null;
  },
  'same-error'(w, r) {
    const e = w.at(-1);
    if (e.ok) return null;
    const same = w.slice(-r.within).filter((x) => !x.ok && x.tool === e.tool && x.sig === e.sig && x.err === e.err);
    const n = same.length;
    const detail = `${e.sig} failed ${n} times in the last ${r.within} calls: ${e.err}`;
    if (n >= r.count) return { verdict: 'stuck', detail };
    const g = r.grey;
    if (g && n >= g.count && (!g.differentArgs || new Set(same.map((x) => x.args)).size > 1)) return { verdict: 'grey', detail };
    return null;
  },
  'edit-thrash'(w, r) {
    const e = w.at(-1);
    if (e.kind !== 'edit') return null;
    let edits = 0;
    let fails = 0;
    let failsAfterEdit = 0;
    for (let i = w.length - 1; i >= 0; i--) {
      const x = w[i];
      if (x.kind === 'check') {
        if (x.ok) break;
        fails++;
      } else if (x.kind === 'edit' && x.sig === e.sig) {
        edits++;
        failsAfterEdit = fails;
      }
    }
    if (failsAfterEdit < r.failedChecks) return null;
    const detail = `${e.sig} edited ${edits} times with ${failsAfterEdit} failing checks between`;
    if (edits >= r.edits) return { verdict: 'stuck', detail };
    return r.grey && edits >= r.grey.edits ? { verdict: 'grey', detail } : null;
  },
  'no-progress'(w, r, ctx) {
    if (r.workerOnly && !ctx.worker) return null;
    let n = 0;
    for (let i = w.length - 1; i >= 0 && w[i].kind === 'read'; i--) n++;
    const detail = `${n} read-only calls in a row with no edit or test run`;
    if (n >= r.calls) return { verdict: 'stuck', detail };
    const g = r.grey;
    if (g && n >= g.calls && !(g.exceptKinds ?? []).includes(ctx.kind)) return { verdict: 'grey', detail };
    return null;
  },
};

export function evaluate(window, rules = defaultRules(), ctx = {}) {
  let grey = null;
  if (Array.isArray(window) && window.length) {
    for (const r of rules.rules) {
      const hit = CHECKS[r.id]?.(window, r, ctx);
      if (hit?.verdict === 'stuck') return { verdict: 'stuck', rule: r.id, detail: hit.detail };
      if (hit && !grey) grey = { verdict: 'grey', rule: r.id, detail: hit.detail };
    }
  }
  return grey ?? { verdict: null, rule: null, detail: null };
}


const safe = (s) => String(s).replace(/[^\w.-]/g, '_').replace(/^\.+/, '_').slice(0, 60).toLowerCase();

export const agentKey = (input) => (input?.agent_id ? String(input.agent_id) : 'main');

export function loopFile(root, session, agent) {
  const h = createHash('sha1').update(`${session}\0${agent}`).digest('hex').slice(0, 8);
  return join(root, 'state', 'loops', `${safe(session)}-${safe(agent)}-${h}.json`);
}

function readWindow(file) {
  try {
    const w = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(w?.calls) ? w : { calls: [] };
  } catch {
    return { calls: [] };
  }
}

const STOP_RECENT_MS = 30 * 60_000;
const PRUNE_MS = 7 * 86_400_000;
const STOP_MAX_PARSE = 200;
export function loopStop(root, agent, { redirects = 2, now = Date.now() } = {}) {
  if (!agent || agent === 'main') return null;
  const dir = join(root, 'state', 'loops');
  let names;
  try {
    names = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return null;
  }
  const recent = [];
  for (const f of names) {
    let m;
    try {
      m = statSync(join(dir, f)).mtimeMs;
    } catch {
      continue;
    }
    if (now - m > PRUNE_MS) rmSync(join(dir, f), { force: true });
    else if (!f.endsWith('.check.json') && now - m <= STOP_RECENT_MS) recent.push({ f, m });
  }
  recent.sort((a, b) => b.m - a.m);
  for (const { f } of recent.slice(0, STOP_MAX_PARSE)) {
    const s = readJson(join(dir, f));
    const v = s?.verdict;
    if (s?.agent !== agent || s.worker !== true || v?.verdict !== 'stuck' || !(now - v.at <= STOP_RECENT_MS)) continue;
    const r = s.redirects?.[v.rule];
    if ((r?.n ?? 0) >= redirects && v.at > r.at) return { rule: v.rule, redirects: r.n, detail: v.detail, session: s.session };
  }
  return null;
}

export function track(input, { root, rules = defaultRules(), now = Date.now(), ctx } = {}) {
  if (!isObj(input)) throw new TypeError('hook input is not an object');
  if (!input.session_id) throw new TypeError('hook input has no session_id');
  if (!root) throw new TypeError('no data root');
  const agent = agentKey(input);
  const worker = agent !== 'main';
  const file = loopFile(root, input.session_id, agent);
  const prev = readWindow(file);
  const entry = toEntry(input, rules, now);
  const calls = [...prev.calls, entry].slice(-rules.window);
  const result = evaluate(calls, rules, { worker, ...ctx });
  const state = {
    v: 1,
    session: String(input.session_id),
    agent,
    worker,
    ...(input.agent_type ? { agentType: String(input.agent_type) } : {}),
    ...(typeof input.cwd === 'string' && input.cwd ? { cwd: input.cwd } : {}),
    calls,
    verdict: result.verdict ? { ...result, at: now } : null,
    redirects: prev.redirects ?? {},
    checks: prev.checks ?? {},
    conventions: prev.conventions ?? {},
  };
  writeState(file, state);
  return { file, entry, result, state };
}

function writeState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}


const CONV_TTL_MS = 60_000;
const CONV_MAX = 600;
const REGEX_MAX = 200;

async function triggeredList(root, state, now) {
  const f = join(root, 'state', 'conventions-cache.json');
  const key = `${state.cwd ?? ''}\0${state.session}`;
  const cache = readJson(f) ?? {};
  const fresh = Object.fromEntries(Object.entries(cache).filter(([, v]) => now - v.at < CONV_TTL_MS));
  if (fresh[key]) return fresh[key].list;
  const { tiersFor, triggeredConventions } = await import('./knowledge.mjs');
  const list = await withHome(root, async () => triggeredConventions(tiersFor({ cwd: state.cwd, sessionId: state.session })));
  try {
    writeState(f, { ...fresh, [key]: { at: now, list } });
  } catch { }
  return list;
}

const NESTED_QUANT = /\((?:[^()\\]|\\.)*[+*?}](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d*,\d*\})/;
export function triggerRegex(t) {
  const m = /^\/(.+)\/([a-z]*)$/s.exec(String(t));
  if (!m || m[1].length > REGEX_MAX || NESTED_QUANT.test(m[1])) return null;
  try {
    return new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i');
  } catch {
    return null;
  }
}

const triggerHit = (t, text) => {
  const rx = triggerRegex(t);
  return rx ? rx.test(text) : text.toLowerCase().includes(String(t).toLowerCase());
};

export async function conventionFor(entry, { root, state, now = Date.now() } = {}) {
  if (!entry || entry.ok !== false || !root || !state) return null;
  try {
    const hit = (await triggeredList(root, state, now)).find((c) => !state.conventions?.[c.ref]
      && c.triggers.some((t) => triggerHit(t, entry.err ?? '') || triggerHit(t, entry.sig ?? '')));
    if (!hit) return null;
    const { tiersFor, conventionBody } = await import('./knowledge.mjs');
    const body = await withHome(root, async () => conventionBody(hit.ref, tiersFor({ cwd: state.cwd, sessionId: state.session })));
    if (body === null) return null;
    (state.conventions ??= {})[hit.ref] = true;
    return String(body).slice(0, CONV_MAX);
  } catch {
    return null;
  }
}

const fill = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

export function redirectText(ruleId, calls, rules, detail, conv = null) {
  const r = rules.rules.find((x) => x.id === ruleId);
  if (!r?.redirect) return null;
  const e = calls.at(-1) ?? {};
  const n = ruleId === 'same-error' ? calls.slice(-r.within).filter((x) => !x.ok && x.tool === e.tool && x.sig === e.sig && x.err === e.err).length : '';
  return fill(r.redirect, { error: e.err, sig: e.sig, n, within: r.within, detail, convention: conv ? `Convention: ${conv} ` : '' });
}

const checkFile = (file) => file.replace(/\.json$/, '.check.json');
const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

export function takeHaiku(root, key, now, rules = defaultRules()) {
  const f = join(root, 'state', 'loop-llm.json');
  const c = readJson(f) ?? {};
  const day = new Date(now).toISOString().slice(0, 10);
  const per = rules.check.haikuPerAgentMs;
  const agents = Object.fromEntries(Object.entries(c.agents ?? {}).filter(([, t]) => now - t < per));
  const n = c.day === day ? c.n ?? 0 : 0;
  if (agents[key] != null) throw new Error('haiku limit: one call per agent per 10 minutes');
  if (n >= rules.check.haikuPerDay) throw new Error(`haiku limit: ${rules.check.haikuPerDay} calls per day`);
  mkdirSync(dirname(f), { recursive: true });
  writeState(f, { day, n: n + 1, agents: { ...agents, [key]: now } });
}

export function checkState({ calls, rule, detail, tier = null, task = null }, rules = defaultRules()) {
  const r = rules.rules.find((x) => x.id === rule);
  return {
    tier,
    task,
    rule: { id: rule, why: r?.why ?? null, detail },
    calls: calls.slice(-rules.check.calls).map(({ tool, sig, ok, kind, err }) => ({ tool, sig, ok, kind, ...(err && { err }) })),
  };
}

export async function checkLoop({ root, session, agent, calls, rule, detail, tier, task, cwd, now = Date.now(), env, backends, workspace, rules = defaultRules() }) {
  const { decide } = await import('./decide.mjs');
  const baseLlm = backends?.llm ?? (await import('./backends/llm.mjs')).ask;
  const guarded = { ...backends, llm: (a) => (takeHaiku(root, `${session}\0${agent}`, now, rules), baseLlm(a)) };
  return decide({
    point: 'loop.check',
    input: checkState({ calls, rule, detail, tier, task }, rules),
    inSession: false,
    backends: guarded,
    env,
    workspace,
    cwd,
    sessionId: session,
  });
}

async function withHome(root, fn) {
  const prev = process.env.CX_HOME;
  process.env.CX_HOME = root;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.CX_HOME;
    else process.env.CX_HOME = prev;
  }
}

const SAFE_ID = /^[\w.-]+$/;
const sessionState = (root, session) => (SAFE_ID.test(String(session)) ? readJson(join(root, 'state', 'sessions', `${session}.json`)) : null);

export async function taskOf(root, session) {
  try {
    const spec = sessionState(root, session)?.spec;
    if (!spec) return {};
    const { readTickets } = await import('./topic.mjs');
    const running = readTickets(spec).filter((r) => /^running\b/i.test(r.status));
    return running.length === 1 ? { tier: running[0].tier || null, task: running[0].task || null } : {};
  } catch {
    return {};
  }
}

export async function runCheck({ root, session, agent, now = Date.now(), env, backends, rules = defaultRules() }) {
  const file = loopFile(root, session, agent);
  const state = readWindow(file);
  const hit = evaluate(state.calls, rules, { worker: agent !== 'main' });
  const out = { at: now, rule: hit.rule, settled: false, label: null };
  if (hit.verdict) {
    const { tier, task } = await taskOf(root, session);
    const r = await withHome(root, () => checkLoop({ root, session, agent, calls: state.calls, rule: hit.rule, detail: hit.detail, tier, task, cwd: state.cwd, now, env, backends, rules }));
    Object.assign(out, { settled: !!r.settled, label: r.label ?? null, id: r.id, mode: r.mode, detail: hit.detail, text: redirectText(hit.rule, state.calls, rules, hit.detail) });
  }
  writeState(checkFile(file), out);
  return out;
}

async function logRedirect(ev, { root, cwd }) {
  try {
    const spec = sessionState(root, ev.session)?.spec;
    let file = spec ? join(spec, 'ledger.jsonl') : null;
    if (!file) {
      const { resolveProject } = await import('./project.mjs');
      const ws = (await withHome(root, async () => resolveProject({ cwd, sessionId: ev.session })))?.path;
      if (ws) file = join(ws, 'ledger', 'events.jsonl');
    }
    if (file) (await import('./ledger.mjs')).append(file, { type: 'loop.redirect', ...ev });
  } catch { }
}

const CHILD = fileURLToPath(new URL('../hooks/loop.mjs', import.meta.url));

export async function react(tracked, opts = {}) {
  const { state, file } = tracked;
  const last = state.calls.at(-1);
  const conv = last?.ok === false ? await conventionFor(last, { root: opts.root, state, now: opts.now }) : null;
  const used = { conv: false };
  const text = await ruleReact(tracked, opts, conv, used);
  if (!conv) return text;
  if (text && used.conv) return text;
  try {
    writeState(file, state);
  } catch (e) {
    opts.onError?.(e);
  }
  return text ? `${text} Convention: ${conv}` : `CX convention: ${conv}`;
}

async function ruleReact(tracked, { root, rules = defaultRules(), now = Date.now(), spawnFn = spawn } = {}, conv, used) {
  const { state, result, file } = tracked;
  const every = rules.redirectEveryMs;
  const due = (rule) => now - (state.redirects[rule]?.at ?? -Infinity) >= every;
  let rule = null;
  let text = null;
  let id = null;
  if (result.verdict === 'stuck') {
    if (!due(result.rule)) return null;
    rule = result.rule;
    text = redirectText(rule, state.calls, rules, result.detail, conv);
    used.conv = !!text;
  } else {
    const c = Object.keys(state.checks).length ? readJson(checkFile(file)) : null;
    if (c?.settled && c.label === 'stuck' && c.mode === 'on' && c.text && now - c.at < every && c.at > (state.redirects[c.rule]?.at ?? -Infinity) && due(c.rule)) {
      ({ rule, text } = c);
      id = c.id ?? null;
    }
  }
  if (!text) {
    if (result.verdict === 'grey' && now - (state.checks[result.rule] ?? -Infinity) >= every) {
      state.checks[result.rule] = now;
      writeState(file, state);
      try {
        const child = spawnFn(process.execPath, [CHILD, '--check', root, state.session, state.agent], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          cwd: homedir(),
          env: { ...process.env, CX_HOME: root },
        });
        child?.on?.('error', () => {});
        child?.unref?.();
      } catch { }
    }
    return null;
  }
  state.redirects[rule] = { at: now, n: (state.redirects[rule]?.n ?? 0) + 1 };
  writeState(file, state);
  const failed = state.calls.at(-1);
  await logRedirect({ rule, agent: state.agent, decision: id, session: state.session, ...(failed?.ok === false ? { err: failed.err, sig: failed.sig } : {}) }, { root, cwd: state.cwd });
  return text;
}
