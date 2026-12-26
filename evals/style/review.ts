// The owner reads thirty invented messages in their own voices and says of each whether it is good, not them, or wrong.
//
//   pnpm --filter @xinu/evals review:style                                   with the scripted model, and it costs nothing
//   pnpm --filter @xinu/evals review:style --folder <new folder> --voices <the folder owner/voices> \
//     --live anthropic --model <name>                                        with a real one, about 0.40 dollars a round
//
// The key of the real one is read from XINU_LIVE_<PROVIDER>_KEY. Started again it goes on where it was, and when all are
// marked it writes thirty new ones, which have learned from the last. Drafts and marks stay in the folder.
import { mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { OWN_ADDRESS } from '../../daemon/src/models/profiles.ts';
import { PROVIDERS } from '../live/models/providers.ts';
import { type Writer, openDesk, resultOf } from './desk.ts';
import { servePage } from './page.ts';

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    folder: { type: 'string', default: join(import.meta.dirname, '../.review') },
    voices: { type: 'string' },
    live: { type: 'string' },
    model: { type: 'string' },
    cap: { type: 'string', default: '2' },
    again: { type: 'boolean', default: false },
  },
});

function writerOf(slug: string, model: string | undefined): Writer {
  const spec = PROVIDERS.find((p) => p.slug === slug);
  if (spec === undefined) throw new Error(`--live is one of ${PROVIDERS.map((p) => p.slug).join(', ')}`);
  if (model === undefined) throw new Error('--live needs --model, the name of the model that writes');
  const name = `XINU_LIVE_${slug.toUpperCase()}_KEY`;
  const key = process.env[name] ?? '';
  // Read once; nothing that starts later finds it.
  delete process.env[name];
  if (key === '') throw new Error(`there is no key in ${name}`);
  const cap = Number(values.cap);
  if (!(cap > 0 && cap <= 5)) throw new Error('--cap must be more than 0 and at most 5 dollars');
  const baseUrl = spec.baseUrl ?? OWN_ADDRESS[spec.wire];
  if (baseUrl === undefined) throw new Error(`${slug} has no address`);
  return { slug, wire: spec.wire, model, key, baseUrl, capMicro: Math.round(cap * 1_000_000) };
}

const say = (line: string): void => console.log(line);
const ends: (() => unknown)[] = [];
const stop = async (): Promise<void> => {
  for (let end = ends.pop(); end !== undefined; end = ends.pop()) await end();
};
// `pnpm` starts this in the folder of the package, and a path is meant from where the owner stands.
const from = (path: string): string => resolve(process.env['INIT_CWD'] ?? process.cwd(), path);
try {
  mkdirSync(from(values.folder), { recursive: true, mode: 0o700 });
  say('Writing thirty messages.');
  const desk = await openDesk(
    { after: (fn) => void ends.push(fn as () => unknown) },
    {
      ...{ folder: realpathSync(from(values.folder)), again: values.again, told: (line) => say(`  ${line}`) },
      ...(values.voices === undefined ? {} : { voices: from(values.voices) }),
      ...(values.live === undefined ? {} : { writer: writerOf(values.live, values.model) }),
    },
  );
  const page = await servePage(desk, resultOf);
  ends.push(() => page.close());
  say(`\nRead them here: ${page.url}\nPress Control-C when you are done. Your marks are kept.`);
  await new Promise<void>((done) => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => done());
  });
  say(`\n${resultOf(desk.shown()).join('\n')}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  await stop();
}
