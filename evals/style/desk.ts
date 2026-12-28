import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { TestContext } from 'node:test';
import type { DraftCard, JsonObject } from '../../proto/gen/ts/index.ts';
import { sha256Hex } from '../../proto/src/signing.ts';
import { systemClock } from '../../daemon/src/clock.ts';
import { idMaker } from '../../daemon/src/ids.ts';
import type { DaemonModule } from '../../daemon/src/host.ts';
import type { Wire } from '../../daemon/src/models/types.ts';
import type { StyleKind } from '../../daemon/src/voices/style-events.ts';
import type { ThreadRef } from '../../daemon/src/voices/types.ts';
import { FixtureChannel } from '../../daemon/test/fakes/fixture-channel.ts';
import type { Seen, Turn } from '../../daemon/test/support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../../daemon/test/support/whole-daemon.ts';
import { yamlFile } from '../../daemon/test/support/yaml-file.ts';

export const KINDS = {
  investor: 'Investors',
  colleague: 'Colleagues',
  cold_outreach: 'First messages to strangers',
  friend: 'Friends',
  family: 'Family',
  logistics: 'Daily life',
} as const;
export type Kind = keyof typeof KINDS;
export const MARKS = { good: 'Good', not_me: 'Not me', wrong: 'Wrong' } as const;
export type Mark = keyof typeof MARKS;
export const isMark = (v: unknown): v is Mark => typeof v === 'string' && Object.hasOwn(MARKS, v);

/** One message that somebody asks for. The file of them says what each field is. */
export interface Request {
  id: string;
  kind: Kind;
  to: { name: string; handle: string };
  via: 'mail' | 'slack' | 'text';
  subject?: string;
  ask: string;
  brief: string;
  points?: string[];
  thread?: { subject?: string; messages: { from: 'me' | 'them'; text: string }[] };
  says: string;
  better?: string;
  fails?: true;
}
export const REQUESTS: readonly Request[] = yamlFile<Request[]>(join(import.meta.dirname, 'requests.yaml'));

/** The real model that writes. The bot that hands the wish on stays the scripted one, so only the writing is paid for. */
export interface Writer {
  slug: string;
  wire: Wire;
  model: string;
  key: string;
  /** Without one it is a model of the script, as in the tests. */
  baseUrl?: string;
  capMicro: number;
}
export interface DeskOptions {
  /** Holds the drafts and the marks. It is made when it is not there. */
  folder: string;
  requests?: readonly Request[];
  writer?: Writer;
  /** A folder `owner/voices` whose files are copied into a new review. */
  voices?: string;
  /** Thirty new ones, also when some of the last are not marked. */
  again?: boolean;
  told?: (line: string) => void;
  /** For a test: how often the connection breaks when the scripted model is asked for the better text of these. */
  breaks?: Readonly<Record<string, number>>;
}
interface Item {
  id: string;
  /** Null where no text came. */
  draftId: string | null;
  mark?: Mark;
  why?: string;
}
interface Round {
  round: number;
  /** The model that wrote it, or null for the scripted one. */
  model: string | null;
  items: Item[];
}
/** One draft as the page shows it. */
export interface Shown {
  id: string;
  kind: Kind;
  to: string;
  via: Request['via'];
  ask: string;
  theirs: string | null;
  subject: string | null;
  /** Null where no text came. */
  text: string | null;
  /** How the owner would write it, once they have said so. */
  mine: string | null;
  /** What the card says of a draft that is a rough one. */
  rough: string | null;
  mark: Mark | null;
  why: string;
}
export interface Desk {
  round: number;
  model: string | null;
  shown(): Shown[];
  mark(id: string, m: { mark: Mark; text?: string; why?: string }): Promise<void>;
  daemon: WholeDaemon;
}

const OWNER = '# Owner\n\nMy name is Sam.\n';
const spaceOf = (kind: Kind): 'work' | 'personal' =>
  ['investor', 'colleague', 'cold_outreach'].includes(kind) ? 'work' : 'personal';
const SAID: Record<Exclude<Mark, 'good'>, string> = {
  not_me: 'It does not sound like me',
  wrong: 'It says something wrong',
};
const ACCOUNT = { mail: 'mail', slack: 'slack', text: 'apple_messages' } as const;
/** A real model that thinks first takes its time, and it may be asked twice. */
const LONGEST_MS = 200_000;
const AT_ONCE = 5;

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const textOf = (seen: Seen): string => seen.blocks.map((b) => b.text ?? b.body).join('\n');

/** The bot that hands each wish on, and the writer of the script. */
function scripted(
  requests: readonly Request[],
  threads: ReadonlyMap<string, ThreadRef>,
  o: { isPaid: boolean; breaks: Readonly<Record<string, number>> },
) {
  const left = new Map(Object.entries(o.breaks));
  return (seen: Seen): Turn => {
    const text = textOf(seen);
    const brief = /^BRIEF (.*)$/m.exec(text)?.[1];
    if (brief !== undefined) {
      // The owner would take its words for those of the real one.
      if (o.isPaid) return { events: [{ error: { code: 'provider_auth' } }] };
      const q = requests.find((x) => x.brief === brief);
      const isSecond = /^DRAFT /m.test(text);
      const breaks = isSecond && q !== undefined ? (left.get(q.id) ?? 0) : 0;
      if (q !== undefined && breaks > 0) {
        left.set(q.id, breaks - 1);
        return { events: [{ breaks: 'closed' }] };
      }
      if (q === undefined || (isSecond && q.fails === true)) return says('Sorry.');
      const subject = JSON.stringify(seen.schema).includes('"subject"')
        ? { subject: q.subject ?? q.ask }
        : {};
      return says(
        JSON.stringify({ ...subject, text: (isSecond ? q.better : undefined) ?? q.says, missing: [] }),
      );
    }
    const last = seen.blocks.at(-1);
    const q = last?.type === 'text' ? requests.find((x) => last.text?.includes(x.ask)) : undefined;
    if (q === undefined) return says('It is on the card.');
    const thread = threads.get(q.id);
    const args = {
      ...{ op: 'draft', channel: q.via, brief: q.brief },
      recipients: [{ handle: q.to.handle, entity: q.to.name }],
      ...(q.points === undefined ? {} : { points: q.points }),
      ...(q.subject === undefined || thread !== undefined ? {} : { subject: q.subject }),
      ...(thread === undefined ? {} : { thread }),
    };
    return { events: [{ tool_call: { name: 'draft_message', args } }, { stop: 'tool_calls' }] };
  };
}

/** The conversations that some of them answer. */
function converse(channel: FixtureChannel, requests: readonly Request[]): Map<string, ThreadRef> {
  const at = systemClock.now();
  return new Map(
    requests.flatMap((q) => {
      if (q.thread === undefined) return [];
      const own = q.thread.messages.filter((m) => m.from === 'me').map((m) => m.text);
      if (own.length > 0) channel.own.set(q.to.handle, own);
      const ref = channel.thread(ACCOUNT[q.via], spaceOf(q.kind), {
        ...{ conversation: `talk-${q.id}`, people: [q.to.handle] },
        ...(q.thread.subject === undefined ? {} : { subject: q.thread.subject }),
        messages: q.thread.messages.map((m, i) => ({
          ...{ id: `${q.id}-${i}`, from: m.from === 'me' ? null : q.to.handle, at, text: m.text },
        })),
      });
      return [[q.id, ref] as const];
    }),
  );
}

/** The voices of the owner, as plain files. */
function voiceFiles(folder: string): { path: string; text: string }[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.(?:md|yaml)$/.test(f.name))
    .map((f) => {
      const path = join(f.parentPath, f.name);
      return { path: join('owner/voices', relative(folder, path)), text: readFileSync(path, 'utf8') };
    });
}

/** The accounts, the people that no word of the owner explains, and the voices. */
function furnish(d: WholeDaemon, requests: readonly Request[], voices: string | undefined): void {
  const newId = idMaker(systemClock);
  const home = d.host.port('homeRepo');
  d.store.tx((tx) => {
    for (const space of ['personal', 'work']) FixtureChannel.connect(tx, space, `sam@${space}.example`);
    for (const { kind, to } of requests)
      if (kind === 'colleague' || kind === 'cold_outreach')
        tx.prepare(
          `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
           VALUES (?, 'work', 'person', ?, ?, ?, 1, 'owner', '{}', ?)`,
        ).run([newId('ent'), to.name, JSON.stringify([to.handle]), kind, systemClock.now()]);
    home.commitIn(tx, {
      ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'review' } },
      files: [{ path: 'owner/PROFILE.md', text: OWNER }, ...(voices === undefined ? [] : voiceFiles(voices))],
    });
  });
}

/** In another order in each round, so that nobody reads five of a kind in a row. */
const shuffled = (requests: readonly Request[], round: number): Request[] =>
  requests
    .map((q) => ({ q, by: sha256Hex(`${round} ${q.id}`) }))
    .sort((a, b) => a.by.localeCompare(b.by))
    .map(({ q }) => q);

/**
 * Lets the daemon that ships write the messages, and takes what the owner thinks of them. A review that is not finished
 * goes on where it was. What the owner marks reaches the voices by the ways of the product: a text that they change is an
 * edit of the card, and what they say of one is what they would say to the bot. So the next round has learned from it.
 */
export async function openDesk(t: Pick<TestContext, 'after'>, o: DeskOptions): Promise<Desk> {
  const { folder, requests = REQUESTS, writer, told = () => undefined, breaks = {} } = o;
  const [root, notes] = [join(folder, 'data'), join(folder, 'review.json')];
  const isNew = !existsSync(notes);
  if (isNew && existsSync(root))
    throw new Error('this folder holds a review that did not start; delete it first');

  const channel = new FixtureChannel();
  const threads = converse(channel, requests);
  const withChannels = (m: DaemonModule): DaemonModule => {
    if (m.name !== 'voices') return m;
    const channels = channel.module();
    return { ...m, wire: (h) => void (channels.wire(h), m.wire(h)) };
  };
  const last = isNew ? null : (JSON.parse(readFileSync(notes, 'utf8')) as Round);
  const model = writer?.model ?? null;
  if (last !== null && writer !== undefined && last.model !== model)
    throw new Error(
      `this review was written by ${last.model ?? 'no model'}; give another one its own folder`,
    );
  const isPaid = (last?.model ?? model) !== null;
  const live = writer === undefined ? [] : ['personal', 'work'].map((space) => ({ writer, space }));
  const d = await wholeDaemon(t as TestContext, scripted(requests, threads, { isPaid, breaks }), {
    // The made-up channel stands in the place of the owner's mail, Slack and Messages, whose senders it brings itself.
    ...{
      root,
      isNew,
      swap: withChannels,
      without: ['mail', 'slack', 'apple-messages'],
      spaces: ['personal', 'work'],
    },
    ...(writer === undefined ? {} : { ceilingMicro: writer.capMicro }),
    signIns: live.map(({ writer: w, space }) => ({
      ...{ id: `W${space}`, label: 'The writer', slug: w.slug, wire: w.wire, model: w.model, space },
      ...{ role: 'writing' as const, capabilities: ['cache' as const] },
      ...(w.baseUrl === undefined ? {} : { baseUrl: w.baseUrl, published: true }),
    })),
    secrets: Object.fromEntries(live.map(({ writer: w, space }) => [`provider.w${space}`, w.key])),
  });
  for (const part of ['bots', 'voices'])
    if ((await d.host.need(part)) !== 'ready') throw new Error(`the part "${part}" did not start`);
  const drafts = d.host.port('drafts');
  const save = (r: Round): void => {
    writeFileSync(`${notes}.new`, JSON.stringify(r), { mode: 0o600 });
    renameSync(`${notes}.new`, notes);
  };
  if (isNew) {
    furnish(d, requests, o.voices);
    save({ round: 0, model, items: [] });
  }

  const write = async (q: Request): Promise<Item> => {
    const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: spaceOf(q.kind) });
    const { id } = thread as { id: string };
    const { runId } = (await d.phone.send(id, q.ask)) as { runId: string };
    const end = performance.now() + LONGEST_MS;
    const state = (): unknown => d.rows('SELECT state FROM runs WHERE id = ?', runId)[0]?.['state'];
    while (['queued', 'running'].includes(String(state())) && performance.now() < end)
      await new Promise((r) => setTimeout(r, 25));
    const [made] = d.rows('SELECT id FROM drafts WHERE run_id = ?', runId);
    told(made === undefined ? `${q.id}: no text came` : q.id);
    return { id: q.id, draftId: made === undefined ? null : String(made['id']) };
  };
  const newRound = async (n: number): Promise<Round> => {
    if (isPaid && writer === undefined) throw new Error('a new round needs the model and its key again');
    const items: Item[] = [];
    const all = shuffled(requests, n);
    for (let i = 0; i < all.length; i += AT_ONCE)
      items.push(...(await Promise.all(all.slice(i, i + AT_ONCE).map(write))));
    const r = { round: n, model: last?.model ?? model, items };
    save(r);
    return r;
  };
  const isOpen = (i: Item): boolean => i.draftId !== null && drafts.get(i.draftId).state === 'open';
  const goesOn =
    last !== null &&
    o.again !== true &&
    last.items.some((i) => isOpen(i) && i.mark === undefined) &&
    last.items.every((i) => i.draftId === null || isOpen(i));
  const now = goesOn ? last : await newRound((last?.round ?? 0) + 1);

  const cardOf = (draftId: string): DraftCard & { cardId: string } => {
    const { cardId } = drafts.get(draftId);
    const [row] = d.rows('SELECT body FROM cards WHERE id = ?', cardId);
    return { ...(JSON.parse(String(row?.['body'])) as DraftCard), cardId };
  };
  const shownOf = (item: Item): Shown => {
    const q = requests.find((x) => x.id === item.id);
    if (q === undefined) throw new Error(`there is no request ${item.id} any more`);
    const card = item.draftId === null ? null : cardOf(item.draftId);
    const context = item.draftId === null ? null : drafts.get(item.draftId).context;
    return {
      ...{ id: q.id, kind: q.kind, to: q.to.name, via: q.via, ask: q.ask },
      theirs: q.thread?.messages.findLast((m) => m.from === 'them')?.text ?? null,
      subject: q.via === 'mail' ? (context?.subject ?? null) : null,
      text: context?.modelText ?? null,
      mine: context === null || context.untouched || card === null ? null : card.text,
      rough: card?.notes?.find((n) => n.flag === 'rough')?.text ?? null,
      ...{ mark: item.mark ?? null, why: item.why ?? '' },
    };
  };

  async function mark(id: string, m: Parameters<Desk['mark']>[1]): Promise<void> {
    const item = now.items.find((i) => i.id === id);
    if (item?.draftId == null) throw new Error('there is no such draft');
    const { draftId } = item;
    const before = cardOf(draftId);
    const { modelText } = drafts.get(draftId).context;
    const given = m.mark === 'good' ? '' : (m.text ?? '').trim();
    const text = given === '' ? modelText : given;
    const why = m.mark === 'good' ? '' : (m.why ?? '').trim();
    // As on the phone. This records what the owner changed, or that they took it back.
    if (text !== before.text)
      await d.phone.answer(before.cardId, { action: 'edit', rev: before.rev, text } satisfies JsonObject);
    const draft = drafts.get(draftId);
    // A mark alone says nothing that the next draft could do better.
    const said = why === '' || m.mark === 'good' ? undefined : `${SAID[m.mark]}: ${why}`;
    const isChanged = text !== modelText;
    const [kind, final]: [StyleKind, { text: string; blob: string } | undefined] =
      m.mark === 'good'
        ? ['accepted', undefined]
        : isChanged
          ? ['edited', { text, blob: draft.textBlob }]
          : ['rewritten', undefined];
    if (!isChanged || why !== '')
      d.store.tx((tx) => d.host.port('styleEvents').record(tx, draft, kind, final, said));
    item.mark = m.mark;
    if (why === '') delete item.why;
    else item.why = why;
    save(now);
  }
  let queue: Promise<void> = Promise.resolve();
  return {
    ...{ round: now.round, model: now.model, daemon: d },
    shown: () => now.items.map(shownOf),
    // One after the other, as the second click on a draft may come before the first is through.
    mark(id, m) {
      const done = queue.then(() => mark(id, m));
      queue = done.catch(() => undefined);
      return done;
    },
  };
}

/** What came of it, in numbers alone: for the log of the build, where no word of a draft may stand. */
export function resultOf(shown: readonly Shown[]): string[] {
  const count = (some: readonly Shown[], mark: Mark): number => some.filter((s) => s.mark === mark).length;
  const kinds = (Object.keys(KINDS) as Kind[]).filter((k) => shown.some((s) => s.kind === k));
  const marked = shown.filter((s) => s.mark !== null).length;
  const isDone = marked === shown.length;
  const passes =
    count(shown, 'good') >= Math.ceil(shown.length * 0.8) &&
    count(shown, 'wrong') === 0 &&
    kinds.every(
      (k) =>
        count(
          shown.filter((s) => s.kind === k),
          'good',
        ) >= 3,
    );
  return [
    ...kinds.map((k) => {
      const some = shown.filter((s) => s.kind === k);
      return `${KINDS[k]}: ${count(some, 'good')} good, ${count(some, 'not_me')} not me, ${count(some, 'wrong')} wrong`;
    }),
    isDone
      ? `All ${shown.length} are marked: ${passes ? 'pass' : 'not yet'}`
      : `${marked} of ${shown.length} are marked`,
  ];
}
