import { botModel } from '../bots/models.ts';
import type { Roster } from '../bots/roster.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import type {
  Choice,
  ContextPolicy,
  ModelControl,
  ModelRef,
  ProfileState,
  Skipped,
} from '../models/types.ts';
import { EXTRA_USE_OPEN } from '../models/plan-door.ts';
import type { Clock } from '../ports.ts';
import { isLeftToAutomatic, modelsSetUp } from '../prompt/built-in-sources.ts';
import { firstInUse } from '../runtime/alone-chain.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { NONE } from '../tools/labels.ts';
import { seesPictures } from '../models/control.ts';
import { byVersion } from '../models/families.ts';
import type { ModelFacts } from '../models/facts.ts';
import type { AccountPool } from './account-pool.ts';
import { decide, isDearer } from './automatic.ts';
import { askIn, gather } from './automatic-facts.ts';
import { because, shownName } from './automatic-words.ts';
import { balancedOrder, roomOf } from './balanced.ts';
import { readBounds } from './bounds.ts';
import {
  FROM_WORDS,
  ROLE_WORDS,
  nameOf,
  reasonOf,
  sameModel,
  sameRef,
  signInNames,
  speaksFor,
  timeWords,
  unique,
} from './labels.ts';
import { pickedAt } from './chosen-at.ts';
import { optionsFor } from './options.ts';
import type { Places, ReadPlace } from './places.ts';
import { closest, names } from './words.ts';
import {
  type From,
  AUTOMATIC,
  type ByAutomatic,
  type Place,
  type Resolved,
  type Role,
  type Selection,
  type Where,
  meant,
} from './types.ts';

export interface Layer {
  from: From;
  role: Role;
  choice: Selection;
}
export interface ResolverParts {
  clock: Clock;
  places: Places;
  roster: () => Roster | null;
  control: () => ModelControl | null;
  /** Without it nothing is chosen by the task, and what would be left to that has no model. */
  facts: () => ModelFacts | null;
  /** Whether the owner's signed leave could let a run draw on a plan (R-637), asked through `PlanLeaves.look`. */
  leaveCovers?: (r: Reader, run: { id: string; attended: boolean }) => boolean;
  /** The owner's several accounts at one company, and which of them may take over. */
  pool: Pick<AccountPool, 'lined' | 'held' | 'instead'>;
}
/** The models of one layer, and of one that Automatic fills what it says of them. */
interface Written {
  refs: ModelRef[];
  by?: ByAutomatic;
  /** Why Automatic leaves out the last one that there would be. Then `refs` is empty. */
  none?: string;
}
/** What the owner named for this message alone. `refused`: the name of one that this space may not use. */
type Named = { ref: ModelRef } | { refused: string } | null;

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
    const { runId, threadId, bot, messageId } = w;
    const chosen =
      runId === undefined || threadId === undefined ? null : places.ofRun(r, runId, threadId, role);
    const named = chosen === null && role === 'talk' ? this.#named(r, w) : null;
    const said: Selection | null =
      chosen ?? (named !== null && 'ref' in named ? { refs: [named.ref], mode: 'fixed' } : null);
    return [
      ...(said === null ? at('message', messageId) : [{ from: 'message' as const, role, choice: said }]),
      ...at('thread', threadId),
      ...at('bot', bot),
      ...at('space', w.space),
      ...at('everyone', ''),
      ...this.#setUp(r, role, w),
    ];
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

  /** `use opus for this` in what the owner said to this run: the closest, and the newest of those of one family. */
  #named(r: Reader, w: Where): Named {
    const { control: of, facts: about, clock } = this.#o;
    const [control, facts] = [of(), about()];
    const { model: name } = askIn(r, w);
    if (name === undefined || control === null || facts === null) return null;
    const known = facts.all();
    const like = known.filter((k) => names({ name, by: 'form' }, k.ref.model));
    const fit = closest(name, like, (k) => k.ref.model);
    if (new Set(fit.map((k) => `${k.vendor.id}/${k.family ?? k.ref.model}`)).size !== 1) return null;
    const mayBeUsed = optionsFor(r, { clock, control }, 'talk', contextPolicy(NONE, w.space));
    const newest = fit.toSorted((a, b) => byVersion(a.ref.model, b.ref.model));
    const found = newest.flatMap((k) => mayBeUsed.find((o) => speaksFor(o.ref, k.ref)) ?? []);
    const first =
      found.find((o) => sameModel(o.ref, found[0]?.ref ?? o.ref) && o.not === undefined) ?? found[0];
    if (first !== undefined) return { ref: first.ref };
    return newest[0] === undefined ? null : { refused: shownName(known, newest[0].ref) };
  }

  resolve(r: Reader, role: Role, w: Where, o: { policy?: ContextPolicy } = {}): Resolved {
    const policy = o.policy ?? contextPolicy(NONE, w.space);
    return this.#answer(r, role, this.inTurn(r, role, w), { policy, w });
  }

  /** The choices that are asked for a role one after the other, those of the talk behind its own. */
  inTurn(r: Reader, role: Role, w: Where, read?: ReadPlace): Layer[] {
    const own = this.layers(r, role, w, read);
    const talk = role === 'talk' ? [] : this.layers(r, 'talk', w, read);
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

  /** Each with its sign-in, in the order in which they are asked, and the accounts that stand around it. */
  #written(
    r: Reader,
    l: Layer,
    o: { policy: ContextPolicy; w: Where; profiles: ProfileState[] },
  ): ModelRef[] {
    const own = this.#inOrder(l.choice, o.policy, o.profiles, readBounds(r).switching === 'automatic');
    return this.#o.pool.lined(r, own, o.policy, pickedAt(r, l, o.w));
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
          plan: p?.runtime ?? null,
        };
      }),
      headroomPct,
      switches,
    );
  }

  /**
   * What Automatic takes here, in order. `behind`: the one that the owner has chosen stands before it, so what holds
   * text from outside goes on only with its company, and with nothing dearer.
   */
  #automatic(r: Reader, role: Role, w: Where, behind?: ModelRef): Written | null {
    const seen = gather(r, this.#o, role, w, role === 'vision' ? { seesPictures: true } : {});
    if (seen === null) return null;
    const { facts, candidates, known, bounds, today } = seen;
    const first = behind === undefined ? undefined : known.find((k) => sameRef(k.ref, behind));
    const pool =
      behind === undefined || !facts.isTainted
        ? candidates
        : candidates.filter((c) => c.vendor === first?.vendor.id && !isDearer(c.price, first.price));
    const made = decide(facts, pool, bounds.askFirst);
    if (made === null) {
      const barred = pool.find((c) => c.isBarred === true);
      if (barred?.out == null) return null;
      const name = shownName(known, barred.ref, signInNames(r));
      return { refs: [], none: `${name} ${reasonOf(barred.out)}. Put it first under your models to use it.` };
    }
    const named = w.runId === undefined || role !== 'talk' ? null : this.#named(r, w);
    const refused = named !== null && 'refused' in named ? { refused: named.refused } : {};
    const now = this.#o.clock.now();
    return {
      refs: made.chain,
      by: {
        work: made.work,
        because: because(made, {
          ...{ known, names: signInNames(r), today, now, zone: ownerZone(r) },
          ...refused,
        }),
        ...(made.offersStrong ? { offer: 'strong_today' as const } : {}),
      },
    };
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
    const control = this.#o.control();
    const profiles = control?.profiles() ?? [];
    const isAutomatic = first.choice.mode === 'automatic';
    const head: Written | null = isAutomatic
      ? this.#automatic(r, role, w)
      : { refs: this.#written(r, first, { policy, w, profiles }) };
    if (head === null || head.none !== undefined) return this.#noneLeft(first, what, head?.none);
    const { refs: chosen, by } = head;
    // Behind Automatic nobody stands: it has looked at all that there is. Behind a choice it fills what is left to it.
    const wider = (isAutomatic ? [] : layers.slice(1)).map((l) =>
      l.choice.mode === 'automatic'
        ? (this.#automatic(r, role, w, chosen[0])?.refs ?? [])
        : this.#written(r, l, { policy, w, profiles }),
    );
    const chain = unique([...chosen, ...wider.flat()]);
    const choices: Choice[] = control?.choices(chain, policy) ?? chain.map((ref) => ({ ref }));
    const skipped = choices.flatMap((c) => c.skipped ?? []);
    const now = choices.find((c) => c.skipped === undefined)?.ref;
    const { mode, headroomPct } = first.choice;
    const said = {
      ...{ chain, chosen, from: first.from, role: first.role, mode, skipped },
      ...(headroomPct === undefined ? {} : { headroomPct }),
      ...(by === undefined ? {} : { automatic: by }),
    };
    const names = signInNames(r);
    if (now === undefined) {
      // The space may use that plan. What is missing is the owner's word on what it costs.
      const unsaid = skipped.find((s) => s.detail === EXTRA_USE_OPEN);
      const isPolicy = skipped.every((s) => s.why === 'policy');
      if (isPolicy && unsaid === undefined)
        return { ...said, outcome: 'not_allowed', why: `This space may use none of the models for ${what}.` };
      const until = Math.min(...skipped.flatMap((s) => s.until ?? []));
      const back = skipped.find((s) => s.until === until);
      // Several accounts of one company, all of them full: that is one reason, and not as many as there are accounts.
      const all = this.#o.pool.held(r, skipped);
      if (all !== null) return { ...said, outcome: 'exhausted', why: all.message };
      const other = this.#o.pool.instead(r, skipped, policy);
      const offer = other === null ? '' : ` ${other} still has room: put it first under your models.`;
      const one = isPolicy ? unsaid : skipped[0];
      const reason = one === undefined ? '' : ` ${nameOf(one.ref, names)} ${reasonOf(one)}.`;
      return {
        ...{ ...said, outcome: 'exhausted' },
        why: `No model can be used for ${what} now.${reason}${back === undefined ? '' : ` ${this.#backAt(r, nameOf(back.ref, names), until)}`}${offer}`,
      };
    }
    const [wanted = now] = chosen;
    if (by !== undefined && sameRef(wanted, now))
      return { ...said, outcome: 'ok', now, why: `${this.#nameOf(now)}, ${by.because}.` };
    const passed = meant({ mode, chosen }).some((c) => speaksFor(c, now))
      ? undefined
      : skipped.find((s) => speaksFor(wanted, s.ref));
    const because =
      passed === undefined ? FROM_WORDS[first.from] : `${nameOf(wanted, names, now)} ${reasonOf(passed)}`;
    const back =
      passed?.until === undefined ? '' : ` ${this.#backAt(r, nameOf(wanted, names, now), passed.until)}`;
    return { ...said, outcome: 'ok', now, why: `${nameOf(now, names, wanted)}, because ${because}.${back}` };
  }

  /** Nothing is left that Automatic may take, or nothing was there. */
  #noneLeft({ from, role, choice }: Layer, what: string, because = ''): Resolved {
    const isEmpty = (this.#o.facts()?.all() ?? []).length === 0;
    return {
      ...{ outcome: isEmpty ? 'none' : 'not_allowed', chain: [], chosen: [], skipped: [] },
      ...{ from, role, mode: choice.mode },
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
