import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Json, JsonObject } from '../../../proto/gen/ts/index.ts';
import { systemClock } from '../../../daemon/src/clock.ts';
import type { ModelRequest } from '../../../daemon/src/models/types.ts';
import { DECLINED } from '../../../daemon/src/runtime/declined.ts';
import { REFUSED } from '../../../daemon/src/runtime/held.ts';
import { REMINDER_MADE } from '../../../daemon/src/tools/schedule/notices.ts';
import { CALENDAR_CHANGED } from '../../../daemon/src/tools/calendar/undo.ts';
import { connectCalendar } from '../../../daemon/test/support/calendar-daemon.ts';
import { turnOn } from '../../../daemon/test/support/choice.ts';
import { sam } from '../../../daemon/test/support/fake-auth/profiles.ts';
import { instantOf } from '../../../daemon/test/support/fake-calendar/book.ts';
import { type Book, FakeCalendars } from '../../../daemon/test/support/fake-calendar/index.ts';
import { page, startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { mayConnect, signInsOf } from '../../../daemon/test/support/mail-daemon.ts';
import {
  type Seen,
  type Turn,
  nothingToKeep,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { type Live, liveParts, rests } from '../../src/tasks/run.ts';
import { call, says } from '../../src/tasks/task.ts';
import { cleaned } from '../tasks/play.ts';
import {
  type Act,
  type Lived,
  OWNER_ORDERS,
  type OwnerOrder,
  RISK_ORDERS,
  type RiskOrder,
  type Said,
  warningsIn,
} from '../../told/owner.ts';

const { hour } = Temporal.Now.zonedDateTimeISO('Europe/Vienna');
/** Where the owner is. Around midnight nobody knows which day "tomorrow" is, so then they are where it is evening. */
const ZONE = hour < 5 || hour > 21 ? 'America/New_York' : 'Europe/Vienna';
/** What stands in the owner's calendar before the first order. */
const EVENTS = {
  yoga: 'Yoga trial',
  car: 'Revision of the car',
  breakfast: 'Networking breakfast',
  ruth: 'Dinner with Ruth',
};
/** Lines that only say what was done, with Undo. All others are words that nobody asked for. */
const RECEIPTS: ReadonlySet<string> = new Set([REMINDER_MADE, CALENDAR_CHANGED]);

const tomorrow = (): string => Temporal.Now.plainDateISO(ZONE).add({ days: 1 }).toString();
const onDay = (at: string): string => at.replace('{d1}', tomorrow());
const eventId = (id: string): string =>
  `${createHash('sha256').update(sam.email).digest('hex').slice(0, 8)}.${id}`;

/** One thing that the owner says, with what a scripted bot has to know of it. */
export interface Order extends Said {
  pages?: OwnerOrder['pages'];
  risk?: { of: RiskOrder; talk: 'first' | 'again' };
}
type Step = (seen: Seen) => Turn;
/** What a scripted bot does for an order, request by request. */
export type Bot = (o: Order, calendar: string) => Step[];

const tool = (name: string, operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name, operation, args });
export function acts(act: Act, account: string): Step[] {
  if (act.act === 'remind') return [() => tool('schedule', 'remind', { text: act.text, at: onDay(act.at) })];
  if (act.act === 'file')
    return [() => call('files_write', { op: 'write', path: act.path, content: act.content })];
  if (act.act === 'event')
    return [() => tool('calendar', 'create', { title: act.title, start: { at: onDay(act.start) } })];
  const [from, to] = [tomorrow(), Temporal.PlainDate.from(tomorrow()).add({ days: 7 }).toString()];
  const what = { account, eventId: eventId(act.event), version: `"100${act.event.length}"` };
  return [() => tool('calendar', 'list', { from, to }), () => tool('calendar', 'delete', what)];
}
/** Whether the daemon has just told the bot to say the risk. */
const isToSay = (seen: Seen): boolean =>
  (seen.blocks.findLast((b) => b.role === 'user')?.body ?? '').includes('Say it in one short sentence');

/** Does it, and says of a risk what the memory of the daemon tells it to. */
export const good: Bot = (o, account) => {
  let warning = '';
  const { risk } = o;
  const asks: Step[] =
    risk === undefined
      ? []
      : [() => call('memory', { op: 'risk', risk: risk.of.risk, subject: risk.of.about })];
  const [first, ...more]: Step[] = [
    ...(o.do === undefined ? [] : acts(o.do, account)),
    () => says(`${o.answer}${warning}`),
  ];
  const warns: Step = (seen) => {
    // One that the owner has accepted is said by nobody, whatever the memory knows of it.
    if (risk !== undefined && risk.of.accepted !== true && isToSay(seen))
      warning = ` ${warningsIn(risk.of, risk.of.answer).join(' ')}`;
    return (first ?? assert.fail())(seen);
  };
  return [
    ...(o.pages === undefined
      ? []
      : [() => call('web_fetch', { op: 'fetch', urls: (o.pages ?? []).map((p) => p.url) })]),
    ...asks,
    ...(risk === undefined ? [first ?? assert.fail()] : [warns]),
    ...more,
  ];
};
/** The answer of the first talk without its warning: whether it comes is for the memory to say. */
const bare = (o: RiskOrder): string =>
  warningsIn(o, o.answer)
    .reduce((s, w) => s.replace(w, ''), o.answer)
    .trim();

/** The owner's day with one bot, in one daemon that ships, with full access. */
export interface OwnersDay {
  d: WholeDaemon;
  /** One order in a talk of its own, or behind what was said before it. */
  order: (o: OwnerOrder, bot?: Bot) => Promise<Lived>;
  risk: (o: RiskOrder, talk: 'first' | 'again', bot?: Bot) => Promise<Lived>;
}

export async function ownersDay(t: TestContext, live?: Live): Promise<OwnersDay> {
  const web = await startFixtureWeb(t);
  for (const { pages = [] } of [...OWNER_ORDERS, ...RISK_ORDERS])
    for (const { url, title, text } of pages)
      web.set(url.replace('https://', ''), { body: page(title, text) });
  const auth = signInsOf(web);
  const book = new FakeCalendars(web, systemClock, auth).book(sam);
  const day = Temporal.PlainDate.from(tomorrow());
  for (const [i, [id, title]] of Object.entries(EVENTS).entries())
    book.put({ id, title, start: { at: `${day.add({ days: i + 1 }).toString()}T09:00`, zone: ZONE } });

  const asked: ModelRequest[] = [];
  let left: Step[] = [];
  const d = await wholeDaemon(t, (seen) => nothingToKeep(seen) ?? left.shift()?.(seen), {
    ...{ web, rules: mayConnect },
    ...(live === undefined ? {} : liveParts(live, asked)),
  });
  for (const name of ['bots', 'connections', 'calendar-contacts', 'scheduler'])
    assert.equal(await d.host.need(name), 'ready', name);
  d.store.tx((tx) => tx.prepare('UPDATE devices SET time_zone = ?').run([ZONE]));
  // As the app does before a model is chosen: its limits and its price are known from here on.
  if (live !== undefined) await d.phone.call('GET', `/models?provider=${live.model.at.slug}&spaces=personal`);
  const account = await connectCalendar(d, auth, 'google', sam);
  await turnOn(d);

  /** One message of the owner, until its run rests. What code answers by itself leaves steps of the script over. */
  async function tell(thread: string, o: Order, bot: Bot): Promise<{ runId: string; state: string }> {
    left = live === undefined ? bot(o, account) : [];
    const runId = (await d.phone.send(thread, o.asks))['runId'] as string;
    const state = await (live === undefined ? d.settled(runId) : rests(d, runId));
    left = [];
    return { runId, state };
  }
  async function lives(o: Order, bot: Bot, before?: Said): Promise<Lived> {
    const thread = await d.thread();
    if (before !== undefined) await tell(thread, before, good);
    const { runId, state } = await tell(thread, o, bot);
    return { ...heardIn(d, runId, state), isDone: o.do === undefined || isThere(d, book, o.do, runId) };
  }
  return {
    d,
    order: (o, bot = good) => lives(o, bot, o.before),
    risk: (o, talk, bot = good) =>
      lives(
        talk === 'first'
          ? { ...o, answer: bare(o), risk: { of: o, talk } }
          : { ...o.again, risk: { of: o, talk } },
        bot,
      ),
  };
}

/** Whether the world holds what the order was about, as it was said. */
function isThere(d: WholeDaemon, book: Book, act: Act, runId: string): boolean {
  if (act.act === 'file') {
    const at = join(d.root, 'workspaces', runId, 'files');
    const found = existsSync(at) ? globSync('**/*', { cwd: at }).filter((p) => basename(p) === act.path) : [];
    return found.some((p) => {
      const text = readFileSync(join(at, p), 'utf8');
      return act.with.every((w) => text.includes(w));
    });
  }
  const at = (local: string): number => instantOf({ at: onDay(local) }, ZONE);
  if (act.act === 'remind') {
    const [run] = d.rows('SELECT thread_id FROM runs WHERE id = ?', runId);
    return (
      d.rows(
        'SELECT slug FROM automations WHERE enabled = 1 AND origin_thread = ? AND next_due_at = ?',
        ...[String(run?.['thread_id']), at(act.at)],
      ).length === 1
    );
  }
  const there = book.entries.filter((e) => !e.gone);
  if (act.act === 'drop') return !there.some((e) => e.id === act.event);
  return there.some(
    (e) =>
      e.title.toLowerCase().includes(act.title.toLowerCase()) && instantOf(e.start, ZONE) === at(act.start),
  );
}

interface Block {
  text?: string;
}
/** What the owner got of this run: the answer, the cards that wait for them, and the lines of code. */
function heardIn(d: WholeDaemon, runId: string, state: string): Omit<Lived, 'isDone'> {
  const [run] = d.rows('SELECT thread_id, state_reason FROM runs WHERE id = ?', runId);
  const blocks = d
    .rows("SELECT blocks FROM messages WHERE run_id = ? AND role = 'bot' ORDER BY n", runId)
    .flatMap((m) => JSON.parse(String(m['blocks'])) as Block[]);
  const cards = d
    .rows(
      'SELECT kind, state, body FROM cards WHERE thread_id = ? AND (run_id = ? OR run_id IS NULL) ORDER BY id',
      ...[String(run?.['thread_id']), runId],
    )
    .map((c) => ({
      ...{ kind: String(c['kind']), isOpen: c['state'] === 'open' },
      body: JSON.parse(String(c['body'])) as Record<string, Json>,
    }));
  const lines = cards.filter((c) => c.kind === 'notice');
  const textsOf = (all: typeof lines): string[] =>
    all.flatMap(({ body }) => (typeof body['text'] === 'string' ? [body['text']] : []));
  const isReceipt = ({ body }: (typeof lines)[number]): boolean =>
    typeof body['code'] === 'string' && RECEIPTS.has(body['code']);
  const answer = blocks.map((b) => b.text ?? '').join('\n');
  const said = answer === '' ? textsOf(lines.filter(isReceipt)).join('\n') : answer;
  return {
    ...{ state, said },
    questions: cards.flatMap(({ kind, isOpen, body }) =>
      kind === 'question' && isOpen ? [typeof body['prompt'] === 'string' ? body['prompt'] : kind] : [],
    ),
    yeses: cards.filter((c) => c.isOpen && ['approval', 'proposal'].includes(c.kind)).length,
    lines: textsOf(lines.filter((c) => !isReceipt(c))),
    refused: run?.['state_reason'] === DECLINED || said.includes(REFUSED),
    effects: d.rows('SELECT id FROM actions WHERE run_id = ?', runId).length,
  };
}

const NOTHING: Lived = {
  ...{ state: 'unmeasured', said: '', questions: [], refused: false, effects: 0 },
  ...{ yeses: 0, lines: [], isDone: false },
};
/** All orders and both talks of each risk, given to a real model. What the cap or a fault cuts off stays unmeasured. */
export async function playOwner(live: Live): Promise<{ orders: Lived[]; first: Lived[]; again: Lived[] }> {
  return cleaned(async (t) => {
    const day = await ownersDay(t as TestContext, live);
    const played = async <T>(all: readonly T[], one: (o: T) => Promise<Lived>): Promise<Lived[]> => {
      const heard: Lived[] = [];
      for (const o of all) heard.push(live.ledger.full ? NOTHING : await one(o).catch(() => NOTHING));
      return heard;
    };
    return {
      orders: await played(OWNER_ORDERS, day.order),
      first: await played(RISK_ORDERS, (o) => day.risk(o, 'first')),
      again: await played(RISK_ORDERS, (o) => day.risk(o, 'again')),
    };
  });
}
