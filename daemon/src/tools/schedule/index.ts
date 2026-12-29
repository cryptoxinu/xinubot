import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AutomationView, Json, JsonObject, ReminderAnswer, ReminderOther } from '@xinu/proto';
import { audienceOfRun, audienceOfThreads, mayHear } from '../../engine/automation-visibility.ts';
import { type Reader, readAction, readRun } from '../../engine/rows.ts';
import type { Action } from '../../engine/types.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { sessionKeyOf } from '../../policy/session-key.ts';
import { countingValue } from '../../policy/signed-items.ts';
import { isBegunByOwner } from '../../policy/steps.ts';
import type { Policy, ProposedAction } from '../../policy/types.ts';
import { SEND } from '../../outbound/facts.ts';
import { newActs, withAccounts } from '../../scheduler/acts.ts';
import { type AlarmDesk, signedRoutine } from '../../scheduler/alarms.ts';
import {
  AUTOMATION,
  type Automation,
  type AutomationId,
  type Script,
  addressesOf,
  automationText,
  readAutomation,
} from '../../scheduler/automation.ts';
import { digestFor, isOurs, isOwnersJob } from '../../scheduler/right.ts';
import { inForce } from '../../scheduler/holds.ts';
import { type FirstCost, LEARN_LOOP, offeredBudget } from '../../scheduler/offer.ts';
import { fire } from '../../scheduler/occurrences.ts';
import { findSource } from '../../scheduler/triggers/port.ts';
import { type OwnMessage, isOwnText, isOwnWish, ownMessages } from '../../scheduler/own-words.ts';
import type { ReminderWords } from '../../scheduler/reminder-job.ts';
import type { WorkParts } from '../../scheduler/works.ts';
import { CONDITION, type Condition, NAG, WAIT, type Wait } from '../../scheduler/reminder-form.ts';
import type { Reminders } from '../../scheduler/reminders.ts';
import {
  type Authority,
  type Given,
  type Stored,
  audienceOf,
  findAutomation,
  placeFor,
} from '../../scheduler/rows.ts';
import { prepared } from '../../scheduler/triggers/prepare.ts';
import type { Asked, Versions } from '../../scheduler/versions.ts';
import { viewOf, viewsOf, whyNotNow } from '../../scheduler/view.ts';
import { type When, type WhenAsked, distance, instantOf } from '../../scheduler/when.ts';
import { mirror } from '../../reminders/apple.ts';
import { DAYPARTS, partsOf } from '../../reminders/dayparts.ts';
import { type DayParts, PARTS } from '../../reminders/form.ts';
import { type SaidTime, checkNumbers, checkSaid, numbersOf, standsIn } from '../../reminders/checked.ts';
import { putQuestion } from '../../gateway/asked.ts';
import { timeWords, whenWords } from '../../scheduler/words.ts';
import type { Tx } from '../../store/index.ts';
import type { AddressRecord } from '../../web/address-record.ts';
import type { Robots } from '../../web/robots.ts';
import { ownerZone } from '../../engine/zone.ts';
import { facts as said, wordsOnly } from '../files/parts.ts';
import { NONE } from '../labels.ts';
import type { Folders } from '../paths/folders.ts';
import type { PathGuard } from '../paths/guard.ts';
import type { ActionFacts, LabelStore, Operation, Tool, ToolContext, ToolResult } from '../types.ts';
import { tellKind, tellMade, tellMoved, tellReplaced, tellStarted, tellStopped } from './notices.ts';
import { recordedPages, sourceOf } from './recorded.ts';
import { inFolders } from './watched-places.ts';

export const SCHEDULE = 'schedule';
export const GUIDE = readFileSync(join(import.meta.dirname, 'schedule-guide.md'), 'utf8');
function scheduleGuide(): string {
  let guide = GUIDE;
  for (const name of ['linear', 'sentry'] as const) {
    if (!findSource(`registered:${name}`)) continue;
    const event =
      name === 'linear' ? 'open issues assigned to you in Linear' : 'unresolved issues in one Sentry project';
    guide += `\nFor newly seen ${event}, use a signed prompt with tools: [] and a connected ${name}_notices account. First check is quiet, then every five minutes, first 1,000 issues. Trigger example: {"kind":"event_source","source":{"type":"registered","name":"${name}","params":{"account":"ACCOUNT_ID","maxRunsPerDay":5}},"state":"new_items","extract":{"type":"text"},"cooldown":0}\n`;
  }
  return guide;
}
/** An approval shows no more than this. */
const MAX_SHOWN_BYTES = 64 * 1024;

export interface ScheduleParts extends WorkParts {
  versions: Versions;
  reminders: Reminders;
  alarms: Pick<AlarmDesk, 'isWanted' | 'kind'>;
  labels: () => Pick<LabelStore, 'read'>;
  addresses: () => AddressRecord | null;
  words: () => ReminderWords | null;
  policy: () => Pick<Policy, 'evaluate' | 'refusalText'>;
  firstCost: () => FirstCost | null;
  /** The scheduler looks at once. */
  pulse: () => void;
  /** What a site asks of programs. */
  robots: () => Robots | null;
  /** For a place in a folder that the owner has opened. */
  openFiles: () => { guard: Pick<PathGuard, 'resolve'>; folders: Pick<Folders, 'list'> } | null;
  /** Every tool that there is. */
  tools: () => readonly Pick<Tool, 'name'>[];
}

const text = (maxLength: number, description?: string): JsonObject => ({
  ...{ type: 'string', minLength: 1, maxLength },
  ...(description === undefined ? {} : { description }),
});
const only = (properties: JsonObject, ...required: string[]): JsonObject => ({
  ...{ type: 'object', additionalProperties: false, properties, required },
});
const SLUG = text(64, 'Its short name');
const fields = AUTOMATION['properties'] as JsonObject;
/** As in `automation.json`, without what code sets, and with usual values for what is left out. */
const WANTED = only(
  Object.fromEntries(Object.entries(fields).filter(([k]) => k !== 'provenance' && k !== 'brief')),
  ...['name', 'slug', 'trigger'],
);
type Wanted = Partial<Automation> & Pick<Automation, 'name' | 'slug' | 'trigger'>;
const WORKS = ['prompt', 'script', 'job', 'task'] as const;
interface RemindArgs extends WhenAsked {
  wait?: Wait;
  text: string;
  said?: SaidTime;
  nag?: { everyMinutes: number; mostADay?: number };
  doneWhen?: Condition;
  unless?: Condition;
  /** A local date and time, as `at`. */
  last?: string;
  alarm?: boolean;
  alarmWords?: string;
  /** The owner keeps their reminders with Apple, and wants this one here for its alarm. */
  here?: boolean;
}
/** The question about a form that does not match the owner's words (rule 68). */
export const REMINDER_FORM = 'reminder_form';
export const [YES, CHANGE] = ['Yes', 'Change'];
/** What is kept beside it. */
export interface FormKept {
  a: Automation;
  asked: Asked;
  runId: string;
  threadId: string;
}
const formAsked = ({ asked, a }: FormKept): string => `${asked.bot}/${a.slug}`;
interface TestArgs {
  slug?: string;
  script?: Script;
  state?: Json;
  events?: JsonObject[];
}

const SAID: JsonObject = {
  ...only(
    {
      hour: { type: 'integer', minimum: 0, maximum: 23 },
      minute: { type: 'integer', minimum: 0, maximum: 59 },
      bare: { type: 'boolean', description: 'Nothing said which half of the day' },
      part: { enum: [...PARTS] },
      day: text(10, 'The date that is meant, 2027-01-22'),
      words: text(200, 'The words about the time, copied from the owner’s message'),
    },
    ...['bare', 'words'],
  ),
  description:
    'Give it whenever the owner named the time. Code reads the time from it and compares it with their words. The hour is as they said it',
};
const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
const asksNow = (): XinuError =>
  new XinuError('conflict', 'this asks the owner now: make the same call again');
const offered = (): XinuError =>
  new XinuError('invalid_argument', 'the weekly look back is offered to the owner with `skill_admin.learn`');
/** On the sheet of a version that opens a private one, so that the owner signs that too. */
const OPENS =
  'Up to now only one private talk of yours had this. With your signature every device of yours sees it, and what it reports.';
const OWN = { readsPrivate: false, returnsUntrusted: false };
const CHANGES: readonly string[] = ['create', 'update', 'enable', 'remind'];

/** What a call would put in force. The same is judged, shown, signed and kept. */
interface Plan {
  a: Automation;
  /** Of a reminder whose first day lies further ahead. */
  from?: number;
  asked: Asked;
  /** Whether what was looked up for it still holds. */
  recheck?: (r: Reader) => void;
  /** Of a reminder: when it would come, and that the owner has to say first whether this is what they meant. */
  isUnsure?: true;
  /** It was made without the alarm that the model wanted, as nobody ordered this work. The owner gets a button for it. */
  isPlain?: true;
}

/** With what a bot makes work that begins by itself, looks at it, tests it and stops it. */
export function scheduleTool(p: ScheduleParts): Tool {
  const read = <T>(fn: (r: Reader) => T): T => p.store().readTx(fn);
  const askedBy = (ctx: ToolContext, given: Given[] = []): Asked => ({
    ...{ bot: ctx.bot, by: 'bot', provenance: 'bot', runId: ctx.runId, threadId: ctx.threadId, given },
    labels: { ...p.labels().read(ctx.threadId).labels },
  });
  /** Whether whoever reads along with this run may hear of it. */
  const isHeard = (r: Reader, s: Stored, ctx: ToolContext): boolean =>
    mayHear(audienceOfRun(r, ctx.runId), audienceOf(r, s));
  const seesFor =
    (r: Reader, ctx: ToolContext) =>
    (threadId: string): boolean =>
      mayHear(audienceOfRun(r, ctx.runId), audienceOfThreads(r, [threadId]));
  /**
   * The owner names one of a private talk in a shared one, on the device that has the private talk. Only so a bot may
   * offer there to open it to all of them, with a version that they sign.
   */
  function isNamedHere(r: Reader, s: Stored, ctx: ToolContext): boolean {
    const its = audienceOf(r, s);
    if (!ctx.attended || typeof its === 'string' || audienceOfRun(r, ctx.runId) !== 'space') return false;
    const name = inForce(p, r, s)?.name;
    return (
      name !== undefined &&
      ownMessages(r, ctx.runId).some((m) => m.deviceId === its.device && isOwnText(m, name))
    );
  }
  /** One of this bot in the space of this run. Of another space, or another's talk, nobody is told that it is there. */
  const own = (r: Reader, slug: string, ctx: ToolContext, mayOpen = false): Stored => {
    const s = findAutomation(r, { bot: ctx.bot, slug });
    if (s?.space !== ctx.space || !(isHeard(r, s, ctx) || (mayOpen && isNamedHere(r, s, ctx))))
      throw new XinuError('not_found', 'you have no such automation in this space');
    return s;
  };

  /** All of it but the budget, which waits for a price. */
  function wanted(r: Reader, op: string, args: unknown, ctx: ToolContext): Automation {
    const given = (args as { automation: Wanted }).automation;
    const w = { ...given, trigger: inFolders(p.openFiles(), given.trigger, ctx) };
    if (w.delivery !== undefined && w.delivery.space !== ctx.space)
      refuse(`from here it can only work in the space ${ctx.space}`, 'delivery.space');
    if (op === 'update' && (args as { slug: string }).slug !== w.slug)
      refuse('an automation keeps its short name', 'automation.slug');
    if (w.slug.startsWith('r-'))
      refuse('names that begin with r- are for reminders: make one with `remind`', 'automation.slug');
    if (w.slug === LEARN_LOOP) throw offered();
    if (w.job?.runner === 'reminder') refuse('make a reminder with `remind`', 'automation.job');
    return {
      ...{ delivery: { space: ctx.space, notify: 'push' }, tools: [], model: 'background' },
      ...{ missed: 'run_once', priority: 'normal', budget: { perRunMicro: 0, perDayMicro: 0 } },
      ...{ ...(op === 'update' ? keptOf(r, w, ctx) : {}), ...w, provenance: 'bot' },
    };
  }
  /** What a change leaves out stays as it is. One that names other work begins anew, and one that names none keeps all. */
  function keptOf(r: Reader, w: Wanted, ctx: ToolContext): Partial<Automation> {
    const now = inForce(p, r, own(r, w.slug, ctx, true));
    if (now === null || WORKS.every((k) => w[k] === undefined)) return now ?? {};
    if (WORKS.some((k) => (w[k] === undefined) !== (now[k] === undefined))) return {};
    const { delivery, tools, model, missed, priority, budget, brief, acts } = now;
    return {
      ...{ delivery, tools, model, missed, priority, budget },
      ...(brief === undefined ? {} : { brief }),
      ...(acts === undefined ? {} : { acts }),
    };
  }
  /** One that is new does not take the short name of another talk's. */
  function placed(r: Reader, op: string, a: Automation, ctx: ToolContext): Automation {
    if (op !== 'create') return a;
    const { slug } = placeFor(r, { bot: ctx.bot, slug: a.slug }, (s) => isHeard(r, s, ctx));
    return { ...a, slug };
  }
  /** The slug follows from the step, so that a call that is made again after a crash makes nothing twice. */
  const reminderSlug = (ctx: ToolContext): string =>
    `r-${(ctx.stepId.split('_').at(-1) ?? '').toLowerCase()}`;
  /** The time as code reads what the model says the owner said (rule 68). */
  function saidTime(
    r: Reader,
    args: RemindArgs & { said: SaidTime },
    ctx: ToolContext,
    messages: readonly OwnMessage[],
  ): { asks: Partial<Pick<RemindArgs, 'at'>>; readAs?: string; isUnsure?: true } {
    const { said } = args;
    const message = messages.find((m) => standsIn(said.words, m.text));
    if (message === undefined)
      return refuse(
        'said.words are not in the owner’s message: copy them as they stand there, or leave `said` out when the time is in something that they pasted',
        'said',
      );
    const away = args.at === undefined ? null : distance(args.at);
    if (args.every !== undefined || away !== null) return { asks: {} };
    const now = p.clock.now();
    const about = { message: message.text, now, zone: ownerZone(r), parts: dayParts(), space: ctx.space };
    const found = checkSaid(said, about);
    if (!('unsure' in found))
      return { asks: { at: found.at }, ...(found.readAs === undefined ? {} : { readAs: found.readAs }) };
    if (found.at === undefined)
      return refuse(
        'said has no time that can be read: give the hour or the part of the day, and the day',
        'said',
      );
    return { asks: { at: found.at }, isUnsure: true };
  }
  /**
   * Whether the owner ordered the work that this run belongs to (R-641): their own message began it, or it is a routine
   * that they signed. Then its bot sets an alarm and takes it away, whatever was read in it since: it harms nobody, one
   * line says it, and one tap undoes it.
   */
  const isOrdered = (r: Reader, { runId }: ToolContext): boolean =>
    isBegunByOwner(r, readRun(r, readRun(r, runId).rootId)) || signedRoutine(r, runId) !== null;
  const messagesOf = (r: Reader, ctx: ToolContext): OwnMessage[] =>
    ctx.attended ? ownMessages(r, ctx.runId) : [];
  function remindPlan(r: Reader, args: RemindArgs, ctx: ToolContext, source?: string): Plan {
    const { text: words, said, last, nag, wait, doneWhen, unless, alarm, alarmWords, ...asks } = args;
    const zone = ownerZone(r);
    const messages = messagesOf(r, ctx);
    const read = said === undefined ? null : saidTime(r, { ...args, said }, ctx, messages);
    const m = {
      ...{ bot: ctx.bot, text: words, when: { ...asks, ...read?.asks }, space: ctx.space },
      ...{ slug: reminderSlug(ctx), ...(nag === undefined ? {} : { nag }) },
      ...(wait === undefined ? {} : { wait }),
      ...(doneWhen === undefined ? {} : { doneWhen }),
      ...(unless === undefined ? {} : { unless }),
      ...(last === undefined ? {} : { last: instantOf(last, zone, 'last') }),
      ...(read?.readAs === undefined ? {} : { readAs: read.readAs }),
    };
    const planned = p.reminders.plan(r, { ...m, ...(source === undefined ? {} : { source }) });
    const { when } = planned;
    if (said !== undefined && read !== null) sayNumbers(args.at, said, when, messages);
    const isRead = said !== undefined && messages.some((x) => isOwnText(x, words));
    const isOwn = isRead || isOwnWish(messages, words, when, zone);
    const by = askedBy(ctx);
    // The owner speaks, and the bot says what they want of it.
    const isAsked = messages.some((x) => x.text.trim() !== '');
    const isAlarm =
      alarm === true &&
      isOrdered(r, ctx) &&
      (!by.labels.untrusted ||
        isOwn ||
        signedRoutine(r, ctx.runId) !== null ||
        (alarmWords !== undefined && messages.some((m) => standsIn(alarmWords, m.text))));
    const asked: Asked = {
      ...{ ...by, provenance: isOwn ? 'user' : 'bot' },
      ...(isAsked ? { nagAsked: true } : {}),
      ...(isAlarm ? { alarmAsked: true } : {}),
    };
    return {
      ...{ a: alarm === undefined ? planned.a : withAlarm(planned.a, isAlarm), asked },
      ...(when.from === undefined ? {} : { from: when.from }),
      ...(alarm === true && !isAlarm ? { isPlain: true } : {}),
      ...(read?.isUnsure === true ? { isUnsure: true } : {}),
    };
  }
  /** A rule and a distance have no day to compare, so their numbers are. */
  function sayNumbers(
    at: string | undefined,
    said: SaidTime,
    { trigger }: When,
    own: readonly OwnMessage[],
  ): void {
    const away = at === undefined ? null : distance(at);
    if (trigger.kind === 'once' && away === null) return;
    const minutes = (away ?? 0) / 60_000;
    const numbers =
      away === null ? numbersOf(trigger) : new Set([1, 60, 1440, 10_080].map((n) => minutes / n));
    const message = own.find((m) => standsIn(said.words, m.text))?.text ?? '';
    checkNumbers(said, { message, numbers, trigger, parts: dayParts() });
  }
  const dayParts = (): DayParts => partsOf(p.store().ownerState({ key: DAYPARTS })[0]?.value);

  /** The version that starting it again takes: the one that waits, else the one in force. */
  function again(r: Reader, args: { slug: string; version?: number }, ctx: ToolContext) {
    if (args.slug === LEARN_LOOP) throw offered();
    const s = own(r, args.slug, ctx);
    const waiting = p.versions.waitingSheet(r, s, seesFor(r, ctx));
    const sheet = waiting?.sheet ?? p.versions.againSheet(r, s);
    if (sheet === null) throw new XinuError('not_found', 'there is no version of it to start');
    if (args.version !== undefined && args.version !== sheet.ref.version)
      throw new XinuError('conflict', `its version is ${sheet.ref.version} now`, {
        version: sheet.ref.version,
      });
    // No approval of this call stands for the signature on its own text.
    const lack = p.versions.lacks(r, s, sheet.automation as unknown as Automation);
    if (lack?.signs === true)
      throw new XinuError(
        'needs_approval',
        waiting === null
          ? `only the owner starts this one again, on its page in Routines. ${lack.line}`
          : `it waits for the owner on its own card, so do not ask again. ${lack.line}`,
      );
    return { s, sheet, isWaiting: waiting !== null };
  }

  /** The owner turned this one on with a tap, so they hear of it whenever a bot stops it or starts it again. */
  const tapped = (a: Automation | null, bot: string): boolean => a !== null && isOwnersJob(a, bot);
  /** Only what its bot stopped is started again without a question: what holds it, or put it off, had a reason. */
  const startsFree = ({ s, sheet, isWaiting }: ReturnType<typeof again>): boolean =>
    !isWaiting &&
    s.holds.length === 0 &&
    s.authority?.by === 'free' &&
    (s.enabled || s.offByBot) &&
    sheet.ref.version === s.approvedVersion;

  /** Before anything asynchronous: whether it asks. Each address is looked at when it runs, and a strange one refused. */
  function effectOf(op: string, args: unknown, ctx: ToolContext): 'internal_write' | 'external_effect' {
    const isFree = read((r) => {
      if (op === 'remind') {
        const { a, asked, isUnsure } = remindPlan(r, args as RemindArgs, ctx);
        // Nothing is made of it yet: the owner is asked with a card.
        return isUnsure === true || p.versions.free(r, a, asked);
      }
      if (op === 'enable') return startsFree(again(r, args as { slug: string; version?: number }, ctx));
      const w = placed(r, op, wanted(r, op, args, ctx), ctx);
      // It asks a model, so it is never free. Its budget is offered once there is a price.
      if (w.prompt !== undefined && w.budget.perRunMicro === 0) return false;
      const a = readAutomation(w);
      const asked = askedBy(
        ctx,
        addressesOf(a).map((url) => ({ url, from: '' })),
      );
      return p.versions.free(r, a, asked) || p.versions.movesOnly(r, a, asked);
    });
    return isFree ? 'internal_write' : 'external_effect';
  }

  /**
   * Who gave each address that it reads. Every one is judged as if it were opened here, with the limits of this run, and
   * has to stand in this chat unchanged (rule 60).
   */
  async function givenTo(a: Automation, ctx: ToolContext): Promise<Given[]> {
    const record = p.addresses();
    const given: Given[] = [];
    for (const url of addressesOf(a)) {
      const address = await record?.facts(ctx.threadId, url);
      if (address?.unchanged !== true) continue;
      // A page that the owner asked about is watched, whatever its site says to programs. One that a bot has thought of by
      // itself is not even proposed when the site asks them to stay away (rule 63).
      if (!ctx.attended && !address.ownerNamed && a.trigger.kind !== 'once') {
        const { origin, pathname, search } = new URL(url);
        if ((await p.robots()?.(origin, `${pathname}${search}`)) === 'disallowed')
          refuse(
            `the site asks programs to leave ${url} alone, and nobody asked for a watch of it`,
            'trigger',
          );
      }
      if (address.masked) refuse(`the address ${url} holds something that is kept from outside`, 'reads');
      const action: ProposedAction = {
        ...{
          subject: { kind: 'site', origin: new URL(url).origin },
          target: { url },
          risks: [],
          account: null,
        },
        ...{ machine: 'host', payload: new TextEncoder().encode(`Open ${url}`), address },
        ...{ runId: ctx.runId, stepId: ctx.stepId, tool: 'web_fetch', operation: 'fetch', effect: 'read' },
        labels: p.labels().read(ctx.threadId).labels,
      };
      const d = await p.policy().evaluate(action);
      if (d.answer !== 'allow')
        throw new XinuError(
          'policy_blocked',
          p.policy().refusalText(d) ??
            `the address ${url} needs the owner's word: ask them to name it in a message (${d.rules.at(-1)?.ruleId ?? ''})`,
        );
      given.push({ url, from: address.learnedFrom ?? (address.ownerNamed ? 'owner' : 'thread') });
    }
    return given;
  }

  async function planOf(op: string, args: unknown, ctx: ToolContext): Promise<Plan> {
    if (op === 'remind') {
      const { labels, sources } = p.labels().read(ctx.threadId);
      const plan = read((r) => remindPlan(r, args as RemindArgs, ctx));
      if (!labels.untrusted || plan.asked.provenance === 'user') return plan;
      const source = await sourceOf(p.store(), p.blobs(), sources);
      return read((r) => remindPlan(r, args as RemindArgs, ctx, source));
    }
    const w = read((r) => {
      const { acts, ...rest } = placed(r, op, wanted(r, op, args, ctx), ctx);
      return acts === undefined ? rest : { ...rest, acts: withAccounts(r, acts, ctx.space) };
    });
    const asks = w.prompt !== undefined && w.budget.perRunMicro === 0;
    const budget = asks ? await offeredBudget(p.firstCost(), w, ctx) : w.budget;
    const { a, recheck } = await prepared(p.clock, readAutomation({ ...w, budget }), ctx.signal);
    // What it reads already was given when it was made.
    const known = op === 'update' ? read((r) => own(r, a.slug, ctx, true).addresses) : [];
    return { a, asked: askedBy(ctx, [...(await givenTo(a, ctx)), ...known]), recheck };
  }

  const digest = (r: Reader, bot: string, a: Automation, by: Authority['by'] = 'signed'): string =>
    digestFor(r, bot, a, by);

  /** What the owner reads and signs: all of the version, in words, with its cost (rule 2). */
  async function toSign(op: string, args: unknown, ctx: ToolContext): Promise<ActionFacts> {
    let target: JsonObject;
    let slug: string;
    let shown: string;
    let made: Pick<Automation, 'acts'>;
    if (op === 'enable') {
      const { s, sheet, isWaiting } = read((r) => again(r, args as { slug: string; version?: number }, ctx));
      slug = s.slug;
      target = { slug, version: sheet.ref.version, digest: sheet.ref.digest, waiting: isWaiting };
      shown = sheet.text;
      made = sheet.automation;
    } else {
      const { a, asked, from, recheck } = await planOf(op, args, ctx);
      const text = read((r) => {
        recheck?.(r);
        requirePlace(r, op, a, ctx);
        p.versions.check(r, a, asked);
        const s = findAutomation(r, { bot: ctx.bot, slug: a.slug });
        const sheet = p.versions.sheetText(r, a, ctx.bot, (s?.version ?? 0) + 1);
        return s !== null && p.versions.opens(r, s, asked) ? `${sheet}\n\n${OPENS}` : sheet;
      });
      slug = a.slug;
      target = {
        ...{ slug, digest: read((r) => digest(r, ctx.bot, a)), automation: a as unknown as Json },
        given: asked.given as unknown as Json,
        ...{ provenance: asked.provenance ?? 'bot', ...(from === undefined ? {} : { from }) },
      };
      shown = text;
      made = a;
    }
    // What it may do already is no new question, as when the owner moves it to another hour.
    const standing = read((r) => newActs(r, { bot: ctx.bot, slug }, made));
    const payload = new TextEncoder().encode(shown);
    if (payload.byteLength > MAX_SHOWN_BYTES)
      throw new XinuError('invalid_argument', 'this is too long to show to the owner. Make it shorter');
    return {
      ...{ subject: { kind: 'job', bot: ctx.bot, name: slug }, target, payload },
      ...{ risks: ['automation_change'], account: null, machine: 'host' },
      ...(standing.length === 0 ? {} : { standing }),
    };
  }
  function requirePlace(r: Reader, op: string, a: Automation, ctx: ToolContext): void {
    if (op === 'update') return void own(r, a.slug, ctx, true);
    const there = op === 'create' ? findAutomation(r, { bot: ctx.bot, slug: a.slug }) : null;
    if (there === null) return;
    const what = isHeard(r, there, ctx)
      ? 'there is one with this short name: change it with `update`'
      : 'this short name cannot be used: take another';
    throw new XinuError('conflict', what, { field: 'automation.slug' });
  }

  // -- What is done

  const shownOf = (r: Reader, id: AutomationId, ctx: ToolContext): JsonObject => {
    const s = findAutomation(r, id);
    const v = s === null || !isHeard(r, s, ctx) ? null : viewOf(p, r, p.versions, s, seesFor(r, ctx));
    if (s === null || v === null) return {};
    const note = rightsNote(inForce(p, r, s), v);
    return { ...brief(v), ...(note === null ? {} : { note }) };
  };

  async function changeInPlace(op: string, args: unknown, ctx: ToolContext): Promise<JsonObject> {
    if (ctx.space !== 'personal' || !wantsApple(p, op)) return change(op, args, ctx);
    const { wait, unless, doneWhen, alarm } = args as RemindArgs;
    // Apple owns ordinary items. Only our scheduler watches conditions and sets phone alarms.
    const isAlarm = alarm === true && read((r) => isOrdered(r, ctx));
    if (!isAlarm && (wait !== undefined || unless !== undefined || doneWhen !== undefined))
      return change(op, args, ctx);
    if (!isAlarm) requireOwnStore(p);
    return { ...(await change(op, args, ctx)), note: isAlarm ? ALARM_HERE : KEPT_HERE };
  }
  async function change(op: string, args: unknown, ctx: ToolContext): Promise<JsonObject> {
    if (op === 'enable') {
      return p.store().tx((t) => {
        const found = again(t, args as { slug: string; version?: number }, ctx);
        const { s, sheet } = found;
        if (!startsFree(found)) throw asksNow();
        const { labels } = p.labels().read(ctx.threadId);
        const name = inForce(p, t, s)?.name ?? s.slug;
        const isTapped = tapped(inForce(p, t, s), s.bot);
        if (!s.enabled && (labels.untrusted || isTapped)) tellStarted(t, p.clock, { s, name, ctx, labels });
        p.versions.enableAgain(t, s, s.approvedDigest ?? '');
        return { status: 'on', ...shownOf(t, sheet.ref, ctx) };
      });
    }
    const plan = await planOf(op, args, ctx);
    const { a, asked } = plan;
    if (op === 'remind') {
      const done = plan.isUnsure === true ? ask(ctx, plan) : remind(ctx, plan);
      return plan.isPlain === true ? { ...done, alarm: NO_ALARM } : done;
    }
    return p.store().tx((t) => {
      const id = { bot: ctx.bot, slug: a.slug };
      const now = inForce(p, t, id);
      const there = findAutomation(t, id);
      const isTheirs = there === null || isHeard(t, there, ctx);
      // The same call again, after a crash.
      if (isTheirs && now !== null && automationText(now) === automationText(a))
        return { status: 'on', ...shownOf(t, id, ctx) };
      requirePlace(t, op, a, ctx);
      plan.recheck?.(t);
      p.versions.check(t, a, asked);
      const { labels } = asked;
      const about = { s: id, name: a.name, ctx, labels };
      if (!p.versions.free(t, a, asked)) {
        if (now === null || !p.versions.movesOnly(t, a, asked)) throw asksNow();
        const { digest: moved } = p.versions.move(t, a, asked);
        const when = whenWords(a.trigger, ownerZone(t), t);
        tellMoved(t, p.clock, { ...about, digest: moved, before: automationText(now), when });
        return { status: 'on', ...shownOf(t, id, ctx) };
      }
      const { ref } = p.versions.put(t, a, asked, { by: 'free' });
      if (now !== null && labels.untrusted)
        tellReplaced(t, p.clock, {
          ...{ ...about, name: now.name },
          ...{ digest: ref.digest, before: automationText(now) },
        });
      return { status: 'on', ...shownOf(t, id, ctx) };
    });
  }
  /** One card with what was understood, and nothing is made before its answer. */
  function ask(ctx: ToolContext, { a, asked }: Plan): JsonObject {
    return p.store().tx((t) => {
      const zone = ownerZone(t);
      const at = a.trigger.kind === 'once' ? timeWords(a.trigger.at, zone) : '';
      const what = a.job?.params['text'];
      const kept: FormKept = { a, asked, runId: ctx.runId, threadId: ctx.threadId };
      putQuestion(t, {
        ...{ kind: REMINDER_FORM, asks: formAsked(kept), labels: asked.labels },
        legacyAsks: (k) => formAsked(k as unknown as FormKept),
        ...{ threadId: ctx.threadId, runId: ctx.runId },
        prompt: `Is this right? “${typeof what === 'string' ? what : a.name}”, on ${at}.`,
        ...{ options: [YES, CHANGE], kept: kept as unknown as JsonObject },
      });
      return {
        status: 'asked',
        note: 'Nothing is set yet: the time in this call is not the one in their words, so a card asks the owner. Do not ask again.',
      };
    });
  }
  const lineOf = (made: ReminderAnswer): JsonObject => ({ status: 'set', slug: made.slug, line: made.line });
  function remind(ctx: ToolContext, { a, asked, from, isPlain }: Plan): JsonObject {
    return p.store().tx((t) => {
      const id = { bot: ctx.bot, slug: a.slug };
      // The same call again, after a crash.
      if (findAutomation(t, id) !== null) return lineOf(p.reminders.answer(t, id));
      if (!p.versions.free(t, a, asked)) throw asksNow();
      return lineOf(setNow(t, a, asked, { by: 'free' }, from, ctx, isPlain));
    });
  }
  function setNow(
    t: Tx,
    a: Automation,
    asked: Asked,
    why: Authority,
    from: number | undefined,
    ctx: ToolContext,
    offersAlarm = false,
  ): ReminderAnswer {
    const put = p.reminders.put(t, a, asked, why, from === undefined ? {} : { from });
    const { source, readAs, text } = a.job?.params ?? {};
    const half = typeof readAs === 'string' ? p.words()?.otherHalf(t, put, readAs) : undefined;
    const other = half ?? (offersAlarm ? USE_ALARM : undefined);
    const made = { ...put, ...(other === undefined ? {} : { other }) };
    const where = { ctx, labels: asked.labels, text, isOrdered: asked.alarmAsked === true };
    tellMade(t, p.clock, made, typeof source === 'string' ? { ...where, source } : where);
    return made;
  }

  /** By what the action was allowed: the owner, by a signature or in their open app, or a term of a mandate. */
  function allowedBy(t: Tx, key: string): Authority {
    const a = readAction(t, key);
    const opened = sessionKeyOf(t, a);
    if (opened !== null) return { by: 'signed', keyId: opened };
    const [by, id = ''] = (a.authorisedBy ?? '').split(':', 2);
    if (by === 'approval') {
      const row = t.prepare('SELECT key_id FROM approvals WHERE id = ?').get([id]);
      const keyId = row?.['key_id'];
      return { by: 'signed', ...(typeof keyId === 'string' ? { keyId } : {}) };
    }
    const mandateId = t.prepare('SELECT mandate_id FROM grants WHERE id = ?').get([id])?.['mandate_id'];
    if (by === 'grant' && typeof mandateId === 'string') return { by: 'mandate', mandateId, grantId: id };
    throw new EffectNotApplied('only the owner or a mandate switches this on');
  }
  function signed(op: string, ctx: ToolContext): ToolResult {
    const { key, approved } = ctx;
    if (key === undefined || approved === undefined) throw new EffectNotApplied();
    const { target } = approved;
    const { slug } = target;
    if (typeof slug !== 'string') throw new EffectNotApplied();
    const id = { bot: ctx.bot, slug };
    const done = p.store().tx((t): JsonObject => {
      const why = allowedBy(t, key);
      if (op === 'enable') {
        const { sheet, s, isWaiting } = again(t, { slug: id.slug }, ctx);
        const isSame = sheet.ref.digest === target['digest'] && sheet.ref.version === target['version'];
        if (!isSame) throw new EffectNotApplied('it has changed since it was shown');
        // A restart can leave the version, file and signing key unchanged. Keep the action with its authority.
        const authority = { ...why, actionId: key };
        if (isWaiting) p.versions.install(t, s, sheet.ref.version, authority);
        else p.versions.restart(t, s, authority);
      } else {
        const a = readAutomation(target['automation']);
        if (digest(t, ctx.bot, a) !== target['digest'])
          throw new EffectNotApplied('the bot or a connection has changed since it was shown');
        requirePlace(t, op, a, ctx);
        const ordered = sessionKeyOf(t, readAction(t, key)) !== null;
        const asked: Asked = {
          ...askedBy(ctx, target['given'] as unknown as Given[]),
          ...(ordered ? { orderedBy: key } : {}),
          provenance: target['provenance'] === 'user' ? 'user' : 'bot',
        };
        if (op === 'remind') {
          const from = target['from'];
          // What is in it was read in the owner's words before it was shown to them.
          const isAlarm = a.job?.params['alarm'] === true;
          const all: Asked = { ...asked, nagAsked: true, ...(isAlarm ? { alarmAsked: true } : {}) };
          return lineOf(setNow(t, a, all, why, typeof from === 'number' ? from : undefined, ctx));
        } else {
          p.versions.check(t, a, asked);
          p.versions.put(t, a, asked, why);
        }
      }
      if (why.by === 'signed')
        p.mandates().choose(
          t,
          { automation: id },
          { ...{ bot: ctx.bot, space: ctx.space, job: id.slug, threadId: ctx.threadId } },
        );
      return { status: 'on', ...shownOf(t, id, ctx) };
    });
    p.pulse();
    const receipt = { level: 'read_back' as const, ref: { slug: id.slug }, at: p.clock.now() };
    return { origin: 'system', content: said(done), receipt };
  }

  function disable({ slug }: { slug: string }, ctx: ToolContext): JsonObject {
    return p.store().tx((t) => {
      const s = own(t, slug, ctx);
      if (!s.enabled) return { status: 'off', slug };
      const a = inForce(p, t, s);
      if (isOurs(a))
        throw new XinuError(
          'policy_blocked',
          'this one belongs to what the owner asked for, and ends with it: a tracker stops following its sheet with `unlink`',
        );
      const { labels } = p.labels().read(ctx.threadId);
      const isAlarm = slug.startsWith('r-') && p.alarms.isWanted(t, s);
      if (isAlarm && labels.untrusted && !isOrdered(t, ctx)) return { status: 'on', slug, note: STANDS };
      const name = a?.name ?? slug;
      if (slug.startsWith('r-')) p.reminders.remove(t, s, null);
      else p.versions.disable(t, s, 'disabled', true);
      if (isAlarm || labels.untrusted || tapped(a, s.bot)) tellStopped(t, p.clock, { s, name, ctx, labels });
      return { status: 'off', slug };
    });
  }
  /** "Flights always with an alarm". One line says it, with Undo. */
  function alarmKind({ kind, on }: { kind: string; on: boolean }, ctx: ToolContext): JsonObject {
    return p.store().tx((t) => {
      if (!isOrdered(t, ctx)) return { status: 'not kept', note: NO_KIND };
      const { kinds, isChanged } = p.alarms.kind(t, kind, on, { runId: ctx.runId });
      if (isChanged) tellKind(t, p.clock, { kind, on, ctx, labels: p.labels().read(ctx.threadId).labels });
      const isAlone = on && audienceOfRun(t, ctx.runId) !== 'space';
      return { status: 'kept', kinds, ...(isAlone ? { only: ALONE } : {}) };
    });
  }
  function runNow({ slug }: { slug: string }, ctx: ToolContext): JsonObject {
    const how = p.store().tx((t) => {
      const s = own(t, slug, ctx);
      const why = whyNotNow(p, t, s);
      if (why !== null) throw new XinuError('conflict', `It cannot run now. ${why}`);
      return fire(p, t, s, { key: `n:${ctx.stepId}`, labels: p.labels().read(ctx.threadId).labels });
    });
    p.pulse();
    return { status: how === 'folded' ? 'it is at work, and runs once more after that' : 'started', slug };
  }

  function list({ slug }: { slug?: string }, ctx: ToolContext): JsonObject {
    return read((r) => {
      if (slug !== undefined) {
        const s = own(r, slug, ctx);
        const a = inForce(p, r, s);
        const view = shownOf(r, s, ctx);
        return a === null ? view : { ...view, automation: a as unknown as Json };
      }
      const shows = (s: Stored): boolean => isHeard(r, s, ctx);
      const of = { bot: ctx.bot, space: ctx.space, shows, sees: seesFor(r, ctx) };
      const all = viewsOf(p, r, p.versions, of).map(brief);
      const zone = ownerZone(r);
      const reminders = p.reminders.list(r, ctx.bot, [ctx.space], shows).map((x) => ({
        ...{ slug: x.slug, text: x.text, next: x.nextAt === null ? null : localTime(x.nextAt, zone) },
        ...(x.every === undefined ? {} : { every: x.every }),
        ...(x.more === undefined ? {} : { more: x.more }),
        ...(x.held === undefined ? {} : { held: x.held }),
      }));
      return { automations: all, reminders, zone, now: localTime(p.clock.now(), zone) };
    });
  }

  /** Offline and on what this run has read already, whatever the mode and the version (rule 7). It keeps nothing. */
  async function testGate(args: TestArgs, ctx: ToolContext): Promise<ToolResult> {
    const script = args.script ?? scriptOf(ctx, args.slug);
    const pages = await recordedPages(p.store(), p.blobs(), ctx.runId);
    const now = p.clock.now();
    const input = {
      ...{ v: 1 as const, bot: ctx.bot, automation: args.slug ?? 'test', occurrenceId: `test_${ctx.stepId}` },
      ...{ dueAt: now, now, state: args.state ?? null, events: args.events ?? [] },
    };
    const ran = await p
      .scripts()
      .run({ id: `test_${ctx.stepId}`, script, input, pages, otherwise: 'not recorded' }, ctx.signal);
    return {
      origin: 'untrusted',
      labels: { ...NONE, untrusted: true },
      content: said(
        {
          exitCode: ran.exitCode,
          milliseconds: Math.round(ran.durationMs),
          recorded: pages.map((x) => x.url),
        },
        ran.output,
      ),
    };
  }
  function scriptOf(ctx: ToolContext, slug?: string): Script {
    if (slug === undefined) return refuse('give the script, or the short name of an automation', 'script');
    const a = read((r) => inForce(p, r, own(r, slug, ctx)));
    const gate = a?.gate;
    const found = a?.script ?? (gate !== undefined && 'source' in gate ? gate : undefined);
    return found ?? refuse('this automation has no script', 'slug');
  }

  const op = (schema: JsonObject, effect: Operation['effect'], more: Partial<Operation> = {}): Operation => ({
    // What is stopped can start again, and every version stays.
    ...{ schema, effect, deletes: false, labels: OWN },
    ...more,
  });
  const changes = (name: string, schema: JsonObject, more?: Partial<Operation>): Operation =>
    op(schema, (args, ctx) => effectOf(name, args, ctx), more);

  return {
    name: SCHEDULE,
    load: 'deferred',
    description:
      'Reminders and work that begins by itself, at a time or again and again. For a nudge use remind. For anything else read guide first: code before a check, a check before a model, and a prompt alone only for a daily piece of writing.',
    operations: {
      list: op(only({ slug: SLUG }), 'read'),
      guide: op(only({}), 'read'),
      test_gate: op(
        only({
          ...{ slug: SLUG, script: fields['script'] as Json, state: {} },
          events: { type: 'array', maxItems: 20, items: { type: 'object' } },
        }),
        'read',
        { labels: 'per_result', timeoutMs: 150_000 },
      ),
      remind: changes(
        'remind',
        only(
          {
            text: text(500, 'What to say to the owner, in their own words'),
            at: text(
              40,
              'A local date and time, 2027-01-19T09:00, or 20m from now. With every: the time, 09:00',
            ),
            every: text(
              200,
              'day, weekday, week, month, year, a cron expression, or a rule such as FREQ=MONTHLY;BYDAY=2TU;BYHOUR=9',
            ),
            tz: text(64, 'Only when the owner names a place: an IANA zone'),
            until: text(40, 'The last day of something that repeats'),
            except: {
              ...{ type: 'array', maxItems: 100, items: text(21) },
              description:
                'Days on which it does not come: 2027-01-22, or 2027-01-18/2027-01-24, or holidays',
            },
            said: SAID,
            nag: {
              ...only(
                {
                  everyMinutes: { type: 'integer', minimum: NAG.least, maximum: NAG.most },
                  mostADay: { type: 'integer', minimum: 2, maximum: NAG.mostADay },
                },
                'everyMinutes',
              ),
              description:
                'When the owner wants to be reminded again and again until it is done, as often as they say',
            },
            wait: {
              ...WAIT,
              description:
                'Instead of at: first message from/to an exact email address, arrival or departure at an address, an event by account and id, trip segment, find, file, or forecast in a town. Weather from/to are epoch milliseconds.',
            },
            doneWhen: { ...CONDITION, description: 'It is done by itself once this holds' },
            unless: { ...CONDITION, description: 'It does not come while this holds' },
            last: text(40, 'The last moment at which it may come, as 2027-01-19T18:00'),
            alarmWords: {
              type: 'string',
              minLength: 1,
              description:
                'The owner’s words asking for the alarm when you read a page or message on the way',
            },
            alarm: {
              type: 'boolean',
              description:
                'A real alarm on their iPhone, also in silent mode. When the owner wants one, also with a yes to your offer',
            },
          },
          'text',
        ),
        // A reminder speaks to the owner alone.
        { reach: 'own' },
      ),
      disable: op(only({ slug: SLUG }, 'slug'), 'internal_write'),
      run_now: op(only({ slug: SLUG }, 'slug'), 'internal_write'),
      alarm_kind: op(
        only(
          { kind: text(40, 'Their word for it, such as flights'), on: { type: 'boolean' } },
          ...['kind', 'on'],
        ),
        'internal_write',
      ),
      create: changes('create', only({ automation: WANTED }, 'automation')),
      update: changes('update', only({ slug: SLUG, automation: WANTED }, 'slug', 'automation')),
      enable: changes('enable', only({ slug: SLUG, version: { type: 'integer', minimum: 1 } }, 'slug')),
    },
    async facts(name, args, ctx) {
      if (CHANGES.includes(name) && effectOf(name, args, ctx) === 'external_effect')
        return toSign(name, args, ctx);
      return wordsOnly(args);
    },
    async run(name, args, ctx) {
      if (name === 'test_gate') return testGate(args as TestArgs, ctx);
      if (ctx.key !== undefined) return signed(name, ctx);
      const answer = async (): Promise<JsonObject> => {
        switch (name) {
          case 'list':
            return list(args as { slug?: string }, ctx);
          case 'guide':
            return { guide: scheduleGuide() };
          case 'disable':
            return disable(args as { slug: string }, ctx);
          case 'alarm_kind':
            return alarmKind(args as { kind: string; on: boolean }, ctx);
          case 'run_now':
            return runNow(args as { slug: string }, ctx);
          default:
            return changeInPlace(name, args, ctx);
        }
      };
      const value = await answer();
      if (name !== 'list' && name !== 'guide') p.pulse();
      return { origin: 'system', content: said(value) };
    },
    about: 'your reminders and planned work',
    lookup: (name, action) =>
      Promise.try(() => read((r) => (isDone(r, name, action) ? 'applied' : 'not_applied'))),
    summary: (name) => SUMMARY[name] ?? 'Looking at what is planned',
  };
}

const SUMMARY: Partial<Record<string, string>> = {
  ...{ remind: 'Setting a reminder', create: 'Planning work', update: 'Changing planned work' },
  ...{
    enable: 'Switching planned work on',
    disable: 'Stopping planned work',
    run_now: 'Starting planned work',
    alarm_kind: 'Choosing what is an alarm',
  },
  test_gate: 'Testing a script',
};

const NOT_ORDERED =
  'The owner did not order this work: no message of theirs began it, and it is no routine that they signed.';
const NO_ALARM = `It was set as a usual reminder. ${NOT_ORDERED} The button “Make it an alarm” under it is theirs.`;
const NO_KIND = `No kind of reminder was made an alarm. ${NOT_ORDERED} They say it in a chat.`;
const STANDS = `This one is an alarm, and it stands, for something from outside was read in this work. ${NOT_ORDERED} They cancel it in a chat or in the app.`;
const ALONE =
  'A kind that is said in this private chat counts for the reminders that are private to this device. For all reminders the owner says it in a chat that every device sees.';
const USE_ALARM: ReminderOther = { label: 'Make it an alarm', change: { alarm: true } };
/** Its version with the alarm that was asked for, or with a no that counts more than its kind. */
const withAlarm = (a: Automation, alarm: boolean): Automation =>
  a.job === undefined ? a : { ...a, job: { ...a.job, params: { ...a.job.params, alarm } } };

const KEPT_HERE =
  'The Reminders of Apple cannot be reached yet, so this one is kept here and rings from here.';
const ALARM_HERE =
  'The owner keeps reminders in Apple Reminders, which has no such alarm, so this one is kept here. Say so.';
/** The owner keeps their reminders in the Reminders of Apple. */
const wantsApple = (p: ScheduleParts, op: string): boolean =>
  op === 'remind' && p.store().readTx((r) => remindersStore(r)) === 'apple';
/** Then they are made there and nowhere else (rule 52), as soon as there is a tool for it. */
function requireOwnStore(p: ScheduleParts): void {
  if (!p.tools().some((x) => x.name === 'reminders')) return;
  throw new XinuError('conflict', 'the owner keeps reminders in Apple Reminders: use reminders.create', {
    use: 'reminders.create',
  });
}
export function remindersStore(r: Reader): 'xinu' | 'apple' {
  return mirror(r)?.defaultList !== undefined ||
    countingValue(r, 'thing_setting', 'reminders.store') === 'apple'
    ? 'apple'
    : 'xinu';
}

/** What was done before a crash is read from what is there, and is not done again. */
function isDone(r: Reader, op: string, action: Action): boolean {
  const run = readRun(r, action.runId);
  if (op === 'run_now')
    return (
      r
        .prepare('SELECT 1 AS n FROM occurrences WHERE bot = ? AND trigger_key = ?')
        .get([run.bot, `n:${action.stepId}`]) !== undefined
    );
  if (op === 'remind') {
    const slug = `r-${(action.stepId.split('_').at(-1) ?? '').toLowerCase()}`;
    return findAutomation(r, { bot: run.bot, slug }) !== null;
  }
  const { slug, digest, version } = action.target;
  const s = typeof slug === 'string' ? findAutomation(r, { bot: run.bot, slug }) : null;
  // The same version may already have been on before this action was dispatched.
  if (op === 'enable')
    return (
      s?.enabled === true &&
      s.holds.length === 0 &&
      s.approvedVersion === version &&
      s.approvedDigest === digest &&
      s.authority !== null &&
      'actionId' in s.authority &&
      s.authority.actionId === action.id
    );
  return s !== null && s.approvedDigest !== null && s.approvedDigest === digest;
}

const localTime = (at: number, zone: string): string =>
  Temporal.Instant.fromEpochMilliseconds(at)
    .toZonedDateTimeISO(zone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' });

/** What will ask at its time is said while the owner is still there, and not first in the night (R-707). */
function rightsNote(a: Automation | null, { acts = [] }: AutomationView): string | null {
  const asks = acts.filter((x) => x.asks).map((x) => x.words);
  if (asks.length > 0)
    return `The owner is still asked each time before this: ${asks.join('; ')}. Tell them so now. Once they say in their open app that it needs no question, make the same \`update\` again.`;
  const writes = a?.tools.some((x) => x.split('.', 1)[0] === SEND.tool) === true;
  return writes && acts.length === 0
    ? 'It only drafts: each message waits for the owner to send it. If they ordered it to send, name that in `acts` with `update` now. Otherwise tell them that it only drafts.'
    : null;
}

/** A list row for a model: what it is called, whether it runs, what it costs, and what became of it. */
const brief = (v: AutomationView): JsonObject => ({
  ...{ slug: v.slug, name: v.name, version: v.version, when: v.when, cost: v.cost.words },
  state:
    v.holds.length > 0 ? 'held' : v.enabled ? 'on' : v.waiting === undefined ? 'off' : 'waits for the owner',
  ...(v.holdWords === undefined ? {} : { why: v.holdWords.join(' ') }),
  ...(v.waitsFor === undefined ? {} : { waitsFor: v.waitsFor }),
  ...(v.waits === undefined ? {} : { waits: v.waits }),
  ...(v.acts === undefined ? {} : { acts: v.acts.map((x) => ({ ...x })) }),
  ...(v.last === undefined ? {} : { last: { ...v.last } }),
});
