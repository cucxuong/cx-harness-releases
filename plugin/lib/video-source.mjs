import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureYtDlp, ensureWhisperModel, ensureFfmpeg, withYtDlpUpdate } from './video-tools.mjs';

const FORMAT = 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720]';
const MEDIA_RE = /\.(mp4|m4a|webm|mkv|mp3|opus|wav)$/i;

export function defaultRun(cmd, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) return resolve({ stdout, stderr });
      const e = new Error(`${cmd} exit ${code}: ${stderr.trim().slice(-500)}`);
      e.stdout = stdout;
      reject(e);
    });
  });
}

function toSec(t) {
  const parts = t.replace(',', '.').split(':').map(Number);
  return parts.reduce((a, p) => a * 60 + p, 0);
}

const round3 = (n) => Math.round(n * 1000) / 1000;

function decode(s) {
  return s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

const TIME_RE = /^((?:\d+:)?\d+:\d+[.,]\d+)\s+-->\s+((?:\d+:)?\d+:\d+[.,]\d+)/;

function parseCues(text, collapse) {
  const segs = [];
  let prev = new Set();
  const lines = text.replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].trim().match(TIME_RE);
    if (!m) continue;
    const cueLines = [];
    let j = i + 1;
    for (; j < lines.length && !TIME_RE.test(lines[j].trim()); j++) {
      const t = decode(lines[j].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
      if (t) cueLines.push(t);
      else if (cueLines.length) break;
    }
    i = j - 1;
    const fresh = collapse ? cueLines.filter((l) => !prev.has(l)) : cueLines;
    if (collapse) prev = new Set(cueLines);
    if (!fresh.length) continue;
    segs.push({ start: round3(toSec(m[1])), end: round3(toSec(m[2])), text: fresh.join(' ') });
  }
  return segs;
}

export const parseVtt = (text, { collapse = true } = {}) => parseCues(text, collapse);
export const parseSrt = (text) => parseCues(text, false);

const baseLang = (k) => String(k).split(/[-_]/)[0].toLowerCase();

function spokenBase(info) {
  if (info.language) return baseLang(info.language);
  const orig = Object.keys(info.automatic_captions ?? {}).find((k) => k.endsWith('-orig'));
  return orig ? baseLang(orig) : null;
}

export function chooseSubs(info) {
  const sb = spokenBase(info);
  const manual = Object.keys(info.subtitles ?? {}).filter((k) => k !== 'live_chat');
  if (manual.length) {
    const lang = (sb && (manual.find((k) => k === info.language) ?? manual.find((k) => baseLang(k) === sb))) || manual[0];
    return { source: 'manual', lang };
  }
  if (sb) {
    const auto = Object.keys(info.automatic_captions ?? {});
    const lang = auto.find((k) => k.toLowerCase() === `${sb}-orig`)
      ?? auto.find((k) => k.endsWith('-orig') && baseLang(k) === sb)
      ?? auto.find((k) => k === info.language)
      ?? auto.find((k) => k.toLowerCase() === sb);
    if (lang) return { source: 'auto', lang };
  }
  return { source: 'whisper', lang: null };
}

const URL_RE = /^https?:\/\/\S+$/;

function subtitleState(info) {
  const s = chooseSubs(info).source;
  return s === 'whisper' ? 'none' : s;
}

async function ytInfo(url, { ytDlp, run, spawnOpt }) {
  const { stdout } = await withYtDlpUpdate(() => run(ytDlp, ['--no-playlist', '--dump-json', '--skip-download', '--', url]), { ytDlp, ...spawnOpt });
  return JSON.parse(stdout.trim().split('\n')[0]);
}

export async function search(topic, { limit = 5, ytDlp, run = defaultRun, root } = {}) {
  ytDlp ??= (await ensureYtDlp({ root })).path;
  const argv = ['--dump-json', '--skip-download', '--ignore-errors', '--', `ytsearch${limit}:${topic}`];
  const { stdout } = await withYtDlpUpdate(async () => {
    try {
      return await run(ytDlp, argv);
    } catch (e) {
      if (e?.stdout?.trim()) return { stdout: e.stdout };
      throw e;
    }
  }, { ytDlp });
  const out = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    try {
      const f = JSON.parse(line);
      out.push({
        id: f.id,
        url: f.webpage_url ?? `https://www.youtube.com/watch?v=${f.id}`,
        title: f.title ?? null,
        channel: f.channel ?? f.uploader ?? null,
        duration: f.duration ?? null,
        view_count: f.view_count ?? null,
        upload_date: f.upload_date ?? null,
        subtitles: subtitleState(f),
      });
    } catch {
    }
  }
  return out;
}

function filterPath(p) {
  if (p.includes("'")) throw new Error(`unsupported model path (contains a single quote): ${p}`);
  return `'${p.replace(/\\/g, '/').replace(/[:,[\];]/g, '\\$&')}'`;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function findFile(dir, re) {
  return readdirSync(dir).find((f) => re.test(f));
}

export async function fetchVideo(url, { outDir, ytDlp, whisperModel, run = defaultRun, root, spawn: spawnFn } = {}) {
  if (typeof url !== 'string' || !URL_RE.test(url)) throw new Error(`invalid url (expected http(s) url): ${url}`);
  mkdirSync(outDir, { recursive: true });
  ytDlp ??= (await ensureYtDlp({ root })).path;
  const spawnOpt = spawnFn ? { spawn: spawnFn } : {};
  const info = await ytInfo(url, { ytDlp, run, spawnOpt });
  const choice = chooseSubs(info);
  for (const f of readdirSync(outDir)) if (/\.vtt$/i.test(f) || f === 'asr.srt') rmSync(join(outDir, f), { force: true });
  const subArgs = [];
  if (choice.source === 'manual') subArgs.push('--write-subs', '--sub-langs', escapeRe(choice.lang), '--sub-format', 'vtt');
  else if (choice.source === 'auto') subArgs.push('--write-auto-subs', '--sub-langs', escapeRe(choice.lang), '--sub-format', 'vtt');
  const download = (fmt) => withYtDlpUpdate(
    () => run(ytDlp, ['-f', fmt, '--merge-output-format', 'mp4', '-o', join(outDir, 'video.%(ext)s'), '--no-playlist', ...subArgs, '--', url]),
    { ytDlp, ...spawnOpt },
  );
  let formatFallback = false;
  try {
    await download(FORMAT);
  } catch (e) {
    if (!/requested format is not available/i.test(String(e?.message))) throw e;
    formatFallback = true;
    await download('b/w');
  }

  let source = choice.source;
  let lang = choice.lang;
  let segments = [];
  if (source !== 'whisper') {
    const vtt = findFile(outDir, new RegExp(`\\.${escapeRe(choice.lang)}\\.vtt$`, 'i')) ?? findFile(outDir, /\.vtt$/i);
    if (vtt) segments = parseVtt(readFileSync(join(outDir, vtt), 'utf8'), { collapse: source === 'auto' });
  }
  if (!segments.length) {
    source = 'whisper';
    lang = 'auto';
    const video = findFile(outDir, /^video\.(mp4|mkv|webm)$/i);
    if (!video) throw new Error(`no downloaded video in ${outDir} for whisper transcription`);
    ensureFfmpeg(spawnOpt);
    whisperModel ??= (await ensureWhisperModel({ root })).path;
    const af = `whisper=model=${filterPath(whisperModel)}:language=auto:destination=asr.srt:format=srt`;
    await run('ffmpeg', ['-y', '-i', video, '-vn', '-af', af, '-f', 'null', '-'], { cwd: outDir });
    let srt;
    try {
      srt = readFileSync(join(outDir, 'asr.srt'), 'utf8');
    } catch {
      throw new Error(`ffmpeg whisper exited 0 but wrote no asr.srt in ${outDir}; check the ffmpeg build has the whisper filter`);
    }
    segments = parseSrt(srt);
  }
  const meta = {
    id: info.id, url: info.webpage_url ?? url, title: info.title, channel: info.channel ?? info.uploader ?? null,
    duration: info.duration ?? null, view_count: info.view_count ?? null, upload_date: info.upload_date ?? null,
    ...(formatFallback ? { format_fallback: true } : {}),
  };
  writeFileSync(join(outDir, 'meta.json'), JSON.stringify(meta, null, 2));
  writeFileSync(join(outDir, 'transcript.json'), JSON.stringify({ source, lang, segments }, null, 2));
  return { ...meta, dir: outDir, source, lang, segments: segments.length };
}

export function cleanupMedia(dir) {
  const removed = [];
  for (const f of readdirSync(dir)) {
    if (MEDIA_RE.test(f)) {
      rmSync(join(dir, f), { force: true });
      removed.push(f);
    }
  }
  return removed;
}
