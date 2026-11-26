const PH_RE = /⟦([A-Z]+)_(\d+)⟧/g;

const NOT_LITERAL = /^(?:[$<{[(%*⟦`]|process\.env|os\.environ|true$|false$|null$|undefined$)|⟦|\(|\$\{|[;,]$|^[^A-Za-z0-9]*$|^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/;

const SECRET_WORD = String.raw`(?:secret|token|passw(?:or)?d|pwd|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth(?![a-z]))`;
const SECRET_NAME = String.raw`[A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*`;

const INTERNAL_SUFFIX = /\.(?:local|internal|corp|lan|intranet|home\.arpa)$/i;
const RFC1918 = String.raw`(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}`;

function entropy(s) {
  const freq = new Map();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

function isRandomToken(tok, minLen = 24, minEntropy = 3.5) {
  if (tok.length < minLen || entropy(tok) < minEntropy) return false;
  if (!/\d/.test(tok) || !/[A-Za-z]/.test(tok)) return false;
  const seps = (tok.match(/[-_+]/g) ?? []).length;
  if (seps * 8 >= tok.length) return false;
  return !isIdentifier(tok);
}

function isIdentifier(tok) {
  const letters = tok.replace(/[^A-Za-z]/g, '');
  const wordChars = (tok.match(/[A-Z]?[a-z]{2,}|[A-Z]{2,}(?![a-z])/g) ?? []).join('').length;
  const vowels = (letters.match(/[aeiouy]/gi) ?? []).length;
  const digits = (tok.match(/\d/g) ?? []).length;
  return wordChars / tok.length >= 0.6 && vowels / letters.length >= 0.25 && digits / tok.length <= 0.2;
}

function phoneDigitsOk(m) {
  const n = m.replace(/\D/g, '').length;
  if (m.startsWith('+')) return n >= 8 && n <= 15;
  const local = m.replace(/^\(/, '');
  if (local.startsWith('0')) return (n === 10 || n === 11) && local[1] !== '0';
  return n === 10;
}

function sensitiveUrl(url) {
  const m = /^[a-z][\w+.-]*:\/\/(?:([^/\s@]*)@)?(\[[^\]]*\]|[^/:?#\s]*)/i.exec(url);
  if (!m) return false;
  const [, user, host] = m;
  if (user && user !== 'git') return true;
  if (!/^(?:[\w.⟦⟧-]+|\[[\da-f:.]+\])$/i.test(host) || /^file:/i.test(url)) return false;
  if (/[?&][\w.-]*(?:token|key|secret|sig|signature|passw|pwd|auth|session)[\w.-]*=/i.test(url)) return true;
  const h = host.toLowerCase();
  return h === 'localhost' || h === '[::1]' || h === '0.0.0.0' || h.includes('⟦') || !h.includes('.')
    || /^127\./.test(h) || new RegExp(`^${RFC1918}$`).test(h) || INTERNAL_SUFFIX.test(h);
}

const DETECTORS = [
  { name: 'privateKey', type: 'PRIVKEY',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$(?![\s\S]))/g },
  { name: 'knownKey', type: 'SECRET',
    re: /(?<![\w-])(?:sk-ant-[\w-]{20,}|sk-(?:proj-)?[\w-]{20,}|[sr]k_live_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{22,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[abposr]-[A-Za-z0-9-]{10,}|AIza[\w-]{35}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,})(?![\w-])/g },
  { name: 'keyValue', type: 'SECRET',
    re: new RegExp(String.raw`^(?<pre>[ \t]*(?:export[ \t]+)?["']?(?<k>[A-Za-z0-9_-]*${SECRET_WORD}[A-Za-z0-9_-]*)["']?(?:=|[ \t]*:)[ \t]*)(?<v>[^\s'"]+)[ \t]*$`, 'gim') },
  { name: 'keyValue', type: 'SECRET',
    re: new RegExp(String.raw`(?<pre>(?<![\w.-])["']?${SECRET_NAME}["']?\s*[:=]\s*(?<q>["'\x60]))(?<v>[^"'\x60\s]{3,})\k<q>`, 'gi') },
  { name: 'keyValue', type: 'SECRET',
    re: /(?<pre>(?<![\w-])--?(?:password|passwd|token|api-key|secret|client-secret)(?:=|[ \t]+))(?<v>[^\s'"]+)/gi },
  { name: 'keyValue', type: 'SECRET',
    re: /(?<pre>\b(?:Bearer|Basic)[ \t]+)(?<v>(?=[A-Za-z._~+/=-]*\d)[\w.~+/=-]{12,})/g },
  { name: 'entropy', type: 'TOKEN',
    re: /(?<![\w+.-])[\w+-]{24,}={0,2}(?![\w+=-])/g, ok: (v) => isRandomToken(v.replace(/=+$/, '')) },
  { name: 'url', type: 'URL', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`)\]}]+/gi, trim: true, ok: sensitiveUrl },
  { name: 'email', type: 'EMAIL', re: /(?<![\w.%+-])(?:[\w.%+-]|⟦[A-Z]+_\d+⟧)+@(?:[A-Za-z0-9-]|⟦[A-Z]+_\d+⟧)+(?:\.(?:[A-Za-z0-9-]|⟦[A-Z]+_\d+⟧)+)*\.[A-Za-z]{2,}(?![\w-])/g },
  { name: 'phone', type: 'PHONE',
    re: /(?<![\w.+/:-])(?:\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d{1,4}(?:[ .-]?\d{2,4}){1,4}|\(\+?84\)[ .-]?\d{1,3}(?:[ .-]?\d{2,4}){2,3}|0\d{2,3}[ .-]?\d{3}[ .-]?\d{3,4}|\(0\d{2,3}\)[ .-]?\d{3,4}[ .-]?\d{3,4}|\(\d{3}\)[ .-]?\d{3}[ .-]\d{4}|\d{3}[.-]\d{3}[.-]\d{4})(?![\w]|[.-]\d)/g,
    ok: (v) => phoneDigitsOk(v.replace(/^\(\+?84\)/, '+84')) },
  { name: 'internalHost', type: 'HOST',
    re: new RegExp(String.raw`(?<![\w.-])(?:${RFC1918}|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|corp|lan|intranet))(?![\w-]|\.\w)`, 'gi') },
  { name: 'path', type: 'PATH',
    re: /(?<![\w.:/\\-])(?:[A-Za-z]:|\/mnt\/[a-z]|\/[a-z](?=[\\/][Uu]sers))?(?:\\\\|\\|\/)(?:[Uu]sers|home)(?:\\\\|\\|\/)(?!(?:Public|Default|All Users|Shared)\b)[A-Za-z0-9._-]*[A-Za-z0-9_-]/g },
];

const SENSITIVE_TYPES = { customers: 'CUST', contacts: 'CONTACT', hosts: 'HOST', terms: 'TERM' };

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function sensitiveRegex(sensitive) {
  const typeOf = new Map();
  for (const [cat, type] of Object.entries(SENSITIVE_TYPES)) {
    for (const e of sensitive?.[cat] ?? []) {
      if (typeof e === 'string' && e.trim().length >= 2) typeOf.set(e.trim().toLowerCase().replace(/\s+/g, ' '), { cat, type });
    }
  }
  if (!typeOf.size) return null;
  const alts = [...typeOf.keys()].sort((a, b) => b.length - a.length).map((e) => escapeRe(e).replace(/ /g, '\\s+'));
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alts.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  return { re, lookup: (m) => typeOf.get(m.toLowerCase().replace(/\s+/g, ' ')) };
}

function placeholder(ctx, type, value) {
  let ph = ctx.byValue.get(value);
  if (!ph) {
    ctx.next[type] = (ctx.next[type] ?? 0) + 1;
    ph = `⟦${type}_${ctx.next[type]}⟧`;
    ctx.byValue.set(value, ph);
    ctx.vault.set(ph, value);
  }
  return ph;
}

function split(d, m, g) {
  let pre = g?.pre ?? '', v = g?.v ?? m;
  let post = m.slice(pre.length + v.length);
  if (d.trim) {
    const t = v.replace(/[.,;:!?]+$/, '');
    post = v.slice(t.length) + post;
    v = t;
  }
  if (g?.v && (NOT_LITERAL.test(v) || v.toLowerCase() === g.k?.toLowerCase())) return null;
  if (d.ok && !d.ok(v)) return null;
  return { pre, v, post };
}

function applyDetector(text, d, ctx) {
  return text.replace(d.re, (...a) => {
    const m = a[0];
    const g = typeof a.at(-1) === 'object' ? a.at(-1) : undefined;
    const s = split(d, m, g);
    if (!s) return m;
    ctx.counts[d.name]++;
    return s.pre + placeholder(ctx, d.type, s.v) + s.post;
  });
}

export function scrubContext() {
  const ctx = { vault: new Map(), byValue: new Map(), next: {}, counts: {} };
  for (const k of [...Object.keys(SENSITIVE_TYPES), ...DETECTORS.map((d) => d.name)]) ctx.counts[k] = 0;
  return ctx;
}

export function scrub(text, { sensitive, ctx = scrubContext() } = {}) {
  let out = String(text ?? '');
  const sens = sensitiveRegex(sensitive);
  if (sens) {
    out = out.replace(sens.re, (m) => {
      const { cat, type } = sens.lookup(m);
      ctx.counts[cat]++;
      return placeholder(ctx, type, m);
    });
  }
  for (const d of DETECTORS) out = applyDetector(out, d, ctx);
  return { text: out, vault: ctx.vault, counts: ctx.counts };
}

export function restore(text, vault) {
  const expand = (s, depth) => s.replace(PH_RE, (ph) => {
    const v = vault?.get(ph);
    return v === undefined || depth > 8 ? ph : expand(v, depth + 1);
  });
  return expand(String(text ?? ''), 0);
}

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

const EXTRA_RISKS = [
  ['pemMarker', /-----BEGIN [^-\n]*PRIVATE/],
  ['secretAssignment', /\b(?:password|passwd|secret|api[_-]?key|token)\b["']?(?:=|\s*:\s*|\s*=\s*["'])["']?(?!⟦)[^\s"',;)]{3,}/i],
  ['cardNumber', /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, (m) => luhn(m.replace(/\D/g, ''))],
  ['ipAddress', /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g, (m) => m.split('.').every((o) => Number(o) <= 255)],
  ['entropyToken', /[\w+/-]{20,}/g, (m) => isRandomToken(m, 20, 3.2)],
];

export function residualRisk(text) {
  const s = String(text ?? '');
  const reasons = new Set();
  for (const d of DETECTORS) {
    if (reasons.has(d.name)) continue;
    for (const a of s.matchAll(d.re)) {
      if (split(d, a[0], a.groups)) { reasons.add(d.name); break; }
    }
  }
  for (const [name, re, ok] of EXTRA_RISKS) {
    const hits = re.global ? [...s.matchAll(re)].map((a) => a[0]) : (re.test(s) ? [''] : []);
    if (hits.some((m) => !ok || ok(m))) reasons.add(name);
  }
  return [...reasons];
}
