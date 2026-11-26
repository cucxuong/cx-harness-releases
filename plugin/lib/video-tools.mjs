import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveRoot } from './root.mjs';

const WHISPER_BASE = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
const YTDLP_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

function ytDlpAsset(platform = process.platform) {
  if (platform === 'win32') return 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos';
  return 'yt-dlp';
}

export function toolPaths(root, platform = process.platform) {
  const modelDir = join(root, 'bin');
  return { binDir: modelDir, modelDir, ytDlp: join(modelDir, ytDlpAsset(platform)) };
}

async function download(fetchFn, url, dest) {
  mkdirSync(join(dest, '..'), { recursive: true });
  const part = dest + '.part';
  rmSync(part, { force: true });
  const res = await fetchFn(url);
  if (!res || !res.ok) throw new Error(`download failed: ${url} (HTTP ${res?.status ?? 'no response'})`);
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length === 0) throw new Error(`download failed: ${url} (empty body)`);
  const expected = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(expected) && expected > 0 && expected !== body.length) {
    throw new Error(`download failed: ${url} (size ${body.length} != content-length ${expected})`);
  }
  try {
    writeFileSync(part, body);
    renameSync(part, dest);
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
}

export async function ensureYtDlp({ root = resolveRoot().root, fetch: fetchFn = globalThis.fetch, platform = process.platform } = {}) {
  const { ytDlp } = toolPaths(root, platform);
  if (existsSync(ytDlp)) return { path: ytDlp, downloaded: false };
  await download(fetchFn, YTDLP_BASE + ytDlpAsset(platform), ytDlp);
  if (platform !== 'win32') chmodSync(ytDlp, 0o755);
  return { path: ytDlp, downloaded: true };
}

export async function ensureWhisperModel({ root = resolveRoot().root, fetch: fetchFn = globalThis.fetch, name = 'ggml-small.bin' } = {}) {
  const path = join(toolPaths(root).modelDir, name);
  if (existsSync(path)) return { path, downloaded: false };
  await download(fetchFn, WHISPER_BASE + name, path);
  return { path, downloaded: true };
}

export function ensureFfmpeg({ spawn = spawnSync } = {}) {
  for (const cmd of ['ffmpeg', 'ffprobe']) {
    const r = spawn(cmd, ['-version'], { stdio: 'ignore' });
    if (r?.error || r?.status !== 0) throw new Error(`${cmd} not found on PATH; install ffmpeg (8+ with whisper filter) and retry`);
  }
  return { ok: true };
}

const EXTRACT_RE = /unable to extract|extractor error|sign in to confirm/i;

export async function withYtDlpUpdate(run, { ytDlp, spawn = spawnSync } = {}) {
  try {
    return await run();
  } catch (e) {
    if (!EXTRACT_RE.test(String(e?.message ?? e))) throw e;
    let upd;
    try {
      upd = spawn(ytDlp, ['-U'], { stdio: 'ignore' });
    } catch (ue) {
      upd = { error: ue };
    }
    if (upd?.error || upd?.status !== 0) {
      throw new Error(`yt-dlp -U failed (${upd?.error?.message ?? `exit ${upd?.status}`}) after: ${e?.message ?? e}`);
    }
    return await run();
  }
}
