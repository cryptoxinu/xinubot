import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { DigestCard, Json, JsonObject, Labels } from '@xinu/proto';
import { folderOf } from '../../src/bots/recipe.ts';
import { documentsModule } from '../../src/documents/module.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { starter } from '../../src/bots/starters.ts';
import { NEAR_MS, PRECISION_MS } from '../../src/connectors/mail/news.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import type { Eyes } from '../pictures/support/eyes.ts';
import { signed } from './engine-start.ts';
import { samAtWork } from './fake-auth/profiles.ts';
import type { Mail, MailBox } from './fake-mail/box.ts';
import { proofLines } from './fake-mail/index.ts';
import { textOf } from './loop-lab.ts';
import { type MailDaemon, knowsWhose, mailDaemon, switchMail } from './mail-daemon.ts';
import { until } from './model-lab.ts';
import type { ScriptEvent, Seen, Turn } from './scripted-provider/script.ts';
import { onPlain } from './plain-runner.ts';

// A bot of those that ship whose tracker fills itself from mail, as its recipe makes it, in the daemon as it ships.

const MINUTE = 60_000;
/** After a jump of hours the daemon takes the Mac to have slept, and makes up for what it missed two minutes later. */
export const CAUGHT_UP = 2 * MINUTE + 1000;
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** Whether this is the question about one item, and not the run that has a list of them. */
export const isAboutItem = (seen: Seen): boolean => textOf(seen).includes('<<<TEXT');

export interface Row {
  id: string;
  rev: number;
  data: JsonObject;
}
export interface FillingDaemon extends MailDaemon {
  /** The mail account of the space of the bot. */
  account: string;
  box: MailBox;
  /** What the model was asked about items, each as it came. */
  asked: string[];
  /** A mail whose sender is proved, unless `headers` says otherwise. */
  mail(m: Partial<Mail> & { from: string }): Mail;
  /** Until the mailbox was looked at once more and nothing is under way. */
  looked(): Promise<void>;
  /** The bot has been at work for a while, so that a mail of some minutes ago is news. */
  aged(): Promise<void>;
  quiet(): Promise<void>;
  rowsOf(slug: string): Promise<Row[]>;
  digests(): (DigestCard & { labels: Labels; createdBy: string })[];
  proposals(): { id: string; diff: string; state: string }[];
  states(slug: string): string[];
  evidence(recordId: string): { origin: string; fields: string[]; refs: string[] }[];
  /** A field of what a source remembers of its last look, or 0. */
  place(source: string, field: string): number;
}

/** A zone in which it is nine in the morning now, so that no day ends while a test lets hours pass. */
function morningAt(now: number): string {
  const behind = new Date(now).getUTCHours() - 9;
  const n = behind > 12 ? behind - 24 : behind;
  return n === 0 ? 'Etc/UTC' : `Etc/GMT${n > 0 ? '+' : '-'}${Math.abs(n)}`;
}

/**
 * The daemon as it ships with a mailbox of one space, and a bot as its recipe makes it. The owner has said on which accounts
 * its automations look, and has signed them.
 */
export async function fillingDaemon(
  t: TestContext,
  o: {
    bot: string;
    space: 'work' | 'personal';
    /** The tracker, and what reads an item for it. */
    fills: { collection: string; extractor: string };
    /** The automations that are switched on. */
    only: string[];
    clockOff?: number;
    /** What the model answers to a question about an item. */
    reads: (asked: string) => Turn;
    /** What it says to anything else, before the run does as its list tells it. */
    also?: (seen: Seen) => Turn | null;
    /** The owner's sign-in and the mailbox it connects. */
    connect: (m: MailDaemon) => Promise<{ mail: string }>;
    /** What stands beside the mail on the internet of the test, before anything is connected. */
    world?: (m: MailDaemon) => void;
    /** In the time before the automations are made. Gives the account of a trigger that is not of mail. */
    before?: (m: MailDaemon) => Promise<Readonly<Record<string, string>>>;
    needs?: string[];
    /** What Xinu Host finds in pictures. With it files are read too, by a plain child in the place of the sandbox. */
    eyes?: Eyes;
    /** Answers every request, in the place of what follows from `reads` and `also`. */
    model?: (seen: Seen) => Turn | undefined;
    /** What else the daemon starts with. */
    more?: Pick<NonNullable<Parameters<typeof mailDaemon>[2]>, 'swap' | 'real'>;
    /** Tools that `more` has taken away, so that no automation can name them. */
    lacks?: readonly string[];
  },
): Promise<FillingDaemon> {
  const asked: string[] = [];
  const answers = (seen: Seen): Turn => {
    const text = textOf(seen);
    if (isAboutItem(seen)) {
      asked.push(text);
      return o.reads(text);
    }
    const other = o.also?.(seen) ?? null;
    if (other !== null) return other;
    // The run does what its list tells it, all of it in one turn, and ends.
    const isNew = !seen.blocks.some((b) => b.role === 'assistant');
    const items = isNew || isCutOff(seen) ? listed(text) : [];
    const call = (source: string): ScriptEvent => ({
      tool_call: {
        name: 'tool_call',
        args: { ...{ op: 'call', name: 'tracker', operation: 'upsert' }, args: { ...o.fills, source } },
      },
    });
    return items.length === 0 ? says('Done.') : { events: [...items.map(call), { stop: 'tool_calls' }] };
  };
  // Both the fixture and a child using the real clock must see a watch that began before delivery.
  const lead = NEAR_MS + PRECISION_MS;
  const m = await mailDaemon(t, o.model ?? answers, {
    ...o.more,
    spaces: ['personal', 'work'],
    clockOff: (o.clockOff ?? 0) - lead,
    ...(o.eyes === undefined
      ? {}
      : {
          fixtures: o.eyes.fixtures,
          swap: (module, folder) =>
            module.name === 'documents'
              ? onPlain((sandbox) => documentsModule({ folder, sandbox }), new PlainRunner())
              : module,
        }),
  });
  const { d } = m;
  if (o.eyes !== undefined) o.eyes.folder = dataDir(d.root).blobs;
  o.world?.(m);
  for (const name of ['bots', 'trackers', 'scheduler', 'triggers', 'connections', 'mail', ...(o.needs ?? [])])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  d.store.tx((tx) => tx.prepare('UPDATE devices SET time_zone = ?').run([morningAt(d.host.clock.now())]));
  const { mail: account } = await o.connect(m);
  const others = (await o.before?.(m)) ?? {};
  await switchMail(d, account, 'starts_work');
  const recipe = starter(o.bot);
  d.store.tx((tx) => {
    const at = d.host.clock.now();
    const home = d.host.port('homeRepo');
    // The commit looks at each file.
    const { bot, skipped } = folderOf(recipe, { slug: o.bot, spaces: [o.space], check: () => undefined });
    assert.deepEqual(skipped, []);
    home.commitIn(tx, {
      ...{ verb: 'create', files: bot.files, origin: 'owner', actor: { kind: 'system', job: 'test' } },
    });
    signed(tx, { kind: 'bot_permission', key: `${o.bot}.spaces`, value: [o.space], at });
  });
  for (const { slug, automation } of recipe.automations.filter((a) => o.only.includes(a.slug))) {
    const trigger = automation['trigger'] as JsonObject;
    const kind = trigger['kind'];
    assert.ok(typeof kind === 'string', `no trigger kind for ${slug}`);
    const of = kind === 'message' ? account : others[kind];
    const mine = {
      ...{ model: 'background', tools: [] },
      ...automation,
      provenance: 'user',
      trigger: of === undefined ? trigger : { ...trigger, account: of },
      ...(o.lacks === undefined
        ? {}
        : { tools: ((automation['tools'] ?? []) as string[]).filter((name) => !o.lacks?.includes(name)) }),
    } as JsonObject;
    const path = `/automations/${o.bot}/${slug}`;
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
  const watches = (kind: string): boolean =>
    recipe.automations.some(
      (a) =>
        o.only.includes(a.slug) && (a.automation['trigger'] as JsonObject | undefined)?.['kind'] === kind,
    );
  if (watches('message')) await until('it knows its place in the mail', () => mailAt() > 0);
  if (watches('calendar'))
    await until('it knows its place in the calendar', () => place('calendar:calendar', 'from') > 0);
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
  const looked = async (after: number): Promise<void> => {
    const before = mailAt();
    await d.waited(after);
    await until('the mailbox was looked at', () => mailAt() > before, 60_000);
    await quiet();
  };
  const box = m.mails.box(samAtWork);
  return {
    ...{ ...m, account, box, asked, quiet, place },
    /** None while there is no such tracker, as it comes with its first row. */
    rowsOf: async (slug) =>
      d.rows('SELECT slug FROM collections WHERE slug = ?', slug).length === 0
        ? []
        : ((await d.phone.call('GET', `/trackers/${o.space}/${slug}`))['rows'] as unknown as Row[]),
    mail: (one) =>
      box.put({
        at: d.host.clock.now(),
        headers: proofLines('google', /@([^>\s]+)/.exec(one.from)?.[1] ?? ''),
        ...one,
      }),
    looked: () => looked(MINUTE + 1000),
    aged: () => looked(45 * MINUTE),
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
    states: (slug) =>
      d
        .rows('SELECT state FROM occurrences WHERE automation = ? ORDER BY id', slug)
        .map((x) => String(x['state'])),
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
}
export { knowsWhose };
/** The daemon ended amid the calls of the last turn, and the list says what to do then. */
const isCutOff = (seen: Seen): boolean =>
  /interrupted, result unknown|not started/.test(JSON.stringify(seen.blocks.at(-1) ?? ''));
const listed = (text: string): string[] =>
  [...text.matchAll(/^(item-\d+): a (?:mail|meeting)$/gm)].map((m) => m[1] ?? '');
