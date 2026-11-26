import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { append } from '../lib/ledger.mjs';
import { cxHome, isInside, normPath, samePath } from '../lib/paths.mjs';
import { scrub } from '../lib/scrub.mjs';
import { readSession, resolveProject } from '../lib/project.mjs';
import { awayState, permissionDenied, recordDenied, unattended } from '../lib/away.mjs';

const WIN = process.platform === 'win32';
const MAX_SCRUB = 200_000;
const ALL = '*all*';
const SENSITIVE = { id: 'egress.sensitive', category: 'egress', why: 'outbound call carries customer, contact or secret data' };

export function loadRules(file = new URL('../catalog/guard-rules.json', import.meta.url)) {
  const r = JSON.parse(readFileSync(file, 'utf8'));
  return {
    ...r,
    net: new RegExp(r.netCommands, 'i'),
    allowTools: r.egressAllowTools.map((s) => new RegExp(s)),
    verbs: new Set(r.mcpSendVerbs),
    rules: r.rules.map((x) => ({ ...x, on: x.on ?? 'command', rx: new RegExp(x.re, x.flags ?? 'i') })),
  };
}


export function segments(src, ps) {
  const out = [];
  let seg = [];
  let cur = null;
  let heredoc = null;
  const word = () => {
    if (cur !== null) seg.push(cur);
    cur = null;
  };
  const end = () => {
    word();
    if (seg.length) out.push(seg);
    seg = [];
  };
  const n = src.length;
  for (let i = 0; i < n; i++) {
    const c = src[i];
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      const e = j < 0 ? n : j;
      cur = (cur ?? '') + src.slice(i + 1, e);
      i = e;
    } else if (c === '"') {
      let s = '';
      for (i++; i < n && src[i] !== '"'; i++) {
        if (!ps && src[i] === '\\' && '"\\$`'.includes(src[i + 1] ?? 'x')) i++;
        else if (ps && src[i] === '`' && i + 1 < n) i++;
        s += src[i];
      }
      cur = (cur ?? '') + s;
    } else if (c === (ps ? '`' : '\\') && i + 1 < n) {
      i++;
      if (src[i] === '\r' && src[i + 1] === '\n') i++;
      if (src[i] !== '\n') cur = (cur ?? '') + src[i];
    } else if ((c === '\n' && !heredoc) || c === ';' || c === '|' || c === '&' || (!ps && (c === '(' || c === ')' || c === '`'))) {
      end();
    } else if (c === '<' || c === '>') {
      if (cur !== null && /^(?:\d+|\*)$/.test(cur)) cur = null;
      word();
      let ops = c;
      while (i + 1 < n && '<>&'.includes(src[i + 1])) ops += src[++i];
      if (ops.endsWith('&')) {
        while (i + 1 < n && /[\d-]/.test(src[i + 1])) i++;
        continue;
      }
      while (i + 1 < n && (src[i + 1] === ' ' || src[i + 1] === '\t')) i++;
      const from = i + 1;
      const q = src[i + 1];
      if (q === '"' || q === "'") {
        const j = src.indexOf(q, i + 2);
        i = j < 0 ? n : j;
      } else while (i + 1 < n && !/[\s;|&<>()]/.test(src[i + 1])) i++;
      if (!ps && ops === '<<') heredoc = src.slice(from, i + 1).replace(/^-/, '').replace(/['"]/g, '');
    } else if (c === '\n' && heredoc) {
      end();
      const lines = src.slice(i + 1).split('\n');
      let skip = 0;
      for (const l of lines) {
        skip += l.length + 1;
        if (l.replace(/\r$/, '').trim() === heredoc) break;
      }
      i += skip - 1;
      heredoc = null;
    } else if (/\s/.test(c)) {
      word();
    } else if (c === '#' && cur === null) {
      const j = src.indexOf('\n', i);
      i = j < 0 ? n : j - 1;
    } else {
      cur = (cur ?? '') + c;
    }
  }
  end();
  return out;
}

const WRAPPERS = new Set(['sudo', 'doas', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'env', 'xargs', 'npx', 'bunx']);
const WRAP_VALUE = /^-(?:[IinPLdEsup]|-package)$/;
const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const ASSIGN = /^([A-Za-z_]\w*)=(.*)$/s;

const cmdName = (w) => basename(w.replace(/\\/g, '/')).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');

function parseSeg(words, st, ps) {
  if (!ps && words.every((w) => ASSIGN.test(w))) {
    for (const w of words) {
      const [, k, v] = ASSIGN.exec(w);
      st.vars[k.toLowerCase()] = v;
    }
    return null;
  }
  if (ps) {
    const m = words.length === 3 && words[1] === '=' ? /^\$(?:env:)?(\w+)$/i.exec(words[0])
      : words.length === 1 ? /^\$(?:env:)?(\w+)=(.+)$/i.exec(words[0]) : null;
    if (m) {
      st.vars[m[1].toLowerCase()] = m[2] ?? words[2];
      return null;
    }
  }
  let i = 0;
  for (;;) {
    const w = words[i];
    if (w === undefined) return null;
    if (!ps && ASSIGN.test(w)) {
      i++;
      continue;
    }
    if (!WRAPPERS.has(cmdName(w))) break;
    i++;
    while (words[i]?.startsWith('-')) i += WRAP_VALUE.test(words[i]) ? 2 : 1;
  }
  const cmd = cmdName(words[i]);
  let args = words.slice(i + 1);
  const seg = { cmd, args, ps, dir: st.cwd, vars: { ...st.vars } };
  if (cmd === 'git') {
    let j = 0;
    for (; j < args.length && args[j].startsWith('-'); j++) {
      if (args[j] === '-C' && args[j + 1] !== undefined) seg.dir = resolveArg(args[++j], seg);
      else if (args[j] === '-c') j++;
    }
    seg.args = args = args.slice(j);
  }
  seg.text = [cmd, ...args].join(' ');
  return seg;
}

function shellInner(cmd, args) {
  if (/^(?:bash|sh|zsh|dash|ksh)$/.test(cmd)) {
    const k = args.findIndex((a) => /^-[a-z]*c$/.test(a));
    return k >= 0 && args[k + 1] !== undefined ? { src: args[k + 1], ps: false } : null;
  }
  if (cmd === 'powershell' || cmd === 'pwsh') {
    const k = args.findIndex((a) => /^-(?:c|command)$/i.test(a));
    return k >= 0 ? { src: args.slice(k + 1).join(' '), ps: true } : null;
  }
  if (cmd === 'cmd') {
    const k = args.findIndex((a) => /^\/\/?[ck]$/i.test(a));
    return k >= 0 ? { src: args.slice(k + 1).join(' '), ps: true } : null;
  }
  return null;
}

function collect(src, ps, st, out, depth) {
  for (const words of segments(src, ps)) {
    const seg = parseSeg(words, st, ps);
    if (!seg) continue;
    if (CD.has(seg.cmd)) {
      const t = seg.args.find((a) => !a.startsWith('-'));
      if (t && t !== '-') st.cwd = resolveArg(t, seg);
      continue;
    }
    const inner = depth < 4 && shellInner(seg.cmd, seg.args);
    if (inner) collect(inner.src, inner.ps, st, out, depth + 1);
    else out.push(seg);
  }
}


function lookupVar(name, vars, dir) {
  const k = name.toLowerCase();
  if (vars[k] != null) return vars[k];
  if (k === 'home' || k === 'userprofile') return homedir();
  if (k === 'tmp' || k === 'temp' || k === 'tmpdir') return tmpdir();
  if (k === 'pwd') return dir ?? undefined;
  const e = WIN ? Object.keys(process.env).find((x) => x.toLowerCase() === k) : name;
  return e ? process.env[e] : undefined;
}

function resolveArg(p, { dir, vars }) {
  let bad = false;
  let s = p.replace(/^~(?=$|[\\/])/, homedir());
  s = s.replace(/\$\{(\w+)\}|\$env:(\w+)|\$(\w+)|%(\w+)%/gi, (m, a, b, c, d) => {
    const v = lookupVar(a ?? b ?? c ?? d, vars, dir);
    if (v == null || v === '') bad = true;
    return v ?? m;
  });
  if (bad || s.includes('$') || s.includes('`')) return null;
  if (WIN) {
    const m = /^\/(?:mnt\/)?([a-zA-Z])(?=\/|$)/.exec(s);
    if (m) s = `${m[1]}:${s.slice(m[0].length) || '/'}`;
    else if (/^\/tmp(?=\/|$)/.test(s)) s = tmpdir() + s.slice(4);
  }
  if (dir == null && !isAbsolute(s)) return null;
  return normPath(resolve(dir ?? sep, s));
}

const readText = (f) => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};

function gitInfo(dir, ctx) {
  if (!dir) return null;
  if (ctx.git.has(dir)) return ctx.git.get(dir);
  let info = null;
  for (let d = dir; ; d = dirname(d)) {
    const g = join(d, '.git');
    const st = statSync(g, { throwIfNoEntry: false });
    if (st) {
      let gitDir = g;
      if (st.isFile()) gitDir = resolve(d, (/gitdir:\s*(.+)/.exec(readText(g))?.[1] ?? '.git').trim());
      const common = resolve(gitDir, readText(join(gitDir, 'commondir')).trim() || '.');
      const branch = /^ref: refs\/heads\/(.+)$/m.exec(readText(join(gitDir, 'HEAD')))?.[1].trim() ?? null;
      const origin = /^ref: refs\/remotes\/origin\/(.+)$/m.exec(readText(join(common, 'refs', 'remotes', 'origin', 'HEAD')))?.[1].trim();
      info = { root: normPath(d), branch, defaults: new Set([...ctx.cfg.defaultBranches, ...(origin ? [origin] : [])]) };
      break;
    }
    if (dirname(d) === d) break;
  }
  ctx.git.set(dir, info);
  return info;
}

const inWorktree = (p) => normPath(p).split(sep).some((x) => x.toLowerCase() === '.cx-wt');

function deleteRoots(ctx) {
  if (ctx.roots) return ctx.roots;
  const out = [];
  const add = (p) => {
    if (p && dirname(p) !== p && !samePath(p, homedir())) out.push(normPath(p));
  };
  add(ctx.cwd);
  const parts = normPath(ctx.cwd).split(sep);
  const k = parts.findIndex((x) => x.toLowerCase() === '.cx-wt');
  if (k > 0 && parts[k + 1]) add(parts.slice(0, k + 2).join(sep));
  const g = gitInfo(ctx.cwd, ctx);
  if (g) {
    add(g.root);
    add(join(dirname(g.root), '.cx-wt', basename(g.root)));
  }
  add(ctx.ws());
  add(tmpdir());
  return (ctx.roots = out);
}

const hostOk = (h, cfg) => {
  const x = h.toLowerCase().replace(/^\[|\]$/g, '');
  return cfg.egressAllowHosts.some((p) => x === p || (p.startsWith('*.') && x.endsWith(p.slice(1))));
};

function pushInfo(seg, ctx) {
  const g = gitInfo(seg.dir, ctx);
  const opts = [];
  const pos = [];
  for (let i = 0; i < seg.args.length; i++) {
    const a = seg.args[i];
    if (a === '--') {
      pos.push(...seg.args.slice(i + 1));
      break;
    }
    if (a.startsWith('-')) {
      if (/^(?:-o|--push-option|--repo|--receive-pack|--exec)$/.test(a)) i++;
      opts.push(a);
    } else pos.push(a);
  }
  const refspecs = pos.slice(2);
  let force = opts.some((o) => /^--(?:force(?:-with-lease(?:=.*)?)?|mirror|delete)$/.test(o) || /^-[a-zA-Z]*[fd][a-zA-Z]*$/.test(o));
  let targets = [];
  if (opts.some((o) => /^--(?:all|mirror|branches)$/.test(o))) targets = [ALL];
  else if (!refspecs.length) targets = opts.includes('--tags') || !g?.branch ? [] : [g.branch];
  for (const r of refspecs) {
    if (r.startsWith('+')) force = true;
    const [src, dst] = r.replace(/^\+/, '').split(':');
    if (dst !== undefined && !src) force = true;
    const t = (dst || src) === 'HEAD' ? g?.branch : dst || src;
    if (t) targets.push(t.replace(/^refs\/heads\//, ''));
  }
  return { targets, force, defaults: g?.defaults ?? new Set(ctx.cfg.defaultBranches) };
}


const PS_DEL = new Set(['remove-item', 'ri', 'del', 'erase', 'rmdir', 'rd']);
const RECURSIVE = (a, cmd) => /^-[rRfidvI]*[rR][rRfidvI]*$/.test(a) || a === '--recursive' || /^-rec/i.test(a)
  || (PS_DEL.has(cmd) && /^\/s$/i.test(a));

const CHECKS = {
  deleteOutside(seg, ctx) {
    const { cmd, args } = seg;
    let rec = cmd === 'find' || cmd === 'rimraf';
    let paths = [];
    if (cmd === 'find') {
      for (const a of args) {
        if (/^[-(!]/.test(a)) break;
        paths.push(a);
      }
      if (!paths.length) paths = ['.'];
    } else {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
          paths.push(...args.slice(i + 1));
          break;
        }
        if (RECURSIVE(a, cmd)) rec = true;
        else if (/^-(?:path|literalpath|lp|pspath)$/i.test(a)) paths.push(args[++i] ?? '');
        else if (/^-(?:filter|include|exclude|erroraction|ea|credential|stream|warningaction|wa)$/i.test(a)) i++;
        else if (a.startsWith('-') || (PS_DEL.has(cmd) && /^\/[a-z]$/i.test(a))) continue;
        else paths.push(a);
      }
      if (seg.ps) paths = paths.flatMap((p) => p.split(','));
    }
    if (!rec) return false;
    const roots = deleteRoots(ctx);
    return paths.filter(Boolean).some((p) => {
      const r = resolveArg(p, seg);
      return !r || !roots.some((root) => isInside(r, root) && !samePath(r, root));
    });
  },
  repoOutside(seg, ctx) {
    const root = gitInfo(seg.dir, ctx)?.root ?? seg.dir;
    if (!root) return true;
    const ws = ctx.ws();
    return !(inWorktree(root) || (ws && isInside(root, ws)));
  },
  onDefaultBranch(seg, ctx) {
    const g = gitInfo(seg.dir, ctx);
    return !!g?.branch && g.defaults.has(g.branch);
  },
  pushToDefault(seg, ctx) {
    const { targets, defaults } = pushInfo(seg, ctx);
    return targets.some((t) => t === ALL || defaults.has(t));
  },
  forcePushOutside(seg, ctx) {
    const { targets, force } = pushInfo(seg, ctx);
    return force && (!targets.length || targets.some((t) => !t.startsWith('cx/')));
  },
  uploadOutside(seg, ctx) {
    const hosts = [];
    for (const a of seg.args) {
      const m = /^[a-z][\w+.-]*:\/\/(?:[^/@\s]*@)?(\[[^\]]+\]|[^/:?#\s]+)/i.exec(a);
      if (m) hosts.push(m[1]);
    }
    return !hosts.length || hosts.some((h) => !hostOk(h, ctx.cfg));
  },
  remoteDest(seg, ctx) {
    const pos = [];
    for (let i = 0; i < seg.args.length; i++) {
      const a = seg.args[i];
      if (/^-[PiocFlSJe]$|^--(?:rsh|exclude|include|filter)$/.test(a)) i++;
      else if (!a.startsWith('-')) pos.push(a);
    }
    const m = /^(?:(?:scp|rsync|sftp):\/\/(?:[^@/]*@)?([^/:]+)|(?:[^@/\\\s]+@)?(\[[^\]]+\]|[^:/\\\s]{2,}):)/i.exec(pos.at(-1) ?? '');
    return !!m && !hostOk(m[1] ?? m[2], ctx.cfg);
  },
  mcpSends(seg, ctx) {
    if (ctx.cfg.allowTools.some((rx) => rx.test(seg.tool))) return false;
    const part = seg.tool.split('__').slice(2).join('_');
    return part.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_\-\s.]+/).some((w) => ctx.cfg.verbs.has(w));
  },
};


function leaves(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) leaves(x, out);
  return out;
}

function sensitiveHits(text, ctx) {
  let sensitive;
  const ws = ctx.ws();
  if (ws) {
    try {
      sensitive = JSON.parse(readFileSync(join(ws, 'sensitive.json'), 'utf8'));
    } catch {}
  }
  const { counts } = scrub(text.slice(0, MAX_SCRUB).replace(/\bgit@/g, ''), { sensitive });
  return ctx.cfg.scrubHits.filter((k) => counts[k] > 0);
}

let RULES;

export function evaluate(input, cfg = (RULES ??= loadRules())) {
  const tool = String(input?.tool_name ?? '');
  const ti = input?.tool_input ?? {};
  let ws;
  const ctx = {
    cfg,
    cwd: normPath(input?.cwd || process.cwd()),
    git: new Map(),
    ws: () => {
      if (ws === undefined) {
        try {
          ws = resolveProject({ cwd: ctx.cwd, sessionId: input?.session_id })?.path ?? null;
        } catch {
          ws = null;
        }
      }
      return ws;
    },
  };
  const hits = new Map();
  const hit = (r, detail) => {
    if (!hits.has(r.id)) hits.set(r.id, { category: r.category, rule: r.id, why: r.why, ...(detail ? { detail } : {}) });
  };
  let outbound = '';
  if (tool === 'Bash' || tool === 'PowerShell') {
    const segs = [];
    collect(String(ti.command ?? ''), tool === 'PowerShell', { cwd: ctx.cwd, vars: {} }, segs, 0);
    for (const seg of segs) {
      for (const r of cfg.rules) {
        if (r.on === 'command' && r.rx.test(seg.text) && (!r.check || CHECKS[r.check](seg, ctx))) hit(r);
      }
      if (!cfg.net.test(seg.cmd)) continue;
      const remote = /^(?:ssh|scp|rsync|sftp)$/.test(seg.cmd);
      outbound += [seg.cmd, ...seg.args.map((a) => (remote ? a.replace(/^[^@\s/\\]+@/, '') : a))].join(' ') + '\n';
    }
  } else {
    for (const r of cfg.rules) {
      if (r.on === 'tool' && r.rx.test(tool) && (!r.check || CHECKS[r.check]({ tool }, ctx))) hit(r);
    }
    if (tool === 'WebFetch') outbound = String(ti.url ?? '');
    else if (tool === 'WebSearch') outbound = String(ti.query ?? '');
    else if (tool.startsWith('mcp__') && !cfg.allowTools.some((rx) => rx.test(tool))) outbound = leaves(ti).join('\n');
  }
  if (outbound) {
    const found = sensitiveHits(outbound, ctx);
    if (found.length) hit(SENSITIVE, found.join(','));
  }
  return { hits: [...hits.values()], ctx };
}

export const check = (input, cfg) => evaluate(input, cfg).hits;

export function reason(hits) {
  const parts = hits.map((h) => `${h.category} [${h.rule}] ${h.why}${h.detail ? ` (${h.detail})` : ''}`);
  return `cx guard: ${parts.join('; ')}. Guarded action, waits for you (GUARD-R1).`;
}


const INSTEAD_MERGE = 'Use `cx-git merge <dir> --repo <path>`: it merges when the definition of done holds and records the merge.';
const INSTEAD_COMMIT = 'Use `cx-git commit <dir> <task-id> --repo <path> --files <paths>`: it commits only the files of the task.';
const INSTEAD_REPORT = 'The worker report arrives in the completion notification; old detail: `cx-state recall <dir> <task-id>`.';
const READ_BLOCKED = /\/(?:subagents\/agent-[^/]*\.jsonl|tasks\/[^/]*\.output)$/;

function commitAll(args) {
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (/^(?:-m|-F|-c|-C|--message|--file|--author|--date)$/.test(a)) i++;
    else if (/^-[mFcC]./.test(a)) continue;
    else if (a === '--all' || /^-[a-zA-Z]*a[a-zA-Z]*$/.test(a)) return true;
  }
  return false;
}

function coordinatorRule(input) {
  const tool = String(input?.tool_name ?? '');
  const ti = input?.tool_input ?? {};
  if (tool === 'Read') {
    return READ_BLOCKED.test(String(ti.file_path ?? '').replace(/\\/g, '/'))
      ? { rule: 'coord.read-transcript', text: INSTEAD_REPORT, why: 'A worker transcript or background output file holds its whole run.' }
      : null;
  }
  if (tool !== 'Bash' && tool !== 'PowerShell') return null;
  const segs = [];
  collect(String(ti.command ?? ''), tool === 'PowerShell', { cwd: normPath(input?.cwd || process.cwd()), vars: {} }, segs, 0);
  for (const s of segs) {
    if (s.cmd === 'gh' && s.args[0] === 'pr' && s.args[1] === 'merge') return { rule: 'coord.pr-merge', text: INSTEAD_MERGE, why: 'A coordinator merges only through cx-git.' };
    if (s.cmd === 'git' && s.args[0] === 'add' && s.args.slice(1).some((a) => a === '-A' || a === '--all' || a === '.')) {
      return { rule: 'coord.git-add-all', text: INSTEAD_COMMIT, why: 'git add -A would stage other tasks work in progress.' };
    }
    if (s.cmd === 'git' && s.args[0] === 'commit' && commitAll(s.args)) return { rule: 'coord.git-commit-all', text: INSTEAD_COMMIT, why: 'git commit -a would commit other tasks work in progress.' };
  }
  return null;
}

const denial = (r) => ({
  rule: r.rule,
  output: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `cx guard [${r.rule}]: ${r.why} ${r.text}` } },
});

export function coordinatorDeny(input) {
  try {
    const id = input?.session_id;
    const st = id ? readSession(id) : null;
    if (st?.coordinator !== true || !st.spec) return null;
    const r = coordinatorRule(input);
    return r ? denial(r) : null;
  } catch {
    return null;
  }
}

const PR_VALUE = /^(?:-[tbFHalmprTR]|--(?:title|body|body-file|head|assignee|label|milestone|project|recover|reviewer|template|repo))$/;

function prBase(args) {
  let base = null;
  for (let i = 2; i < args.length; i++) {
    const a = args[i];
    if (a === '--base' || a === '-B') base = args[++i] ?? null;
    else if (a.startsWith('--base=')) base = a.slice(7);
    else if (/^-B./.test(a)) base = a.slice(2);
    else if (PR_VALUE.test(a)) i++;
  }
  return base;
}

function baseBranch(dir) {
  const r = spawnSync('git', ['-C', dir, 'config', '--get', 'cx.baseBranch'], { encoding: 'utf8', timeout: 1000, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

const NODE_MODULES_LINK = [
  /(?:^|[;{(|&\s])(?:new-item|ni)\s[^;|&]*?-(?:it|ty)\w*[:\s]\s*['"]?(?:junction|symboliclink)\b/i,
  /(?:^|[;&|(\s])mklink\s+\/[jd]\s/i,
  /(?:^|[;&|(\s])ln\s+(?:-[a-z]*s[a-z]*|--symbolic)\s/i,
];
const NODE_MODULES_TEXT = /node_modules['"]?[\\/]?['"]?(?=\s|$|[;&|)}])/i;

function linksNodeModules(cmd) {
  return NODE_MODULES_LINK.some((re) => re.test(cmd)) && NODE_MODULES_TEXT.test(cmd);
}

function alwaysRule(input) {
  const tool = String(input?.tool_name ?? '');
  if (tool !== 'Bash' && tool !== 'PowerShell') return null;
  if (linksNodeModules(String(input?.tool_input?.command ?? ''))) {
    return {
      rule: 'link.node-modules',
      why: 'A link to node_modules shares one dependency folder between worktrees; a later install or clean in either one breaks the other.',
      text: 'Run the install command of the Conventions in the worktree: `npm --prefix app ci` (and `npm ci` at the root).',
    };
  }
  const cwd = normPath(input?.cwd || process.cwd());
  const segs = [];
  collect(String(input?.tool_input?.command ?? ''), tool === 'PowerShell', { cwd, vars: {} }, segs, 0);
  for (const s of segs) {
    if ((s.cmd === 'taskkill' && s.args.some((a) => /^(?:\/\/?|-)im$/i.test(a)))
      || ((s.cmd === 'stop-process' || s.cmd === 'spps' || (s.ps && s.cmd === 'kill')) && s.args.some((a) => /^-n(?:a(?:me?)?)?(?::.*)?$/i.test(a)))) {
      return {
        rule: 'kill.by-name',
        why: 'Killing by image name ends every such process on the machine, other sessions included.',
        text: 'Kill by PID tree: `taskkill /PID <pid> /T /F` on the process you started.',
      };
    }
    if (input?.agent_id && s.cmd === 'git' && s.args[0] === 'stash' && s.args[1] !== 'list' && s.args[1] !== 'show') {
      return {
        rule: 'agent.git-stash',
        why: 'A subagent may share its worktree with other workers; git stash hides their uncommitted files.',
        text: 'Leave other files as they are; `git stash list` and `git stash show` stay allowed.',
      };
    }
    if (s.cmd !== 'gh') continue;
    let k = 0;
    while (s.args[k]?.startsWith('-')) k += /^(?:-R|--repo)$/.test(s.args[k]) ? 2 : 1;
    if (s.args[k] === 'pr' && s.args[k + 1] === 'create') {
      const want = baseBranch(s.dir ?? cwd);
      if (want && prBase(s.args.slice(k)) !== want) {
        return { rule: 'pr.base-branch', why: `Pull requests of this repo go into \`${want}\` (git config cx.baseBranch).`, text: `Run gh pr create with \`--base ${want}\`.` };
      }
    }
  }
  return null;
}

function ruleDeny(input) {
  try {
    const r = alwaysRule(input);
    return r ? denial(r) : null;
  } catch {
    return null;
  }
}

function denyFirst(input) {
  const d = coordinatorDeny(input) ?? ruleDeny(input);
  if (!d) return false;
  process.stdout.write(JSON.stringify(d.output));
  try {
    let ws = null;
    try {
      ws = resolveProject({ cwd: normPath(input?.cwd || process.cwd()), sessionId: input?.session_id })?.path ?? null;
    } catch {}
    append(join(ws ?? cxHome(), 'ledger', 'guard.jsonl'), { type: 'guard.deny', rule: d.rule, tool: String(input.tool_name) });
  } catch {}
  return true;
}

async function main() {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  const input = JSON.parse(raw);
  if (denyFirst(input)) return;
  if (input?.permission_mode === 'bypassPermissions') return;
  const { hits, ctx } = evaluate(input);
  if (!hits.length) return;
  const st = awayState(input?.session_id);
  const away = unattended(st);
  if (away) recordDenied(input?.session_id, input?.tool_name, input?.tool_input, 'guard');
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: away
      ? { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${reason(hits)} ${permissionDenied(st)}` }
      : { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason(hits) },
  }));
  const file = join(ctx.ws() ?? cxHome(), 'ledger', 'guard.jsonl');
  for (const h of hits) append(file, { type: 'guard', category: h.category, rule: h.rule, tool: String(input.tool_name) });
}

function isMain() {
  try {
    const a = realpathSync(process.argv[1]);
    const b = fileURLToPath(import.meta.url);
    return WIN ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isMain()) {
  const t0 = Date.now();
  try {
    await main();
  } catch (e) {
    try {
      append(join(cxHome(), 'ledger', 'hook-errors.jsonl'), {
        hook: 'guard',
        error: e instanceof SyntaxError ? 'SyntaxError: invalid hook input' : String(e?.message ?? e).slice(0, 300),
        latencyMs: Date.now() - t0,
      });
    } catch {}
  }
  process.exit(0);
}
