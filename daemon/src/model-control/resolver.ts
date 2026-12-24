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
import type { Clock } from '../ports.ts';
import { modelsSetUp } from '../prompt/built-in-sources.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { NONE } from '../tools/labels.ts';
import { balancedOrder, roomOf } from './balanced.ts';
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
import type { Places, ReadPlace } from './places.ts';
import {
  type From,
  type Place,
  type Resolved,
  type Role,
  type Selection,
  type Where,
  meant,
} from './types.ts';

interface Layer {
  from: From;
  role: Role;
  choice: Selection;
}
export interface ResolverParts {
  clock: Clock;
  places: Places;
  roster: () => Roster | null;
  control: () => ModelControl | null;
}

/** Why a model cannot be used now behind all the others: a limit that one of them has reached is not gone around. */
export function behind(
  control: ModelControl,
  others: readonly ModelRef[],
  ref: ModelRef,
  policy: ContextPolicy,
): Skipped | undefined {
  return control.choices([...others.filter((x) => !sameRef(x, ref)), ref], policy).at(-1)?.skipped;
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
    const said =
      runId === undefined || threadId === undefined ? null : places.ofRun(r, runId, threadId, role);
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
    return refs.length === 0 ? [] : [{ from: 'set_up', role, choice: { refs, mode: 'fixed' } }];
  }

  resolve(r: Reader, role: Role, w: Where, o: { policy?: ContextPolicy; read?: ReadPlace } = {}): Resolved {
    const policy = o.policy ?? contextPolicy(NONE, w.space);
    const own = this.layers(r, role, w, o.read);
    const talk = role === 'talk' ? [] : this.layers(r, 'talk', w, o.read);
    if (role === 'write_out') {
      // Nobody else gets the words of another model than the one that was chosen for them, or of the first to talk with.
      const [first] = own;
      if (first !== undefined) return this.#answer(r, role, [first], policy);
      const [one, ...others] = talk;
      const refs = one?.choice.refs.slice(0, one.choice.mode === 'balanced' ? undefined : 1) ?? [];
      return this.#answer(
        r,
        role,
        one === undefined ? others : [{ ...one, choice: { ...one.choice, refs } }],
        policy,
      );
    }
    if (role !== 'vision') return this.#answer(r, role, [...own, ...talk], policy);
    const seeing = talk.map((l) => ({
      ...l,
      choice: { ...l.choice, refs: l.choice.refs.filter((ref) => this.#sees(ref)) },
    }));
    return this.#answer(r, role, [...own, ...seeing.filter((l) => l.choice.refs.length > 0)], policy);
  }

  #sees(ref: ModelRef): boolean {
    const control = this.#o.control();
    const signIns = control?.profiles().filter((p) => p.provider === ref.provider) ?? [];
    return signIns
      .filter((p) => ref.profile === undefined || p.profile === ref.profile)
      .some((p) =>
        control?.models(p.profile).some((m) => m.model === ref.model && m.capabilities.includes('images')),
      );
  }

  /** Each with its sign-in, in the order in which they are asked. */
  #written(
    { refs, mode, headroomPct }: Selection,
    policy: ContextPolicy,
    profiles: ProfileState[],
  ): ModelRef[] {
    const control = this.#o.control();
    if (control === null) return [...refs];
    const stateOf = (ref: ModelRef): ProfileState | undefined =>
      profiles.find((p) => p.provider === ref.provider && p.profile === ref.profile);
    /** The first that this space may use; with none, the first at all, so that its refusal is told. */
    const named = (ref: ModelRef): ModelRef => {
      if (ref.profile !== undefined) return ref;
      const inUse = control.choices([ref], policy).filter((c) => c.skipped?.why !== 'paused');
      return (inUse.find((c) => c.skipped?.why !== 'policy') ?? inUse[0])?.ref ?? ref;
    };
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
    );
  }

  #answer(r: Reader, role: Role, layers: readonly Layer[], policy: ContextPolicy): Resolved {
    const [first] = layers;
    const what = ROLE_WORDS[role];
    if (first === undefined)
      return {
        ...{ outcome: 'none', chain: [], chosen: [], from: 'set_up', role, mode: 'fixed', skipped: [] },
        why: `No model is set up for ${what}.`,
      };
    const control = this.#o.control();
    const profiles = control?.profiles() ?? [];
    const [chosen = [], ...wider] = layers.map((l) => this.#written(l.choice, policy, profiles));
    const chain = unique([...chosen, ...wider.flat()]);
    const choices: Choice[] = control?.choices(chain, policy) ?? chain.map((ref) => ({ ref }));
    const skipped = choices.flatMap((c) => c.skipped ?? []);
    const now = choices.find((c) => c.skipped === undefined)?.ref;
    const { mode, headroomPct } = first.choice;
    const said = {
      ...{ chain, chosen, from: first.from, role: first.role, mode, skipped },
      ...(headroomPct === undefined ? {} : { headroomPct }),
    };
    const names = signInNames(r);
    if (now === undefined) {
      if (skipped.every((s) => s.why === 'policy'))
        return { ...said, outcome: 'not_allowed', why: `This space may use none of the models for ${what}.` };
      const until = Math.min(...skipped.flatMap((s) => s.until ?? []));
      const back = skipped.find((s) => s.until === until);
      const [one] = skipped;
      const reason = one === undefined ? '' : ` ${nameOf(one.ref, names)} ${reasonOf(one)}.`;
      return {
        ...{ ...said, outcome: 'exhausted' },
        why: `No model can be used for ${what} now.${reason}${back === undefined ? '' : ` ${this.#backAt(r, nameOf(back.ref, names), until)}`}`,
      };
    }
    const [wanted = now] = chosen;
    const passed = meant({ mode, chosen }).some((c) => speaksFor(c, now))
      ? undefined
      : skipped.find((s) => speaksFor(wanted, s.ref));
    const because =
      passed === undefined ? FROM_WORDS[first.from] : `${nameOf(wanted, names, now)} ${reasonOf(passed)}`;
    const back =
      passed?.until === undefined ? '' : ` ${this.#backAt(r, nameOf(wanted, names, now), passed.until)}`;
    return { ...said, outcome: 'ok', now, why: `${nameOf(now, names, wanted)}, because ${because}.${back}` };
  }

  #backAt(r: Reader, name: string, until: number): string {
    return `${name} is back ${timeWords(until, this.#o.clock.now(), ownerZone(r))}.`;
  }
}
