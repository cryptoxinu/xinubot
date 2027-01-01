import type { TestContext } from 'node:test';
import type { CardRecord, HouseCard, Json, Labels, MessageBlock } from '@xinu/proto';
import type { Audience } from '../../../src/engine/automation-visibility.ts';
import { readLook } from '../../../src/policy/owner-order.ts';
import type { ReadOwner } from '../../../src/policy/owner-reader.ts';
import { enrol, newSigner } from '../../support/signer.ts';
import type { CallContext } from '../../../src/ports.ts';
import type { Tx } from '../../../src/store/index.ts';
import { Describing } from '../../../src/house/describing.ts';
import type { Fault } from '../../../src/house/rules/check.ts';
import type { RanBy, Wished } from '../../../src/house/rules/maker.ts';
import type { Place } from '../../../src/house/rules/types.ts';
import { HouseTalk } from '../../../src/house/talk.ts';
import { type HouseToolParts, houseTool } from '../../../src/house/tool.ts';
import type { ActionFacts, LabelStore, Tool, ToolContext, ToolResult } from '../../../src/tools/types.ts';
import { signed } from '../../support/engine-start.ts';
import { NO_LABELS, typed } from '../../support/temp-store.ts';
import { type FakeDriver, fakeHouse } from './fake-house.ts';

const pad = (n: number): string => String(n).padStart(26, '0');
const PHONE = `dev_${pad(77)}`;
const THREAD = `thr_${pad(1)}`;
export const SCENE = `grp_${pad(9)}`;

export interface Shown {
  id: string;
  body: HouseCard;
  labels: Labels;
}

/** The house in a chat of the owner's: what he writes, what a bot calls, and the cards that come of it. */
export async function chatHouse(
  t: TestContext,
  has: (d: FakeDriver) => void,
  /** With it another Mac stands in the lake house, where these things are. */
  there?: (d: FakeDriver) => void,
  reader: ReadOwner | null = null,
  eyes: HouseToolParts['eyes'] = () => null,
) {
  const h = await fakeHouse(t, { has, ...(there === undefined ? {} : { there }) });
  if (reader !== null) h.store.tx((tx) => enrol(tx, newSigner(PHONE), { at: h.clock.now() }));
  const parts = { house: h.house, clock: h.clock, log: () => h.log, store: () => h.store };
  const talk = new HouseTalk(parts);
  /** What this talk has read, as the engine keeps it. */
  let read: ReturnType<LabelStore['read']> = { labels: NO_LABELS, sources: [] };
  const labels = { read: () => read };
  const describing = new Describing({
    store: () => h.store,
    redactor: () => ({ redact: (text) => ({ text, hits: [], edits: [] }), isKept: () => false }),
    copy: () => undefined,
    thingAtHome: () => Promise.resolve({ shown: '' }),
    code: () => null,
  });
  /** Stands for what makes the rules: it keeps what it was given, and finds wrong what a test says. */
  const rules = {
    ...{ wished: [] as Wished[], faults: [] as Fault[], places: [] as (Place & { label: string })[] },
    make(_: unknown, w: Wished) {
      if (rules.faults.length > 0) return { faults: rules.faults };
      rules.wished.push(w);
      return { slug: 'home-rule' };
    },
    place: (_: unknown, p: Place & { label: string }): void => void rules.places.push(p),
    /** The rule is of a talk that is not for who asks, and who asked. */
    ...{ hides: false, heardBy: [] as Audience[] },
    ranBy(_: unknown, __: string, there: Audience): RanBy {
      rules.heardBy.push(there);
      return rules.hides ? 'hidden' : { name: 'Evening', how: 'at sunset' };
    },
  };
  const tool = houseTool({
    ...{ house: h.house, talk, describing, store: () => h.store, labels: () => labels, rules: () => rules },
    log: parts.log,
    eyes,
    judgeLook: (act) => readLook(h.store, h.clock.now(), reader, act),
  });
  let n = 0;
  const opens = (id: string, space: string): void =>
    h.store.tx((x) => {
      x.prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
         VALUES (?, 'main', ?, 'A thread', 1, ?, '[]', 1)`,
      ).run([id, space, JSON.stringify(NO_LABELS)]);
    });
  opens(THREAD, 'personal');
  let threads = 1_000;
  /** A talk in which nothing was said yet. */
  const fresh = (): string => {
    const id = `thr_${pad((threads += 1))}`;
    opens(id, 'personal');
    return id;
  };

  /**
   * A message of his with its run, as the engine has it once the run has taken it. `proof`: how it came in, which only the
   * store writes, and only with the message.
   */
  function wrote(words: string, blocks: MessageBlock[] = typed(words), threadId = THREAD, proof?: string) {
    n += 1;
    return h.store.tx((x) => {
      x.prepare("UPDATE runs SET state = 'succeeded'").run([]);
      const from = { deviceId: PHONE, clientOpId: `op_${n}`, threadId, blocks };
      const said = proof === undefined ? from : { ...from, proof };
      const { messageId: id, runId } = x.acceptOwnerMessage(said);
      x.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId, id]);
      return { id, runId, threadId };
    });
  }
  /** The run has read what somebody else wrote, with this tool. */
  const readsWith = (
    runId: string,
    name: string,
    operation = 'fetch',
    labels: Labels = { ...NO_LABELS, untrusted: true },
  ): void =>
    h.store.tx((x) => {
      const stepId = `stp_${pad(100 + n)}`;
      x.prepare(
        `INSERT INTO steps (id, run_id, n, kind, tool, operation, labels, status, started_at, created_at)
         VALUES (?, ?, 1, 'tool', ?, ?, ?, 'succeeded', 1, 1)`,
      ).run([stepId, runId, name, operation, JSON.stringify(labels)]);
      read = { labels, sources: ['untrusted', 'outside'].map((label) => ({ label, tool: name, stepId })) };
    });
  const cards = (): Shown[] =>
    h.store
      .readTx((r) => r.prepare('SELECT id, body, labels FROM cards ORDER BY rowid').all([]))
      .map((c) => ({
        id: String(c['id']),
        body: JSON.parse(String(c['body'])) as HouseCard,
        labels: JSON.parse(String(c['labels'])) as Labels,
      }));
  const last = (): Shown => {
    const card = cards().at(-1);
    if (card === undefined) throw new Error('there is no card');
    return card;
  };
  const ctxOf = (runId: string, o: Partial<ToolContext> = {}): ToolContext => ({
    ...{ runId, stepId: `stp_${pad(1)}`, threadId: THREAD, bot: 'main', space: 'personal', attended: true },
    ...{ signal: new AbortController().signal, stopping: new AbortController().signal },
    ...{ clock: h.clock, progress: () => undefined },
    cards: { create: () => '', update: () => undefined },
    blobs: h.blobs,
    commit: (fn) => h.store.tx(fn),
    ...o,
  });
  const effectOf = (op: string, args: unknown, ctx: ToolContext): string => {
    const { effect } = tool.operations[op] ?? { effect: 'none' };
    return typeof effect === 'function' ? effect(args, ctx) : effect;
  };
  return {
    ...h,
    ...{ talk, tool, rules, opens, fresh, wrote, readsWith, cards, last, ctxOf, effectOf, thread: THREAD },
    /** The owner writes. True: code has answered, and no model is asked. */
    says(words: string, o: { at?: ReturnType<typeof wrote>; space?: string } = {}): boolean {
      const { at = wrote(words) } = o;
      const answer = talk.handle(
        { ...at, words, bot: 'main', space: o.space ?? 'personal' },
        { signal: new AbortController().signal, read: (fn) => h.store.readTx(fn) },
      );
      if (answer === 'pass' || 'also' in answer) return false;
      h.store.tx((x) => answer.handled(x));
      return true;
    },
    /** He taps a button of a card. `c`: what the gateway knows of the tap beside the phone. */
    taps(id: string, answer: Json, c: Partial<CallContext> = {}): void {
      h.store.tx((x: Tx) => {
        const at = x.prepare('SELECT thread_id FROM cards WHERE id = ?').get([id]);
        const card = {
          ...{ id, kind: 'house', body: cards().find((c) => c.id === id)?.body },
          threadId: at?.['thread_id'],
        } as unknown as CardRecord;
        const said = talk.answer(x, card, answer, { deviceId: PHONE, ...c } as never);
        if (said !== 'stays') x.updateCard(id, { state: 'resolved', resolvedBy: PHONE, body: said.final });
      });
    },
    /** A bot calls the tool, with what the policy would hand on to it. */
    async calls(
      op: string,
      args: unknown,
      /** `runId`: once more in a run that is there. */
      o: { said?: string; attended?: boolean; stopping?: AbortSignal; reads?: string; runId?: string } = {},
    ) {
      const runId = o.runId ?? wrote(o.said ?? 'hello').runId;
      if (o.reads !== undefined) readsWith(runId, o.reads);
      const ctx = ctxOf(runId, {
        attended: o.attended ?? true,
        ...(o.stopping === undefined ? {} : { stopping: o.stopping }),
      });
      const effect = effectOf(op, args, ctx);
      const facts = await (tool.facts as NonNullable<Tool['facts']>)(op, args, ctx);
      const more = effect === 'external_effect' ? { approved: facts } : {};
      const work = tool.run(op, args, { ...ctx, ...more });
      work.catch(() => undefined);
      await h.clock.advance(5_000);
      const result = await work;
      return { effect, facts, result, json: jsonOf(result) };
    },
    hasRead: (sources: ReturnType<LabelStore['read']>['sources']): void => {
      read = { labels: { ...NO_LABELS, untrusted: true }, sources };
    },
    runsEverything: (): void =>
      h.store.tx((x) =>
        signed(x, { kind: 'bot_permission', key: 'main.mode', value: 'run_everything', at: h.clock.now() }),
      ),
    scene: (name: string, members: unknown): void =>
      h.store.tx((x) => {
        x.prepare("INSERT INTO house_groups VALUES (?, ?, 'scene', ?, 1)").run([
          ...[SCENE, name, JSON.stringify(members)],
        ]);
      }),
  };
}
export type { ActionFacts };
export const jsonOf = (r: ToolResult): Record<string, unknown> => {
  const [first] = r.content;
  return first?.type === 'text' ? (JSON.parse(first.text) as Record<string, unknown>) : {};
};
