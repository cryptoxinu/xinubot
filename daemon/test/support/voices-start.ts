import type { TestContext } from 'node:test';
import type { CardRecord, DraftCard, JsonObject } from '@xinu/proto';
import { cardAnswers } from '../../src/gateway/ports.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import type { DaemonModule } from '../../src/host.ts';
import type { AddressRecord } from '../../src/web/address-record.ts';
import type { ModelRequest } from '../../src/models/types.ts';
import { voicesModule } from '../../src/voices/module.ts';
import type { Draft } from '../../src/voices/types.ts';
import { FixtureChannel } from '../fakes/fixture-channel.ts';
import { rest } from './engine-start.ts';
import { fakeModule } from './fake-start.ts';
import { calls, says } from './loop-lab.ts';
import { type MemoryTest, memoryStart } from './memory-start.ts';
import { DEVICE } from './temp-store.ts';

/** What the scripted writer answers: the text alone, or with its subject and what it was missing. */
export type Written = string | { text: string; subject?: string; missing?: string[] } | Error;
export interface VoicesTest extends Omit<MemoryTest, 'draft'> {
  channel: FixtureChannel;
  /** Each request that asked for a message, as the model layer got it. */
  writing: ModelRequest[];
  /** The words of the n-th of them, from the end when it is below zero. */
  wrote(n?: number): { system: string; user: string };
  /** Answers the requests in their order, and the last one goes on answering. */
  writes(...answers: (Written | ((request: string) => Written | Promise<Written>))[]): void;
  /** The owner says something, the bot calls `draft_message`, and the draft is there. */
  draft(args: object, o?: { said?: string; thread?: string; space?: string }): Promise<Draft>;
  /** The same, whatever became of it: what the bot was told. */
  call(args: object, o?: { said?: string; thread?: string; space?: string }): Promise<string>;
  drafts(): Draft[];
  card(d: string | Draft): CardRecord & { body: DraftCard };
  /** What the owner does on the card, and all that follows from it. */
  tap(d: string | Draft, answer: JsonObject, device?: string): Promise<Draft>;
  seen(d: string | Draft): Promise<Draft>;
  person(p: {
    name: string;
    handles: string[];
    space?: string;
    audience?: string;
    confirmed?: boolean;
    pin?: string;
  }): string;
}

const isWriting = (r: ModelRequest): boolean => {
  const { properties } = (r.output ?? {}) as { properties?: JsonObject };
  return properties?.['text'] !== undefined && properties['missing'] !== undefined;
};
const wordsIn = (r: ModelRequest): string =>
  r.messages.flatMap((m) => m.content.map((c) => (c.type === 'text' ? c.text : ''))).join('\n');

/** Nobody has read a message here, unless a test brings a record of its own. */
const nothingRead = (): DaemonModule =>
  fakeModule('address-record', {
    wire: (h) => {
      const answers = () => Promise.resolve(new Set<string>());
      h.provide('addressRecord', { answers } as unknown as AddressRecord);
    },
  });

/** The daemon of `memoryStart` with the voices, invented channels and a scripted writer. */
export async function voicesStart(t: TestContext, o: { modules?: DaemonModule[] } = {}): Promise<VoicesTest> {
  const channel = new FixtureChannel();
  const writing: ModelRequest[] = [];
  let answers: Parameters<VoicesTest['writes']> = [];
  let asked = 0;
  async function* write(req: ModelRequest) {
    writing.push(req);
    const next = answers[Math.min(asked++, answers.length - 1)];
    if (next === undefined) throw new Error('the writer has no answer');
    const given = typeof next === 'function' ? await next(wordsIn(req)) : next;
    if (given instanceof Error) throw given;
    const {
      text,
      missing = [],
      subject = 'a short note',
    } = typeof given === 'string' ? { text: given } : given;
    const { properties } = req.output as { properties: JsonObject };
    const answer = { ...(properties['subject'] === undefined ? {} : { subject }), text, missing };
    yield { type: 'text' as const, index: 0, text: JSON.stringify(answer), done: true };
    yield { type: 'stop' as const, ref: req.chain[0] ?? { provider: '', model: '' }, reason: 'end' as const };
  }
  const x = (await memoryStart(t, {
    modules: [
      ...[channel.module(), voicesModule(), ...(o.modules ?? [])],
      ...(o.modules?.some((m) => ['address-record', 'web'].includes(m.name)) === true ? [] : [nothingRead()]),
    ],
    extend: (h) =>
      h.extend('modelClient', (c) => {
        const stream = c.stream.bind(c);
        c.stream = (req, signal) => (isWriting(req) ? write(req) : stream(req, signal));
      }),
  })) as unknown as VoicesTest;
  if ((await x.h.need('voices')) !== 'ready') throw new Error(x.f.lines.join('\n'));
  x.tx((tx) => {
    // The device in the owner's hand.
    tx.prepare(
      `INSERT OR IGNORE INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces,
         capabilities, last_seen_at, time_zone, created_at)
       VALUES (?, 'A phone', 'phone', 0, 'enrolled', 'p', 'key-of-the-phone', '[]', '[]', 1, 'UTC', 1)`,
    ).run([DEVICE]);
    FixtureChannel.connect(tx, 'work', 'sam@acorn.example');
    FixtureChannel.connect(tx, 'personal', 'sam.doe@post.example');
  });
  Object.assign(x, { channel, writing });
  x.writes = (...a) => {
    answers = a;
    asked = 0;
  };
  x.wrote = (n = -1) => {
    const req = writing.at(n);
    if (req === undefined) throw new Error('nothing was written');
    return { system: req.system.map((s) => s.text).join('\n'), user: wordsIn(req) };
  };
  const all = (): Draft[] =>
    x.store
      .readTx((r) => r.prepare("SELECT id FROM drafts WHERE context <> '{}' ORDER BY id").all())
      .map((r) => x.port('drafts').get(String(r['id'])));
  x.drafts = all;
  x.call = async (given, { said = 'Please write it.', space = 'work', thread = x.chat({ space }) } = {}) => {
    const from = x.asked.length;
    const args = JSON.parse(JSON.stringify(given)) as JsonObject;
    await x.tell(
      thread,
      said,
      calls({ name: 'draft_message', args: { op: 'draft', ...args } }),
      says('It is on the card.'),
    );
    const after = x.asked
      .slice(from)
      .filter((r) => r.output === undefined)
      .at(-1);
    return JSON.stringify(after?.messages.at(-1) ?? '');
  };
  x.draft = async (args, o) => {
    const before = new Set(all().map((d) => `${d.id}:${d.rev}`));
    const told = await x.call(args, o);
    const made = all().findLast((d) => !before.has(`${d.id}:${d.rev}`));
    if (made === undefined) throw new Error(`no draft: ${told}\n${x.f.lines.slice(-3).join('')}`);
    return made;
  };
  const idOf = (d: string | Draft): string => (typeof d === 'string' ? d : d.id);
  x.card = (d) => {
    const { cardId } = x.port('drafts').get(idOf(d));
    return x.store.readTx((r) => visibleCard(r, cardId, DEVICE)) as ReturnType<VoicesTest['card']>;
  };
  x.tap = async (d, answer, device = DEVICE) => {
    const card = x.card(d);
    x.tx((tx) => {
      const c = { deviceId: device, kind: 'mac', epoch: 1 } as const;
      const fn = cardAnswers.get('draft');
      if (fn === undefined) throw new Error('nobody answers drafts');
      const outcome = fn(tx, card, answer, c);
      // As the route does it.
      if (outcome === 'final') tx.updateCard(card.id, { state: 'resolved', resolvedBy: device });
      else if (typeof outcome === 'object' && 'final' in outcome)
        tx.updateCard(card.id, { body: outcome.final, state: 'resolved', resolvedBy: device });
    });
    await x.wait(1);
    return x.port('drafts').get(idOf(d));
  };
  x.seen = async (d) => {
    const card = x.card(d);
    x.tx((tx) =>
      tx.append({ type: 'card.seen', threadId: card.threadId, payload: { card, deviceId: DEVICE } }),
    );
    await x.wait(1);
    await rest(4);
    return x.port('drafts').get(idOf(d));
  };
  x.person = ({ name, handles, space = 'work', audience, confirmed = audience !== undefined, pin }) => {
    const id = x.e.newId('ent');
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, voice_pin, origin, labels,
             created_at) VALUES (?, ?, 'person', ?, ?, ?, ?, ?, 'owner', '{}', ?)`,
        )
        .run([
          id,
          space,
          name,
          JSON.stringify(handles),
          audience ?? null,
          confirmed ? 1 : 0,
          pin ?? null,
          x.clock.now(),
        ]),
    );
    return id;
  };
  return x;
}
