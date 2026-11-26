export const REQ_ID = /^R(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

export const CHANGED = /^- R\d+\.\d+ changed:/;

export function parseRequirements(text) {
  const out = [];
  text.split(/\r?\n/).forEach((l, i) => {
    const m = /^- (R\d+\.\d+)(?=\s|$)/.exec(l);
    if (m) out.push({ id: m[1], line: i + 1 });
  });
  return out;
}
