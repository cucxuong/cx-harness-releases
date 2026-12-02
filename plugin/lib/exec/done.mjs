import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { planCommitNone, readTicket, setTicketSection } from '../topic.mjs';
import { append as appendLedger, setTaskStatus } from '../ledger.mjs';
import { syncSpecStatus } from '../specStatus.mjs';
import { cxHome, normPath } from '../paths.mjs';
import { resolve as resolveDecision } from '../decide.mjs';
import { totalTokens } from '../usage.mjs';
import { publishTopic } from '../board.mjs';
import { testerRecord } from '../tester.mjs';
import { autoHandoff } from '../handoff.mjs';
import { TIERS, TIER_ORDER, agentUsage, codeDir, fail, gitIn, jsonl, out, read, readUsage, specDir, workerHold } from './common.mjs';
import { checkReport } from './verify.mjs';

function startedKind(dir, id) {
  let kind = 'agent';
  for (const l of read(join(dir, 'ledger.jsonl')).split('\n')) {
    try {
      const e = JSON.parse(l);
      if (e.type === 'task.start' && e.task === id && (e.kind === 'agent' || e.kind === 'fork')) kind = e.kind;
    } catch { }
  }
  return kind;
}

function tierOf(model, effort) {
  const fam = /opus|sonnet|haiku/.exec(String(model).toLowerCase())?.[0];
  return TIER_ORDER.find((n) => TIERS[n].model === fam && TIERS[n].effort === effort) ?? null;
}

function resolveTaskDecisions(dir, id, labels) {
  const links = new Map();
  for (const e of jsonl(join(dir, 'ledger.jsonl'))) {
    if (e.type === 'decision.task' && e.task === id && e.ref && labels[e.point] != null) links.set(e.ref, e);
  }
  const resolved = [];
  const warnings = [];
  const latest = new Map();
  for (const e of links.values()) {
    const label = labels[e.point];
    try {
      const file = join(e.workspace || cxHome(), 'ledger', 'events.jsonl');
      if (!latest.has(file)) {
        latest.set(file, new Map(jsonl(file).filter((x) => x.type === 'decision.resolved').map((x) => [x.ref, x.label])));
      }
      if (latest.get(file).get(e.ref) !== label) {
        resolveDecision(e.ref, label, e.workspace || undefined);
        latest.get(file).set(e.ref, label);
      }
      resolved.push({ point: e.point, ref: e.ref, label });
    } catch (err) {
      warnings.push(`resolve ${e.point} ${e.ref}: ${err.message}`);
    }
  }
  return { resolved, warnings };
}

function writeDigest(dir, id, title, commit, evidencePath, eventId) {
  const file = join(dir, 'digest.md');
  const lines = existsSync(file) ? read(file).split(/\r?\n/) : [];
  while (lines.length && lines.at(-1) === '') lines.pop();
  const kept = [];
  let mineOpen = false;
  for (const l of lines) {
    if (l.startsWith(`- ${id} `)) { mineOpen = true; continue; }
    if (mineOpen && /^\s+\S/.test(l)) continue;
    mineOpen = false;
    kept.push(l);
  }
  kept.push(
    `- ${id} ${title}: done, commit ${commit}`,
    `  evidence: ${evidencePath}; ledger: ${eventId ?? 'n/a'}`,
  );
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, kept.join('\n') + '\n');
  renameSync(tmp, file);
}

export function cmdDone({ pos, flags }) {
  const [dirArg, id] = pos;
  if (!dirArg || !id) fail('usage: done <spec-dir> <task-id> --report <file> --commit <sha> --model <m> --effort <e> (--tokens <n> | --batch <id> --batch-tokens <n> | --transcript <jsonl>)');
  const dir = specDir(dirArg, flags);
  const hold = workerHold(dir, id);
  if (hold) fail(`${hold.text}: this report comes from the old worker and is not taken. Follow the message the app sent (TaskStop, then cx-exec stopped).`);
  const { commit, model, effort, batch } = flags;
  const usage = flags.transcript ? readUsage(flags.transcript) : undefined;
  const raw = usage ? totalTokens(usage) : (batch !== undefined ? flags['batch-tokens'] : flags.tokens);
  if (!commit || !model || !effort || raw === undefined) fail('done needs --commit --model --effort and --tokens (or --batch with --batch-tokens)');
  const tokens = Number(raw);
  if (!Number.isFinite(tokens) || tokens < 0) fail(`bad ${batch !== undefined ? '--batch-tokens' : '--tokens'}: ${raw}`);
  const { level, block, cmd, reasons, unrecorded } = checkReport(dir, id, flags.report);
  const ticket = readTicket(dir, id);
  const tier = ticket?.tier || undefined;
  if (reasons.length) fail(`verify failed:\n- ${reasons.join('\n- ')}`);
  const code = codeDir(dir, flags);
  const noCommit = commit === 'none';
  if (noCommit && !planCommitNone(ticket?.plan)) fail(`--commit none is refused: ${id} has no plan line "- commit: none <reason>" (add it to the Plan section of the ticket, with the reason)`);
  if (!noCommit && code && gitIn(code, ['rev-parse', '--is-inside-work-tree']).stdout?.trim() === 'true') {
    if (gitIn(code, ['cat-file', '-e', `${commit}^{commit}`]).status !== 0) fail(`commit ${commit} is not in ${code} (DoD ticket.commit)`);
    const message = gitIn(code, ['log', '-1', '--format=%B', commit]).stdout ?? '';
    if (!message.includes(`[${id}]`)) fail(`the message of commit ${commit} does not carry [${id}] (DoD ticket.commit; commit with cx-git commit)`);
  }

  const tail = block.more.EVIDENCE.slice(-15).join('\n');
  const ts = new Date().toISOString();
  const md = [
    `# Evidence ${id}`,
    '',
    `- level: ${level}`,
    `- command: ${cmd.command || 'n/a (diff only)'}`,
    `- exit code: ${cmd.exit ?? 'n/a'}`,
    ...(unrecorded ? ['- evidence: inline-unrecorded'] : []),
    `- time: ${ts}`,
    `- commit: ${commit}`,
    `- worker: ${model}/${effort}, ${tokens} tokens${batch !== undefined ? ` (batch ${batch})` : ''}`,
    `- files: ${block.FILES}`,
    '',
    '## Output tail',
    '```',
    tail,
    '```',
    ...(block.REVIEW !== undefined ? ['', '## Review', [block.REVIEW, ...block.more.REVIEW].join('\n')] : []),
    ...(block.APPRUN !== undefined ? ['', '## App run', [block.APPRUN, ...block.more.APPRUN].join('\n')] : []),
    ...(block.DESIGN !== undefined ? ['', '## Design', [block.DESIGN, ...block.more.DESIGN].filter((l) => l.trim()).join('\n')] : []),
    ...(block.NOTES ? ['', '## Notes', [block.NOTES, ...block.more.NOTES].join('\n')] : []),
    '',
  ].join('\n');

  try {
    setTaskStatus(dir, id, 'done', { evidence: md });
    setTaskStatus(dir, id, `done (${commit})`);
    setTicketSection(dir, id, 'Result', [
      `- commit: ${commit}`,
      `- evidence: evidence/${id}.md`,
      `- files: ${block.FILES}`,
      ...(block.NOTES ? [`- notes: ${[block.NOTES, ...block.more.NOTES].join(' ').replace(/\s+/g, ' ').trim()}`] : []),
    ].join('\n'));
  } catch (e) {
    fail(e.message);
  }
  const kind = startedKind(dir, id);
  const endEvent = appendLedger(join(dir, 'ledger.jsonl'), {
    type: 'task.end', task: id, status: 'done', kind, ...(tier ? { tier } : {}), level, commit, model, effort,
    ...(usage ? { usage } : {}),
    ...agentUsage(dir, id),
    ...(batch !== undefined ? { batch, batch_tokens: tokens } : { tokens }),
    command: cmd.command, exit: cmd.exit, files: block.FILES,
  });
  let digestWarning = '';
  try {
    writeDigest(dir, id, ticket?.title ?? '', commit, normPath(join(dir, 'evidence', `${id}.md`)), endEvent?.id);
  } catch (e) {
    digestWarning = `digest.md not written: ${e.message}`;
  }
  let handoffWarning = '';
  try {
    autoHandoff(dir);
  } catch (e) {
    handoffWarning = `handoff.md not written: ${e.message}`;
  }
  const specStatus = syncSpecStatus(dir);
  publishTopic(dir);
  const { resolved, warnings } = resolveTaskDecisions(dir, id, {
    'route.tier': tierOf(model, effort) ?? (TIERS[tier] ? tier : null),
    'plan.tdd': block['EVIDENCE-RED'] !== undefined || testerRecord(dir, id)?.red ? 'yes' : 'no',
    'task.context': kind === 'fork' || existsSync(join(dir, 'evidence', `${id}.ctx.md`)) ? 'yes' : 'no',
  });
  out({
    ok: true, task: id, level, status: `done (${commit})`, evidence: normPath(join(dir, 'evidence', `${id}.md`)),
    ...(resolved.length && { resolved }), ...((warnings.length || digestWarning || handoffWarning) && { warning: [...warnings, digestWarning, handoffWarning].filter(Boolean).join('; ') }),
    ...(specStatus && { spec_status: specStatus }),
  });
}
