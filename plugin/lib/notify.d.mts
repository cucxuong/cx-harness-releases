export function headlessNotify(
  toast: { event: string; title?: string; body?: string; target?: string },
  deps?: { spawn?: (...args: unknown[]) => unknown }
): { ledger: string | null; toast: boolean }
