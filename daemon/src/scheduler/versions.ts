import type { AutomationRef, AutomationSheet, Json, Labels, Origin } from '@xinu/proto';
import type { Accepted, Proposal, Proposals, Taken } from '../bots/proposals.ts';
import type { CommitInfo, HomeChange } from '../bots/home-repo.ts';
import { diffOf } from '../bots/git/lines.ts';
import {
  audienceOfThreads,
  isSameAudience,
  keepAutomationAudience,
  mayHear,
  markPriorRuns,
} from '../engine/automation-visibility.ts';
import { originOf } from '../engine/origin.ts';
import { type Reader, findRun, readAction } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { accessCovers } from '../policy/access.ts';
import { mcpServer, modeOf, names, primaryOf, spacesOf, toolsOf } from '../policy/settings.ts';
import {
  endStanding,
  giveSignedStanding,
  giveStanding,
  hasStanding,
  moveStanding,
} from '../policy/standing-order.ts';
import type { AutomationDigests } from '../policy/types.ts';
import { THREAD_OF_PROPOSAL, type Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import type { Tool } from '../tools/types.ts';
import { checkActs, standingIn } from './acts.ts';
import {
  type Automation,
  type AutomationId,
  type Provenance,
  accountsOf,
  addressesOf,
  automationText,
  fileOf,
  isScript,
  isTimed,
  nameOf,
  parseAutomation,
  readAutomation,
} from './automation.ts';
import { lapseOffers } from './convert-offer.ts';
import { type CostLine, NO_COST, costLine } from './cost-line.ts';
import { refOf } from './digest.ts';
import { type FeedTo, findFeeds } from './feeds.ts';
import { formOf, requireForm } from './forms.ts';
import { FREE_A_DAY, countFree, freeMade } from './free-count.ts';
import { LOOP, type StoredHolds, inForce } from './holds.ts';
import { mindsOf } from './minds.ts';
import { lostModels } from './models.ts';
import { nextFiring, nextTimes } from './missed.ts';
import { setNext, skipWaiting } from './occurrences.ts';
import type { Parts } from './parts.ts';
import { templateProblem } from './ready/capabilities.ts';
import { digestFor, isFree, isOurs, isOwnersJob, isStrangers, isWanted, takesTap } from './right.ts';
import {
  type Lack,
  type OffersRefused,
  causeOf,
  findJob,
  gateOf,
  jobOf,
  timesOf,
  triggerOf,
} from './registries.ts';
import { LEARNING, LEARN_LOOP } from './offer.ts';
import { REMINDER } from './reminder-job.ts';
import {
  type Authority,
  DEVICE_REMOVED,
  type Given,
  type Stored,
  announce,
  audienceOf,
  automationsWhere,
  findAutomation,
  insertStored,
  occurrencesWhere,
  patchStored,
  readStored,
} from './rows.ts';
import { sheetText } from './sheet.ts';
import { keepNumber, lastNumber, newOwnId } from './tag.ts';
import { whenWords } from './words.ts';

/** Who wants a version, and what they had read. */
export interface Asked {
  bot: string;
  by: 'owner' | 'bot';
  labels: Labels;
  /** Addresses in it that its thread was given unchanged, with who gave them. Of the owner's own words: all. */
  given: readonly Given[];
  runId?: string;
  threadId?: string;
  deviceId?: string;
  /** The action allowed by the order in the open app. */
  orderedBy?: string;
  provenance?: Provenance;
  /** Of a reminder: the owner is there and asked for it, so what the bot says of nagging is their wish (R-447). */
  nagAsked?: true;
  /** The same for a real alarm, which nothing from outside sets (R-641). */
  alarmAsked?: true;
  /** Set in `own-jobs.ts` alone. */
  isCode?: true;
  /** The owner saves it in an app. That switches nothing on: only what they sign does, whatever it costs. */
  isSave?: true;
  /**
   * Code offers it, in words of ours that go before the sheet and stand in the place of its cost line. One without a chat
   * waits in the list alone, and nothing rings.
   */
  offer?: Offered;
  /** The owner changes what still waits for them: it goes on waiting, whatever it is. */
  isDraft?: true;
}
export interface Offered {
  title: string;
  why: string;
  line: string;
  /** What it is about, in the words of the job that offers it, which hears of a no by them. */
  about?: string;
}
export interface Proposed {
  version: number;
  free: boolean;
  ref: AutomationRef;
  /** What waits for the owner's signature. */
  proposalId?: string;
}
/** One that a signature on a list did not start: it waits for the one on this proposal. */
export interface Unsigned {
  bot: string;
  slug: string;
  proposalId: string;
}
/** Whether whoever asks sees this talk. */
export type ShowsTalk = (threadId: string) => boolean;
/** What the tool, the routes, L41 and L92 make automations with. */
/**
 * Told, in the ending transaction, that an automation went or was re-made under its slug without the owner's word: it was
 * removed, its file is gone, or a bot replaced it with a free edit of its own. A listener (the plan-leave engine) ends
 * what hung on that automation. `reason` says which, for the record alone.
 */
export type OnAutomationEnded = (t: Tx, id: AutomationId, reason: 'removed' | 'bot_edit') => void;

export interface OwnRoutine {
  bot: string;
  slug: string;
  name: string;
  threadId: string | null;
  choice: Pick<Automation, 'model' | 'models' | 'budget' | 'delivery'>;
}
export interface Automations {
  propose(t: Tx, a: Automation, from: Asked): Proposed;
  install(t: Tx, id: AutomationId, version: number, why: Authority): void;
  costLine(a: Automation, bot: string): CostLine;
  /** What code has offered and nobody has answered yet, of every bot. */
  offers(r: Reader): { id: AutomationId; space: string; proposalId: string; offer: Offered }[];
  /** Such an offer has no reason any more. */
  withdraw(t: Tx, proposalId: string): void;
  /** Register a listener for an automation that goes or is re-made under its slug without the owner's word (A2). */
  onEnded(fn: OnAutomationEnded): void;
  /** Throws, with the field that is wrong, for one that could not be put in force now. */
  check(r: Reader, a: Automation, from: Asked): void;
  /**
   * In the transaction in which the owner has signed what it stands on: code puts it in force under that mandate, and there
   * is no sheet of its own. What stood there under its name before goes.
   */
  begin(t: Tx, a: Automation, from: Asked, under: { mandateId: string; grantId: string }): void;
  /** It starts nothing any more, and whatever waits is over. */
  end(t: Tx, id: AutomationId): void;
  /** The version that waits for the owner, if `shows` its talk, or else the one in force. */
  latest(r: Reader, id: AutomationId, shows: ShowsTalk): { a: Automation; version: number } | null;
  /**
   * The routines that the owner can let use a plan by themselves (R-718): in force, asking a model, and the owner's own
   * work, which one that somebody else's mail or call begins is not. Only those whose talks `shows` lets through.
   */
  ownOnes(r: Reader, shows: ShowsTalk): OwnRoutine[];
  /** The owner changes one thing of that version. */
  edit(
    t: Tx,
    id: AutomationId,
    change: (a: Automation) => Automation,
    from: { deviceId: string; shows: ShowsTalk },
  ): Proposed;
  /**
   * What starts it is at another account from now on, as the owner has signed elsewhere. The version that they signed goes on
   * with nothing else changed: switched off it stays off, and what holds it goes on holding it. What still waits for them
   * waits for the new account. False: there is nothing of theirs that could go on.
   */
  moveAccount(t: Tx, id: AutomationId, account: string): boolean;
}
declare module '../host.ts' {
  interface PortMap {
    automations: Automations;
    /** What the owner takes on the card of a proposal. Null: it holds no version with a sheet. */
    automationApplier: {
      accept(t: Tx, p: Proposal, o: Accepted): Taken | null;
      refused(t: Tx, p: Proposal): void;
      isCovered(r: Reader, p: Proposal): boolean;
    };
    /** The owner said no to what code had offered of this bot. */
    offerRefused: (t: Tx, id: AutomationId) => void;
  }
}

interface Waiting {
  slug: string;
  version: number;
  /** What the owner was shown it with. */
  digest: string;
  given: Given[];
  labels: Labels;
  threadId?: string;
  /** Set by code alone: with full access the owner takes it without a signature. */
  offer?: Offered;
}
const waitingOf = (p: Pick<Proposal, 'change'>): Waiting | null =>
  (p.change as { automation?: Waiting } | null)?.automation ?? null;
/** What a new version would take away: something that the owner made or signed, which no bot does without a word (rule 50). */
const isOwners = (s: Stored, now: Automation | null): boolean =>
  s.provenance !== 'bot' ||
  (s.approvedVersion !== null && s.authority?.by !== 'free') ||
  // No bot turns such a one on, so the owner has.
  (now !== null && isOwnersJob(now, s.bot));
/** The holds that a signature on "enable" ends (rule 29), with those that this lane set and nobody else ends. */
const ENDED_BY_ENABLE = [
  ...['owner', 'budget', 'failures', 'restore', 'mandate', 'check_failed', 'model', 'device', LOOP],
];
const PATH = /^bots\/([^/]+)\/automations\/([^/]+)\/automation\.json$/;

const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};

/** The versions of each automation, and by what right one is in force (rules 1 to 6 and 46). */
export class Versions implements Automations, AutomationDigests {
  readonly #p: Parts;
  readonly #proposals: () => Proposals;
  readonly #holds: StoredHolds;
  readonly #offersRefused: OffersRefused;
  readonly #tools: () => Tool[];
  /** Set while this class writes a file itself. */
  #writing = false;
  /** Listeners for an automation that ends without the owner's word (A2), fired in the ending transaction. */
  readonly #onEnded: OnAutomationEnded[] = [];

  constructor(
    p: Parts,
    o: {
      proposals: () => Proposals;
      holds: StoredHolds;
      tools: () => Tool[];
      offersRefused: OffersRefused;
    },
  ) {
    this.#p = p;
    this.#offersRefused = o.offersRefused;
    this.#proposals = o.proposals;
    this.#holds = o.holds;
    this.#tools = o.tools;
  }

  ownOnes(r: Reader, shows: ShowsTalk): OwnRoutine[] {
    return automationsWhere(r, 'TRUE').flatMap((s) => {
      const { bot, slug } = s;
      if (![s.threadId, s.originThread].every((x) => x === null || shows(x))) return [];
      const a = inForce(this.#p, r, { bot, slug });
      if (a === null || isOurs(a) || originOf(causeOf(a.trigger)) !== 'owner') return [];
      const asks = a.prompt !== undefined || a.budget.perDayMicro > 0;
      return asks ? [{ bot, slug, name: a.name, threadId: s.threadId, choice: a }] : [];
    });
  }

  onEnded(fn: OnAutomationEnded): void {
    this.#onEnded.push(fn);
  }
  #ended(t: Tx, id: AutomationId, reason: 'removed' | 'bot_edit'): void {
    for (const fn of this.#onEnded) fn(t, id, reason);
  }

  /** For whoever reads it, so it always has an answer: one row that throws would close the whole list to the owner. */
  costLine(a: Automation, bot: string): CostLine {
    try {
      return costLine(a, formOf(a, bot, this.#p.taskForm()));
    } catch (e) {
      // What it is made of has gone since: a task or its day, or a job of another version.
      if (e instanceof XinuError) return a.budget.perRunMicro > 0 ? costLine(a, 'model') : NO_COST;
      throw e;
    }
  }

  /** Of a job of ours code alone makes one, and nobody puts another in its place. */
  #requireOwn(r: Reader, a: Automation, from: Asked): void {
    if (from.isCode === true) return;
    if (isOurs(a) || isOurs(inForce(this.#p, r, { bot: from.bot, slug: a.slug })))
      refuse(
        'this one comes and goes with what it was made for, and nobody makes or changes it by hand',
        'job',
      );
  }
  /**
   * Whether all that this name stands for only reads or writes in here, by what the tool itself says of each operation. The
   * owner's list of the tools of a bot is about effects outside and servers alone (L11, rule 20), so a bot has these
   * without it. An effect that is decided at the call counts as one outside, and so does a name that nobody has.
   */
  #isInside(name: string): boolean {
    const [tool, operation] = toolName(name);
    const its = mcpServer(tool) === null ? this.#tools().find((t) => t.name === tool) : undefined;
    const meant = Object.entries(its?.operations ?? {}).filter(([op]) => ['*', op].includes(operation));
    return (
      meant.length > 0 &&
      meant.every(([, { effect }]) => typeof effect === 'string' && effect !== 'external_effect')
    );
  }
  /** A bot that may only read, and one that works for another, have what the list names and nothing beside it. */
  #hasMore(r: Reader, { bot, runId }: Asked): boolean {
    const run = runId === undefined ? null : findRun(r, runId);
    return modeOf(r, bot) !== 'read_only' && run?.parentId === undefined;
  }
  /** Refuses what cannot run here, with the field that is wrong (rules 2, 53 and 60). */
  check(r: Reader, a: Automation, from: Asked): void {
    const { bot } = from;
    this.#requireOwn(r, a, from);
    if (this.#p.roster().find(r, bot)?.state !== 'active')
      throw new XinuError('not_found', 'there is no such bot at work', { bot });
    if (!spacesOf(r, bot).includes(a.delivery.space))
      refuse(`this bot does not work in the space ${a.delivery.space}`, 'delivery.space');
    this.#checkStart(r, a, bot, from);
    if (a.delivery.feed !== undefined) this.#checkFeed(r, a, bot, a.delivery.feed);
    const own = toolsOf(r, bot);
    const hasMore = this.#hasMore(r, from);
    const isTheirs = (x: string): boolean =>
      own === null || names(own, ...toolName(x)) || (hasMore && this.#isInside(x));
    const more = a.tools.find((x) => !isTheirs(x));
    if (more !== undefined) refuse(`this bot does not have ${more}`, 'tools');
    checkActs(a);
    if (!isTimed(a.trigger)) triggerOf(a.trigger.kind).check(a.trigger, { bot, slug: a.slug }, { r, a });
    else if (nextFiring(a.trigger, ownerZone(r), this.#p.clock.now()) === null)
      refuse('that time is over, or never comes', 'trigger');
    if (a.gate !== undefined && !isScript(a.gate)) gateOf(a.gate.builtin);
    if (a.job !== undefined) {
      const job = jobOf(a.job.runner);
      job.check?.(a.job.params, { r, bot, space: a.delivery.space, a });
      job.mayPropose?.(a.job.params, from, r);
    }
    // A reminder may come at any minute (rule 53).
    if (findJob(a.job?.runner ?? '')?.onTime !== true)
      requireForm(a, formOf(a, bot, this.#p.taskForm(), from.threadId));
    const [lost] = lostModels(this.#p, a);
    if (lost !== undefined)
      refuse(`no work without the owner can use ${lost.provider}/${lost.model}`, 'models');
    if (a.expiresAt !== undefined && a.expiresAt <= this.#p.clock.now())
      refuse('it would be over before it begins', 'expiresAt');
    for (const id of accountsOf(a)) {
      const account = r.prepare('SELECT space FROM accounts WHERE id = ?').get([id]);
      if (account?.['space'] !== a.delivery.space)
        refuse('this account is not one of its space', 'trigger.account');
    }
    const strange = addressesOf(a).find((url) => !from.given.some((g) => g.url === url));
    if (strange !== undefined)
      refuse(`nobody gave the address ${strange} here. Read the page first, or ask for the link`, 'reads');
  }
  #checkFeed(r: Reader, a: Automation, bot: string, to: FeedTo): void {
    const feeds = findFeeds() ?? refuse('there are no systems here now', 'delivery.feed');
    feeds.check(r, { bot, space: a.delivery.space }, to);
  }
  /** These can change without changing the approved digest, even while a sheet waits or a job is off. */
  #startProblem(
    r: Reader,
    a: Automation,
    bot: string,
    { threadId }: Pick<Asked, 'threadId'> = {},
  ): [message: string, field: string] | null {
    const problem = templateProblem(r, bot, a, this.#tools);
    if (problem === 'receipt_access')
      return ['this bot needs access to mail and permission to save receipts in this space', 'tools'];
    if (problem !== null)
      return ['this bot needs access to the required tools and accounts in this space', 'tools'];
    if (a.brief !== true) return null;
    if (primaryOf(r) !== bot) return ['the morning card is the primary bot’s', 'brief'];
    const own = findAutomation(r, { bot, slug: a.slug });
    const there =
      threadId === undefined && own !== null ? audienceOf(r, own) : audienceOfThreads(r, [threadId ?? null]);
    // One of another talk is not named here, and one whose device is gone never comes again.
    const other = automationsWhere(r, 'enabled = 1').find(
      (s) =>
        !(s.bot === bot && s.slug === a.slug) &&
        isSameAudience(there, audienceOf(r, s)) &&
        !s.holds.some((h) => h.cause === DEVICE_REMOVED) &&
        inForce(this.#p, r, s)?.brief === true,
    );
    return other === undefined ? null : [`${nameOf(other)} is the morning card already`, 'brief'];
  }
  #checkStart(r: Reader, a: Automation, bot: string, from: Pick<Asked, 'threadId'> = {}): void {
    const problem = this.#startProblem(r, a, bot, from);
    if (problem !== null) refuse(...problem);
  }

  /** As code sets it: nobody says themself whose wish it is. */
  readonly #own = (a: Automation, from: Asked): Automation => ({
    ...readAutomation(a),
    provenance: from.provenance ?? (from.by === 'owner' ? 'user' : 'bot'),
  });

  /** Whether it needs nobody's yes. One that is bound to a mandate is never judged so again (rule 2). */
  free(r: Reader, a: Automation, from: Asked): boolean {
    if (isOurs(a)) return from.isCode === true && isWanted(r, a);
    if (from.isDraft === true || (from.by === 'bot' && takesTap(a, from.bot))) return false;
    const s = findAutomation(r, { bot: from.bot, slug: a.slug });
    if (!isFree(a, from.bot, from.given) || (s?.mandateId ?? null) !== null) return false;
    // Switching on a held template takes the enable sheet, even when its work is free.
    if (from.by === 'owner' && from.provenance === 'template' && s !== null && s.holds.length > 0)
      return false;
    if (from.by === 'bot' && s !== null && isOwners(s, inForce(this.#p, r, s))) return false;
    if (s !== null && this.opens(r, s, from)) return false;
    return !this.#counts(s, from) || freeMade(r, from.bot, this.#p.clock.now()) < FREE_A_DAY;
  }
  /** Whether this version would show every device what one private talk alone had asked for. */
  opens(r: Reader, s: Stored, { threadId }: Pick<Asked, 'threadId'>): boolean {
    const isShared = threadId !== undefined && audienceOfThreads(r, [threadId]) === 'space';
    return isShared && audienceOf(r, s) !== 'space';
  }
  /**
   * What a private talk had changed is of that talk from now on: the page that is read, its card and the report. Every
   * reader goes by the talk that asked, so that is what moves, in the transaction of the version. A private one is opened
   * to all by the owner's signature in a shared talk, and by nothing else. A change of the time alone moves nothing.
   */
  #moves(
    t: Tx,
    id: AutomationId,
    { threadId }: Pick<Asked, 'threadId'>,
    why: Pick<Authority, 'by'>,
    isSame = false,
  ): void {
    if (threadId === undefined) return;
    const s = readStored(t, id);
    const [its, there] = [audienceOf(t, s), audienceOfThreads(t, [threadId])];
    if (its === there || isSameAudience(its, there) || (its === 'space' && isSame)) return;
    if (its !== 'space') {
      if (why.by !== 'signed') return;
      // What it has read for one talk is told there, and nowhere else. A script at work still stands as due.
      const atWork =
        "bot = ? AND automation = ? AND (state = 'running' OR (state = 'due' AND started_at IS NOT NULL))";
      if (occurrencesWhere(t, atWork, [id.bot, id.slug]).length > 0)
        throw new XinuError('conflict', 'it is at work now: change it once that has ended', {
          reason: 'at_work',
        });
      skipWaiting(this.#p, t, id, 'edited');
    } else announce(t, id); // The other devices look again, and it is not there.
    // The runs up to now stay with those that they were for.
    keepAutomationAudience(t, id.bot, id.slug);
    const isTheirs = s.threadId !== null && isSameAudience(audienceOfThreads(t, [s.threadId]), there);
    patchStored(t, id, { originThread: threadId, ...(isTheirs ? {} : { threadId: null }) });
  }

  /** A talk writes over nothing that it may not know of. Whoever makes something new looks for a free place first. */
  #requireHeard(r: Reader, id: AutomationId, { threadId, isDraft, offer }: Asked): void {
    // The owner changes a sheet that waits there already, or the daemon offers its own work, in which no talk is named.
    const isOpen = isDraft === true || offer !== undefined;
    const s = threadId === undefined || isOpen ? null : findAutomation(r, id);
    if (s === null || threadId === undefined) return;
    const [there, its] = [audienceOfThreads(r, [threadId]), audienceOf(r, s)];
    // Two that are nobody's: its own talk is gone, and code changes it as that talk had.
    if (there !== its && !mayHear(there, its))
      throw new XinuError('conflict', 'this short name cannot be used', { field: 'slug' });
  }

  /** A new one that a bot thought of itself (rule 61). */
  readonly #counts = (s: Stored | null, from: Asked): boolean =>
    from.by === 'bot' && (from.provenance ?? 'bot') === 'bot' && (s?.approvedVersion ?? null) === null;

  propose(t: Tx, given: Automation, from: Asked): Proposed {
    const a = this.#own(given, from);
    this.check(t, a, from);
    const id = { bot: from.bot, slug: a.slug };
    this.#requireHeard(t, id, from);
    if (this.free(t, a, from)) return { ...this.put(t, a, from, { by: 'free' }), free: true };
    const s = findAutomation(t, id) ?? this.#newRow(t, a, from);
    const version = s.version + 1;
    const path = fileOf(id);
    const before = this.#p.home().view(t)?.read(path) ?? null;
    const text = automationText(a);
    const { digest } = this.#ref(t, id, version, a, 'signed');
    const waiting: Waiting = {
      ...{ slug: a.slug, version, digest, given: [...from.given], labels: from.labels },
      ...(from.threadId === undefined ? {} : { threadId: from.threadId }),
      ...(from.offer === undefined ? {} : { offer: from.offer }),
    };
    const base = this.#p.home().lastChange(t, path)?.changeId ?? null;
    // One sheet waits for each automation, the newest.
    for (const old of this.#waiting(t, id)) this.#proposals().lapse(t, old.id);
    const sheet = this.#withText(t, this.sheetOf(t, a, id.bot, version), a).text;
    const { offer } = from;
    const isQuiet = offer !== undefined && from.threadId === undefined;
    const job = findJob(a.job?.runner ?? '');
    const note = job?.proposed?.(t, a.job?.params ?? {}, from) ?? undefined;
    const shown = [offer?.line, note, sheet].filter((x) => x !== undefined).join('\n\n');
    const rule = job?.ruleOf?.(t, a, {
      ...{ bot: id.bot, version },
      ...(from.threadId === undefined ? {} : { threadId: from.threadId }),
      ...(offer === undefined ? {} : { offer: offer.line }),
      ...(note === undefined ? {} : { note }),
    });
    const proposalId = this.#proposals().queue(t, {
      ...{ kind: 'automation', target: path, origin: this.#origin(from) },
      spaces: isQuiet ? [] : [a.delivery.space],
      diff: before === null ? shown : `${shown}\n${diffOf(path, before, text)}`,
      source: {
        ...{ bot: from.bot },
        ...(from.threadId === undefined ? {} : { threadId: from.threadId }),
        ...(from.runId === undefined ? {} : { runId: from.runId }),
      },
      change: { files: [{ path, text, base }], automation: waiting } as unknown as Json,
      same: { path, text, version },
      ...{
        tainted: from.labels.untrusted,
        labels: from.labels,
        oneLine: offer?.line ?? this.costLine(a, id.bot).words,
      },
      ...(rule === undefined ? {} : { rule }),
    });
    patchStored(t, id, { version });
    announce(t, id);
    return { version, free: false, ref: this.#ref(t, id, version, a, 'signed'), proposalId };
  }
  readonly #origin = (from: Asked): Origin =>
    from.by === 'owner' && from.isDraft !== true ? 'owner' : from.labels.untrusted ? 'untrusted' : 'agent';

  #ref(r: Reader, id: AutomationId, version: number, a: Automation, by: Authority['by']): AutomationRef {
    return refOf(id, version, digestFor(r, id.bot, a, by));
  }
  /** `mandateId`: of the one that it goes on under. What the owner signs hangs on none. */
  sheetOf(
    r: Reader,
    a: Automation,
    bot: string,
    version: number,
    mandateId: string | null = null,
  ): AutomationSheet {
    const owner = ownerZone(r);
    const models = mindsOf(this.#p, r, a, { bot, mandateId });
    return {
      ...(models === null ? {} : { models }),
      ref: this.#ref(r, { bot, slug: a.slug }, version, a, 'signed'),
      automation: a as unknown as AutomationSheet['automation'],
      ...{ cost: this.costLine(a, bot), when: whenWords(a.trigger, owner, r), addresses: addressesOf(a) },
      next: isTimed(a.trigger) ? nextTimes(timesOf(a, a.trigger), owner, this.#p.clock.now()) : [],
      text: '',
    };
  }

  #newRow(t: Tx, a: Automation, from: Asked): Stored {
    const s: Stored = {
      ...{
        bot: from.bot,
        slug: a.slug,
        fileSha: '',
        // Never a number again that another one of this name has had: an app may still show that one.
        version: lastNumber(t, { bot: from.bot, slug: a.slug }),
        approvedVersion: null,
        approvedDigest: null,
      },
      ...{ enabled: false, priority: a.priority, provenance: a.provenance, unread: 0, failures: 0 },
      ...{ budgetHits: 0, holds: [], nextDueAt: null, nextKey: null, zone: null, mandateId: null },
      ...{ authority: null, addresses: [], labels: from.labels, threadId: null },
      ...{ originThread: from.threadId ?? null, space: a.delivery.space, results: 0, toldDigest: null },
      ...{ perRunMicro: a.budget.perRunMicro, perDayMicro: a.budget.perDayMicro, offerAfter: null },
      ...{ offByBot: false, ownId: newOwnId() },
      createdAt: this.#p.clock.now(),
    };
    markPriorRuns(t, s);
    insertStored(t, s);
    return s;
  }

  /**
   * Puts a version in force: the file and the row together, or neither. One that a bot has made, or that the owner signs,
   * is switched on; any other stays as it was, and so does one that the owner only saves.
   */
  put(
    t: Tx,
    given: Automation,
    from: Asked,
    why: Authority,
    o: { version?: number; proposalId?: string; turnsOn?: boolean; staysAsItIs?: true } = {},
  ): Proposed {
    const wanted = this.#own(given, from);
    this.#requireOwn(t, wanted, from);
    // Nobody signed that it goes before others.
    const isCapped = why.by === 'free' && from.by === 'bot' && wanted.priority === 'high';
    const a: Automation = isCapped ? { ...wanted, priority: 'normal' } : wanted;
    const id = { bot: from.bot, slug: a.slug };
    const s = findAutomation(t, id) ?? this.#newRow(t, a, from);
    if (why.by === 'free' && this.#counts(s, from)) countFree(t, from.bot, this.#p.clock.now());
    const version = o.version ?? s.version + 1;
    const before = inForce(this.#p, t, id);
    this.#moves(t, id, from, why, before !== null && saysTheSame(before, a));
    // A pending template may predate a file that now occupies its name.
    if (
      a.provenance === 'template' &&
      before?.provenance !== 'template' &&
      (this.#p.home().view(t)?.read(fileOf(id)) ?? null) !== null
    )
      throw mismatch(id);
    const info = this.#write(t, {
      ...{
        verb: before === null ? 'create' : 'edit',
        files: [{ path: fileOf(id), text: automationText(a) }],
      },
      ...{ actor: this.#actor(from), origin: this.#origin(from) },
      ...(o.proposalId === undefined ? {} : { proposalId: o.proposalId }),
    });
    const ref = this.#ref(t, id, version, a, why.by);
    const isNew = s.approvedVersion === null;
    const isSwitch = o.staysAsItIs !== true;
    // Only unchanged rights already in force need no new decision. The reader sees every disclosure.
    const routine = { bot: id.bot, automation: id.slug };
    const kept =
      from.orderedBy === undefined
        ? []
        : standingIn(a).filter((act) => act.only?.tells === undefined && hasStanding(t, routine, act));
    const starts = isSwitch && (why.by !== 'free' || o.turnsOn === true || (isNew && from.isSave !== true));
    patchStored(t, id, {
      ...{ fileSha: info.commit, version: Math.max(version, s.version), approvedVersion: version },
      ...{ approvedDigest: ref.digest, authority: why, addresses: [...from.given], labels: from.labels },
      ...{ priority: a.priority, provenance: a.provenance, space: a.delivery.space, toldDigest: null },
      ...{ perRunMicro: a.budget.perRunMicro, perDayMicro: a.budget.perDayMicro },
      ...(why.by === 'mandate' ? { mandateId: why.mandateId } : {}),
      ...(why.by === 'signed' ? { mandateId: null } : {}),
      ...(starts ? { enabled: true, offByBot: false } : {}),
    });
    if (from.orderedBy !== undefined && why.by === 'signed')
      giveStanding(t, routine, readAction(t, from.orderedBy), this.#p.clock.now(), kept);
    else this.#giveRights(t, id, a, why);
    lapseOffers(t, id, this.#proposals());
    this.#arm(t, id, before, a, isNew || !s.enabled);
    if (isSwitch && (why.by === 'signed' || o.turnsOn === true)) this.#endHolds(t, id);
    this.#holds.endStrange(t, id, a);
    // A bot's own free edit (no signature, no proposal) that replaces an automation already in force is not work the
    // owner signed a leave for: the leave pauses until the owner accepts the new version (A2). The owner's own free
    // save (`from.by === 'owner'`) and a signed or mandate edit keep it — only the bot's unbidden replace ends it.
    if (why.by === 'free' && from.by === 'bot' && before !== null) this.#ended(t, id, 'bot_edit');
    announce(t, id);
    return { version, free: why.by === 'free', ref };
  }
  /** What it does to others hangs on the owner's key, whether they ordered it in the open app or signed its sheet (R-707). */
  #giveRights(t: Tx, { bot, slug }: AutomationId, a: Automation, why: Authority): void {
    const key = why.by === 'signed' ? why.keyId : undefined;
    const by = { acts: standingIn(a), key };
    giveSignedStanding(t, { bot, automation: slug }, by, this.#p.clock.now());
  }
  /**
   * Whether this version only comes at another time than the one in force, and costs no more. What the owner allowed is the
   * same then, so it needs no yes: whoever moves it for them says so, with a way back (R-707). Of a routine that texts, how
   * often and until when are counted from its time, so a new time is another order (R-734).
   */
  movesOnly(r: Reader, a: Automation, from: Asked): boolean {
    const s = findAutomation(r, { bot: from.bot, slug: a.slug });
    const now = s === null ? null : inForce(this.#p, r, s);
    if (s === null || now === null || s.authority === null || isOurs(now)) return false;
    if (now.acts?.some((act) => act.text !== undefined) === true) return false;
    if (from.runId === undefined || findRun(r, from.runId)?.attended !== true) return false;
    if (a.expiresAt !== now.expiresAt || !saysTheSame(now, a)) return false;
    // What somebody has changed by hand, or what waits for a signature, is no version to go on from.
    if (digestFor(r, s.bot, now, s.authority.by) !== s.approvedDigest) return false;
    if (this.#waiting(r, s).length > 0 || this.opens(r, s, from)) return false;
    return this.costLine(a, s.bot).monthMicroMax <= this.costLine(now, s.bot).monthMicroMax;
  }
  /** Under the right that it has. What holds it, and whose it is, stays as it was. */
  move(t: Tx, given: Automation, from: Asked): AutomationRef {
    const id = { bot: from.bot, slug: given.slug };
    const s = readStored(t, id);
    const before = inForce(this.#p, t, s);
    if (before === null || s.authority === null) throw mismatch(id);
    const a: Automation = { ...given, provenance: before.provenance };
    const info = this.#write(t, {
      ...{ verb: 'edit', files: [{ path: fileOf(id), text: automationText(a) }] },
      ...{ actor: this.#actor(from), origin: this.#origin(from) },
    });
    const version = s.version + 1;
    const ref = this.#ref(t, id, version, a, s.authority.by);
    patchStored(t, id, {
      ...{ fileSha: info.commit, version, approvedVersion: version },
      ...{ approvedDigest: ref.digest, toldDigest: null },
    });
    moveStanding(t, { bot: id.bot, automation: id.slug }, s.approvedDigest ?? '', ref.digest);
    this.#arm(t, id, before, a, false);
    announce(t, id);
    return ref;
  }
  readonly #actor = (from: Asked): HomeChange['actor'] =>
    from.by === 'owner' && from.deviceId !== undefined
      ? { kind: 'owner', deviceId: from.deviceId }
      : from.runId === undefined
        ? { kind: 'system', job: 'automations' }
        : { kind: 'bot', bot: from.bot, runId: from.runId };
  #write(t: Tx, c: HomeChange): CommitInfo {
    this.#writing = true;
    try {
      return this.#p.home().commitIn(t, c);
    } finally {
      this.#writing = false;
    }
  }
  /** A new time begins now. A version that keeps its time keeps what is due, too. */
  #arm(t: Tx, id: AutomationId, before: Automation | null, a: Automation, isStart: boolean): void {
    const same = before !== null && JSON.stringify(before.trigger) === JSON.stringify(a.trigger);
    if (same && !isStart) return;
    if (isTimed(a.trigger)) {
      if (before !== null && !isTimed(before.trigger))
        triggerOf(before.trigger.kind).disarm(t, readStored(t, id), before.trigger);
      // What fired up to now has its row already, so an old time that is written again does not come twice.
      setNext(t, id, a, nextFiring(timesOf(a, a.trigger), ownerZone(t), this.#p.clock.now()));
    } else {
      setNext(t, id, a, null);
      triggerOf(a.trigger.kind).arm(t, readStored(t, id), a.trigger, a);
    }
  }
  #endHolds(t: Tx, id: AutomationId): void {
    if (readStored(t, id).holds.some((h) => h.cause === 'restore')) skipWaiting(this.#p, t, id, 'restore');
    for (const cause of ENDED_BY_ENABLE) this.#holds.end(t, id, cause);
    patchStored(t, id, { failures: 0, budgetHits: 0 });
  }

  // -- What the owner signs

  #waiting(r: Reader, id: AutomationId): Proposal[] {
    return r
      .prepare(
        `SELECT id, change, tainted FROM proposals WHERE kind = 'automation' AND state = 'open' AND target = ?
           AND json_type(change, '$.automation') = 'object' ORDER BY id DESC`,
      )
      .all([fileOf(id)])
      .map((row) => ({
        id: String(row['id']),
        change: JSON.parse(String(row['change'])) as Json,
        tainted: row['tainted'] === 1,
      })) as unknown as Proposal[];
  }
  /** The version that waits for the owner, as its sheet. */
  waitingSheet(
    r: Reader,
    id: AutomationId,
    shows: ShowsTalk = () => true,
  ): { sheet: AutomationSheet; proposalId: string } | null {
    const found = this.#shown(r, id, shows);
    if (found === null) return null;
    const a = textIn(found.p);
    return {
      sheet: this.#withText(r, this.sheetOf(r, a, id.bot, found.w.version), a),
      proposalId: found.p.id,
    };
  }
  #shown(r: Reader, id: AutomationId, shows: ShowsTalk): { p: Proposal; w: Waiting } | null {
    const [p] = this.#waiting(r, id);
    const w = p === undefined ? null : waitingOf(p);
    if (p === undefined || w === null || (w.threadId !== undefined && !shows(w.threadId))) return null;
    return { p, w };
  }
  withdraw(t: Tx, proposalId: string): void {
    this.#proposals().lapse(t, proposalId);
  }
  offers(r: Reader): { id: AutomationId; space: string; proposalId: string; offer: Offered }[] {
    return this.#proposals()
      .open(r, 'automation')
      .flatMap((p) => {
        const w = waitingOf(p);
        const bot = PATH.exec(p.target)?.[1];
        if (w?.offer === undefined || bot === undefined) return [];
        const { space } = textIn(p).delivery;
        return [{ id: { bot, slug: w.slug }, space, proposalId: p.id, offer: w.offer }];
      });
  }
  /** All of a version in words, as the owner reads it before it is signed. */
  sheetText(r: Reader, a: Automation, bot: string, version: number): string {
    return this.#withText(r, this.sheetOf(r, a, bot, version), a).text;
  }
  /** What starting the version in force again takes. */
  againSheet(r: Reader, s: Stored): AutomationSheet | null {
    const a = inForce(this.#p, r, s);
    return a === null
      ? null
      : this.#withText(r, this.sheetOf(r, a, s.bot, s.approvedVersion ?? s.version), a);
  }
  /** What puts it back after a restore: the version that was approved, unless it has changed since. */
  restingSheet(r: Reader, s: Stored): AutomationSheet | null {
    const { approvedVersion: version, approvedDigest, authority } = s;
    const a = inForce(this.#p, r, s);
    if (a === null || version === null || approvedDigest === null || authority === null) return null;
    if (a.job?.runner === REMINDER && !s.enabled) return null;
    if (isStrangers(r, s) || this.#startProblem(r, a, s.bot) !== null) return null;
    const ref = this.#ref(r, s, version, a, authority.by);
    return ref.digest === approvedDigest
      ? { ...this.#withText(r, this.sheetOf(r, a, s.bot, version, s.mandateId), a), ref }
      : null;
  }
  readonly #withText = (r: Reader, sheet: AutomationSheet, a: Automation): AutomationSheet => ({
    ...sheet,
    text: sheetText(sheet, a, ownerZone(r), { r, mode: modeOf(r, sheet.ref.bot) }),
  });

  /** What this version cannot do now, and whether the signature of the owner on its own text would change that. */
  lacks(r: Reader, id: AutomationId, { job }: Automation): Lack | null {
    return job === undefined ? null : (findJob(job.runner)?.lacks?.(r, id, job.params) ?? null);
  }
  /** A version that waits goes on by the signature on its proposal when it would lack something without that. */
  #requireOwnText(r: Reader, id: AutomationId, a: Automation, proposalId?: string): void {
    const lack = this.lacks(r, id, a);
    if (lack?.signs === true)
      throw new XinuError('needs_approval', `the owner signs this one on its own card. ${lack.line}`, {
        reason: 'own_card',
        ...{ bot: id.bot, slug: id.slug, ...(proposalId === undefined ? {} : { proposalId }) },
      });
  }
  /** The version in force lies before the owner once more, and stays as it is until they have signed it. */
  #askAgain(t: Tx, s: Stored, a: Automation, deviceId: string): Unsigned {
    const [open] = this.#waiting(t, s);
    const threadId = s.originThread ?? s.threadId;
    const id =
      open?.id ??
      this.propose(t, a, {
        ...{ bot: s.bot, by: 'owner', deviceId, isDraft: true, provenance: a.provenance },
        ...{ labels: s.labels, given: s.addresses },
        ...(threadId === null ? {} : { threadId }),
      }).proposalId;
    if (id === undefined) throw mismatch(s);
    return { bot: s.bot, slug: s.slug, proposalId: id };
  }

  /** Rule 3: all of a sheet or nothing. The caller has checked the signature. What comes back is not on: it waits. */
  enable(
    t: Tx,
    refs: readonly AutomationRef[],
    purpose: 'enable' | 'restore',
    o: { deviceId: string; keyId?: string },
  ): Unsigned[] {
    if (new Set(refs.map(nameOf)).size < refs.length) refuse('one automation is named twice', 'items');
    return refs.flatMap((ref) => {
      const s = findAutomation(t, ref);
      if (s === null) throw mismatch(ref);
      return (purpose === 'restore' ? this.#restore(t, s, ref, o) : this.#enable(t, s, ref, o)) ?? [];
    });
  }
  #restore(t: Tx, s: Stored, ref: AutomationRef, { deviceId }: { deviceId: string }): Unsigned | null {
    if (s.approvedVersion !== ref.version || s.approvedDigest !== ref.digest || s.authority === null)
      throw mismatch(ref);
    const a = this.#p.files.read(s);
    if (a === null || digestFor(t, s.bot, a, s.authority.by) !== ref.digest) throw mismatch(ref);
    this.#checkStart(t, a, s.bot);
    if (this.lacks(t, s, a)?.signs === true) return this.#askAgain(t, s, a, deviceId);
    this.#holds.end(t, s, 'restore');
    return null;
  }
  #enable(t: Tx, s: Stored, ref: AutomationRef, o: { deviceId: string; keyId?: string }): Unsigned | null {
    const why: Authority = { by: 'signed', ...(o.keyId === undefined ? {} : { keyId: o.keyId }) };
    const [p] = this.#waiting(t, s);
    const w = p === undefined ? null : waitingOf(p);
    const isWaiting = p !== undefined && w?.version === ref.version;
    const a = isWaiting ? textIn(p) : inForce(this.#p, t, s);
    if (a === null || (!isWaiting && ref.version !== (s.approvedVersion ?? s.version)))
      throw mismatch(ref, s);
    if (this.#ref(t, s, ref.version, a, 'signed').digest !== ref.digest) throw mismatch(ref, s);
    if (isOurs(a)) {
      // The signature starts it again and gives it no right: that is what the owner asked for elsewhere.
      if (s.approvedDigest === null || s.authority?.by !== 'free') throw mismatch(ref);
      this.#endHolds(t, s);
      this.enableAgain(t, s, s.approvedDigest);
      return null;
    }
    const from: Asked = {
      ...{ bot: s.bot, by: 'owner', deviceId: o.deviceId, provenance: a.provenance },
      labels: isWaiting ? w.labels : s.labels,
      // A site on a sheet that the owner signed counts as named by them (rule 6).
      given: addressesOf(a).map((url) => ({ url, from: 'owner' })),
      ...(isWaiting ? askedIn(w) : {}),
    };
    this.check(t, a, from);
    if (isWaiting) this.#requireOwnText(t, s, a, p.id);
    else if (this.lacks(t, s, a)?.signs === true) return this.#askAgain(t, s, a, o.deviceId);
    this.put(t, a, from, why, { version: ref.version, ...(isWaiting ? { proposalId: p.id } : {}) });
    if (isWaiting) this.#proposals().accepted(t, p.id, o.deviceId);
    return null;
  }

  install(t: Tx, id: AutomationId, version: number, why: Authority): void {
    const [p] = this.#waiting(t, id);
    const w = p === undefined ? null : waitingOf(p);
    if (p === undefined || w?.version !== version)
      throw new XinuError('not_found', 'no version with this number waits');
    const a = textIn(p);
    const from: Asked = {
      bot: id.bot,
      by: 'bot',
      labels: w.labels,
      given: w.given,
      provenance: a.provenance,
      ...askedIn(w),
    };
    this.check(t, a, from);
    this.#requireOwnText(t, id, a, p.id);
    this.put(t, a, from, why, { version, proposalId: p.id });
    this.#proposals().lapse(t, p.id);
  }

  begin(t: Tx, a: Automation, from: Asked, under: { mandateId: string; grantId: string }): void {
    this.check(t, a, from);
    for (const old of this.#waiting(t, { bot: from.bot, slug: a.slug })) this.#proposals().lapse(t, old.id);
    this.put(t, a, from, { by: 'mandate', ...under }, { turnsOn: true });
  }
  end(t: Tx, id: AutomationId): void {
    if (findAutomation(t, id) !== null) this.disable(t, id, 'over');
  }

  /** Starts the version in force again, with a new answer to why it may run. */
  restart(t: Tx, s: Stored, why: Authority): void {
    const a = inForce(this.#p, t, s);
    if (a === null) throw new XinuError('not_found', 'no version of it is in force');
    const from: Asked = {
      ...{ bot: s.bot, by: 'bot', labels: s.labels, given: s.addresses, provenance: a.provenance },
    };
    this.check(t, a, from);
    this.#requireOwnText(t, s, a);
    this.put(t, a, from, why, { version: s.approvedVersion ?? s.version });
  }

  latest(r: Reader, id: AutomationId, shows: ShowsTalk): { a: Automation; version: number } | null {
    const found = this.#shown(r, id, shows);
    if (found !== null) return { a: textIn(found.p), version: found.w.version };
    const a = inForce(this.#p, r, id);
    if (a === null) return null;
    const s = readStored(r, id);
    return { a, version: s.approvedVersion ?? s.version };
  }
  edit(
    t: Tx,
    id: AutomationId,
    change: (a: Automation) => Automation,
    { deviceId, shows }: { deviceId: string; shows: ShowsTalk },
  ): Proposed {
    const found = this.#shown(t, id, shows);
    if (found !== null) {
      const { p, w } = found;
      const a = textIn(p);
      const next = change(a);
      return this.propose(t, next, {
        ...{ bot: id.bot, by: 'owner', deviceId, isDraft: true, provenance: a.provenance },
        ...{ labels: w.labels, given: w.given },
        ...(w.threadId === undefined ? {} : { threadId: w.threadId }),
        // One for which full access stands in is offered as it is. Changed by hand it takes a signature.
        ...(w.offer === undefined || !takesTap(next, id.bot) ? {} : { offer: w.offer }),
      });
    }
    const a = inForce(this.#p, t, id);
    if (a === null) throw new XinuError('not_found', 'there is no such automation');
    const s = readStored(t, id);
    const threadId = s.originThread ?? s.threadId;
    return this.propose(t, change(a), {
      ...{
        bot: id.bot,
        by: 'owner',
        deviceId,
        provenance: a.provenance,
        labels: s.labels,
        given: s.addresses,
      },
      ...(threadId === null ? {} : { threadId }),
    });
  }

  moveAccount(t: Tx, id: AutomationId, account: string): boolean {
    const moved = (a: Automation): Automation | null =>
      a.trigger.kind === 'message' ? { ...a, trigger: { ...a.trigger, account } } : null;
    const waits = this.#shown(t, id, () => true);
    const wanted = waits === null ? null : moved(textIn(waits.p));
    const s = findAutomation(t, id);
    const a = s === null ? null : inForce(this.#p, t, id);
    const next = a === null ? null : moved(a);
    // Only what is still as they signed it: anything else gets a sheet of its own.
    const isSigned =
      s?.authority?.by === 'signed' && a !== null && digestFor(t, s.bot, a, 'signed') === s.approvedDigest;
    if (s !== null && s.authority !== null && next !== null && isSigned) {
      const from: Asked = {
        ...{ bot: s.bot, by: 'owner', labels: s.labels, given: s.addresses, provenance: next.provenance },
      };
      this.check(t, next, from);
      this.put(t, next, from, s.authority, { staysAsItIs: true });
    }
    if (waits !== null && wanted !== null) {
      const { labels, given, offer } = waits.w;
      this.propose(t, wanted, {
        ...{ bot: id.bot, by: 'bot', isDraft: true, labels, given, provenance: wanted.provenance },
        ...askedIn(waits.w),
        ...(offer === undefined ? {} : { offer }),
      });
    }
    return isSigned || wanted !== null;
  }

  /**
   * Whether the owner takes it without a signature: a tap is enough for it, or full access covers an offer of ours, of the
   * weekly look back alone.
   */
  isCovered(r: Reader, p: Pick<Proposal, 'change' | 'target'>): boolean {
    const w = waitingOf(p);
    const bot = PATH.exec(p.target)?.[1];
    if (w !== null && bot !== undefined && takesTap(textIn(p), bot)) return true;
    return (
      w?.offer !== undefined &&
      w.slug === LEARN_LOOP &&
      bot !== undefined &&
      accessCovers(r, bot, ...LEARNING)
    );
  }
  /** The bot whose offer this was, or null for any other proposal. */
  offerOf(p: Pick<Proposal, 'change' | 'target'>): AutomationId | null {
    const w = waitingOf(p);
    const bot = PATH.exec(p.target)?.[1];
    return w?.offer === undefined || bot === undefined ? null : { bot, slug: w.slug };
  }

  /** The owner said no to it. The job that had offered it does not do so again. */
  refused(t: Tx, p: Pick<Proposal, 'change'>): void {
    const about = waitingOf(p)?.offer?.about;
    if (about === undefined) return;
    const runner = textIn(p).job?.runner ?? '';
    this.#offersRefused[runner]?.(t, about, this.#p.clock.now());
  }

  /** The owner took one on its card. The signature is on the text that the card shows, and that is all of the sheet. */
  accept(t: Tx, p: Proposal, o: Accepted): Taken | null {
    const w = waitingOf(p);
    const bot = PATH.exec(p.target)?.[1];
    if (w === null || bot === undefined) return null;
    const a = textIn(p);
    const from: Asked = {
      ...{ bot, by: 'owner', deviceId: o.deviceId, labels: w.labels, provenance: a.provenance },
      given: addressesOf(a).map((url) => ({ url, from: 'owner' })),
      ...askedIn(w),
    };
    this.check(t, a, from);
    const isTap = o.authority === undefined && takesTap(a, bot);
    if (!isTap && this.#ref(t, { bot, slug: w.slug }, w.version, a, 'signed').digest !== w.digest)
      throw new XinuError('conflict', 'the bot or a connection has changed since this was shown', {
        reason: 'changed_since',
      });
    const keyId = o.authority?.keyId;
    const signed: Authority = { by: 'signed', ...(keyId === undefined ? {} : { keyId }) };
    const why: Authority =
      o.authority === undefined && w.offer !== undefined ? { by: 'full_access' } : signed;
    this.put(t, a, from, isTap ? { by: 'free' } : why, {
      ...{ version: w.version, proposalId: p.id, turnsOn: isTap },
    });
    if (a.job !== undefined && o.authority !== undefined)
      findJob(a.job.runner)?.signed?.(t, { bot, slug: w.slug }, a.job.params, {
        ...{ authority: o.authority, sheet: p.diff },
      });
    return { commit: readStored(t, { bot, slug: w.slug }).fileSha };
  }

  // -- What needs no signature

  /** The owner takes back what it could do to others without a question. */
  askFirst(t: Tx, id: AutomationId): void {
    endStanding(t, { bot: id.bot, automation: id.slug }, this.#p.clock.now());
    announce(t, id);
  }
  disable(t: Tx, id: AutomationId, reason = 'disabled', offByBot = false): void {
    const s = readStored(t, id);
    if (!s.enabled) {
      if (!offByBot) patchStored(t, id, { offByBot });
      return;
    }
    skipWaiting(this.#p, t, id, reason);
    patchStored(t, id, { enabled: false, offByBot });
    announce(t, id);
  }
  /** Undoes a disabling: only for the version that was in force, and no hold ends by it (rule 5). */
  enableAgain(t: Tx, id: AutomationId, digest: string): void {
    const s = readStored(t, id);
    if (s.approvedDigest !== digest) throw new XinuError('conflict', 'it has changed since');
    if (s.enabled) return;
    const a = inForce(this.#p, t, id);
    if (a === null) throw mismatch(id);
    this.#checkStart(t, a, id.bot);
    this.#arm(t, id, null, a, true);
    patchStored(t, id, { enabled: true, offByBot: false });
    announce(t, id);
  }
  /** Undoes a new version that needed nobody's yes, or another time: only while it is still in force. */
  putBack(t: Tx, id: AutomationId, o: { digest: string; before: string; deviceId: string }): void {
    if (readStored(t, id).approvedDigest !== o.digest)
      throw new XinuError('conflict', 'it has changed since');
    const a = parseAutomation(o.before);
    const from: Asked = {
      ...{ bot: id.bot, by: 'owner', deviceId: o.deviceId, labels: NONE, provenance: a.provenance },
      given: addressesOf(a).map((url) => ({ url, from: 'owner' })),
    };
    this.#checkStart(t, a, id.bot);
    const now = inForce(this.#p, t, id);
    if (now !== null && saysTheSame(now, a)) this.move(t, a, from);
    else this.put(t, a, from, { by: 'free' });
  }
  /** Takes it away with its file. What it did stays. */
  remove(t: Tx, id: AutomationId, from: Pick<Asked, 'bot' | 'by' | 'deviceId' | 'runId' | 'labels'>): void {
    const text = this.#p.home().view(t)?.read(fileOf(id)) ?? null;
    if (text !== null)
      this.#write(t, {
        ...{ verb: 'remove', files: [{ path: fileOf(id), text: null }] },
        ...{ actor: this.#actor({ ...from, given: [] }), origin: this.#origin({ ...from, given: [] }) },
      });
    this.#drop(t, id);
  }
  #drop(t: Tx, id: AutomationId): void {
    const s = findAutomation(t, id);
    if (s === null) return;
    this.disable(t, id, 'removed');
    for (const p of this.#waiting(t, id)) this.#proposals().lapse(t, p.id);
    lapseOffers(t, id, this.#proposals());
    keepAutomationAudience(t, id.bot, id.slug);
    keepNumber(t, s, this.#p.clock.now());
    t.prepare('DELETE FROM automations WHERE bot = ? AND slug = ?').run([id.bot, id.slug]);
    // A leave the owner signed for this automation's work goes with it (A2).
    this.#ended(t, id, 'removed');
  }

  /**
   * A file in `home/` changed by another way than this one. A new one is there and switched off (rule 6). What the owner
   * signed as an edit is approved with it. Any other change stops the automation, for its digest is another.
   */
  fileChanged(t: Tx, c: HomeChange, info: CommitInfo): void {
    if (this.#writing) return;
    for (const path of info.paths) {
      const [, bot, slug] = PATH.exec(path) ?? [];
      if (bot === undefined || slug === undefined) continue;
      const id = { bot, slug };
      const text = this.#p.home().view(t)?.read(path) ?? null;
      if (text === null) {
        this.#drop(t, id);
        continue;
      }
      let a: Automation;
      try {
        a = parseAutomation(text);
      } catch (e) {
        if (!(e instanceof XinuError)) throw e;
        this.#edited(t, id, info);
        continue;
      }
      if (a.slug !== slug) {
        this.#edited(t, id, info);
        continue;
      }
      if (findAutomation(t, id) !== null)
        this.#moves(t, id, changedIn(t, c), { by: c.signed === undefined ? 'free' : 'signed' });
      const s = findAutomation(t, id);
      if (s === null) {
        const labels = { spaces: [], private: false, untrusted: c.origin === 'imported', privateSources: [] };
        const { version } = this.#newRow(t, a, {
          ...{ bot, by: 'owner', labels, given: [] },
          ...changedIn(t, c),
        });
        patchStored(t, id, { version: version + 1, fileSha: info.commit });
      } else if (c.signed !== undefined && s.approvedVersion !== null && this.#mayRun(t, s, a, info)) {
        const version = s.version + 1;
        const why: Authority = { by: 'signed', keyId: c.signed.keyId };
        patchStored(t, id, {
          ...{ version, approvedVersion: version, fileSha: info.commit, authority: why, mandateId: null },
          ...{ approvedDigest: this.#ref(t, id, version, a, 'signed').digest, toldDigest: null },
          addresses: addressesOf(a).map((url) => ({ url, from: 'owner' })),
          ...{ priority: a.priority, space: a.delivery.space },
          ...{ perRunMicro: a.budget.perRunMicro, perDayMicro: a.budget.perDayMicro },
        });
        this.#giveRights(t, id, a, why);
        this.#arm(t, id, null, a, true);
      } else {
        this.#edited(t, id, info);
        continue;
      }
      announce(t, id);
    }
  }

  /** An edit is another version, though nobody has approved it: a number names one text and no other. */
  #edited(t: Tx, id: AutomationId, info: CommitInfo): void {
    const s = findAutomation(t, id);
    if (s === null) return;
    patchStored(t, id, { version: s.version + 1, fileSha: info.commit });
    announce(t, id);
  }
  /** What cannot run here is not approved by a signature on its file: it would fail at each of its times. */
  #mayRun(t: Tx, s: Stored, a: Automation, info: CommitInfo): boolean {
    const from: Asked = {
      ...{ bot: s.bot, by: 'owner', labels: s.labels },
      given: addressesOf(a).map((url) => ({ url, from: 'owner' })),
    };
    try {
      this.check(t, a, from);
      return true;
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      const by = s.authority?.by ?? 'signed';
      patchStored(t, s, { fileSha: info.commit, toldDigest: digestFor(t, s.bot, a, by) });
      this.#holds.tell(t, s, 'automation_changed', `“${a.name}” cannot run as you changed it: ${e.message}.`);
      return false;
    }
  }

  /**
   * After a purge of the owner's: one whose file is gone goes with it. One of whose file words are missing, so that nobody
   * can read it, is over, and nobody is asked about a change that the owner made. One that only waits for a yes has had no
   * file yet; one that came over switched off has one, though nobody has approved it.
   */
  purged(t: Tx): void {
    const view = this.#p.home().view(t);
    if (view === null) return;
    for (const s of automationsWhere(t, "file_sha <> ''")) {
      const text = view.read(fileOf(s));
      if (text === null) this.#drop(t, s);
      else if (s.enabled && !isReadable(text)) this.disable(t, s, 'purged');
    }
  }

  // -- A change of the bot (rule 46)

  affected(bot: string, next: { tools: string[]; mode: string }): AutomationRef[] {
    return this.#p.store().readTx((r) =>
      automationsWhere(r, 'bot = ? AND approved_digest IS NOT NULL', [bot]).flatMap((s) => {
        const a = this.#p.files.read(s);
        if (a === null || s.authority === null || s.authority.by === 'free' || s.approvedVersion === null)
          return [];
        // One that stands still for another change is not put in order by this one.
        if (digestFor(r, bot, a, s.authority.by) !== s.approvedDigest) return [];
        const digest = digestFor(r, bot, a, s.authority.by, next);
        return digest === s.approvedDigest ? [] : [refOf(s, s.approvedVersion, digest)];
      }),
    );
  }
  approve(t: Tx, refs: AutomationRef[]): void {
    for (const ref of refs) {
      const s = readStored(t, ref);
      if (s.approvedVersion !== ref.version) throw mismatch(ref);
      patchStored(t, ref, { approvedDigest: ref.digest, toldDigest: null });
      moveStanding(t, { bot: s.bot, automation: s.slug }, s.approvedDigest ?? '', ref.digest);
      announce(t, ref);
    }
  }
}

const askedIn = ({ threadId }: Waiting): Pick<Asked, 'threadId'> =>
  threadId === undefined ? {} : { threadId };
/** The talk that a change of a file came from: of the proposal, or of the run of the bot that wrote it. */
function changedIn(r: Reader, { proposalId, actor }: HomeChange): Pick<Asked, 'threadId'> {
  const row =
    proposalId === undefined
      ? r
          .prepare('SELECT thread_id AS id FROM runs WHERE id = ?')
          .get([actor.kind === 'bot' ? actor.runId : ''])
      : r.prepare(`SELECT ${THREAD_OF_PROPOSAL} AS id FROM proposals WHERE id = ?`).get([proposalId]);
  return typeof row?.['id'] === 'string' ? { threadId: row['id'] } : {};
}
/** What a reminder has of its time, and of how that was read. */
const OF_TIME = ['every', 'readAs', 'nag', 'alarm'];
/** Whether only the time of it is another: it reads what it read, and says what it said. */
function saysTheSame(before: Automation, a: Automation): boolean {
  const words = ({ trigger, job, ...rest }: Automation): string =>
    JSON.stringify([
      isTimed(trigger) ? null : trigger,
      job?.runner === REMINDER
        ? Object.entries(job.params).filter(([k]) => !OF_TIME.includes(k))
        : (job ?? null),
      Object.entries(rest)
        .filter(([k]) => k !== 'expiresAt' && k !== 'provenance')
        .sort(([x], [y]) => (x < y ? -1 : 1)),
    ]);
  return words(before) === words(parseAutomation(automationText(a)));
}
/** `now`: what is there in its place. */
const mismatch = (ref: AutomationId, now?: Stored): XinuError =>
  new XinuError('approval_mismatch', `${nameOf(ref)} is not as it was signed`, {
    automation: nameOf(ref),
    ...(now === undefined ? {} : { version: now.version }),
    ...(now?.approvedVersion == null ? {} : { approvedVersion: now.approvedVersion }),
  });
function isReadable(text: string): boolean {
  try {
    parseAutomation(text);
    return true;
  } catch (e) {
    if (e instanceof XinuError) return false;
    throw e;
  }
}
const textIn = (p: Pick<Proposal, 'change'>): Automation =>
  parseAutomation((p.change as unknown as { files: { text: string }[] }).files[0]?.text ?? '');
/** `mail.send` is an operation of `mail`; the name of a tool alone stands for all of it. */
function toolName(name: string): [string, string] {
  if (name.startsWith('mcp:')) return [name, '*'];
  const [tool = '', operation = '*'] = name.split('.', 2);
  return [tool, operation];
}
