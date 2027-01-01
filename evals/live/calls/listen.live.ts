// `node evals/live/calls/listen.live.ts --out <folder>`: the same five calls through each voice whose key is in the
// environment, as sound files and one page to listen to them side by side. Nobody is called: there is no telephone in it.
// It costs money, a few cents for each voice, and it ends at the cap.
import { mkdirSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { wiresBy } from '../../../daemon/src/calls/lines/wire.ts';
import { gemini } from '../../../daemon/src/calls/voices/gemini.ts';
import { grok } from '../../../daemon/src/calls/voices/grok.ts';
import { openai } from '../../../daemon/src/calls/voices/openai.ts';
import { pause, systemClock } from '../../../daemon/src/clock.ts';
import { type OfVoice, pageOf, play, wav } from './listen.ts';
import { SCRIPTS } from './scripts.ts';

const KEYS = {
  gemini: 'XINU_LIVE_GOOGLE_KEY',
  openai: 'XINU_LIVE_OPENAI_KEY',
  grok: 'XINU_LIVE_XAI_KEY',
} as const;
const HOSTS = new Set(['generativelanguage.googleapis.com', 'api.openai.com', 'api.grok.com']);
/** For all voices together. */
const CAP_MICRO = 3_000_000;

const { values } = parseArgs({ options: { out: { type: 'string' } } });
if (values.out === undefined) throw new Error('give --out, a folder for the sound files');
const out = values.out;
mkdirSync(out, { recursive: true });

const wires = wiresBy(() => ({
  connect: (host, port) =>
    HOSTS.has(host)
      ? Promise.resolve(connect({ host, port }))
      : Promise.reject(new Error(`${host} is none of the voices`)),
}));
const signal = AbortSignal.timeout(40 * 60_000);
const parts = { clock: systemClock, signal, wait: (ms: number) => pause(systemClock, ms, signal) };
let spent = 0;
const all: OfVoice[] = [];
for (const maker of [gemini(wires), openai(wires), grok(wires, systemClock)]) {
  const name = KEYS[maker.id];
  const key = process.env[name] ?? '';
  delete process.env[name];
  if (key === '') {
    console.log(`${maker.name}: not asked, for ${name} is not set`);
    continue;
  }
  const lent = {
    signal,
    c: {
      token: () => Promise.resolve(key),
      entry: (entry: string) => (entry === 'token' ? key : undefined),
      claims: () => null,
    },
  };
  const calls: OfVoice['calls'] = [];
  for (const script of SCRIPTS) {
    if (spent >= CAP_MICRO) throw new Error('the cap is reached');
    const played = await play(parts, maker, lent, script);
    spent += played.micro;
    const file = `${maker.id}-${script.id}.wav`;
    writeFileSync(join(out, file), wav(played.sound));
    calls.push({ ...played, file });
    console.log(
      `${maker.name}, ${script.title}: ${played.failed ?? `${String(played.turns.length)} answers`}`,
    );
  }
  all.push({ name: maker.name, calls });
}
if (all.length === 0) throw new Error(`no key is set: ${Object.values(KEYS).join(', ')}`);
writeFileSync(join(out, 'index.html'), pageOf(all));
console.log(`${(spent / 1_000_000).toFixed(2)} dollars. Open ${join(out, 'index.html')}`);
