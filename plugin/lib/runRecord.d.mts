export interface E2eSet {
  all: boolean
  names: string[]
}

export interface Part {
  cwd: string
  key: string
  text: string
  e2e: E2eSet | null
}

export interface RunRequest {
  parts: Part[]
  e2e: E2eSet | null
  golden: boolean
}

export interface GreenRecord {
  ts: string
  commit: string | null
  tree: string
  source: string | null
  parts: Part[]
  e2e: E2eSet | null
  golden: boolean
  crashRerun?: string[]
}

export function runFolder(cwd: string): { root: string; start: string } | null

export function splitParts(command: string, root?: string, start?: string): Part[]

export function e2eOfParts(parts: Part[]): E2eSet | null

export function recordFile(repo: string): string | null

export function treeOf(cwd: string): string | null

export function appendGreen(
  repo: string,
  rec: { commit?: string | null; tree: string; source?: string | null; parts?: Part[]; e2e?: E2eSet | null; golden?: boolean; crashRerun?: string[] }
): GreenRecord | null

export function readRecords(repo: string): GreenRecord[]

export function covered(repo: string, tree: string | null, request: string | Partial<RunRequest>): GreenRecord | null

export function coversRun(green: string, red: string | Partial<RunRequest>): boolean

export function devMoveCovered(
  repo: string,
  tree: string | null,
  request: string | Partial<RunRequest>,
  opts?: { base?: string }
): { record: GreenRecord; files: string[] } | null

export function gateCover(ctx?: { repo?: string | null; merged?: boolean }): ((run: { exit?: number; command?: string }) => GreenRecord | null) & {
  note(): string | undefined
}

export function coveredLater(
  runs: { exit?: number; command?: string }[],
  run: { exit?: number; command?: string },
  ok?: (g: { exit?: number; command?: string }) => boolean
): boolean
