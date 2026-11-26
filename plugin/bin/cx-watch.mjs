import { buildQueue, statusTable } from '../lib/queue.mjs';

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const cmds = {
  status: () => out(statusTable(buildQueue())),
  calibrate: async () => {
    const { calibrate } = await import('../lib/capacity.mjs');
    out({ ok: true, ...calibrate({}) });
  },
};
const [cmd] = process.argv.slice(2);
if (cmds[cmd]) await cmds[cmd]();
else if (cmd === 'tick') {
  const { run } = await import('../lib/tick.mjs');
  run(process.argv.slice(3));
} else {
  process.stderr.write('cx-watch: usage: cx-watch <status|tick|calibrate>\n');
  process.exit(1);
}
