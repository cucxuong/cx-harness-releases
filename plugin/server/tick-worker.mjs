import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const pluginRoot = process.argv[2]
const port = process.parentPort
const send = (m) => {
  try {
    if (port) port.postMessage(m)
    else process.send?.(m)
  } catch {
  }
}
const lib = (name) => import(pathToFileURL(join(pluginRoot, 'lib', name)).href)

let tickFn = null
async function loadTick() {
  if (!tickFn) tickFn = (await lib('tick.mjs')).tick
  if (typeof tickFn !== 'function') throw new Error('plugin lib/tick.mjs has no tick() export')
  return tickFn
}

async function readCapacity(nowMs, limits) {
  try {
    const cap = await lib('capacity.mjs')
    const { buildQueue, readSessions } = await lib('queue.mjs')
    const { loadEnv } = await lib('env.mjs')
    const now = nowMs ?? Date.now()
    let conf = {}
    try {
      conf = loadEnv({}).values ?? {}
    } catch {
    }
    const allowed = cap.allowedConcurrency({
      queue: buildQueue({ now }),
      env: { ...conf, ...process.env },
      stats: cap.loadStats(),
      sessions: readSessions(),
      now,
      limits: limits?.default
    })
    const num = Number(conf.CX_RESERVE ?? process.env.CX_RESERVE ?? 0)
    const raw = Number.isFinite(num) ? num : 0
    return { allowed, reserve: Math.min(cap.RESERVE_MAX, Math.max(cap.RESERVE_MIN, raw)) }
  } catch (e) {
    return { allowed: null, reserve: null, error: e?.message ?? String(e) }
  }
}

let launchSpecFn
async function loadLaunchSpec() {
  if (launchSpecFn === undefined) {
    launchSpecFn = await lib('launch.mjs').then((m) => (typeof m.launchSpec === 'function' ? m.launchSpec : null), () => null)
  }
  return launchSpecFn
}

const toPlan = (r) => ({
  spec: r.spec,
  workspace: r.workspace,
  cwd: r.cwd,
  prompt: r.prompt,
  model: r.model,
  mode: r.mode,
  effort: r.effort,
  ...(typeof r.name === 'string' && r.name ? { name: r.name } : {}),
  cmd: r.cmd,
  env: r.env
})

async function runTick(msg) {
  const intents = { launch: [], notify: [] }
  const launchSpec = await loadLaunchSpec()
  const launch = ({ specDir, env, dryRun = false, now, profile } = {}) => {
    let plan = null
    if (launchSpec) {
      try {
        plan = launchSpec({ specDir, env, dryRun: true, now })
      } catch (e) {
        return { ok: false, error: e?.message ?? String(e) }
      }
      if (!plan?.ok) return plan ?? { ok: false, error: 'launch plan failed' }
    }
    intents.launch.push({ specDir, dryRun, ...(plan ? { plan: toPlan(plan) } : {}), ...(profile?.id && profile.configDir ? { profile: { id: profile.id, configDir: profile.configDir } } : {}) })
    return { ok: true, pid: null }
  }
  const plugNotify = await lib('notify.mjs').then((m) => (typeof m.notify === 'function' ? m.notify : null), () => null)
  const notify = (event, { title, body, workspace, spec } = {}) => {
    intents.notify.push({ event, title, body, workspace })
    if (event === 'watch.deferred' && plugNotify) {
      try {
        return plugNotify(event, { title, body, workspace, spec })
      } catch {
      }
    }
    return { ledger: null, toast: false }
  }
  const capacity = await readCapacity(msg.now, msg.limits)
  let result
  try {
    const tick = await loadTick()
    result = tick({ force: true, launch, notify, ...(msg.now != null ? { now: msg.now } : {}), ...(msg.limits ? { limits: msg.limits } : {}) })
  } catch (e) {
    result = { ok: false, error: `tick failed: ${e?.message ?? String(e)}` }
  }
  send({ type: 'result', id: msg.id, result, intents, capacity })
}

async function noteLaunchFailure(msg) {
  try {
    const { append } = await lib('ledger.mjs')
    append(join(msg.specDir, 'ledger.jsonl'), { type: 'watch.launch_failed', error: String(msg.error ?? '') })
  } catch {
  }
}

function handle(msg) {
  if (msg?.type === 'tick') return runTick(msg)
  if (msg?.type === 'launch-failed' && typeof msg.specDir === 'string') return noteLaunchFailure(msg)
}

if (port) port.on('message', (e) => void handle(e.data))
else process.on('message', (m) => void handle(m))
