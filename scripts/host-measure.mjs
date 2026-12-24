// `pnpm host:measure --out <folder>`: what only the owner's own Mac can show. The owner or the builder starts it there,
// from the account of Xinu Host. It asks before each step, needs no new permission and changes no setting.
import { execFile } from 'node:child_process';
import console from 'node:console';
import { existsSync, globSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { isComplete, measureHost, refusal } from '../evals/src/host.ts';
import { fixturesDigest, git, readResults } from '../evals/src/runner.ts';

const ROOT = resolve(import.meta.dirname, '..');
const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    bot: { type: 'string', default: 'chief' },
    app: { type: 'string', default: '/Applications/Xinu Host.app' },
    data: { type: 'string', default: join(homedir(), 'Library/Application Support/XinuBot') },
    client: { type: 'string', default: join(ROOT, 'dist/xinu.mjs') },
  },
});

async function main() {
  if (values.out === undefined) return 'give --out <folder>, outside every repository';
  const out = resolve(values.out);
  const no = refusal({ env: process.env, platform: process.platform, uid: process.getuid?.() ?? 0, out });
  if (no !== null) return no;
  if (!existsSync(values.client)) return 'the xinu client is not built; run pnpm build, or give --client';
  mkdirSync(out, { recursive: true });

  const execute = promisify(execFile);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const hands = {
    async run(program, args, input) {
      const child = execute(program, args, { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
      child.child.stdin?.end(input ?? '');
      return (await child).stdout;
    },
    ask: async (question) => /^y(es)?$/i.test((await terminal.question(`${question} [y/N] `)).trim()),
    say: (line) => console.log(line),
    wait: (ms) => sleep(ms),
    now: () => Date.now(),
  };
  const last = globSync('host-20*.json', { cwd: out }).sort().at(-1);
  const where = {
    ...{ app: values.app, data: values.data, bot: values.bot },
    client: [process.execPath, values.client],
  };
  try {
    const results = await measureHost(hands, where, {
      ...{ commit: git('rev-parse', '--short=12', 'HEAD'), fixtures: fixturesDigest() },
      previous: last === undefined ? null : readResults(join(out, last)),
    });
    const text = `${JSON.stringify(results, null, 2)}\n`;
    writeFileSync(join(out, `host-${results.startedAt.replaceAll(':', '-')}.json`), text);
    const baseline = join(out, 'host-baseline.json');
    if (isComplete(results.metrics) && !existsSync(baseline)) writeFileSync(baseline, text);
    for (const m of results.metrics)
      console.log(`${m.id}: ${m.value?.toFixed(1) ?? '–'} ${m.unit}, ${m.status}`);
    console.log('Only pass or fail goes into PROGRESS.md: pnpm evals:gate --phase 1 --host <folder>');
    return null;
  } finally {
    terminal.close();
  }
}

const refused = await main();
if (refused !== null) {
  console.error(`host-measure: ${refused}`);
  process.exitCode = 2;
}
