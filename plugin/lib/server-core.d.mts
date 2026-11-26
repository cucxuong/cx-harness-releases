import type { ChildProcess } from 'node:child_process'

type Env = Record<string, string | undefined>

export function serverEnv(env: Env, home: string): Record<string, string>

export function autostartOn(env: Env): boolean

export function appCopy(env: Env): boolean

export function pluginSource(env: Env): 'app' | 'github' | 'git' | 'other' | null

export function cmpSemver(a: string | null | undefined, b: string | null | undefined): number

export function upgradeDue(home: string, root: string): boolean

export function spawnServer(o: { env: Env; home: string; entry: string; node: string }): ChildProcess

export function ensureServer(o: { env?: Env; root: string; timeoutMs?: number; node?: string; nodeVersion?: string }): Promise<Record<string, unknown>>
