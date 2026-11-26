import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { asText } from './inline.mjs';

export const NO_HOOKS_SETTINGS = fileURLToPath(new URL('./no-hooks.settings.json', import.meta.url));
export const SYSTEM_PROMPT = 'You answer with the JSON reply only, no other text and no tool use.';
export const claudeArgs = (model) => ['-p', '--model', model, '--output-format', 'json', '--settings', NO_HOOKS_SETTINGS, '--safe-mode', '--tools', '', '--system-prompt', SYSTEM_PROMPT];

export const shellLine = (args) => ['claude', ...args.map((a) => (a === '' || /[\s&|<>^()]/.test(a) ? `"${a}"` : a))].join(' ');

const SHAPES = {
  noul: () => '{"p": <0..1 probability of true>}',
  choice: (q) => `{"probs": {${Object.keys(q.criteria).map((o) => `"${o}": <p>`).join(', ')}}}`,
  score: (q) => `{"probs": [${q.criteria.map(() => '<p>').join(', ')}]}`,
};

function describe(q) {
  const crit =
    q.type === 'score'
      ? q.criteria.map((c, i) => `  level ${i}: ${c}`)
      : Object.entries(q.criteria).map(([k, v]) => `  ${k}: ${v}`);
  return [`- ${q.id} (${q.type}): ${q.text}`, ...crit, `  answer: ${SHAPES[q.type](q)}`].join('\n');
}

export function buildPrompt({ point, input, spec, hint }) {
  const lines = [`Decision point ${point}. Judge each question about the input on its own.`];
  for (const q of spec.questions) lines.push(describe(q));
  if (hint) lines.push(`Earlier answers (${hint.backend}, unsettled): ${JSON.stringify(hint.answers)}`);
  lines.push(`Input: ${asText(input)}`);
  lines.push('Reply with only one JSON object keyed by question id, using the answer shapes above.');
  return lines.join('\n');
}

export function parseAnswers(stdout) {
  const outer = JSON.parse(stdout);
  if (outer.is_error) throw new Error(`claude error: ${String(outer.result).slice(0, 200)}`);
  const text = String(outer.result ?? '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON in claude reply');
  return JSON.parse(text.slice(start, end + 1));
}

export function parseUsage(stdout) {
  try {
    const u = JSON.parse(stdout)?.usage;
    if (!u || typeof u !== 'object') return undefined;
    const out = {};
    for (const [to, from] of [
      ['inputTokens', 'input_tokens'],
      ['outputTokens', 'output_tokens'],
      ['cacheReadTokens', 'cache_read_input_tokens'],
      ['cacheCreationTokens', 'cache_creation_input_tokens'],
    ]) {
      if (typeof u[from] === 'number') out[to] = u[from];
    }
    return Object.keys(out).length ? out : undefined;
  } catch {
    return undefined;
  }
}

function killTree(child) {
  try {
    if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else child.kill('SIGKILL');
  } catch { }
}

export function runClaude(args, stdin, { timeoutMs = 60000 } = {}) {
  const win = process.platform === 'win32';
  return new Promise((resolve, reject) => {
    const child = win ? spawn(shellLine(args), { shell: true, windowsHide: true }) : spawn('claude', args);
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      killTree(child);
      reject(new Error(`claude timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => (clearTimeout(timer), reject(e)));
    child.on('close', (code) => {
      clearTimeout(timer);
      code === 0 ? resolve(out) : reject(new Error(`claude exited ${code}: ${err.trim().slice(0, 200)}`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

export async function ask({ runner = runClaude, model = 'haiku', llmTimeoutMs, ...args }) {
  const stdout = await runner(claudeArgs(model), buildPrompt(args), llmTimeoutMs ? { timeoutMs: llmTimeoutMs } : undefined);
  const usage = parseUsage(stdout);
  return { answers: parseAnswers(stdout), ...(usage && { usage }) };
}
