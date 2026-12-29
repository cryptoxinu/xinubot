import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, Labels, MessageBlock, QuestionCard } from '@xinu/proto';
import type { DaemonModule } from '../../../src/host.ts';
import { forAnswer } from '../../../src/tools/cards/for-answer.ts';
import { NONE } from '../../../src/tools/labels.ts';
import { registerFacts } from '../../../src/policy/registries.ts';
import type { StoredCall } from '../../../src/tools/stored.ts';
import type { Tool, ToolContext, ToolResult } from '../../../src/tools/types.ts';
import { trackersModule } from '../../../src/trackers/module.ts';
import { type Revision, findRow, revisionsOf } from '../../../src/trackers/rows.ts';
import { readTemplate, writeSchema } from '../../../src/trackers/schema.ts';
import { shippedTemplates } from '../../../src/trackers/templates.ts';
import { type RowOf, type Template, type Values, textOf } from '../../../src/trackers/types.ts';
import { signed } from '../../support/engine-start.ts';
import { calls, says } from '../../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../../support/memory-start.ts';
import { DEVICE } from '../../support/temp-store.ts';

export const PIPELINE = `
fields:
  - { name: firm, type: text, also: [Company, Firma] }
  - { name: contact, type: text }
  - { name: stage, type: select, options: [lead, contacted, meeting, diligence, committed, passed] }
  - { name: amount, type: money }
  - { name: next_step, type: text }
  - { name: next_step_due, type: date }
  - { name: notes, type: text }
key: [firm, contact]
protected: [stage, notes]
views:
  - { name: overdue, columns: [firm, next_step_due], where: [{ field: next_step_due, op: lt, value: '2027-01-01' }], sort: [{ field: next_step_due }] }
writers: [primary]
`;
/** Two of the templates that other lanes ship, as short as these tests need them. */
export const MONEY: Template = readTemplate(
  'money-transactions',
  `
when: [paid, spent, bought]
fields:
  - { name: day, type: date }
  - { name: payee, type: text, also: [To, Merchant] }
  - { name: amount, type: money }
  - { name: note, type: text }
key: [day, payee]
protected: [amount]
writers: [primary]
`,
);
export const TRIPS: Template = readTemplate(
  'trips',
  `
when: [trip, flight, hotel]
fields:
  - { name: trip, type: text }
  - { name: start, type: date }
key: [trip]
writers: [primary]
`,
);
export const FIGURES: Template = readTemplate(
  'company-metrics',
  `
when: [revenue, churn]
fields:
  - { name: metric, type: text }
  - { name: value, type: number }
  - { name: unit, type: text }
  - { name: period, type: text }
  - { name: as_of, type: date }
  - { name: status, type: select, options: [approved, draft] }
key: [metric, unit, period]
protected: [value]
writers: [primary]
owner_only: [status, as_of]
`,
);

/** The templates that ship, with those of a test in their place or beside them. */
export const withShipped = (own: readonly Template[] = []): Template[] => [
  ...own,
  ...shippedTemplates().filter((x) => !own.some((y) => y.slug === x.slug)),
];

/** A tracker that ships as the file that it has in a space, for `put`. */
export const shippedTracker = (space: string, slug: string): Record<string, string> => {
  const found = shippedTemplates().find((x) => x.slug === slug) ?? assert.fail(slug);
  return { [`spaces/${space}/trackers/${slug}.yaml`]: writeSchema(found) };
};

export interface Said {
  value: JsonObject & {
    records?: (JsonObject & { id: string; rev: number; change: string; data: Values })[];
    proposals?: string[];
    empty?: string[];
  };
  text: string;
  isError: boolean;
  origin: string;
  labels: Labels | undefined;
}
export interface TrackerLab extends MemoryTest {
  /** What a bot is given when it calls the tracker in the last run of a chat. */
  use(threadId: string, op: string, args: JsonObject, card?: string): Promise<ToolResult & Said>;
  /** The error code of such a call, and the field or the reason that it names. */
  refused(threadId: string, op: string, args: JsonObject): Promise<string>;
  /** What such a call asks the owner on a card, and nothing is done until they answer. */
  asks(threadId: string, op: string, args: JsonObject): Promise<string>;
  /** Pass the answered card to use to resume that call. Without it, use starts a new call. */
  replies(option: string): string;
  /** The owner says this, the bot makes these calls one after the other. Gives what each was told. */
  does(threadId: string, text: string | MessageBlock[], ...c: [tool: string, JsonObject][]): Promise<Said[]>;
  /** The rows in the store, with those that were removed. */
  records(collection?: string): RowOf[];
  row(id: string): RowOf;
  revisions(id: string): Revision[];
  /** A tracker as a file of the owner. */
  tracker(slug: string, text?: string, space?: string): void;
  mode(bot: string, mode: string): void;
  /** An edit by hand. */
  edit(op: JsonObject, at?: string): Promise<JsonObject>;
  undo(id: string, rev: number): Promise<JsonObject>;
  history(id: string): Promise<JsonObject>;
  accept(id: string, more?: JsonObject): Promise<JsonObject>;
  reject(id: string): Promise<JsonObject>;
  proposals(): { id: string; kind: string; diff: string; body: JsonObject }[];
}

/** The bots, memory, the policy and the loop as the daemon runs them, and the trackers on top. */
export async function trackerLab(
  t: TestContext,
  o: { templates?: Template[]; tools?: Tool[]; modules?: DaemonModule[] } = {},
): Promise<TrackerLab> {
  const templates = withShipped(o.templates);
  const x = (await memoryStart(t, {
    modules: () => [trackersModule({ templates }), ...(o.modules ?? [])],
    ...(o.tools === undefined ? {} : { tools: o.tools }),
    extend: () => {
      for (const tool of o.tools ?? []) registerFacts(tool.name, '*', []);
    },
  })) as TrackerLab;
  const isReady = async (): Promise<void> => {
    assert.equal(await x.h.need('trackers'), 'ready', x.f.lines.slice(-5).join('\n'));
  };
  await isReady();
  // What the owner says and signs comes from a device of theirs.
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT OR IGNORE INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces,
           capabilities, last_seen_at, created_at) VALUES (?, 'p', 'phone', 0, 'enrolled', 'p', 'k', '[]', '[]', 1, 1)`,
      )
      .run([DEVICE]),
  );
  const crash = x.crash.bind(x);
  x.crash = async () => {
    await crash();
    await isReady();
  };
  const read: typeof x.store.readTx = (fn) => x.store.readTx(fn);
  const lastRun = (threadId: string): string =>
    read((r) =>
      String(r.prepare('SELECT id FROM runs WHERE thread_id = ? ORDER BY id DESC').get([threadId])?.['id']),
    );
  const saidIn = (out: Pick<ToolResult, 'content'>): string => {
    const [first] = out.content;
    return first?.type === 'text' ? first.text : '';
  };
  const valueOf = (text: string): Said['value'] => {
    try {
      return JSON.parse(text) as Said['value'];
    } catch {
      return {};
    }
  };

  x.use = async (threadId, op, args, card) => {
    const tool = x
      .port('toolRegistry')
      .all()
      .find((y) => y.name === 'tracker');
    assert.ok(tool);
    const runId = lastRun(threadId);
    const { bot, space } = x.port('spaceContext').of(runId);
    const ctx = {
      ...{ runId, stepId: `stp_${'0'.repeat(26)}`, threadId, bot, space, attended: true },
      ...{ clock: x.clock, commit: (fn: Parameters<typeof x.tx>[0]) => x.tx(fn) },
      signal: new AbortController().signal,
      cards: {
        create: (kind: 'question', body: QuestionCard, labels: Labels = NONE) =>
          x.tx((tx) => tx.putCard({ kind, body, threadId, runId, labels, createdBy: 'bot' })),
      },
    };
    const context = ctx as unknown as ToolContext;
    if (tool.resume === undefined) assert.fail('tracker cannot resume');
    const out =
      card === undefined
        ? await tool.run(op, args, context)
        : await tool.resume(op, args, context, {
            stepId: ctx.stepId,
            by: 'answer',
            wait: forAnswer(context, card),
            asked: [card],
          });
    const text = saidIn(out);
    return { ...out, text, value: valueOf(text), isError: out.isError === true } as ToolResult & Said;
  };
  x.refused = async (threadId, op, args) => {
    try {
      await x.use(threadId, op, args);
    } catch (e) {
      const { code, details } = e as { code?: string; details?: JsonObject };
      return `${code ?? String(e)}: ${textOf(details?.['reason'] ?? details?.['field'])}`;
    }
    return 'was done';
  };
  x.asks = async (threadId, op, args) => {
    const { value, text } = await x.use(threadId, op, args);
    assert.equal(value['status'], 'waiting', text);
    const [card, ...more] = x.openCards('question');
    assert.deepEqual([card?.id, more], [value['cardId'], []]);
    return textOf(card?.body['prompt']);
  };
  x.replies = (option) => {
    const [card = assert.fail('nothing is asked')] = x.openCards('question');
    assert.ok((card.body['options'] as string[]).includes(option));
    const body = { ...card.body, answer: option } as unknown as QuestionCard;
    x.tx((tx) => tx.updateCard(card.id, { state: 'resolved', resolvedBy: DEVICE, body }));
    return card.id;
  };
  x.does = async (threadId, text, ...c) => {
    await x.tell(
      ...([threadId, text] as const),
      ...c.map(([name, { op, ...args }]) =>
        name === 'tracker'
          ? calls({ name: 'tool_call', args: { op: 'call', name, operation: op as string, args } })
          : calls({ name, args: { op: op as Json, ...args } }),
      ),
      says('Done.'),
    );
    // When code has told the owner what came of it, nobody asks for the last words.
    x.script.drop();
    const steps = read((r) =>
      r
        .prepare("SELECT result_blob FROM steps WHERE run_id = ? AND kind = 'tool' ORDER BY n")
        .all([lastRun(threadId)]),
    );
    return steps.map((s): Said => {
      const bytes = x.port('blobs').readNow(String(s['result_blob']));
      const { result } = JSON.parse(new TextDecoder().decode(bytes ?? undefined)) as StoredCall;
      assert.ok(result);
      const said = saidIn(result);
      return {
        ...{ text: said, value: valueOf(said), isError: result.isError },
        ...{ origin: result.origin, labels: result.labels },
      };
    });
  };
  x.records = (collection = 'pipeline') =>
    read((r) =>
      r
        .prepare('SELECT id FROM records WHERE collection = ? ORDER BY id')
        .all([collection])
        .map((y) => findRow(r, String(y['id'])) ?? assert.fail()),
    );
  x.row = (id) => read((r) => findRow(r, id)) ?? assert.fail(`no row ${id}`);
  x.revisions = (id) => read((r) => revisionsOf(r, id));
  x.tracker = (slug, text = PIPELINE, space = 'work') =>
    x.put({ [`spaces/${space}/trackers/${slug}.yaml`]: text });
  x.mode = (bot, mode) =>
    x.tx((tx) => {
      signed(tx, { kind: 'bot_permission', key: `${bot}.mode`, value: mode, at: x.clock.now() });
    });
  x.edit = (op, at = 'work/pipeline') => {
    const [space = '', slug = ''] = at.split('/');
    return x.route('POST /trackers/{space}/{slug}/records', { space, slug }, { clientOpId: 'op', op });
  };
  x.undo = (id, rev) => x.route('POST /records/{id}/undo', { id }, { clientOpId: 'op', rev });
  x.history = (id) => x.route('GET /records/{id}/history', { id });
  x.accept = (id, more = {}) =>
    x.route('POST /proposals/{id}/resolve', { id }, { decision: 'accept', clientOpId: 'op', ...more });
  x.reject = (id) =>
    x.route('POST /proposals/{id}/resolve', { id }, { decision: 'reject', clientOpId: 'op' });
  x.proposals = () =>
    read((r) =>
      r
        .prepare(
          `SELECT p.id, p.kind, p.diff, c.body FROM proposals p
             LEFT JOIN cards c ON c.kind = 'proposal' AND json_extract(c.body, '$.proposalId') = p.id
           WHERE p.state = 'open' ORDER BY p.id`,
        )
        .all()
        .map((p) => ({
          ...{ id: String(p['id']), kind: String(p['kind']), diff: String(p['diff']) },
          body: JSON.parse(String(p['body'] ?? '{}')) as JsonObject,
        })),
    );
  return x;
}

/** One row as the owner gives it by hand. */
export const byHand = (values: Values): JsonObject => ({ type: 'upsert', values });
/** What came from outside: a mail that a bot has read. */
export const FROM_OUTSIDE: Partial<Labels> = { untrusted: true };
export const eur = (minor: number): JsonObject => ({ minor, currency: 'EUR' });
