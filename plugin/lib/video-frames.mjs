import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAXBUF = 256 * 1024 * 1024;

function ffmpeg(args, opts = {}) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', ...args], { maxBuffer: MAXBUF, ...opts });
  if (r.error) throw new Error(`ffmpeg failed to start: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ffmpeg exit ${r.status}: ${String(r.stderr || '').split('\n').slice(-6).join('\n')}`);
  return r;
}

export function dHash(gray) {
  if (!gray || gray.length < 72) throw new Error('dHash needs a 9x8 gray buffer (72 bytes)');
  let h = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      h = (h << 1n) | (gray[y * 9 + x] > gray[y * 9 + x + 1] ? 1n : 0n);
    }
  }
  return h;
}

export function hamming(a, b) {
  let x = BigInt(a) ^ BigInt(b);
  let n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

export function dedupe(items, { threshold = 6, window = 4 } = {}) {
  const kept = [];
  for (const it of items) {
    const recent = kept.slice(-window);
    if (recent.some(k => hamming(k.hash, it.hash) <= threshold)) continue;
    kept.push(it);
  }
  return kept;
}

function fontFile() {
  const list = process.platform === 'win32' ? ['C:/Windows/Fonts/arial.ttf']
    : process.platform === 'darwin' ? ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Helvetica.ttc']
    : ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans.ttf'];
  return list.find(existsSync) || null;
}

function drawtext(t, font) {
  const ff = font ? `fontfile='${font.replace(/:/g, '\\:')}':` : '';
  return `drawtext=${ff}text='${t.toFixed(1)}s':x=6:y=6:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.6`;
}

function tileGrid(files, times, cols, rows, out) {
  const modes = [];
  const font = fontFile();
  if (font) modes.push({ font });
  modes.push({ font: null });
  modes.push(null);
  for (const mode of modes) {
    const inputs = files.flatMap(f => ['-i', f]);
    const chain = files.map((_, i) => `[${i}:v]${mode ? drawtext(times[i], mode.font) : 'null'}[l${i}]`).join(';');
    const cat = files.map((_, i) => `[l${i}]`).join('') + `concat=n=${files.length}:v=1:a=0,tile=${cols}x${rows}[o]`;
    try {
      ffmpeg(['-y', ...inputs, '-filter_complex', `${chain};${cat}`, '-map', '[o]', '-frames:v', '1', out]);
      return { labels: !!mode };
    } catch (e) {
      if (!mode) throw e;
    }
  }
  throw new Error('unreachable');
}

export function storyboard(video, {
  outDir, floor = 10, scene = 0.3, cols = 4, rows = 4, thumbWidth = 384,
  threshold = 6, window = 4, maxCandidates = 1200, tmpRoot = tmpdir(),
} = {}) {
  if (!outDir) throw new Error('storyboard needs outDir');
  mkdirSync(outDir, { recursive: true });
  const tmp = mkdtempSync(join(tmpRoot, 'sb-'));
  try {
    const sel = `select='gt(scene,${scene})+isnan(prev_selected_t)+gte(t-prev_selected_t,${floor})',showinfo,split=2[a][b]`;
    const fg = `[0:v]${sel};[a]scale=${thumbWidth}:-2[t];[b]scale=9:8:flags=area,format=gray[g]`;
    const rawFile = join(tmp, 'hash.raw');
    const r = ffmpeg(['-i', video, '-filter_complex', fg,
      '-map', '[t]', '-fps_mode', 'vfr', '-q:v', '3', join(tmp, 'c%05d.jpg'),
      '-map', '[g]', '-fps_mode', 'vfr', '-f', 'rawvideo', rawFile]);
    const times = [...String(r.stderr).matchAll(/pts_time:([0-9.]+)/g)].map(m => Number(m[1]));
    const raw = readFileSync(rawFile);
    const n = Math.min(times.length, Math.floor(raw.length / 72));
    let items = [];
    for (let i = 0; i < n; i++) items.push({ i: i + 1, t: times[i], hash: dHash(raw.subarray(i * 72, i * 72 + 72)) });
    if (items.length > maxCandidates) {
      const step = items.length / maxCandidates;
      items = Array.from({ length: maxCandidates }, (_, k) => items[Math.floor(k * step)]);
    }
    const kept = dedupe(items, { threshold, window });
    const thumb = k => join(tmp, `c${String(k.i).padStart(5, '0')}.jpg`);
    const grids = [];
    let labels = true;
    const per = cols * rows;
    for (let g = 0; g * per < kept.length; g++) {
      const chunk = kept.slice(g * per, (g + 1) * per);
      const file = join(outDir, `grid-${String(g + 1).padStart(2, '0')}.jpg`);
      const res = tileGrid(chunk.map(thumb), chunk.map(k => k.t), cols, rows, file);
      if (!res.labels) labels = false;
      grids.push({ file, cells: chunk.map((k, index) => ({ t: k.t, index })) });
    }
    const out = { grids, labels, candidates: n };
    if (!labels) out.warning = 'drawtext unavailable; grids have no timestamp labels (see cells[].t in the index)';
    return out;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

export function frames(video, times, { outDir, width = 1280 } = {}) {
  if (!outDir) throw new Error('frames needs outDir');
  const badInput = times.filter(t => typeof t !== 'number' || !Number.isFinite(t) || t < 0);
  if (badInput.length) throw new Error(`invalid timestamps (need finite seconds >= 0): ${badInput.join(', ')}`);
  mkdirSync(outDir, { recursive: true });
  const out = [];
  const missing = [];
  times.forEach((t, i) => {
    const file = join(outDir, `frame-${i}-${Math.round(t * 1000)}.jpg`);
    rmSync(file, { force: true });
    try {
      ffmpeg(['-y', '-ss', String(t), '-i', video, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '2', file]);
    } catch { }
    if (existsSync(file) && statSync(file).size > 0) out.push({ t, file });
    else { rmSync(file, { force: true }); missing.push(t); }
  });
  if (missing.length) throw new Error(`no frame produced at: ${missing.join(', ')} (past end of video?)`);
  return out;
}
