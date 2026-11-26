import { createRequire } from 'node:module';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const [out, src, ...overlays] = process.argv.slice(2);
if (!out || !src) {
  console.error('usage: PLAYWRIGHT_MODULE=<dir> node render.mjs <out> <src> [<overlay>...]');
  process.exit(2);
}
const where = process.env.PLAYWRIGHT_MODULE;
const { chromium } = where ? createRequire(import.meta.url)(resolve(where)) : await import('playwright');

const work = mkdtempSync(join(tmpdir(), 'cx-design-render-'));
for (const dir of [src, ...overlays]) cpSync(resolve(dir), work, { recursive: true });
mkdirSync(resolve(out), { recursive: true });

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
  for (const file of readdirSync(join(work, 'views')).filter((f) => f.endsWith('.html'))) {
    await page.goto(pathToFileURL(join(work, 'views', file)).href);
    const png = join(resolve(out), file.replace(/\.html$/, '.png'));
    await page.screenshot({ path: png });
    console.log(png);
  }
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
