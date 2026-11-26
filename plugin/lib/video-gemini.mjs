import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CDP = 'http://127.0.0.1:9333';
const KINDS = ['code', 'config', 'diagram', 'ui', 'slide', 'demo', 'other'];

export function buildPrompt(url) {
  return (
    `Watch this video: ${url} . Reply with ONLY one JSON object, no prose, in this exact shape: ` +
    `{"summary": string, "sections": [{"title": string, "points": [string]}], ` +
    `"visual_moments": [{"t_seconds": number, "what": string, "kind": "${KINDS.join('|')}"}]}. ` +
    `visual_moments lists timestamps where code, config, diagrams, UI, slides or demos are shown on screen, with what is shown.`
  );
}

function toSeconds(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^\d+(:\d+){1,2}(\.\d+)?$/.test(v.trim())) {
    return v.trim().split(':').map(Number).reduce((a, p) => a * 60 + p, 0);
  }
  if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return NaN;
}

function tryJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

function candidates(text) {
  const out = [text.trim()];
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) out.push(fence[1].trim());
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a >= 0 && b > a) out.push(text.slice(a, b + 1));
  return out;
}

function validate(o) {
  if (!o || typeof o !== 'object' || typeof o.summary !== 'string') return null;
  if (!Array.isArray(o.sections) || !Array.isArray(o.visual_moments)) return null;
  const sections = [];
  for (const s of o.sections) {
    if (!s || typeof s.title !== 'string' || !Array.isArray(s.points)) return null;
    sections.push({ title: s.title, points: s.points.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))) });
  }
  const visual_moments = [];
  for (const m of o.visual_moments) {
    const t = m ? toSeconds(m.t_seconds) : NaN;
    if (!Number.isFinite(t) || t < 0 || typeof m.what !== 'string') continue;
    visual_moments.push({ t_seconds: t, what: m.what, kind: KINDS.includes(m.kind) ? m.kind : 'other' });
  }
  return { summary: o.summary, sections, visual_moments };
}

export function parseAnswer(text) {
  const raw = String(text ?? '');
  for (const c of candidates(raw)) {
    const v = validate(tryJson(c));
    if (v) return { ok: true, ...v };
  }
  return { ok: false, reason: 'unparsable', raw: raw.slice(0, 500) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(p, ms, label) {
  let t;
  const to = new Promise((_, rej) => {
    t = setTimeout(() => rej(new Error(`${label} timeout`)), ms);
  });
  return Promise.race([p, to]).finally(() => clearTimeout(t));
}

export function cxbEnsure({ exec = execFile, env = process.env, home = homedir() } = {}) {
  const bins = ['cxb'];
  if (env.CXB_PATH) bins.push(env.CXB_PATH);
  bins.push(join(home, '.local', 'bin', process.platform === 'win32' ? 'cxb.exe' : 'cxb'));
  const tryBin = (bin) =>
    new Promise((resolve) => {
      exec(bin, ['ensure'], { timeout: 60000, windowsHide: true }, (err, stdout) => {
        if (err && err.code === 'ENOENT') return resolve(null);
        if (err) return resolve({ ok: false, reason: `cxb ensure failed: ${err.message}`.slice(0, 200) });
        const j = tryJson(String(stdout).trim().split('\n').pop() || '');
        resolve(j && j.ok === false ? { ok: false, reason: 'cxb ensure failed' } : { ok: true });
      });
    });
  return (async () => {
    for (const b of bins) {
      const r = await tryBin(b);
      if (r) return r;
    }
    return { ok: false, reason: 'cxb missing' };
  })();
}

export function connect(wsUrl, signal) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const onAbort = () => {
      reject(new Error('aborted'));
      try {
        ws.close();
      } catch {}
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    ws.onmessage = (ev) => {
      const m = tryJson(String(ev.data));
      if (m && m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result);
      }
    };
    ws.onerror = () => reject(new Error('cdp ws error'));
    ws.onclose = () => {
      for (const { rej } of pending.values()) rej(new Error('cdp ws closed'));
      pending.clear();
    };
    ws.onopen = () =>
      resolve({
        send: (method, params = {}) =>
          new Promise((res, rej) => {
            const i = ++id;
            pending.set(i, { res, rej });
            ws.send(JSON.stringify({ id: i, method, params }));
          }),
        close: () => ws.close(),
      });
  });
}

const EDITOR = 'rich-textarea .ql-editor, rich-textarea [contenteditable=true], [contenteditable=true]';

const PAGE_STATE = `(() => {
  const shell = !!document.querySelector('chat-app, rich-textarea');
  const t = (document.body && document.body.innerText) || '';
  const u = location.href;
  return {
    ready: document.readyState === 'complete',
    editor: !!document.querySelector(${JSON.stringify(EDITOR)}),
    signedIn: !!document.querySelector('a[href*="accounts.google.com/SignOutOptions"]'),
    captcha: !!document.querySelector('iframe[src*="recaptcha"], #captcha-form, form[action*="sorry"]') ||
      /google\\.[a-z.]+\\/sorry\\/|consent\\.google\\./.test(u) ||
      (!shell && /unusual traffic|captcha|not a robot/i.test(t)),
  };
})()`;

const READ_ANSWER = `(() => {
  const rs = document.querySelectorAll('model-response');
  const last = rs[rs.length - 1];
  const el = last && (last.querySelector('message-content') || last);
  return {
    count: rs.length,
    text: el ? el.innerText.trim() : '',
    actions: !!(last && last.querySelector('message-actions, copy-button, thumb-up-button, [class*="message-actions"]')),
    busy: !!document.querySelector('button.stop, [data-mat-icon-name="stop"], mat-icon[fonticon="stop"]'),
  };
})()`;

export async function cdpRunner({ url, prompt, signal }, deps = {}) {
  const {
    fetchFn = fetch,
    connectFn = connect,
    ensure = cxbEnsure,
    sleepFn = sleep,
    pollMs = 1000,
    stableMs = 5000,
    stallMs = 15000,
    callMs = 15000,
    guestPolls = 8,
  } = deps;
  const ens = await ensure();
  if (!ens.ok) throw new Error(ens.reason);
  const check = () => {
    if (signal && signal.aborted) throw new Error('aborted');
  };

  let tabId;
  let cdp;
  let closed = false;
  const closeTab = async () => {
    if (!tabId || closed) return;
    closed = true;
    await fetchFn(`${CDP}/json/close/${tabId}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
  };
  const onAbort = () => {
    try {
      cdp && cdp.close();
    } catch {}
    closeTab();
  };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });

  try {
    const r = await fetchFn(`${CDP}/json/new?${encodeURI('https://gemini.google.com/app')}`, {
      method: 'PUT',
      signal: AbortSignal.timeout(10000),
    });
    const tab = await r.json();
    tabId = tab.id;
    check();
    cdp = await connectFn(tab.webSocketDebuggerUrl, signal);
    check();
    const send = (m, p) => withTimeout(cdp.send(m, p), callMs, `cdp ${m}`);
    const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;

    let guest = 0;
    for (;;) {
      check();
      const st = await ev(PAGE_STATE);
      if (st.captcha) return { state: 'captcha' };
      if (st.editor) {
        if (st.signedIn) break;
        if (++guest >= guestPolls) return { state: 'signed_out' };
      } else if (st.ready && !st.signedIn && ++guest >= guestPolls) return { state: 'signed_out' };
      await sleepFn(pollMs);
    }

    const before = (await ev(READ_ANSWER)).count;
    await ev(`document.querySelector(${JSON.stringify(EDITOR)}).focus()`);
    await send('Input.insertText', { text: prompt });
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });

    let last = '';
    let since = Date.now();
    for (;;) {
      check();
      await sleepFn(pollMs);
      const a = await ev(READ_ANSWER);
      if (a.text !== last) {
        last = a.text;
        since = Date.now();
        continue;
      }
      const stable = Date.now() - since;
      if (a.count > before && last && !a.busy && ((a.actions && stable >= stableMs) || stable >= stallMs)) {
        return { answer: last };
      }
    }
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    try {
      cdp && cdp.close();
    } catch {}
    await closeTab();
  }
}

export async function askGemini(url, { runner = cdpRunner, timeoutMs = 180000, graceMs = 4000 } = {}) {
  if (typeof url !== 'string' || !/^https?:\/\/\S+$/.test(url)) return { ok: false, reason: 'bad url' };
  const ac = new AbortController();
  let timer;
  const timeout = new Promise((res) => {
    timer = setTimeout(() => res('timeout'), timeoutMs);
  });
  let run;
  try {
    run = Promise.resolve().then(() => runner({ url, prompt: buildPrompt(url), signal: ac.signal }));
    const out = await Promise.race([run, timeout]);
    if (out === 'timeout') {
      ac.abort();
      await Promise.race([run.catch(() => {}), sleep(graceMs)]);
      return { ok: false, reason: 'timeout' };
    }
    if (out && out.state === 'signed_out') return { ok: false, reason: 'signed out' };
    if (out && out.state === 'captcha') return { ok: false, reason: 'captcha' };
    if (!out || typeof out.answer !== 'string') return { ok: false, reason: 'no answer' };
    return parseAnswer(out.answer);
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}
