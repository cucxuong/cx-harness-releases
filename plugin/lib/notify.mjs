import { spawn as nodeSpawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cxHome } from './paths.mjs';
import { loadEnv } from './env.mjs';
import { resolveProject } from './project.mjs';
import { append } from './ledger.mjs';

const psq = (s) => String(s ?? '').replace(/'/g, "''").replace(/[\r\n]+/g, ' ');

export function toastScript(title, body) {
  return [
    "$ErrorActionPreference='Stop'",
    '[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]',
    '[void][Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]',
    '$x=New-Object Windows.Data.Xml.Dom.XmlDocument',
    "$x.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text></text><text></text></binding></visual></toast>')",
    "$t=$x.GetElementsByTagName('text')",
    `$t.Item(0).AppendChild($x.CreateTextNode('${psq(title)}'))|Out-Null`,
    `$t.Item(1).AppendChild($x.CreateTextNode('${psq(body)}'))|Out-Null`,
    '$n=[Windows.UI.Notifications.ToastNotification]::new($x)',
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('CX Super').Show($n)",
  ].join(';');
}

export const PRESENCE_MAX_AGE_MS = 5 * 60_000;
export function appPresencePid({ needFresh = false, now = Date.now() } = {}) {
  try {
    const file = join(cxHome(), 'state', 'app.json');
    const p = JSON.parse(readFileSync(file, 'utf8'));
    if (needFresh) {
      const at = p?.beat !== undefined ? Date.parse(p.beat) : statSync(file).mtimeMs;
      if (!Number.isFinite(at) || now - at > PRESENCE_MAX_AGE_MS) return null;
    }
    const pid = Number(p.pid);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; }
    return pid;
  } catch { return null; }
}

function spawnToast(title, body, deps, detached) {
  if (!deps.spawn && process.platform !== 'win32') return false;
  const spawn = deps.spawn || nodeSpawn;
  const child = spawn('powershell', ['-NoProfile', '-Command', toastScript(title, body)], {
    detached, stdio: 'ignore', windowsHide: true,
  });
  child?.on?.('error', () => {});
  child?.unref?.();
  return true;
}

export function headlessNotify({ event, title, body, target } = {}, deps = {}) {
  const res = { ledger: null, toast: false };
  let mode = process.env.CX_NOTIFY;
  try {
    if (mode === undefined) mode = loadEnv({ workspace: cxHome() }).values.CX_NOTIFY;
  } catch {}
  try {
    const file = join(cxHome(), 'ledger', 'notify.jsonl');
    append(file, { type: 'notify', source: 'server', event: `toast.${event}`, title, body, ...(target ? { target } : {}) });
    res.ledger = file;
  } catch {}
  try {
    if (mode === 'none' || process.env.CX_NOTIFY_DRY === '1') return res;
    res.toast = spawnToast(title ?? event, body, deps, false);
  } catch {}
  return res;
}

export function notify(event, { title, body, workspace, spec } = {}, deps = {}) {
  const res = { ledger: null, toast: false };
  let mode = process.env.CX_NOTIFY;
  try {
    const ws = workspace || resolveProject({ cwd: process.cwd() })?.path;
    if (mode === undefined) mode = loadEnv({ workspace: ws }).values.CX_NOTIFY;
    const file = ws ? join(ws, 'ledger', 'notify.jsonl') : join(cxHome(), 'ledger', 'notify.jsonl');
    const rec = append(file, { type: 'notify', event, title, body, ...(spec ? { spec } : {}) });
    res.ledger = file;
    res.id = rec.id;
  } catch {}
  try {
    if (mode === 'none' || process.env.CX_NOTIFY_DRY === '1') return res;
    if (appPresencePid({ needFresh: true })) return res;
    res.toast = spawnToast(title ?? event, body, deps, true);
  } catch {}
  return res;
}
