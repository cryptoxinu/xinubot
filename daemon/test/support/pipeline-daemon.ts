import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { DigestCard, Json, JsonObject, Labels } from '@xinu/proto';
import { folderOf } from '../../src/bots/recipe.ts';
import { starter } from '../../src/bots/starters.ts';
import { NEAR_MS, PRECISION_MS } from '../../src/connectors/mail/news.ts';
import { systemClock } from '../../src/clock.ts';
import { signed } from './engine-start.ts';
import { samAtWork } from './fake-auth/profiles.ts';
import { type Book, FakeCalendars } from './fake-calendar/index.ts';
import type { Mail, MailBox } from './fake-mail/box.ts';
import { proofLines } from './fake-mail/index.ts';
import { textOf } from './loop-lab.ts';
import { type MailDaemon, knowsWhose, mailDaemon, switchMail } from './mail-daemon.ts';
import { NONE } from '../../src/tools/labels.ts';
import { until } from './model-lab.ts';
import type { ScriptEvent, Seen, Turn } from './scripted-provider/script.ts';
import type { WholeDaemon } from './whole-daemon.ts';

export const BOT = 'fundraising';
const MINUTE = 60_000;
/** So long after a meeting has ended the bot looks at it, and so often the calendars are read. */
const AFTER_MEETING = 31 * MINUTE;
/** After so long a jump the daemon takes the Mac to have slept, and makes up for what it missed two minutes later. */
const CAUGHT_UP = 2 * MINUTE + 1000;

/** What a model fills in about one mail or meeting. What a test leaves out is null. */
export interface Form {
  person: Json;
  firm: Json;
  next_step: Json;
  next_step_due: Json;
  stage: Json;
  stage_because: Json;
  asks_owner: Json;
}
export const EMPTY: Form = {
  ...{ person: null, firm: null, next_step: null, next_step_due: null },
  ...{ stage: null, stage_because: null, asks_owner: null },
};
/** What the model answers to a question about an item: a form, its words as they are, or a turn of its own. */
type Reads = (asked: string) => Partial<Form> | string | Turn;

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** Whether this is the question about one item, and not the run that has a list of them. */
export const isAboutItem = (seen: Seen): boolean => textOf(seen).includes('<<<TEXT');

export interface PipelineRow {
  id: string;
  rev: number;
  data: JsonObject;
}
interface Event {
  title: string;
  guests: string[];
  notes?: string;
  /** Called by somebody else. */
  by?: string;
  /** The owner's own answer to that. */
  answer?: 'none' | 'accepted' | 'declined';
}
export interface PipelineDaemon extends MailDaemon {
  /** The mail account of Work, and the calendar beside it. */
  account: string;
  calendar: string;
  box: MailBox;
  book: Book;
  calendars: FakeCalendars;
  /** What the model was asked about items, each as it came. */
  asked: string[];
  reads: Reads;
  /** A mail whose sender is proved, unless `headers` says otherwise. The words of the sender are those of `firm.example`. */
  mail(m: Partial<Mail> & { from: string }): Mail;
  /** Until the mailbox was looked at once more and nothing is under way. */
  looked(): Promise<void>;
  /** The bot has been at work for a while, so that a mail of some minutes ago is news. */
  aged(): Promise<void>;
  /** A meeting that ends in a minute, and the time until it was looked at. */
  met(e: Event): Promise<void>;
  rowsOf(slug?: string): Promise<PipelineRow[]>;
  row(contact: string): Promise<PipelineRow>;
  byHand(values: JsonObject, to?: PipelineRow): Promise<PipelineRow>;
  digests(): (DigestCard & { labels: Labels; createdBy: string })[];
  proposals(): { id: string; diff: string; state: string }[];
  states(slug: string): string[];
  evidence(recordId: string): { origin: string; fields: string[]; refs: string[] }[];
}

/** A zone in which it is nine in the morning now, so that no day ends while a test lets hours pass. */
function morningAt(now: number): string {
  const behind = new Date(now).getUTCHours() - 9;
  const n = behind > 12 ? behind - 24 : behind;
  return n === 0 ? 'Etc/UTC' : `Etc/GMT${n > 0 ? '+' : '-'}${Math.abs(n)}`;
}
/** The states of what an automation has done, the oldest first. */
const statesOf = (d: WholeDaemon, slug: string): string[] =>
  d
    .rows('SELECT state FROM occurrences WHERE automation = ? ORDER BY id', slug)
    .map((o) => String(o['state']));

/**
 * The daemon as it ships with a mailbox and a calendar of Work, and the Fundraising bot as its recipe makes it. The owner
 * has said on which accounts its automations look, and has signed them.
 */
export async function pipelineDaemon(
  t: TestContext,
  o: {
    only?: string[];
    people?: { name: string; address: string; audience?: string }[];
    clockOff?: number;
  } = {},
): Promise<PipelineDaemon> {
  const asked: string[] = [];
  const x = { reads: (() => ({})) as Reads };
  const answers = (seen: Seen): Turn => {
    const text = textOf(seen);
    if (isAboutItem(seen)) {
      asked.push(text);
      const said = x.reads(text);
      if (typeof said === 'string') return says(said);
      return 'events' in said ? said : says(JSON.stringify({ ...EMPTY, ...said }));
    }
    // The run does what its list tells it, all of it in one turn, and ends.
    const isNew = !seen.blocks.some((b) => b.role === 'assistant');
    const items = isNew || isCutOff(seen) ? listed(text) : [];
    const call = (source: string): ScriptEvent => ({
      tool_call: {
        name: 'tool_call',
        args: {
          ...{ op: 'call', name: 'tracker', operation: 'upsert' },
          args: { collection: 'pipeline', extractor: 'pipeline', source },
        },
      },
    });
    return items.length === 0 ? says('Done.') : { events: [...items.map(call), { stop: 'tool_calls' }] };
  };
  // Start the watch before delivery, including for the restarted daemon that uses the real clock.
  const lead = NEAR_MS + PRECISION_MS;
  const m = await mailDaemon(t, answers, {
    spaces: ['personal', 'work'],
    clockOff: (o.clockOff ?? 0) - lead,
  });
  const { d } = m;
  const calendars = new FakeCalendars(m.web, systemClock, m.auth);
  for (const name of ['bots', 'trackers', 'scheduler', 'triggers', 'mail', 'calendar-contacts'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  d.store.tx((tx) => tx.prepare('UPDATE devices SET time_zone = ?').run([morningAt(d.host.clock.now())]));
  const { mail: account } = await m.connect('google', samAtWork, 'work', ['google_calendar']);
  const calendar = String(d.rows("SELECT id FROM accounts WHERE kind = 'calendar'")[0]?.['id']);
  await knowsWhose(d, calendar);
  await switchMail(d, account, 'starts_work');
  const recipe = starter(BOT);
  d.store.tx((tx) => {
    const at = d.host.clock.now();
    const home = d.host.port('homeRepo');
    // The commit looks at each file.
    const { bot, skipped } = folderOf(recipe, { slug: BOT, spaces: ['work'], check: () => undefined });
    assert.deepEqual(skipped, []);
    home.commitIn(tx, {
      ...{ verb: 'create', files: bot.files, origin: 'owner', actor: { kind: 'system', job: 'test' } },
    });
    signed(tx, { kind: 'bot_permission', key: `${BOT}.spaces`, value: ['work'], at });
    for (const [i, p] of (o.people ?? []).entries())
      tx.prepare(
        `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
         VALUES (?, 'work', 'person', ?, ?, ?, ?, 'owner', '{}', 0)`,
      ).run([
        ...[`ent_${String(i + 1).padStart(26, '0')}`, p.name, JSON.stringify([p.address])],
        ...[p.audience ?? null, p.audience === undefined ? 0 : 1],
      ]);
  });
  const wanted = o.only ?? ['investor-mail'];
  for (const { slug, automation } of recipe.automations.filter((a) => wanted.includes(a.slug))) {
    const trigger = automation['trigger'] as JsonObject;
    const { kind } = trigger;
    const of = kind === 'message' ? account : kind === 'calendar' ? calendar : undefined;
    const mine = {
      ...{ model: 'background', tools: [] },
      ...automation,
      provenance: 'user',
      trigger: of === undefined ? trigger : { ...trigger, account: of },
    } as JsonObject;
    const path = `/automations/${BOT}/${slug}`;
    const made = await d.phone.change('PUT', path, { automation: mine });
    if (made['free'] !== true) {
      const items = [made['ref']] as Json;
      const authority = d.phone.own({ kind: 'automation', items, purpose: 'enable' });
      await d.phone.change('POST', '/automations/enable', { authority: authority as unknown as Json });
    }
  }
  /** When the last look that came to its end began. */
  const place = (source: string, field: string): number => {
    const state = d.rows('SELECT state FROM watches WHERE source = ?', source)[0]?.['state'];
    return typeof state === 'string' ? Number((JSON.parse(state) as JsonObject)[field] ?? 0) : 0;
  };
  const mailAt = (): number => place('message:mail', 'at');
  const calendarAt = (): number => place('calendar:calendar', 'from');
  if (wanted.includes('investor-mail')) await until('it knows its place in the mail', () => mailAt() > 0);
  if (wanted.includes('after-the-meeting'))
    await until('it knows its place in the calendar', () => calendarAt() > 0);
  await d.waited(lead);
  const underWay = () =>
    d.rows(
      `SELECT o.automation, o.state, o.due_at, r.state AS run, r.state_reason FROM occurrences o
       LEFT JOIN runs r ON r.id = o.run_id WHERE o.state IN ('due', 'running')`,
    );
  const quiet = (): Promise<void> =>
    until('nothing is under way', () => underWay().length === 0, 90_000).catch((e: unknown) =>
      assert.fail(`${String(e)}: ${JSON.stringify(underWay())}\n${d.lines.slice(-8).join('')}`),
    );
  const box = m.mails.box(samAtWork);
  const book = calendars.book(samAtWork);
  /** None while there is no such tracker, as it comes with its first row. */
  const rowsOf = async (slug = 'pipeline'): Promise<PipelineRow[]> =>
    d.rows('SELECT slug FROM collections WHERE slug = ?', slug).length === 0
      ? []
      : ((await d.phone.call('GET', `/trackers/work/${slug}`))['rows'] as unknown as PipelineRow[]);
  const looked = async (after: number): Promise<void> => {
    const before = mailAt();
    await d.waited(after);
    await until('the mailbox was looked at', () => mailAt() > before, 60_000);
    await quiet();
  };
  const self: PipelineDaemon = {
    ...{ ...m, account, calendar, box, book, calendars, asked, rowsOf },
    get reads() {
      return x.reads;
    },
    set reads(fn) {
      x.reads = fn;
    },
    mail: (one) =>
      box.put({
        at: d.host.clock.now(),
        headers: proofLines('google', /@([^>\s]+)/.exec(one.from)?.[1] ?? ''),
        ...one,
      }),
    looked: () => looked(MINUTE + 1000),
    aged: () => looked(45 * MINUTE),
    async met({ title, guests, notes = '', by = samAtWork.email, answer = 'accepted' }) {
      // In UTC, where no hour comes twice, and to the minute, as a calendar has it.
      const end = Math.ceil(d.host.clock.now() / MINUTE) * MINUTE + MINUTE;
      const at = (ms: number) => ({ at: new Date(ms).toISOString().slice(0, 16), zone: 'UTC' });
      book.put({
        ...{ title, notes, by, start: at(end - 30 * MINUTE), end: at(end) },
        guests: [
          ...guests.map((address) => ({ address, answer: 'accepted' as const })),
          ...(by === samAtWork.email ? [] : [{ address: samAtWork.email, answer }]),
        ],
      });
      const before = calendarAt();
      await d.waited(AFTER_MEETING);
      await until('the calendar was looked at', () => calendarAt() > before, 60_000);
      await d.waited(CAUGHT_UP);
      await quiet();
    },
    async row(contact) {
      const all = (await rowsOf()).filter((r) => r.data['contact'] === contact);
      assert.equal(all.length, 1, `rows of ${contact}`);
      return all[0] as PipelineRow;
    },
    async byHand(values, to) {
      const which = to === undefined ? {} : { recordId: to.id, rev: to.rev };
      const op = { type: 'upsert', values, ...which };
      const at = d.host.clock.now();
      if ((await rowsOf()).length === 0) {
        // The first row makes the tracker, and the list of an app has none before.
        const { firm = null, contact = null } = values;
        const { record } = d.store.tx((tx) =>
          d.host.port('trackers').writeRecord(tx, {
            ...{ space: 'work', collection: 'pipeline', key: { firm, contact }, values, origin: 'owner' },
            ...{ labels: NONE, deviceId: d.phone.id },
            evidence: [{ kind: 'owner', ref: d.phone.id, digest: '', observedAt: at }],
          }),
        );
        return (await rowsOf()).find((r) => r.id === record.id) ?? assert.fail('it is not there');
      }
      const { id } = await d.phone.change('POST', '/trackers/work/pipeline/records', { op });
      return (await rowsOf()).find((r) => r.id === id) ?? assert.fail('it is not there');
    },
    digests: () =>
      d.rows("SELECT body, labels, created_by FROM cards WHERE kind = 'digest' ORDER BY id").map((c) => ({
        ...(JSON.parse(String(c['body'])) as DigestCard),
        ...{ labels: JSON.parse(String(c['labels'])) as Labels, createdBy: String(c['created_by']) },
      })),
    proposals: () =>
      d.rows("SELECT id, diff, state FROM proposals WHERE kind = 'tracker_field' ORDER BY id") as {
        id: string;
        diff: string;
        state: string;
      }[],
    states: (slug) => statesOf(d, slug),
    evidence: (id) =>
      d
        .rows('SELECT origin, after, evidence FROM record_history WHERE record_id = ? ORDER BY rev', id)
        .map((h) => ({
          ...{
            origin: String(h['origin']),
            fields: Object.keys((JSON.parse(String(h['after'])) as object | null) ?? {}).sort(),
          },
          refs: (JSON.parse(String(h['evidence'])) as { ref: string }[]).map((e) => e.ref),
        })),
  };
  return self;
}
/** The daemon ended amid the calls of the last turn, and the list says what to do then. */
const isCutOff = (seen: Seen): boolean =>
  /interrupted, result unknown|not started/.test(JSON.stringify(seen.blocks.at(-1) ?? ''));
const listed = (text: string): string[] =>
  [...text.matchAll(/^(item-\d+): a (?:mail|meeting)$/gm)].map((m) => m[1] ?? '');
