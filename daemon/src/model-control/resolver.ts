import { type Only, type Routing, routingOf } from '../bots/bot-file.ts';
import { botModel } from '../bots/models.ts';
import type { Roster } from '../bots/roster.ts';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { ownerZone } from '../engine/zone.ts';
import type {
  Choice,
  ContextPolicy,
  ModelControl,
  ModelRef,
  ProfileState,
  Skipped,
} from '../models/types.ts';
import { modelName } from '../models/names.ts';
import { EXTRA_USE_OPEN } from '../models/plan-door.ts';
import { accountGroup } from '../models/switch-policy.ts';
import type { Clock } from '../ports.ts';
import { isLeftToAutomatic, modelsSetUp } from '../prompt/built-in-sources.ts';
import { firstInUse } from '../runtime/alone-chain.ts';
import { type AtWork, atWork, ownVoiceOf } from '../runtime/input.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { NONE } from '../tools/labels.ts';
import { seesPictures } from '../models/control.ts';
import type { KnownKind, ModelFacts } from '../models/facts.ts';
import type { AccountPool } from './account-pool.ts';
import { askOf } from './ask.ts';
import { type Candidate, decide, isAbove, isDearer } from './automatic.ts';
import { type Wanted, gather, planOut } from './automatic-facts.ts';
import { because, causeWords, shownName } from './automatic-words.ts';
import { balancedOrder, roomOf } from './balanced.ts';
import { readBounds } from './bounds.ts';
import { givenTo, pickedAt, wasGiven } from './chosen-at.ts';
import {
  FROM_WORDS,
  ROLE_WORDS,
  nameOf,
  reasonOf,
  sameRef,
  signInNames,
  speaksFor,
  timeWords,
  unique,
} from './labels.ts';
import { type Named, asBefore, whoIsNamed } from './named.ts';
import {
  NEEDS_LEAVE,
  NOT_OF_ITS_AGENT,
  NO_MODELS,
  hasNone,
  isWithin,
  keptTo,
  keptWords,
  modelOf,
  namedWords,
  noneThat,
  outOf,
  sharedReason,
  signInOut,
  through,
} from './only.ts';
import type { Places, ReadPlace } from './places.ts';
import {
  AUTOMATIC,
  type Answers,
  type ByAutomatic,
  type Layer,
  type Place,
  type Resolved,
  type Role,
  type Selection,
  type Where,
  type Within,
  meant,
} from './types.ts';

export interface ResolverParts {
  clock: Clock;
  places: Places;
  roster: () => Roster | null;
  control: () => ModelControl | null;
  /** Without it nothing is chosen by the task, and what would be left to that has no model. */
  facts: () => ModelFacts | null;
  /** Whether the owner's signed leave could let a run draw on a plan (R-637), asked through `PlanLeaves.look`. */
  leaveCovers?: (r: Reader, run: { id: string; attended: boolean }) => boolean;
  /** Whether a model has a value of the vault in its memory in this talk (R-728). */
  isVaultRead?: (threadId: string) => boolean;
  /** The owner's several accounts at one company, and which of them may take over. */
  pool: Pick<AccountPool, 'lined' | 'held' | 'instead'>;
}
/** The models of one layer, and of one that Automatic fills what it says of them. */
interface Written {
  refs: ModelRef[];
  by?: ByAutomatic;
  /** Why Automatic leaves out the last one that there would be. Then `refs` is empty. */
  none?: string;
  /** Who does this work in the place of the first of them. */
  light?: ModelRef;
}
type Seen = NonNullable<ReturnType<typeof gather>>;
/**
 * A place whose messages were found already. One answer asks for them many times over, for each role, for what Automatic
 * wants and for the eyes, and in a long talk of which much waits that is the most of its time. It holds for that one answer
 * alone: in the transaction around it a choice can change.
 */
interface Found extends Where {
  work?: AtWork | null;
}
/** What a choice is looked at with. */
interface Asked {
  policy: ContextPolicy;
  w: Where;
  routing: Routing;
}
const isOf = (within: Within | undefined, { ref, vendor }: Pick<Candidate, 'ref' | 'vendor'>): boolean =>
  (within?.only === undefined || isWithin(within.only, ref)) &&
  (within?.vendor === undefined || within.vendor === vendor);
/** What stands in the way of one model by itself, its plan too. */
function outNow(
  control: ModelControl,
  k: KnownKind,
  { policy, now }: { policy: ContextPolicy; now: number },
): Skipped | undefined {
  const skipped = control.choices([k.ref], policy)[0]?.skipped;
  const plan = planOut(control, k, now);
  return skipped ?? (plan === null || plan === 'gone' ? undefined : { ref: k.ref, ...plan });
}
/**
 * Why a model cannot be used now among all the others: a limit that one of them has reached is not gone around, and an
 * account does not take over from one before it that may be the same.
 */
export function behind(
  control: ModelControl,
  others: readonly ModelRef[],
  ref: ModelRef,
  policy: ContextPolicy,
): Skipped | undefined {
  const last = (before: readonly ModelRef[]): Skipped | undefined =>
    control.choices([...before.filter((x) => !sameRef(x, ref)), ref], policy).at(-1)?.skipped;
  const no = last(others);
  const at = others.findIndex((x) => sameRef(x, ref));
  // It takes over from nobody who stands behind it, unless that is out because of a limit.
  return no?.why === 'policy' && at >= 0 ? last(others.slice(0, at)) : no;
}

/** The one place that says which model, through which sign-in, and why (R-148). */
export class Resolver {
  readonly #o: ResolverParts;

  constructor(o: ResolverParts) {
    this.#o = o;
  }

  /** What was chosen for a role here, narrow to wide, and what is set up behind it. */
  layers(r: Reader, role: Role, w: Where, given?: ReadPlace): Layer[] {
    const { places } = this.#o;
    const read: ReadPlace = given ?? ((p) => places.read(r, p));
    const at = (scope: Place['scope'], id: string | undefined): Layer[] => {
      const stored = id === undefined ? null : read({ scope, id, role });
      if (stored === null) return [];
      if (stored !== 'writing') return [{ from: scope, role, choice: stored }];
      const [writing] = this.layers(r, 'write_out', w, given);
      return writing === undefined ? [] : [{ from: scope, role, choice: writing.choice }];
    };
    const { threadId, bot, messageId } = w;
    const { chosen, named } = this.#saidFor(r, role, w);
    const from = 'message' as const;
    const all: Layer[] = [
      ...(chosen === null ? at(from, messageId) : [{ from, role, choice: chosen }]),
      ...(named !== null && 'ref' in named
        ? [
            {
              ...{ from, role, isNamed: true as const },
              choice: { refs: [named.ref], mode: 'fixed' as const },
              ...(named.of === undefined ? {} : { within: named.of }),
              ...(named.isGiven === true ? { isGiven: true as const } : {}),
            },
          ]
        : []),
      ...at('thread', threadId),
      ...at('bot', bot),
      ...at('space', w.space),
      ...at('everyone', ''),
      ...this.#setUp(r, role, w),
    ];
    // An agent that was named for this message is asked alone, whatever the bot is kept to: that is the owner's word.
    const agent: Layer[] =
      named !== null && 'within' in named
        ? [{ from, role, choice: AUTOMATIC, within: named.within, isNamed: true }]
        : [];
    const routing = this.routing(r, bot);
    const { only } = routing;
    if (only === undefined) return [...agent, ...all];
    return [...agent, ...keptTo(all, { ...routing, only }, role, this.#providerOf(only))];
  }
  #providerOf({ profile }: Only): string | undefined {
    return this.#o
      .control()
      ?.profiles()
      .find((p) => p.profile === profile)?.provider;
  }

  /** Which agent a bot is kept to, and whether small work goes to a small model (R-736). */
  routing(r: Reader, bot: string | undefined): Routing {
    const own = bot === undefined ? undefined : this.#o.roster()?.find(r, bot)?.file?.model;
    return own === undefined ? {} : routingOf(own);
  }
  isKept(r: Reader, bot: string | undefined): boolean {
    const { only, elsewhere } = this.routing(r, bot);
    return only !== undefined && elsewhere !== true;
  }
  /** Whether anything at all may ask this model for that bot, also what finds one by itself. */
  mayAsk(r: Reader, bot: string | undefined, ref: ModelRef): boolean {
    const { only, elsewhere } = this.routing(r, bot);
    return only === undefined || elsewhere === true || isWithin(only, ref);
  }

  /**
   * The same of a run that is at work, asked each time that something leaves for it: the bot can have been given another
   * agent since its models were found (R-736). Whom the owner chose or named for the very messages that it answers goes past
   * the agent of the bot, and nobody else does: not one that they gave the order to after that one had turned it down.
   * `answers`: those messages, where whoever asks has picked them already.
   */
  mayWork(
    r: Reader,
    { id, rootId, bot, threadId, space }: Pick<Run, 'id' | 'rootId' | 'bot' | 'threadId' | 'space'>,
    ref: ModelRef,
    answers?: Answers,
  ): boolean {
    if (this.mayAsk(r, bot, ref)) return true;
    const isGiven = answers === undefined ? wasGiven(r, { rootId, threadId }) : answers.isGiven === true;
    if (isGiven) return false;
    const ids = answers?.ids ?? this.#workOf(r, { runId: id, bot, threadId, space })?.ids ?? [];
    const chosen = this.#o.places.ofMessages(r, ids, 'talk');
    if (chosen !== null)
      return chosen.mode !== 'automatic' && chosen.refs.some((one) => this.#isLike(one, ref));
    const own = ids.flatMap((one) => ownVoiceOf(r, one));
    const named = this.#named(r, space, { own, hasPicture: false });
    if (named === null || 'refused' in named) return false;
    if ('ref' in named) return this.#isLike(named.ref, ref);
    const vendor = this.#vendorOf(ref);
    return vendor !== undefined && isOf(named.within, { ref, vendor });
  }
  #vendorOf(ref: ModelRef): string | undefined {
    return this.#o
      .facts()
      ?.all()
      .find((k) => sameRef(k.ref, ref))?.vendor.id;
  }
  /** The same model, through whichever account of its company: a tap and a name say the model (R-148). */
  #isLike(one: ModelRef, ref: ModelRef): boolean {
    if (speaksFor(one, ref)) return true;
    const vendor = this.#vendorOf(one);
    return one.model === ref.model && vendor !== undefined && vendor === this.#vendorOf(ref);
  }

  #setUp(r: Reader, role: Role, { bot, space }: Where): Layer[] {
    const base = modelsSetUp(r, space);
    const own = bot === undefined ? undefined : this.#o.roster()?.find(r, bot)?.file?.model;
    // A list of its own without a first model stands behind that of the space.
    const fallback = own?.primary === undefined ? (own?.fallback ?? []) : [];
    const talk = botModel({ fallback }, base);
    const refs = {
      talk: talk === null ? [] : [talk.primary, ...talk.fallback],
      write_out: base?.writing === undefined ? [] : [base.writing],
      background: base?.background === undefined ? [] : [base.background],
      vision: [],
    }[role];
    if (refs.length > 0) return [{ from: 'set_up', role, choice: { refs, mode: 'fixed' } }];
    // Who writes is asked of what the talk has (below), and pictures go to those of its models that see them.
    const isLeft = (role === 'talk' || role === 'background') && isLeftToAutomatic(r, space);
    return isLeft && this.#o.facts() !== null ? [{ from: 'set_up', role, choice: AUTOMATIC }] : [];
  }

  /** The messages that this run answers now: one that says itself who is to answer it stands alone. */
  #workOf(r: Reader, { runId, threadId, space, isNext = false, work }: Found): AtWork | null {
    if (work !== undefined) return work;
    if (runId === undefined || threadId === undefined) return null;
    const known = new Map<string, boolean>();
    const isForOne = (id: string): boolean => {
      const said = known.get(id) ?? this.isForOne(r, id, space);
      known.set(id, said);
      return said;
    };
    return atWork(r, { id: runId, threadId }, { isNext, isForOne, givenTo: (run) => givenTo(r, run) });
  }
  /**
   * What the owner said for the messages that this run answers now, and for no other: chosen with a tap, or `use opus for
   * this` in their own words. The tap counts more. An order that was turned down is for the one that they have given it to
   * since, and for that one alone.
   */
  #saidFor(
    r: Reader,
    role: Role,
    w: Where,
  ): { work: AtWork | null; chosen: Selection | null; named: Named | null } {
    const work = this.#workOf(r, w);
    if (work === null) return { work, chosen: null, named: null };
    if (work.given !== undefined && role === 'talk')
      return { work, chosen: null, named: this.#given(r, w.bot, work.given) };
    const chosen = this.#o.places.ofMessages(r, work.ids, role);
    const named = chosen === null && role === 'talk' ? this.#named(r, w.space, work) : null;
    return { work, chosen, named };
  }
  /** The bot can have been kept to another agent since that tap, which then holds for this order too. */
  #given(r: Reader, bot: string | undefined, to: ModelRef): Named {
    const { only } = this.routing(r, bot);
    const ref = only === undefined ? to : through(only, this.#providerOf(only), to);
    return this.mayAsk(r, bot, ref)
      ? { ref, isGiven: true }
      : { refused: namedWords(modelName(ref.model), NOT_OF_ITS_AGENT) };
  }
  #named(
    r: Reader,
    space: string,
    { own, hasPicture, before }: Pick<AtWork, 'own' | 'hasPicture' | 'before'>,
  ): Named | null {
    const { control: of, facts: about, clock } = this.#o;
    const [control, facts] = [of(), about()];
    const { model: name } = askOf(own);
    if (name === undefined || control === null || facts === null) return null;
    const found = whoIsNamed(r, { clock, control, facts, space, hasPicture }, name);
    if (before === undefined) return found;
    return asBefore(found, { name, before, known: facts.all(), paused: facts.all({ isPaused: true }) });
  }
  /** Whether the owner said of this message who is to answer it, so that it is for nobody who is at work already. */
  isForOne(r: Reader, messageId: string, space: string): boolean {
    return this.#isTapped(r, messageId) || this.#isSaid(r, messageId, space);
  }
  /** The same of a name in the words alone. What was chosen with a tap counts more, and may have others behind it. */
  isNamed(r: Reader, messageId: string, space: string): boolean {
    return !this.#isTapped(r, messageId) && this.#isSaid(r, messageId, space);
  }
  #isSaid(r: Reader, messageId: string, space: string): boolean {
    return this.#named(r, space, { own: ownVoiceOf(r, messageId), hasPicture: false }) !== null;
  }
  #isTapped(r: Reader, messageId: string): boolean {
    return this.#o.places.ofMessages(r, [messageId], 'talk') !== null;
  }

  resolve(r: Reader, role: Role, where: Where, o: { policy?: ContextPolicy } = {}): Resolved {
    const w: Found = { ...where, work: this.#workOf(r, where) };
    const policy = o.policy ?? contextPolicy(NONE, w.space);
    const { work, named } = this.#saidFor(r, role, w);
    const isGiven = work?.given === undefined ? {} : { isGiven: true as const };
    const answers = w.itself === true ? { answers: { ids: work?.ids ?? [], ...isGiven } } : {};
    if (named !== null && 'refused' in named)
      return {
        ...{ outcome: 'not_allowed', chain: [], chosen: [], skipped: [], isKept: true, isNamed: true },
        ...{ from: 'message', role, mode: 'fixed', why: named.refused, ...answers },
      };
    const found = this.#answer(r, role, this.inTurn(r, role, w), { policy, w });
    // Before anything is done for it the owner is told at once that it cannot be had. Work that has begun waits for it.
    const isOut = found.isNamed === true && found.now === undefined && work?.isRead !== true;
    return { ...found, ...answers, ...(isOut ? { chain: [], chosen: [] } : {}) };
  }

  /** The choices that are asked for a role one after the other, those of the talk behind its own. */
  inTurn(r: Reader, role: Role, w: Where, read?: ReadPlace): Layer[] {
    const own = this.layers(r, role, w, read);
    // What was named for one message goes past the agent of a bot for its answer, and for nothing behind that. An agent
    // that was named without a model is asked for that answer alone.
    const { only } = this.routing(r, w.bot);
    const talk =
      role === 'talk'
        ? []
        : this.layers(r, 'talk', w, read).filter(
            (l) => l.from !== 'message' || (only === undefined && l.within === undefined),
          );
    if (role === 'write_out') {
      // Nobody else gets the words of another model than the one that was chosen for them, or of the first to talk with.
      const [first] = own;
      if (first !== undefined) return [first];
      const [one] = talk;
      const refs = one?.choice.refs.slice(0, one.choice.mode === 'balanced' ? undefined : 1) ?? [];
      return one === undefined ? [] : [{ ...one, choice: { ...one.choice, refs } }];
    }
    if (role !== 'vision') return [...own, ...talk];
    const seeing = talk.map((l) => ({
      ...l,
      choice: { ...l.choice, refs: l.choice.refs.filter((ref) => seesPictures(this.#o.control(), ref)) },
    }));
    const some = seeing.filter((l) => l.choice.refs.length > 0 || l.choice.mode === 'automatic');
    return [...own, ...some];
  }

  /**
   * Each with its sign-in, in the order in which they are asked, and the accounts that stand around it. Around the one
   * that a bot is kept to stands no other: another account of the company is another agent (R-736).
   */
  #written(
    r: Reader,
    l: Layer,
    o: { policy: ContextPolicy; w: Where; profiles: ProfileState[] },
  ): ModelRef[] {
    const own = this.#inOrder(l.choice, o.policy, o.profiles, readBounds(r).switching === 'automatic');
    const only = l.within?.only;
    if (only !== undefined || l.isGiven === true) return own;
    // A name says which model and not which account, so the one that the owner has put first stands first.
    return this.#o.pool.lined(r, own, o.policy, l.isNamed === true ? 0 : pickedAt(r, l, o.w));
  }
  #inOrder(
    { refs, mode, headroomPct }: Selection,
    policy: ContextPolicy,
    profiles: ProfileState[],
    switches: boolean,
  ): ModelRef[] {
    const control = this.#o.control();
    if (control === null) return [...refs];
    const stateOf = (ref: ModelRef): ProfileState | undefined =>
      profiles.find((p) => p.provider === ref.provider && p.profile === ref.profile);
    const named = (ref: ModelRef): ModelRef =>
      ref.profile === undefined ? (firstInUse(control.choices([ref], policy)) ?? ref) : ref;
    if (mode === 'fixed') return unique(refs.map(named));
    const all = unique(
      refs.flatMap((ref) => {
        if (ref.profile !== undefined) return [ref];
        const each = control.choices([ref], policy).map((c) => c.ref);
        return each.some((x) => stateOf(x)?.kind !== 'endpoint') ? [named(ref)] : each;
      }),
    );
    return balancedOrder(
      all.map((ref) => {
        const why = behind(control, all, ref, policy)?.why;
        const p = stateOf(ref);
        return {
          ...{ ref, usable: why === undefined, barred: why === 'limit', room: roomOf(p) },
          plan: p === undefined ? null : (accountGroup(p) ?? null),
        };
      }),
      headroomPct,
      switches,
    );
  }

  /**
   * What Automatic takes here, in order. `within`: of these alone. `behind`: the one that the owner has chosen stands
   * before it, so what holds text from outside goes on only with its company, and with nothing dearer.
   */
  #automatic(r: Reader, role: Role, w: Where, within?: Within, behind?: ModelRef): Written | null {
    const seen = gather(r, this.#o, role, w, this.#wantedOf(r, role, w, within));
    if (seen === null) return null;
    const { facts, candidates, known, bounds } = seen;
    const first = behind === undefined ? undefined : known.find((k) => sameRef(k.ref, behind));
    const pool = candidates.filter(
      (c) =>
        behind === undefined ||
        !facts.isTainted ||
        (c.vendor === first?.vendor.id && !isDearer(c.price, first.price)),
    );
    const made = decide(facts, pool, bounds.askFirst);
    if (made === null) {
      const barred = pool.find((c) => c.isBarred === true);
      if (barred?.out == null) return null;
      const name = shownName(known, barred.ref, signInNames(r));
      return { refs: [], none: `${name} ${reasonOf(barred.out)}. Put it first under your models to use it.` };
    }
    return {
      refs: made.chain,
      by: {
        work: made.work,
        because: because(made, this.#words(r, seen)),
        ...(made.offersStrong ? { offer: 'strong_today' as const } : {}),
      },
    };
  }
  #wantedOf(r: Reader, role: Role, w: Where, within?: Within): Wanted {
    return {
      among: (c) => isOf(within, c),
      ...(within?.only === undefined ? {} : { account: within.only.profile }),
      seesPictures: role === 'vision' || within?.seesPictures === true,
      isEfficient: this.#isSparing(r, role, w),
      hasEyes: (policy) => this.#hasEyes(r, w, policy),
      later: this.#workOf(r, w)?.later ?? [],
    };
  }
  /**
   * Whether a model that was chosen for pictures can be asked for one now, with all that this talk holds. One that is
   * paused, at its limit or not allowed here is no eyes for a model that sees none, and neither is one of a plan: only the
   * program of its vendor uses that, and it looks at nothing for another model.
   */
  #hasEyes(r: Reader, w: Where, policy: ContextPolicy): boolean {
    const control = this.#o.control();
    if (control === null) return false;
    const { role, chosen, skipped } = this.resolve(r, 'vision', w, { policy });
    return (
      role === 'vision' &&
      chosen.some(
        (ref) =>
          seesPictures(control, ref) &&
          control.runtimeOf(ref) === null &&
          !skipped.some((s) => speaksFor(ref, s.ref)),
      )
    );
  }
  /**
   * Whether this is work of a bot that is to be sparing, and work to spare on: what the run itself does. What looks after
   * it, and what is written to other people, keeps the models that it has without that wish, whoever chooses them.
   */
  #isSparing(r: Reader, role: Role, w: Where): boolean {
    if (this.routing(r, w.bot).efficient !== true) return false;
    return w.itself === true
      ? role === 'talk' || role === 'background'
      : role === 'talk' && w.runId === undefined;
  }
  #words(r: Reader, { known, today }: Pick<Seen, 'known' | 'today'>) {
    return { known, names: signInNames(r), today, now: this.#o.clock.now(), zone: ownerZone(r) };
  }

  /**
   * For a bot that is to be sparing (R-736): who does small and ordinary work in the place of the model that was chosen
   * for it. Hard work, and what nothing cheaper can do, stays with that one. Nothing here is dearer than it, so what
   * answers on a plan is never paid by the request instead. Null: nothing is known of that model.
   */
  #lighter(
    r: Reader,
    role: Role,
    w: Where,
    chosen: ModelRef,
    { only }: Routing,
  ): Pick<Written, 'by' | 'light'> | null {
    const within = only === undefined ? undefined : { only };
    const seen = gather(r, this.#o, role, w, this.#wantedOf(r, role, w, within));
    const own = seen?.known.find((k) => sameRef(k.ref, chosen));
    if (seen === null || own === undefined || own.strength === null) return null;
    const { strength } = own;
    const pool = seen.candidates.filter(
      (c) =>
        !isAbove(c.strength, strength) &&
        !isDearer(c.price, own.price) &&
        (!seen.facts.isTainted || c.vendor === own.vendor.id),
    );
    const made = decide(seen.facts, pool, seen.bounds.askFirst);
    if (made === null) return null;
    const { work, cause } = made;
    const [light] = made.chain;
    const isLess = light !== undefined && !isAbove(work, 'middle') && isAbove(strength, made.strength);
    return isLess
      ? { light, by: { work, because: because(made, this.#words(r, seen)) } }
      : { by: { work, because: causeWords(cause) } };
  }

  #answer(
    r: Reader,
    role: Role,
    layers: readonly Layer[],
    { policy, w }: { policy: ContextPolicy; w: Where },
  ): Resolved {
    const [first] = layers;
    const what = ROLE_WORDS[role];
    if (first === undefined)
      return {
        ...{ outcome: 'none', chain: [], chosen: [], from: 'set_up', role, mode: 'fixed', skipped: [] },
        why: `No model is set up for ${what}.`,
      };
    const routing = this.routing(r, w.bot);
    const goesOn = first.within?.goesOn === true;
    // Only for the answer itself. What looks after it has its own models behind that one.
    const isNamed = first.isNamed === true && role === 'talk';
    const isKept = isNamed || (first.within !== undefined && !goesOn) || this.isKept(r, w.bot);
    const found = this.#head(r, role, first, { policy, w, routing });
    const none = found?.none;
    const own = none === undefined ? found : null;
    if (own === null && first.within === undefined) return this.#noneLeft(r, first, role, w, none);
    const asked = { policy, w, routing };
    const nobody = own === null ? this.#whyNobody(r, role, first.within ?? {}, asked, none) : null;
    // One model alone that its sign-in cannot give is not asked for in vain: what helps is said at once.
    const { only } = routing;
    const isShut = isKept && only !== undefined && first.from !== 'message' && this.#isShut(only);
    const refused = isShut ? this.#whyNobody(r, role, { only }, asked) : goesOn ? null : nobody;
    if (refused !== null)
      return {
        ...{ outcome: 'not_allowed', chain: [], chosen: [], skipped: [], isKept: true },
        ...{ from: first.from, role: first.role, mode: first.choice.mode, why: refused.why },
        ...(isNamed ? { isNamed: true as const } : {}),
      };
    // The owner has let others stand in, and the line under the answer says for whom.
    const instead = {
      work: 'middle' as const,
      because: `because ${nobody?.name ?? ''} ${nobody?.reason ?? ''}`,
    };
    const head: Written = own ?? { refs: [], by: instead };
    const { refs: chosen, by, light } = head;
    const control = this.#o.control();
    const profiles = control?.profiles() ?? [];
    // Behind Automatic nobody stands: it has looked at all that there is. Behind a choice it fills what is left to it.
    // Nor does anybody behind one that the owner named for this answer.
    const isLast = isNamed || (first.choice.mode === 'automatic' && !goesOn);
    const wider = (isLast ? [] : layers.slice(1)).map((l) =>
      l.choice.mode === 'automatic'
        ? (this.#automatic(r, role, w, l.within, chosen[0])?.refs ?? [])
        : this.#written(r, l, { policy, w, profiles }),
    );
    const chain = unique([...(light === undefined ? [] : [light]), ...chosen, ...wider.flat()]);
    const choices: Choice[] = control?.choices(chain, policy) ?? chain.map((ref) => ({ ref }));
    const skipped = choices.flatMap((c) => c.skipped ?? []);
    const now = choices.find((c) => c.skipped === undefined)?.ref;
    const { mode, headroomPct, effort } = first.choice;
    const said = {
      ...{ chain, chosen, from: first.from, role: first.role, mode, skipped },
      ...(headroomPct === undefined ? {} : { headroomPct }),
      ...(effort === undefined ? {} : { effort }),
      ...(by === undefined ? {} : { automatic: by }),
      ...(isKept ? { isKept: true as const } : {}),
      ...(isNamed ? { isNamed: true as const } : {}),
    };
    const names = signInNames(r);
    if (now === undefined) {
      // The space may use that plan. What is missing is the owner's word on what it costs.
      const unsaid = skipped.find((s) => s.detail === EXTRA_USE_OPEN);
      const isPolicy = skipped.every((s) => s.why === 'policy');
      const until = Math.min(...skipped.flatMap((s) => s.until ?? []));
      const back = skipped.find((s) => s.until === until);
      const one = isPolicy ? unsaid : skipped[0];
      const isBack = back === undefined ? '' : ` ${this.#backAt(r, nameOf(back.ref, names), until)}`;
      const outcome = isPolicy && unsaid === undefined ? 'not_allowed' : 'exhausted';
      const [told] = skipped;
      if (isNamed && told !== undefined)
        return { ...said, outcome, why: namedWords(this.#nameOf(told.ref), outOf(told), isBack) };
      if (isKept && first.from !== 'message' && told !== undefined)
        return { ...said, outcome, why: keptWords(this.#nameOf(told.ref), outOf(told), isBack) };
      if (outcome === 'not_allowed')
        return { ...said, outcome, why: `This space may use none of the models for ${what}.` };
      const reason = one === undefined ? '' : ` ${nameOf(one.ref, names)} ${reasonOf(one)}.`;
      // Several accounts of one company, all of them full: that is one reason, and not as many as there are accounts.
      const all = this.#o.pool.held(r, skipped);
      if (all !== null) return { ...said, outcome, why: all.message };
      const other = this.#o.pool.instead(r, skipped, policy);
      const offer = other === null ? '' : ` ${other} still has room: put it first under your models.`;
      return { ...said, outcome, why: `No model can be used for ${what} now.${reason}${isBack}${offer}` };
    }
    const [lead = now] = chain;
    if (by !== undefined && sameRef(lead, now))
      return { ...said, outcome: 'ok', now, why: `${this.#nameOf(now)}, ${by.because}.` };
    const [wanted = lead] = chosen;
    const passed = meant({ mode, chosen }).some((c) => speaksFor(c, now))
      ? undefined
      : skipped.find((s) => speaksFor(wanted, s.ref));
    const because =
      passed === undefined ? FROM_WORDS[first.from] : `${nameOf(wanted, names, now)} ${reasonOf(passed)}`;
    const back =
      passed?.until === undefined ? '' : ` ${this.#backAt(r, nameOf(wanted, names, now), passed.until)}`;
    return { ...said, outcome: 'ok', now, why: `${nameOf(now, names, wanted)}, because ${because}.${back}` };
  }

  /** Whether nothing of a sign-in can be asked until somebody does something there. What it offers can be news. */
  #isShut({ profile }: Only): boolean {
    const control = this.#o.control();
    const out =
      control === null
        ? null
        : signInOut(
            control,
            control.profiles().find((p) => p.profile === profile),
          );
    return out !== null && out !== NO_MODELS;
  }

  /** What the first choice stands for now, and for a bot that is to be sparing who does the work in its place. */
  #head(r: Reader, role: Role, first: Layer, { policy, w, routing }: Asked): Written | null {
    const { choice, from, role: of, within } = first;
    if (choice.mode === 'automatic') return this.#automatic(r, role, w, within);
    const refs = this.#written(r, first, { policy, w, profiles: this.#o.control()?.profiles() ?? [] });
    const [chosen] = refs;
    // What they chose for this very talk or message, and a bot that is kept to one model, is nothing to spare on.
    const isSparing =
      this.#isSparing(r, role, w) &&
      of === 'talk' &&
      from !== 'message' &&
      from !== 'thread' &&
      (routing.only === undefined || modelOf(routing.only) === null);
    const spared = isSparing && chosen !== undefined ? this.#lighter(r, role, w, chosen, routing) : null;
    return spared === null ? { refs } : { ...spared, refs };
  }

  /** Why there is nobody of those that were named, or that the bot is kept to. */
  #whyNobody(
    r: Reader,
    role: Role,
    within: Within,
    { policy, w, routing }: Asked,
    /** Why an account may not take over from another one of its company, when that is all that there is. */
    none?: string,
  ): { name: string; reason: string; why: string } {
    const { only, vendor } = within;
    const [control, facts] = [this.#o.control(), this.#o.facts()];
    const own = (facts?.all() ?? []).filter((k) => isOf(within, { ref: k.ref, vendor: k.vendor.id }));
    const label = only === undefined ? undefined : signInNames(r).get(only.profile);
    const company =
      own[0]?.vendor.name ?? (only === undefined ? undefined : facts?.vendorOf(only.profile)?.name);
    const name =
      company === undefined || label === undefined
        ? (company ?? label ?? vendor ?? 'a sign-in that is gone')
        : `${company} (${label})`;
    const state = control?.profiles().find((p) => p.profile === only?.profile);
    const out = only === undefined || control === null ? null : signInOut(control, state);
    const shared =
      control === null
        ? null
        : sharedReason(own.map((k) => outNow(control, k, { policy, now: this.#o.clock.now() })));
    const seen = gather(r, this.#o, role, w, this.#wantedOf(r, role, w, within));
    const needsLeave = own.length > 0 && own.every((k) => k.isPlan) && seen?.mayUsePlans === false;
    const reason =
      out ??
      (shared !== null
        ? outOf(shared)
        : needsLeave
          ? NEEDS_LEAVE
          : seen?.lacks !== undefined
            ? hasNone(seen.lacks)
            : none !== undefined
              ? 'has no account that may answer this now'
              : 'has no model that may be taken for this. Look at what Automatic may use');
    const isOther = out === null && shared === null && !needsLeave && seen?.lacks === undefined;
    const back =
      out === null && shared?.until !== undefined
        ? ` ${this.#backAt(r, name, shared.until)}`
        : isOther && none !== undefined
          ? ` ${none}`
          : '';
    const isOfBot = only !== undefined && routing.only?.profile === only.profile;
    return { name, reason, why: (isOfBot ? keptWords : namedWords)(name, reason, back) };
  }

  /** Nothing is left that Automatic may take, or nothing was there. */
  #noneLeft(r: Reader, { from, role: of, choice }: Layer, role: Role, w: Where, because = ''): Resolved {
    const isEmpty = (this.#o.facts()?.all() ?? []).length === 0;
    const what = ROLE_WORDS[role];
    const lacks = gather(r, this.#o, role, w, this.#wantedOf(r, role, w))?.lacks;
    const none = { chain: [], chosen: [], skipped: [], from, role: of, mode: choice.mode };
    if (lacks !== undefined && role !== 'vision')
      return { ...none, outcome: 'not_allowed', isKept: true, why: noneThat(lacks) };
    return {
      ...{ ...none, outcome: isEmpty ? 'none' : 'not_allowed' },
      why: isEmpty
        ? `No model is set up for ${what}.`
        : `Automatic may take none of the models here for ${what}. ${because}`.trimEnd(),
    };
  }
  #nameOf(ref: ModelRef): string {
    return shownName(this.#o.facts()?.all() ?? [], ref);
  }

  #backAt(r: Reader, name: string, until: number): string {
    return `${name} is back ${timeWords(until, this.#o.clock.now(), ownerZone(r))}.`;
  }
}
