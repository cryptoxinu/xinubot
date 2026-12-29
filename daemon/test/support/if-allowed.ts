import assert from 'node:assert/strict';
import type { Json } from '@xinu/proto';
import { sourceRef } from '../../src/connections/registry.ts';
import { epochOf } from '../../src/engine/rows.ts';
import { registerSendFacts } from '../../src/outbound/facts.ts';
import { type SentOrNot, sendIfAllowed } from '../../src/voices/ports.ts';
import type { Draft, ThreadRef } from '../../src/voices/types.ts';
import type { FixtureThread } from '../fakes/fixture-channel.ts';
import { rest } from './engine-start.ts';
import { fakeModule } from './fake-start.ts';
import { MIRA, type OutboundTest, outboundStart, toMira } from './outbound-start.ts';
import { putItem, signItem } from './signer.ts';
import { DEVICE } from './temp-store.ts';

/* What the tests of a send without a tap share (rule 31). */

export const HOUR = 60 * 60_000;
export const IF_ALLOWED = {
  ...{ channel: 'mail', brief: 'the plan comes tomorrow', subject: 'plan', intent: 'send_if_allowed' },
  recipients: [{ handle: MIRA, kind: 'to' }],
};
/** What the owner has signed counts for a talk with somebody else's words in it. What is private elsewhere still asks. */
export const COVERS = { coversTainted: true };

export const uses = (x: OutboundTest): number => x.count('SELECT ifnull(sum(uses), 0) AS n FROM grants');
export const actions = (x: OutboundTest): number => x.count('SELECT count(*) AS n FROM actions');
/** How the run stands that wrote the draft, and what it waits for. */
export const waiting = (x: OutboundTest, d: Draft): [string, string | null] => {
  const row = x.store.readTx((r) =>
    r.prepare('SELECT state, needs, wait_ref FROM runs WHERE id = ?').get([d.runId]),
  );
  const { state, needs, wait_ref: ref } = row ?? {};
  if (state === 'needs_owner') assert.equal(ref, d.id);
  return [String(state), typeof needs === 'string' ? needs : null];
};
/** What the bot was told about its call. */
export const told = (x: OutboundTest): string =>
  JSON.stringify(x.asked.filter((r) => r.output === undefined).at(-1)?.messages ?? '');
/** Asks for the same once more, for the reason that it gives. */
export const again = async (x: OutboundTest, d: Draft, rev = x.now(d).rev): Promise<SentOrNot | undefined> =>
  sendIfAllowed()?.(d.id, { runId: d.runId, stepId: '', rev, signal: new AbortController().signal });
export const codeOf = (s: SentOrNot | undefined): string =>
  s === undefined ? 'nothing' : 'sent' in s ? 'sent' : 'goesAt' in s ? 'goes' : s.notSent.code;

/** The owner has signed this item. */
export const signed = (x: OutboundTest, kind: string, key: string, value: Json): void =>
  x.tx((tx) => {
    const item = { kind, key, value, at: x.clock.now() };
    putItem(tx, { ...item, by: DEVICE, signature: signItem(x.signer, { ...item, epoch: epochOf(tx) }) });
  });
export const everything = (x: OutboundTest): void =>
  signed(x, 'bot_permission', 'primary.mode', 'run_everything');
export const account = (x: OutboundTest, set: string): void =>
  void x.tx((tx) => tx.prepare(`UPDATE accounts SET ${set} WHERE kind = 'mail'`).run());

/** A daemon that knows who is in a thread: Mira, and these. */
export const knowsThreads = (
  t: Parameters<typeof outboundStart>[0],
  more: readonly string[] = [],
): Promise<OutboundTest> => {
  const wire = (): void =>
    registerSendFacts('mail', (target) => {
      const talk = target.channel === 'mail' ? target.replyTo?.threadId : undefined;
      const destination = talk === undefined ? null : sourceRef(target.account, talk);
      return Promise.resolve({ threadPeople: [MIRA, ...more], destination });
    });
  return outboundStart(t, { modules: [fakeModule('mail-facts', { wire })] });
};
/** The same with a thread with Mira, and with these, and the owner's grant to answer all of them there. */
export async function withThread(
  t: Parameters<typeof outboundStart>[0],
  more: readonly string[] = [],
): Promise<{ x: OutboundTest; thread: ThreadRef; talk: FixtureThread }> {
  const x = await knowsThreads(t, more);
  x.hasVoice();
  const at = x.clock.now() - HOUR;
  const messages = [
    ...more.map((from, n) => ({ id: `m0${n}`, from, at: at - HOUR, text: 'I would like to see it too.' })),
    { id: 'm1', from: MIRA, at, text: 'When does the plan come?' },
  ];
  const talk: FixtureThread = { conversation: 'c1', subject: 'plan', people: [MIRA, ...more], messages };
  const thread = x.channel.thread('mail', 'work', talk);
  x.grants({ ...toMira, to: [MIRA, ...more], replyTo: { threadId: 'c1', messageId: 'm1' } }, COVERS);
  return { x, thread, talk };
}
export const answer = (x: OutboundTest, thread: ThreadRef): Promise<Draft> =>
  x.mail({ ...IF_ALLOWED, thread, subject: undefined });

/** A send of which nobody can say whether it went. Gives why the run ended. */
export async function lost(x: OutboundTest): Promise<string> {
  x.service.mode = 'lose';
  x.service.canLook = false;
  return overtime(x, x.mail(IF_ALLOWED), () => x.service.done.length > 0);
}
/** Until this is over, however much time has to pass for it once the outside has been asked. */
export async function overtime(
  x: OutboundTest,
  work: Promise<unknown>,
  isAsked: () => boolean,
): Promise<string> {
  const call = { isOver: false };
  const asked = work
    .then(
      () => 'it went on',
      (e: Error) => e.message,
    )
    .finally(() => (call.isOver = true));
  while (!call.isOver && !isAsked()) await rest(1);
  for (let i = 0; i < 20 && !call.isOver; i++) await x.wait(5_000);
  return asked;
}
