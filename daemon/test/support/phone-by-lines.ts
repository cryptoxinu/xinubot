import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { JsonObject, ReleaseEntry, UpdateStatus } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { ScriptedDevice } from './scripted-client.ts';
import { Shelf } from './update-lab.ts';

/**
 * The owner's phone and a place for releases, for the test in which the real Xinu Host and the real daemon meet
 * (`JoinedTests.swift`): `node phone-by-lines.ts <port of the daemon>`. It reads one JSON object a line and answers each
 * with one. The first line that it writes says how the daemon finds the releases.
 */
const undo: (() => unknown)[] = [];
const t = { after: (fn: () => unknown) => void undo.push(fn) } as unknown as TestContext;

const port = Number(process.argv[2]);
const phone = new ScriptedDevice(
  { daemon: () => ({ port }), clock: systemClock, random: (below) => randomInt(below) },
  'phone',
);
const shelf = await Shelf.open(t);
let entry: ReleaseEntry | null = null;

const status = (): Promise<UpdateStatus> => phone.call('GET', '/update') as unknown as Promise<UpdateStatus>;
/** What the phone was told last. A test that waits in vain ends without a word, and then this says what came instead. */
let told = '';
function tell(now: string): void {
  if (now === told) return;
  told = now;
  process.stderr.write(`phone, ${(performance.now() / 1000).toFixed(1)} s: ${now}\n`);
}
/** The Mac is away for a while in every update, so no answer is no fault here. The test itself has a limit. */
async function until(holds: (s: UpdateStatus) => boolean): Promise<UpdateStatus> {
  for (;;) {
    const s = await status().catch(() => null);
    tell(s === null ? 'no answer' : `${s.current.version}, ${s.state?.state ?? 'no update'}`);
    if (s !== null && holds(s)) return s;
    await sleep(100);
  }
}
const own = (body: Parameters<ScriptedDevice['own']>[0]): JsonObject =>
  phone.own(body) as unknown as JsonObject;

const does: Record<string, (given: Record<string, string>) => Promise<unknown>> = {
  async pair({ qr = '' }) {
    await phone.pair(qr);
  },
  async sign({ version = '' }) {
    if (entry?.version !== version) ({ entry } = shelf.put(version, { entry: { build: 2 } }));
    const { commit, sha256: digest } = entry;
    await until((s) => s.available?.version === version);
    await phone.change('POST', '/update/start', {
      authority: own({ kind: 'release', version, commit, digest }),
    });
  },
  async back({ version = '' }) {
    await until((s) => s.previous?.version === version);
    await phone.change('POST', '/update/back', { authority: own({ kind: 'rollback', version }) });
  },
  rests: ({ state }) => until((s) => s.state?.state === state),
  status,
  async write({ text = '' }) {
    const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
    return phone.send((thread as { id: string }).id, text);
  },
};

const say = (what: unknown): void => console.log(JSON.stringify(what));
say({ args: shelf.args() });
for await (const line of createInterface(process.stdin)) {
  const { do: name = '', ...given } = JSON.parse(line) as Record<string, string>;
  try {
    say({ done: (await does[name]?.(given)) ?? null });
  } catch (e) {
    say({ fault: String(e) });
  }
}
// The test is gone.
phone.close();
for (const fn of undo.reverse()) await fn();
