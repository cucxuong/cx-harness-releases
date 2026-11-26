export const LIMIT_LINE = /You['’]ve hit your [\w -]*limit/;

export function limitWindow(text) {
  const t = String(text ?? '');
  if (/weekly/i.test(t)) return 'seven_day';
  if (/\b(5|five)[ -]hour/i.test(t)) return 'five_hour';
  return null;
}

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n')
      : '';

const resetMs = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? (v < 1e12 ? v * 1000 : v) : null);

export function limitStop(lines) {
  for (let i = (lines?.length ?? 0) - 1; i >= 0; i--) {
    let rec;
    try {
      rec = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (!rec || (rec.type !== 'assistant' && rec.type !== 'user') || rec.isSidechain === true) continue;
    if (rec.type !== 'assistant' || rec.isApiErrorMessage !== true) return null;
    const text = textOf(rec.message?.content);
    if (!LIMIT_LINE.test(text)) return null;
    const until = resetMs(rec.quotaLimits?.resetsAt) ?? resetMs(rec.apiErrorParams?.rate_limit_info?.resetsAt);
    return { message: text.slice(0, 200), until };
  }
  return null;
}
