import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as src from '../lib/video-source.mjs';
import * as frm from '../lib/video-frames.mjs';
import * as gem from '../lib/video-gemini.mjs';
import * as tools from '../lib/video-tools.mjs';

const USAGE = 'usage: cx-video search <topic> [--limit N] | fetch <url> --out <dir> | storyboard <dir> [--floor S] '
  + '| frames <dir> --at t1,t2 [--width W] | gemini <url> [--timeout S] | cleanup <dir> | tools [--whisper]';
const BOOL = new Set(['whisper']);
const DEFAULTS = { ...src, ...frm, ...gem, ...tools };

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { pos.push(argv[i]); continue; }
    const name = argv[i].slice(2);
    if (BOOL.has(name)) flags[name] = true;
    else flags[name] = argv[++i];
  }
  return { pos, flags };
}

const num = (v, name) => {
  const n = Number(v);
  if (v === undefined || v === true || !Number.isFinite(n)) throw new Error(`--${name} needs a number, got: ${v}`);
  return n;
};

function findVideo(dir) {
  const f = readdirSync(dir).find((x) => /^video\.(mp4|mkv|webm)$/i.test(x));
  if (!f) throw new Error(`no video.mp4 in ${dir}; run fetch first`);
  return join(dir, f);
}

export async function main(argv, deps = {}) {
  const d = { ...DEFAULTS, write: (s) => process.stdout.write(s), ...deps };
  const emit = (o) => d.write(JSON.stringify(o) + '\n');
  const [cmd, ...rest] = argv;
  if (!cmd) { emit({ ok: false, error: USAGE }); return 1; }
  const { pos, flags } = parseArgs(rest);
  try {
    switch (cmd) {
      case 'search': {
        if (!pos[0]) throw new Error(USAGE);
        const limit = flags.limit === undefined ? undefined : num(flags.limit, 'limit');
        const results = await d.search(pos[0], limit === undefined ? {} : { limit });
        emit({ ok: true, results });
        return 0;
      }
      case 'fetch': {
        if (!pos[0] || !flags.out) throw new Error('usage: fetch <url> --out <dir>');
        const r = await d.fetchVideo(pos[0], { outDir: flags.out });
        emit({ ok: true, ...r });
        return 0;
      }
      case 'storyboard': {
        if (!pos[0]) throw new Error('usage: storyboard <dir> [--floor S]');
        const opts = { outDir: join(pos[0], 'storyboard') };
        if (flags.floor !== undefined) opts.floor = num(flags.floor, 'floor');
        const r = await d.storyboard(findVideo(pos[0]), opts);
        emit({ ok: true, ...r });
        return 0;
      }
      case 'frames': {
        if (!pos[0] || !flags.at) throw new Error('usage: frames <dir> --at t1,t2 [--width W]');
        const times = String(flags.at).split(',').map((s) => Number(s.trim()));
        const opts = { outDir: join(pos[0], 'frames') };
        if (flags.width !== undefined) opts.width = num(flags.width, 'width');
        const frames = await d.frames(findVideo(pos[0]), times, opts);
        emit({ ok: true, frames });
        return 0;
      }
      case 'gemini': {
        if (!pos[0]) throw new Error('usage: gemini <url> [--timeout S]');
        const opts = flags.timeout === undefined ? {} : { timeoutMs: num(flags.timeout, 'timeout') * 1000 };
        try {
          emit(await d.askGemini(pos[0], opts));
        } catch (e) {
          emit({ ok: false, reason: e?.message ?? String(e) });
        }
        return 0;
      }
      case 'cleanup': {
        if (!pos[0]) throw new Error('usage: cleanup <dir>');
        const removed = d.cleanupMedia(pos[0]);
        emit({ ok: true, removed });
        return 0;
      }
      case 'tools': {
        d.ensureFfmpeg();
        const yt = await d.ensureYtDlp({});
        const out = { ok: true, ffmpeg: true, ytDlp: yt.path };
        if (flags.whisper) out.whisperModel = (await d.ensureWhisperModel({})).path;
        emit(out);
        return 0;
      }
      default:
        emit({ ok: false, error: USAGE });
        return 1;
    }
  } catch (e) {
    emit({ ok: false, error: e?.message ?? String(e) });
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
