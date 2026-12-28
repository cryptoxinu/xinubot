import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { HealthDaysAnswer, HealthKind, HealthReading, HealthState, Json, JsonObject } from '@xinu/proto';
import { type ModelSocket, modelOnSocket, ownFolder } from '../../support/model-socket.ts';
import type { ScriptedDevice } from '../../support/scripted-client.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import { accountId } from '../../support/sign-in.ts';
import { askFor, signs } from '../../support/strangers.ts';
import type { WholeDaemon } from '../../support/whole-daemon.ts';

/** A made-up number of steps that stands nowhere else, and how it looks in a sentence. */
export const STEPS = 48_213;
const NUMBER = /(?<![0-9A-Za-mo-z_-])48[,.]?213(?![0-9A-Za-z_-])/;
/** A word that only an answer about it has. */
export const WORD = 'marigold';
export const SAID = `You walked 48,213 steps, a ${WORD} day.`;
export const isIn = (v: unknown): boolean => {
  const text = typeof v === 'string' ? v : JSON.stringify(v);
  return NUMBER.test(text) || text.includes(WORD);
};

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const calls = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
export const READS: Turn = calls('health_numbers', { op: 'read' });
/** The same call as the program of a plan makes it, for a tool that is not among those it was given. */
export const ENVELOPE = { name: 'health_numbers', operation: 'read', args: {} } as const;

/** What the owner has just written, as the model is given it. */
export const lastWords = (s: Seen): string => {
  const own = s.blocks.filter((b) => b.role === 'user' && b.type === 'text').at(-1);
  return own?.text ?? own?.body ?? '';
};
export const isAfterTool = (s: Seen): boolean => (s.blocks.at(-1)?.type ?? '').includes('result');

/**
 * Every model in a talk: that of the owner's own says the number, any other asks for the numbers when the owner speaks of
 * steps. `rest` answers what is asked beside the talk.
 */
export const walks =
  (rest: (s: Seen) => Turn | undefined = () => undefined) =>
  (s: Seen): Turn =>
    rest(s) ??
    (JSON.stringify(s.blocks).includes('<owner_said>')
      ? says('{"items":[]}')
      : isAfterTool(s) || s.provider === HOME.slug
        ? says(SAID)
        : lastWords(s).includes('steps')
          ? READS
          : says('All right.'));

export const shown = async (d: { phone: ScriptedDevice }): Promise<HealthDaysAnswer> =>
  (await d.phone.call('GET', '/health-days')) as unknown as HealthDaysAnswer;

export async function switchOn(
  d: { phone: ScriptedDevice },
  kinds: HealthKind[] = ['steps'],
  from?: string,
): Promise<HealthState> {
  const { state } = await shown(d);
  const body = { kind: 'health_kinds' as const, revision: state.revision + 1, kinds };
  const authority = d.phone.own({ ...body, ...(from === undefined ? {} : { from }) });
  return (await d.phone.change('PUT', '/health-days/kinds', {
    authority: authority as unknown as JsonObject,
  })) as unknown as HealthState;
}
export const switchOff = async (d: { phone: ScriptedDevice }): Promise<HealthState> =>
  (await d.phone.change('POST', '/health-days/off')) as unknown as HealthState;

export const plus = (day: string, days: number): string =>
  Temporal.PlainDate.from(day).add({ days }).toString();

/** What the phone sends of what it has read. Without `at` it was read right now, and by the switch as it stands. */
export async function report(
  d: WholeDaemon,
  days: HealthReading[],
  o: { revision?: number; readAt?: number; zone?: string } = {},
): Promise<JsonObject> {
  const { state } = await shown(d);
  return {
    revision: o.revision ?? state.revision,
    zone: o.zone ?? 'UTC',
    readAt: o.readAt ?? d.host.clock.now(),
    days: days as unknown as Json,
  };
}
export const sendDays = async (
  d: WholeDaemon,
  days: HealthReading[],
  o: Parameters<typeof report>[2] = {},
): Promise<HealthState> =>
  (await d.phone.change('POST', '/health-days', await report(d, days, o))) as unknown as HealthState;

/** Switched on, with the made-up number of yesterday and smaller ones before it. */
export async function withSteps(d: WholeDaemon): Promise<{ today: string }> {
  await switchOn(d);
  const { to: today } = await shown(d);
  const before = [2, 3, 4].map((n) => ({ kind: 'steps' as const, day: plus(today, -n), value: 4_000 + n }));
  await sendDays(d, [{ kind: 'steps', day: plus(today, -1), value: STEPS }, ...before]);
  return { today };
}

/** A model of the owner's own, on a socket of this host, that the owner has signed for on the phone. */
export const HOME = {
  ...{ id: 'H', label: 'At home', slug: 'home', wire: 'openai_compatible' as const, model: 'own' },
} as const;
export async function atHome(t: TestContext, d: WholeDaemon): Promise<ModelSocket> {
  const folder = ownFolder(t);
  chmodSync(folder, 0o700);
  const socket = join(folder, 'model.sock');
  d.store.tx((x) => {
    x.prepare(
      `UPDATE accounts SET config = json_set(json_remove(config, '$.provider.baseUrl', '$.provider.keyName'),
         '$.provider.socket', ?, '$.provider.auth', 'none') WHERE id = ?`,
    ).run([socket, accountId(HOME.id)]);
    x.prepare("DELETE FROM policy_items WHERE key = 'personal/home'").run();
  });
  const server = await modelOnSocket(t, socket, d.server);
  const entry = {
    ...{ kind: 'provider_entry', key: 'personal/home' },
    value: {
      ...{ slug: 'home', kind: 'model', dataClasses: ['public', 'personal'], trains: 'no', socket },
      ...{ models: [{ model: 'own' }], profiles: { [accountId(HOME.id)]: true } },
    },
  };
  await askFor(d.phone, entry);
  await signs(d, d.phone, entry);
  return server;
}

export const botSaid = (d: WholeDaemon, thread: string): string[] =>
  d
    .rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot' ORDER BY n", thread)
    .map((x) => String(x['blocks']));

/** No provider but the owner's own was ever sent the number, in whatever part of a request. */
export function noCloudSawIt(d: WholeDaemon): void {
  for (const s of d.script.seen)
    if (s.provider !== HOME.slug) assert.ok(!isIn(s), `${s.provider}/${s.model} was sent the number`);
}
