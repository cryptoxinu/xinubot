import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject, Labels, MessageRecord } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { signed } from './engine-start.ts';
import { until } from './model-lab.ts';
import { putBot } from './put-bot.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { says } from './strangers.ts';
import { NO_LABELS, typed } from './temp-store.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

const isOf =
  (soul: string) =>
  (s: Seen): boolean =>
    s.head.some((h) => h.body.includes(soul));
const isChef = isOf('Chef cooks.');
const isBaker = isOf('Baker bakes.');
export const slowly = (ms: number, text: string): Turn => ({
  events: [{ stall_ms: ms }, { text }, { stop: 'end' }],
});
export const latest = (d: WholeDaemon): string => d.lines.slice(-8).join('');
export interface Sent {
  bytes: Buffer;
  name: string;
  mediaType: string;
}

/** The bytes of a file are there, and nobody knows them yet. */
export async function stored(d: WholeDaemon, f: Sent, labels: Labels = NO_LABELS): Promise<string> {
  async function* bytes(): AsyncGenerator<Uint8Array> {
    yield await Promise.resolve(new Uint8Array(f.bytes));
  }
  const about = { mediaType: f.mediaType, origin: 'agent', labels, maxBytes: 10_000 } as const;
  return (await d.host.port('blobs').put(bytes(), about)).sha256;
}
/** A bot shows a file on a card of this talk. `spaces`: where its contents come from. */
export async function shows(d: WholeDaemon, threadId: string, f: Sent, spaces = ['personal']): Promise<void> {
  const labels: Labels = { ...NO_LABELS, spaces, private: true };
  const blob = await stored(d, f, labels);
  d.store.tx((tx) => {
    tx.putCard({ kind: 'file', body: { blob, name: f.name }, threadId, createdBy: 'bot', labels });
  });
}

/** A talk with the first bot, and a cook and a baker beside it. Each answers what it is asked in its own order. */
export async function kitchen(
  t: TestContext,
  o: { host?: Turn[]; chef?: Turn[]; baker?: Turn[] } & Parameters<typeof wholeDaemon>[2] = {},
) {
  const { host = [], chef = [], baker = [], ...more } = o;
  const left = { host: [...host], chef: [...chef], baker: [...baker] };
  const who = (s: Seen) => (isChef(s) ? 'chef' : isBaker(s) ? 'baker' : 'host');
  const d = await wholeDaemon(t, (s) => left[who(s)].shift() ?? says('Nothing more.'), {
    spaces: ['personal', 'work'],
    ...more,
  });
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', latest(d));
  // The model may see both spaces together, or a talk that holds things of both could not go on at all.
  const entries = d
    .rows("SELECT key, value FROM policy_items WHERE kind = 'provider_entry'")
    .map((e) => ({ key: String(e['key']), value: JSON.parse(String(e['value'])) as JsonObject }));
  const profiles = Object.assign({}, ...entries.map((e) => e.value['profiles'])) as JsonObject;
  const at = Date.now();
  d.store.tx((tx) => {
    for (const { key, value: was } of entries) {
      const value = { ...was, profiles, dataClasses: ['public', 'personal', 'work'] };
      signed(tx, { kind: 'provider_entry', key, value, at, version: 1 });
    }
    putBot(d.host, tx, { slug: 'chef', spaces: ['personal'], soul: 'Chef cooks.\n', at });
    putBot(d.host, tx, { slug: 'baker', spaces: ['personal'], soul: 'Baker bakes.\n', at });
    putBot(d.host, tx, { slug: 'clerk', spaces: ['work'], soul: 'Clerk files.\n', at });
  });
  const thread = await d.thread();
  return {
    ...{ d, thread },
    chefs: () => d.script.seen.filter(isChef),
    bakers: () => d.script.seen.filter(isBaker),
    hosts: () => d.script.seen.filter((s) => who(s) === 'host'),
    /** What a guest has left in the talk, as the phone gets it. */
    async guests(): Promise<MessageRecord[]> {
      await d.phone.sync();
      return d.phone
        .applied()
        .flatMap((e) => (e.type === 'message.created' ? [e.payload.message] : []))
        .filter((m) => m.threadId === thread && m.guest !== undefined);
    },
    /** Calls somebody, and waits until nothing works any more. */
    async calls(text: string): Promise<void> {
      assert.equal(await d.ask(thread, text), 'succeeded', latest(d));
      await until('the guest is done', () => active(d).length === 0);
    },
    /** The same with a file, which the phone sends up unless this talk shows it already. */
    async callsWith(text: string, file: Sent, isShown = false): Promise<string> {
      const { bytes, name, mediaType } = file;
      const blob = sha256Hex(bytes);
      if (!isShown)
        await d.phone.raw('POST', '/blobs', new Uint8Array(bytes), {
          headers: { 'content-type': mediaType },
        });
      const attached = {
        type: 'attachment',
        blob,
        name,
        mediaType,
        size: bytes.length,
        inputKind: 'attached',
      };
      const blocks = [...typed(text), attached] as unknown as JsonObject[];
      const sent = await d.phone.change('POST', `/threads/${thread}/messages`, { blocks });
      const run = sent['runId'] as string;
      assert.equal(await d.settled(run), 'succeeded', latest(d));
      await until('the guest is done', () => active(d).length === 0);
      return String(d.rows("SELECT id FROM messages WHERE run_id = ? AND role = 'owner'", run)[0]?.['id']);
    },
  };
}
export const active = (d: WholeDaemon) =>
  d.rows("SELECT id, bot FROM runs WHERE state IN ('queued', 'running', 'needs_owner')");
export const words = (m: MessageRecord | undefined): string =>
  (m?.blocks ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
export const times = (text: string, part: string): number => text.split(part).length - 1;
