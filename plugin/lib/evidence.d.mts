export interface E2eMap {
  entries: { glob: string; specs: string[] }[]
  specs: string[]
  [key: string]: unknown
}

export function readE2eMap(root: string, mapPath: string): E2eMap

export function selectSpecs(map: E2eMap, files: string[]): { specs: string[]; all_e2e: boolean }
