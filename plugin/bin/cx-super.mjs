import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardLines, boardModel } from '../lib/boardView.mjs';
import { cxHome } from '../lib/paths.mjs';
import { autostartOn, ensureServer } from '../lib/server-start.mjs';

const TIMEOUT_MS = 30_000;
const BOOL_FLAGS = new Set(['worktree', 'linked', 'status']);
const FROM_OPS = new Set(['super-ask', 'send', 'session-cmd', 'session-clear']);
const TERMINAL_OPS = new Set(['super-ask', 'super-requests', 'super-answer', 'super-cancel', 'super-move', 'board', 'learn', 'watchdog-status', 'watchdog-tick', 'watchdog-pause', 'watchdog-resume']);
const USAGE = [
  'cx-super ask <message> [--topic <topic id>]',
  'cx-super requests',
  'cx-super request answer <request id> <project>',
  'cx-super request cancel <request id>',
  'cx-super request move <request id> <topic id>',
  'cx-super board [--json]',
  'cx-super learn [--json]',
  'cx-super start-session --cwd <abs dir> --prompt <text> [--model <m>] [--effort <e>] [--worktree] [--title <t>]',
  'cx-super send <session id> <text>',
  'cx-super list [--linked]',
  'cx-super status <session id>',
  'cx-super progress <session id>',
  'cx-super pending',
  'cx-super answer <session id> <request id> permission --decision once|always|deny [--reason <t>]',
  'cx-super answer <session id> <request id> question --answers \'<json object>\'',
  'cx-super answer <session id> <request id> plan --decision approve|keep [--mode acceptEdits|default] [--feedback <t>]',
  'cx-super session cmd <session id> </command>',
  'cx-super session clear <session id> [--then <prompt>] | --status',
  'cx-super session close --spec <spec id>',
  'cx-super sessions view [set --json <partial view> | reset]',
  'cx-super section create <name> | rename <section id> <name> | delete <section id> | move <session id> <section id> | remove <session id>',
  'cx-super watchdog status|tick|pause|resume',
].join('\n');

class CliError extends Error {
  constructor(code, exit, message) {
    super(message);
    this.code = code;
    this.exit = exit;
  }
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { pos.push(argv[i]); continue; }
    const k = argv[i].slice(2);
    if (BOOL_FLAGS.has(k) || (k === 'json' && (pos[0] === 'board' || pos[0] === 'learn'))) flags[k] = true;
    else if (i + 1 < argv.length) flags[k] = argv[++i];
    else throw new CliError('usage', 2, `--${k} needs a value`);
  }
  return { pos, flags };
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

export function readBridgeInfo(env = process.env) {
  const home = env.CX_HOME ? env.CX_HOME : cxHome();
  let v;
  try {
    v = JSON.parse(readFileSync(join(home, 'app', 'bridge.json'), 'utf8'));
  } catch {
    return null;
  }
  if (typeof v?.path !== 'string' || typeof v.token !== 'string' || typeof v.pid !== 'number') return null;
  return pidAlive(v.pid) ? v : null;
}

const notRunning = (why) => new CliError('app_not_running', 3, `cx server is not running (${why}). Start the CX app, or set CX_SERVER_AUTOSTART=on (/cx:setup), then retry.`);

function buildRequest({ pos, flags }) {
  const [cmd, a, b] = pos;
  switch (cmd) {
    case 'start-session': {
      if (!flags.cwd || !flags.prompt) throw new CliError('usage', 2, 'start-session needs --cwd and --prompt');
      const args = { cwd: flags.cwd, prompt: flags.prompt };
      for (const k of ['model', 'effort', 'title']) if (flags[k] !== undefined) args[k] = flags[k];
      if (flags.worktree) args.worktree = true;
      return { op: 'start-session', args };
    }
    case 'send':
      if (!a || b === undefined) throw new CliError('usage', 2, 'send needs <session id> <text>');
      return { op: 'send', args: { target: a, text: pos.slice(2).join(' ') } };
    case 'list':
      return { op: 'list', args: flags.linked ? { linked: true } : {} };
    case 'status':
      if (!a) throw new CliError('usage', 2, 'status needs <session id>');
      return { op: 'status', args: { target: a } };
    case 'progress':
      if (!a) throw new CliError('usage', 2, 'progress needs <session id>');
      return { op: 'progress', args: { target: a } };
    case 'pending':
      return { op: 'pending', args: {} };
    case 'ask':
      if (!a || b !== undefined) throw new CliError('usage', 2, 'ask needs one <message> (quote it)');
      return { op: 'super-ask', args: { message: a, ...(flags.topic !== undefined && { topic: flags.topic }) } };
    case 'request': {
      const c = pos[3];
      if (a === 'answer') {
        if (!b || !c || pos.length > 4) throw new CliError('usage', 2, 'request answer needs <request id> <project>');
        return { op: 'super-answer', args: { request: b, project: c } };
      }
      if (a === 'cancel') {
        if (!b || c !== undefined) throw new CliError('usage', 2, 'request cancel needs <request id>');
        return { op: 'super-cancel', args: { request: b } };
      }
      if (a === 'move') {
        if (!b || !c || pos.length > 4) throw new CliError('usage', 2, 'request move needs <request id> <topic id>');
        return { op: 'super-move', args: { request: b, to: c } };
      }
      throw new CliError('usage', 2, `unknown request command${a ? ': ' + a : ''}`);
    }
    case 'requests':
      if (a !== undefined) throw new CliError('usage', 2, 'requests takes no argument');
      return { op: 'super-requests', args: {} };
    case 'board':
      if (a !== undefined) throw new CliError('usage', 2, 'board takes no argument');
      return { op: 'board', args: {} };
    case 'learn':
      if (a !== undefined) throw new CliError('usage', 2, 'learn takes no argument');
      return { op: 'learn', args: {} };
    case 'watchdog':
      if (!['status', 'tick', 'pause', 'resume'].includes(a) || b !== undefined) throw new CliError('usage', 2, 'watchdog needs status|tick|pause|resume');
      return { op: `watchdog-${a}`, args: {} };
    case 'answer':
      return answerRequest(pos.slice(1), flags);
    case 'session':
      if (a === 'cmd') {
        if (!b || !pos[3]) throw new CliError('usage', 2, 'session cmd needs <session id> <command>');
        const command = pos.slice(3).join(' ').trim();
        return { op: 'session-cmd', args: { target: b, command: command.startsWith('/') ? command : '/' + command } };
      }
      if (a === 'clear') {
        if (!b) throw new CliError('usage', 2, 'session clear needs <session id>');
        if (flags.status && flags.then !== undefined) throw new CliError('usage', 2, 'session clear takes --status or --then, not both');
        if (flags.then !== undefined && !flags.then.trim()) throw new CliError('usage', 2, 'session clear --then needs a prompt');
        if (flags.status) return { op: 'session-clear-status', args: { target: b } };
        return { op: 'session-clear', args: { target: b, ...(flags.then !== undefined && { then: flags.then }) } };
      }
      if (a === 'close') {
        if (!flags.spec) throw new CliError('usage', 2, 'session close needs --spec <spec id>');
        return { op: 'session-close', args: { spec: flags.spec } };
      }
      throw new CliError('usage', 2, `unknown session command${a ? ': ' + a : ''}`);
    case 'sessions':
      if (a !== 'view') throw new CliError('usage', 2, `unknown sessions command${a ? ': ' + a : ''}`);
      if (b === undefined) return { op: 'sessions-view', args: {} };
      if (b === 'reset') return { op: 'sessions-view-reset', args: {} };
      if (b === 'set') {
        let view;
        try {
          view = JSON.parse(flags.json ?? '');
        } catch {
          throw new CliError('usage', 2, 'sessions view set needs --json <object>');
        }
        return { op: 'sessions-view-set', args: { view } };
      }
      throw new CliError('usage', 2, `unknown sessions view command: ${b}`);
    case 'section': {
      const name = pos.slice(a === 'create' ? 2 : 3).join(' ').trim();
      if (a === 'create') {
        if (!name) throw new CliError('usage', 2, 'section create needs <name>');
        return { op: 'section-create', args: { name } };
      }
      if (a === 'rename') {
        if (!pos[2] || !name) throw new CliError('usage', 2, 'section rename needs <section id> <name>');
        return { op: 'section-rename', args: { id: pos[2], name } };
      }
      if (a === 'delete') {
        if (!pos[2]) throw new CliError('usage', 2, 'section delete needs <section id>');
        return { op: 'section-delete', args: { id: pos[2] } };
      }
      if (a === 'move') {
        if (!pos[2] || !pos[3]) throw new CliError('usage', 2, 'section move needs <session id> <section id>');
        return { op: 'section-move', args: { sessionId: pos[2], sectionId: pos[3] } };
      }
      if (a === 'remove') {
        if (!pos[2]) throw new CliError('usage', 2, 'section remove needs <session id>');
        return { op: 'section-remove', args: { sessionId: pos[2] } };
      }
      throw new CliError('usage', 2, `unknown section command${a ? ': ' + a : ''}`);
    }
    default:
      throw new CliError('usage', 2, `unknown command${cmd ? ': ' + cmd : ''}`);
  }
}

function answerRequest([target, requestId, kind], flags) {
  const need = (what) => new CliError('usage', 2, `answer ${kind} needs ${what}`);
  if (!target || !requestId || !kind) throw new CliError('usage', 2, 'answer needs <session id> <request id> permission|question|plan');
  const args = { target, requestId, kind };
  if (kind === 'permission') {
    if (!['once', 'always', 'deny'].includes(flags.decision)) throw need('--decision once|always|deny');
    args.decision = flags.decision;
    if (flags.reason !== undefined) args.reason = flags.reason;
  } else if (kind === 'question') {
    let answers;
    try {
      answers = JSON.parse(flags.answers ?? '');
    } catch {
      throw need('--answers <json object>');
    }
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw need('--answers <json object>');
    args.answers = answers;
  } else if (kind === 'plan') {
    if (!['approve', 'keep'].includes(flags.decision)) throw need('--decision approve|keep');
    args.decision = flags.decision;
    if (flags.mode !== undefined) {
      if (flags.decision !== 'approve' || !['acceptEdits', 'default'].includes(flags.mode)) throw need('--decision approve with --mode acceptEdits|default');
      args.approveMode = flags.mode;
    }
    if (flags.feedback !== undefined) args.feedback = flags.feedback;
  } else {
    throw new CliError('usage', 2, `unknown answer kind${kind ? ': ' + kind : ''}`);
  }
  return { op: 'answer', args };
}

function roundTrip(info, req, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let buf = '';
    let done = false;
    const sock = connect(info.path);
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      sock.destroy();
      fn(v);
    };
    sock.setEncoding('utf8');
    sock.setTimeout(timeoutMs, () => finish(reject, new CliError('timeout', 1, 'CX app did not answer in time')));
    sock.on('connect', () => sock.write(JSON.stringify({ id: 1, token: info.token, ...req }) + '\n'));
    sock.on('data', (c) => {
      buf += c;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      try {
        finish(resolve, JSON.parse(buf.slice(0, i)));
      } catch {
        finish(reject, new CliError('bad_response', 1, 'CX app sent an invalid response'));
      }
    });
    sock.on('error', (e) => finish(reject, notRunning(e.code || e.message)));
    sock.on('close', () => finish(reject, new CliError('closed', 1, 'CX app closed the connection without a response')));
  });
}

const FROM_ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;

function topicOfSession(env, session) {
  if (!FROM_ID_RE.test(session)) return '';
  const home = env.CX_HOME ? env.CX_HOME : cxHome();
  try {
    const spec = JSON.parse(readFileSync(join(home, 'state', 'sessions', `${session}.json`), 'utf8'))?.spec;
    if (typeof spec !== 'string') return '';
    const id = spec.split(/[\\/]/).filter(Boolean).pop() ?? '';
    return FROM_ID_RE.test(id) ? id : '';
  } catch {
    return '';
  }
}

function logEnsure(res, log) {
  if (res?.upgraded === true) log(`cx-super: upgraded cx-server ${res.from} -> ${res.to}`);
  else if (res?.upgraded === false && Array.isArray(res.busy) && res.busy.length) log(`cx-super: cx-server upgrade waits: busy ${res.busy.join(' ')}`);
  else if (res?.started === true) log(`cx-super: started cx-server in ${res.ms} ms`);
}

async function ensureOnce(ensure, env, log) {
  try {
    logEnsure(await ensure({ env }), log);
  } catch (e) {
    throw notRunning(e?.message ?? String(e));
  }
}

const stderrLine = (line) => process.stderr.write(line + '\n');

export async function run(argv, env = process.env, { timeoutMs, autostart = true, ensure = ensureServer, log = stderrLine } = {}) {
  const parsed = parseArgs(argv);
  const { op, args } = buildRequest(parsed);
  if (FROM_OPS.has(op)) {
    const session = env.CLAUDE_CODE_SESSION_ID || '';
    args.from = { session, topic: topicOfSession(env, session) };
    if (op === 'super-ask') args.from.cwd = process.cwd();
  }
  const caller = parsed.flags.caller || env.CLAUDE_CODE_SESSION_ID || (TERMINAL_OPS.has(op) ? 'terminal' : '');
  if (!caller) throw new CliError('no_caller', 2, 'no session id: CLAUDE_CODE_SESSION_ID is not set (or pass --caller <id>)');
  const auto = autostart && autostartOn(env);
  if (auto) await ensureOnce(ensure, env, log);
  let info = readBridgeInfo(env);
  if (!info) throw notRunning('no live bridge.json');
  let res;
  try {
    res = await roundTrip(info, { caller, op, args }, timeoutMs);
  } catch (e) {
    if (!auto || e?.code !== 'app_not_running') throw e;
    await ensureOnce(ensure, env, log);
    info = readBridgeInfo(env);
    if (!info) throw notRunning('no live bridge.json');
    res = await roundTrip(info, { caller, op, args }, timeoutMs);
  }
  if (!res.ok && op !== 'super-ask' && args.from && res.error?.code === 'bad_request' && res.error.message === 'unknown args field: from') {
    const { from, ...rest } = args;
    res = await roundTrip(info, { caller, op, args: rest }, timeoutMs);
  }
  if (!res.ok && op === 'super-ask' && res.error?.code === 'bad_request' && res.error.message === 'unknown from field: cwd') {
    const { cwd, ...from } = args.from;
    res = await roundTrip(info, { caller, op, args: { ...args, from } }, timeoutMs);
  }
  if (!res.ok) throw new CliError(res.error?.code ?? 'failed', 1, res.error?.message ?? 'request failed');
  return { ok: true, result: res.result };
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const res = await run(argv);
    if (argv[0] === 'board' && !argv.includes('--json')) {
      const width = Math.max(40, Math.min(process.stdout.columns || 100, 160));
      process.stdout.write(boardLines(boardModel(res.result?.board ?? {}), width).map((l) => l.text).join('\n') + '\n');
      return;
    }
    if (argv[0] === 'learn' && !argv.includes('--json')) {
      process.stdout.write((res.result?.lines ?? []).join('\n') + '\n');
      return;
    }
    process.stdout.write(JSON.stringify(res) + '\n');
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    process.stdout.write(JSON.stringify({ ok: false, error: { code: e.code, message: e.message } }) + '\n');
    process.stderr.write(`cx-super: ${e.message}\n` + (e.exit === 2 ? USAGE + '\n' : ''));
    process.exitCode = e.exit;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
