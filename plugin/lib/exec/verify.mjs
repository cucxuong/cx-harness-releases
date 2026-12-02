import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { readTicket, topicFm, topicText } from '../topic.mjs';
import { append as appendLedger } from '../ledger.mjs';
import { normPath } from '../paths.mjs';
import { publishTopic } from '../board.mjs';
import { commandKey, evidenceConf } from '../evidence.mjs';
import { designPaths, reportedCommand, startedWithDod2 } from '../dod.mjs';
import { blobHash, isDone, lockedBy, needsTester, redKind, testerRecord } from '../tester.mjs';
import { clip, fail, jsonl, latestStartKind, out, read, specDir, ticketOrFail, workDir } from './common.mjs';

const REPORT_KEYS = ['TASK', 'STATUS', 'FILES', 'TESTS', 'EVIDENCE-RED', 'EVIDENCE', 'COVERS', 'REVIEW', 'APPRUN', 'DESIGN', 'NOTES'];
const KEY_RE = new RegExp(`^(?:[-*>]\\s+)?(?:\\*\\*|__|\`)?(${REPORT_KEYS.join('|')})(?:\\*\\*|__|\`)?:(?:\\*\\*|__)?[ \\t]*(.*)$`, 'i');
const titleCase = (k) => k.split('-').map((w) => w[0] + w.slice(1).toLowerCase()).join('-');

function keyOf(line) {
  const m = KEY_RE.exec(line);
  if (!m) return null;
  const key = m[1].toUpperCase();
  if (m[1] !== key && m[1] !== titleCase(key)) return null;
  return { key, value: m[2].replace(/^(?:\*\*|__)\s*/, '').trim() };
}

export function parseReport(text) {
  const blocks = [];
  let cur = null;
  let key = null;
  let fence = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (!fence && /^-{3,}$/.test(line)) { cur = null; key = null; continue; }
    const m = fence ? null : keyOf(line);
    if (m) {
      if (m.key === 'TASK' || !cur) { cur = { more: {} }; blocks.push(cur); }
      key = m.key;
      cur[key] = m.value;
      cur.more[key] = [];
    } else if (cur && key && line.trim()) cur.more[key].push(line);
  }
  for (const b of blocks) {
    if (b.TASK !== undefined) b.TASK = b.TASK.replace(/[`*]/g, '').trim();
    if (b.STATUS !== undefined) b.STATUS = /^[`*_]*done\b/i.test(b.STATUS) ? 'done' : b.STATUS;
  }
  return blocks;
}

export function parseCmd(s) {
  const m = /^`?(.*?)`?\s*(?:\|\s*|[-=]>\s*|\(\s*|,\s*|;\s*)exit(?:\s+code)?\s*[:=]?\s*(-?\d+)\s*\)?\.?$/i.exec(String(s ?? '').trim());
  return m ? { command: m[1].trim(), exit: Number(m[2]) } : { command: String(s ?? '').trim(), exit: null };
}

function checkReview(b, reasons) {
  if (b.REVIEW === undefined) { reasons.push('L2+: REVIEW section missing (run cx-reviewer)'); return; }
  const lines = [b.REVIEW, ...b.more.REVIEW].map((l) => l.trim()).filter(Boolean);
  if (!lines.length) { reasons.push('REVIEW empty (use NO FINDINGS)'); return; }
  if (lines.length === 1 && /^NO FINDINGS$/i.test(lines[0])) return;
  for (const l of lines) {
    if (!/\[(resolved|waived:\s*\S[^\]]*)\]\s*$/i.test(l)) reasons.push(`REVIEW finding not resolved or waived: ${clip(l, 100)}`);
  }
}

function checkDesign(b, reasons, { planText = '', files = [], tier = '' } = {}) {
  if (b.DESIGN === undefined) {
    const globs = designPaths(planText);
    if (tier !== 'lite' && files.some((f) => globs.some((g) => posix.matchesGlob(f.replace(/\\/g, '/'), g)))) {
      reasons.push('DESIGN section missing: files under design-paths changed (DoD ticket.design; run cx-design-critic, or write "Medium design review not run: <reason>")');
    }
    return;
  }
  for (const l of [b.DESIGN, ...b.more.DESIGN].map((x) => x.trim())) {
    if (/^[-*\s]*(Blocker|High)\b/i.test(l) && !/\[(resolved|waived:\s*\S[^\]]*)\]\s*$/i.test(l)) {
      reasons.push(`DESIGN finding not resolved or waived: ${clip(l, 100)}`);
    }
  }
}

export function checkReport(dir, id, reportFile) {
  if (!reportFile) fail('missing --report <file>');
  if (!existsSync(reportFile)) fail(`report not found: ${reportFile}`);
  const fm = topicFm(dir);
  const level = /^L[0-3]$/.test(String(fm.level)) ? String(fm.level) : 'L1';
  const n = Number(level[1]);
  const blocks = parseReport(read(reportFile));
  const block = blocks.find((b) => b.TASK === id) ?? (blocks.length === 1 && !blocks[0].TASK ? blocks[0] : null);
  const reasons = [];
  let unrecorded = false;
  let cmd = { command: '', exit: null };
  if (!block) reasons.push(`no report block for ${id}`);
  else {
    if (!/^done$/i.test(block.STATUS ?? '')) reasons.push(`STATUS is "${block.STATUS ?? ''}", not done`);
    const files = (block.FILES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!files.length) reasons.push('FILES empty (L0: diff needs changed files)');
    cmd = parseCmd(block.EVIDENCE);
    const planText = topicText(dir);
    if (n >= 1) {
      if (!cmd.command) reasons.push('L1+: EVIDENCE command missing');
      else if (cmd.exit !== 0) reasons.push(`L1+: EVIDENCE exit ${cmd.exit ?? 'missing'}, need 0`);
    }
    const ticket = readTicket(dir, id);
    if (/^yes$/i.test(ticket?.tdd ?? '')) {
      const rec = needsTester(dir, ticket) ? testerRecord(dir, id) : null;
      if (block['EVIDENCE-RED'] === undefined) {
        if (rec?.red?.kind === 'load') reasons.push(
          `TDD: EVIDENCE-RED missing: the tester's red run failed to load (red_kind load), stub the interface and record your own failing run (${rec.red.command})`);
        else if (!rec) reasons.push('TDD: EVIDENCE-RED missing (failing test run before the fix)');
      }
      else {
        const red = parseCmd(block['EVIDENCE-RED']);
        if (!red.command) reasons.push('TDD: EVIDENCE-RED command missing');
        else if (red.exit === null || red.exit === 0) reasons.push(`TDD: EVIDENCE-RED exit ${red.exit ?? 'missing'}, need non-zero`);
      }
      if (cmd.exit !== 0) reasons.push(`TDD: EVIDENCE exit ${cmd.exit ?? 'missing'}, need 0`);
    }
    if (n >= 1 || evidenceConf(planText).conf) {
      const norm = (c) => commandKey(reportedCommand(c));
      const runs = jsonl(join(dir, 'ledger.jsonl')).filter((e) => e.type === 'evidence.run' && e.task === id);
      const recorded = (c, ok) => runs.some((e) => norm(String(e.command ?? '')) === norm(c.command) && (ok ? e.exit === 0 : e.exit !== 0));
      const inline = latestStartKind(dir, id) === 'inline';
      if (cmd.command && cmd.exit === 0 && !recorded(cmd, true)) {
        if (inline) unrecorded = true;
        else reasons.push(`EVIDENCE not recorded by cx-exec run (DoD ticket.evidence): ${cmd.command}`);
      }
      if (block['EVIDENCE-RED'] !== undefined) {
        const red = parseCmd(block['EVIDENCE-RED']);
        if (red.command && red.exit !== null && red.exit !== 0 && !recorded(red, false)) reasons.push(`EVIDENCE-RED not recorded by cx-exec run: ${red.command}`);
      }
    }
    if (n >= 2 || (n === 1 && startedWithDod2(jsonl(join(dir, 'ledger.jsonl')), id))) checkReview(block, reasons);
    checkDesign(block, reasons, { planText, files, tier: readTicket(dir, id)?.tier ?? '' });
    if (n >= 3) {
      if (block.APPRUN === undefined) reasons.push('L3: APPRUN missing (app-run record, or "n/a <reason>" if not user-facing)');
      else if (!/^n\/a\s+\S/i.test(block.APPRUN)) {
        const r = parseCmd(block.APPRUN);
        if (!r.command || r.exit !== 0) reasons.push('L3: APPRUN needs "<command> | exit 0" or "n/a <reason>"');
      }
    }
  }
  return { level, block, cmd, reasons, unrecorded };
}

export function cmdVerify({ pos, flags }) {
  const [dirArg, id] = pos;
  if (!dirArg || !id) fail('usage: verify <spec-dir> <task-id> --report <file>');
  const dir = specDir(dirArg, flags);
  const { level, reasons } = checkReport(dir, id, flags.report);
  if (reasons.length) {
    out({ ok: false, task: id, level, reasons });
    process.stderr.write(`cx-exec: verify failed:\n- ${reasons.join('\n- ')}\n`);
    process.exit(1);
  }
  out({ ok: true, task: id, level });
}

function reasonFlag(flags, name) {
  if (!(name in flags)) return null;
  const v = String(flags[name] ?? '').trim();
  if (!v || v.startsWith('--')) fail(`tests --${name} needs a reason: --${name} "<reason>"`);
  return v;
}

export function cmdTests({ pos, flags }) {
  const [dirArg, id] = pos;
  if (!dirArg || !id) fail('usage: tests <spec-dir> <task-id> --report <file> [--model <m> --effort <e> --tokens <n>] [--amend "<reason>" | --keep "<reason>"]');
  const dir = specDir(dirArg, flags);
  const ticket = ticketOrFail(dir, id);
  if (!needsTester(dir, ticket)) fail(`task ${id} takes no tester (needs "tester: yes" in the ticket and level L2 or L3)`);
  const amend = reasonFlag(flags, 'amend');
  const keep = reasonFlag(flags, 'keep');
  if (amend !== null && keep !== null) fail('tests takes --amend or --keep, not both');
  const ledger = join(dir, 'ledger.jsonl');
  const prior = testerRecord(dir, id);
  if ((amend !== null || keep !== null) && isDone(ticket.status)) {
    fail(`task ${id} is ${ticket.status}: --${amend !== null ? 'amend' : 'keep'} is refused on a done ticket. Reopen it first: cx-exec status <spec-dir> ${id} pending`);
  }
  if ((amend !== null || keep !== null) && !prior) fail(`task ${id} has no tester record yet: run tests without --${amend !== null ? 'amend' : 'keep'}`);
  if (keep !== null) {
    const ev = appendLedger(ledger, { type: 'tester.dispute', task: id, outcome: 'kept', reason: keep });
    out({ ok: true, ...ev });
    return;
  }
  if (prior && amend === null) fail(`task ${id} already has a tester record: change the locked tests with --amend "<reason>", or keep them with --keep "<reason>"`);
  if (!flags.report) fail('missing --report <file>');
  if (!existsSync(flags.report)) fail(`report not found: ${flags.report}`);
  const blocks = parseReport(read(flags.report));
  const block = blocks.find((b) => b.TASK === id) ?? (blocks.length === 1 && !blocks[0].TASK ? blocks[0] : null);
  if (!block) fail(`no report block for ${id}`);
  const reasons = [];
  if (!/^done$/i.test(block.STATUS ?? '')) reasons.push(`STATUS is "${block.STATUS ?? ''}", not done`);
  const paths = [...new Set([block.TESTS ?? '', ...(block.more.TESTS ?? [])].join(',').split(',')
    .map((s) => s.trim().replace(/^[-*]\s+/, '').replace(/^`|`$/g, '').replace(/\\/g, '/')).filter(Boolean))];
  if (!paths.length) reasons.push('TESTS empty (the test files the tester wrote)');
  const tdd = /^yes$/i.test(ticket.tdd ?? '');
  const red = parseCmd(block['EVIDENCE-RED']);
  if (block['EVIDENCE-RED'] === undefined || !red.command) reasons.push('EVIDENCE-RED missing (the run of the new tests)');
  else if (red.exit === null) reasons.push('EVIDENCE-RED exit missing');
  else if (tdd && red.exit === 0) reasons.push('EVIDENCE-RED exit 0: tdd: yes needs a failing run');
  else {
    const norm = (c) => commandKey(reportedCommand(c));
    const ok = jsonl(ledger).some((e) => e.type === 'evidence.run' && e.task === id && norm(String(e.command ?? '')) === norm(red.command) && (!tdd || e.exit !== 0));
    if (!ok) reasons.push(`EVIDENCE-RED not recorded by cx-exec run${tdd ? ' with a non-zero exit' : ''}: ${red.command}`);
  }
  const cwd = workDir(dir, flags);
  const files = [];
  for (const p of paths) {
    if (!existsSync(join(cwd, p))) { reasons.push(`TESTS file not found in ${cwd}: ${p}`); continue; }
    const other = lockedBy(dir, id, p);
    if (other) { reasons.push(`TESTS file ${p} is locked by ${other}, which is not done`); continue; }
    const hash = blobHash(cwd, p);
    if (!hash) reasons.push(`git hash-object failed for ${p} in ${cwd}`);
    else files.push({ path: p, hash });
  }
  if (reasons.length) fail(`tests refused:\n- ${reasons.join('\n- ')}`);
  const kind = redKind(block.more['EVIDENCE-RED']);
  const tokens = flags.tokens === undefined ? null : Number(flags.tokens);
  if (tokens !== null && !(tokens >= 0)) fail(`bad --tokens: ${flags.tokens}`);
  const covers = [block.COVERS ?? '', ...(block.more.COVERS ?? [])].join(' ').trim();
  const notes = [block.NOTES ?? '', ...(block.more.NOTES ?? [])].join('\n').trim();
  const md = [
    `# Tester ${id}`,
    '',
    `- time: ${new Date().toISOString()}`,
    `- tester: ${flags.model ?? 'n/a'}/${flags.effort ?? 'n/a'}, ${tokens ?? 'n/a'} tokens`,
    ...(amend !== null ? [`- amend: ${amend}`] : []),
    `- covers: ${covers || 'n/a'}`,
    `- red: ${red.command} | exit ${red.exit} (${kind})`,
    '',
    '## Tests',
    ...files.map((f) => `- ${f.path} ${f.hash}`),
    '',
    '## Red output',
    '```',
    ...block.more['EVIDENCE-RED'].slice(-15),
    '```',
    ...(notes ? ['', '## Notes', notes] : []),
    '',
  ].join('\n');
  mkdirSync(join(dir, 'evidence'), { recursive: true });
  writeFileSync(join(dir, 'evidence', `${id}.tester.md`), md);
  const ev = appendLedger(ledger, {
    type: amend !== null ? 'tester.amend' : 'tester.tests', task: id, files, red: { command: red.command, exit: red.exit, kind },
    model: flags.model ?? null, effort: flags.effort ?? null, tokens, ...(amend !== null && { reason: amend }),
  });
  publishTopic(dir);
  out({ ok: true, ...ev, evidence: normPath(join(dir, 'evidence', `${id}.tester.md`)) });
}
