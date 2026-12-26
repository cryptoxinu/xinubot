import type { TestContext } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Capability } from '../../src/models/types.ts';
import { dataDir } from '../../src/store/datadir.ts';
import type { Eyes } from '../pictures/support/eyes.ts';
import { Refused, type ScriptedDevice } from './scripted-client.ts';
import type { ScriptError, Turn } from './scripted-provider/script.ts';
import type { SignIn } from './sign-in.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

type Own = Omit<SignIn, 'baseUrl' | 'keyName'>;
/** Beside the model `main` of `fake`: `second` of another provider, which the space Personal may use. */
export const SECOND: Own = {
  ...{ id: 'B', label: 'Another key', slug: 'other', wire: 'openai_compatible', model: 'second' },
};
/** The same, set up behind `main`, so that it stands in when `main` cannot answer. */
export const BEHIND: Own = { ...SECOND, role: 'background' };
export const SEES: Capability[] = ['cache', 'images'];

export const main = { provider: 'fake', model: 'main' };
export const second = { provider: 'other', model: 'second' };
export const fixed = (...refs: Json[]): JsonObject => ({ refs, mode: 'fixed' });

export const says = (provider: 'fake' | 'other', text = 'Here.'): Turn => ({
  expect: { provider },
  events: [{ text }, { stop: 'end' }],
});
export const fails = (
  error: ScriptError = { code: 'provider_capacity', retryAfterMs: 3_600_000 },
  provider: 'fake' | 'other' = 'fake',
): Turn => ({ expect: { provider }, events: [{ error }] });

export async function twoModels(
  t: TestContext,
  turns: Turn[],
  signIns: Own[] = [SECOND],
  eyes?: Eyes,
): Promise<WholeDaemon> {
  const d = await wholeDaemon(t, turns, {
    signIns,
    ...(eyes === undefined ? {} : { fixtures: eyes.fixtures }),
  });
  if (eyes !== undefined) eyes.folder = dataDir(d.root).blobs;
  await d.host.need('bots');
  return d;
}

interface Card {
  id: string;
  state: string;
  body: JsonObject;
}
/** The cards of a talk, or of all, in their order. */
export const cards = (d: WholeDaemon, kind: string, threadId = '%'): Card[] =>
  d
    .rows('SELECT id, state, body FROM cards WHERE thread_id LIKE ? AND kind = ? ORDER BY id', threadId, kind)
    .map((c) => ({
      ...{ id: String(c['id']), state: String(c['state']) },
      body: JSON.parse(String(c['body'])) as JsonObject,
    }));
/** What the daemon has told in a talk without a model. */
export const lines = (d: WholeDaemon, threadId: string): string[] =>
  cards(d, 'notice', threadId).map((c) => c.body['text'] as string);

export const refused = (code: string) => (e: unknown) => e instanceof Refused && e.code === code;

/** The signature of the owner on the one change of the policy that waits. */
export async function sign(d: WholeDaemon, phone: ScriptedDevice = d.phone): Promise<string> {
  const { pending, policyVersion } = (await phone.call('GET', '/policy')) as unknown as {
    pending: { pendingId: string; diff: string }[];
    policyVersion: number;
  };
  const [asked, ...more] = pending;
  if (asked === undefined || more.length > 0 || phone.approve === null)
    throw new Error(`${pending.length} changes wait`);
  const body = canonicalJson({
    ...{ v: 1, kind: 'policy', pendingId: asked.pendingId, diffDigest: sha256Hex(asked.diff), policyVersion },
    ...{ expiresAt: d.host.clock.now() + 60_000, deviceId: phone.id, nonce: phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  });
  const authority = { body, keyId: phone.approve.keyId, signature: phone.approve.sign(body) };
  await phone.change('POST', '/policy/confirm', { authority });
  return asked.pendingId;
}

/** The turns in which the first bot makes another one, for `madeBot`. */
export const MAKES_ADA: Turn[] = [
  {
    events: [
      {
        tool_call: {
          name: 'tool_call',
          args: {
            ...{ op: 'call', name: 'bot_admin', operation: 'create' },
            args: {
              ...{ slug: 'ada', spaces: ['personal'], name: 'Ada', soul: 'Ada reads.\n' },
              reason: 'You asked for a reader',
            },
          },
        },
      },
      { stop: 'tool_calls' },
    ],
  },
  { events: [{ text: 'Ada is there.' }, { stop: 'end' }] },
];
/** Makes the bot Ada as the owner does: they ask for it and approve it on the phone. */
export async function madeAda(d: WholeDaemon): Promise<void> {
  const run = await d.ask(await d.thread(), 'Make me a reader.');
  if (run !== 'needs_owner') throw new Error(`the first bot ended ${run}: ${d.lines.slice(-8).join('')}`);
  const state = await d.settled(await d.approve(), 'needs_owner');
  if (state !== 'succeeded') throw new Error(`the first bot ended ${state}`);
}
export async function threadOf(d: WholeDaemon, bot: string, space = 'personal'): Promise<string> {
  const { thread } = await d.phone.change('POST', '/threads', { bot, space });
  return (thread as { id: string }).id;
}
