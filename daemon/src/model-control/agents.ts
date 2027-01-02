import type { AgentChoice, BotAgent } from '@xinu/proto';
import { type Only, type Routing, routingOf } from '../bots/bot-file.ts';
import type { Roster } from '../bots/roster.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { ModelFacts } from '../models/facts.ts';
import type { ModelControl, ModelRef, ProfileState } from '../models/types.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { NONE } from '../tools/labels.ts';
import { shownName } from './automatic-words.ts';
import { REASONS, listed, sameModel, signInNames } from './labels.ts';
import { NO_MODELS, modelOf, signInOut } from './only.ts';

// The agents of the owner's, one for each sign-in, and the one that a bot is kept to (R-736).

export interface AgentParts {
  control: () => ModelControl;
  /** Null: nothing says how the companies and models are called. */
  facts: () => ModelFacts | null;
  roster: () => Roster | null;
}

const capital = (s: string): string => s.replace(/^./, (c) => c.toUpperCase());

/** `Claude`, or `Claude (Work)` where the sign-in has another name than its company. */
function agentName(r: Reader, o: AgentParts, profile: string): string {
  const label = signInNames(r).get(profile);
  const company = o.facts()?.vendorOf(profile)?.name;
  if (company === undefined || label === undefined) return company ?? label ?? 'a sign-in that is gone';
  return label.toLowerCase() === company.toLowerCase() ? company : `${company} (${label})`;
}
/** Whether any of these may be asked for what the space holds by itself. */
const mayBeUsed = (control: ModelControl, refs: readonly ModelRef[], space: string): boolean =>
  control.choices([...refs], contextPolicy(NONE, space)).some((c) => c.skipped?.why !== 'policy');
const offeredBy = (control: ModelControl, { provider, profile }: ProfileState): ModelRef[] =>
  control.models(profile).map(({ model }) => ({ provider, model, profile }));

/** All that a bot can be kept to, each with what stands in its way now. */
export function agentsOf(r: Reader, o: AgentParts, space: string): AgentChoice[] {
  const control = o.control();
  const names = signInNames(r);
  return control.profiles().map((p): AgentChoice => {
    const vendor = o.facts()?.vendorOf(p.profile);
    const out = signInOut(control, p) ?? (p.state === 'sign_in_lost' ? REASONS.auth : null);
    const not =
      out !== null
        ? { text: capital(out), ...(out === REASONS.auth ? { help: 'sign_in' as const } : {}) }
        : mayBeUsed(control, offeredBy(control, p), space)
          ? undefined
          : { text: `${capital(space)} may not use it yet`, help: 'allow' as const };
    return {
      ...{ profile: p.profile, name: names.get(p.profile) ?? vendor?.name ?? p.provider },
      ...{ vendor: vendor?.id ?? p.provider, vendorName: vendor?.name ?? capital(p.provider) },
      paid: p.kind === 'plan_login' ? 'plan' : 'use',
      ...(not === undefined ? {} : { not }),
    };
  });
}

/** What a bot works with, and the sentence that says so. */
export function botAgent(r: Reader, o: AgentParts, bot: string): BotAgent {
  const own = o.roster()?.find(r, bot)?.file?.model;
  const routing: Routing = own === undefined ? {} : routingOf(own);
  const { only, elsewhere, efficient } = routing;
  return {
    ...(only === undefined ? {} : { only }),
    ...{ elsewhere: elsewhere === true, efficient: efficient === true },
    words: routingWords(r, o, routing),
  };
}
function routingWords(r: Reader, o: AgentParts, { only, elsewhere, efficient }: Routing): string {
  const ref = only === undefined ? null : modelOf(only);
  const who =
    only === undefined
      ? 'Any agent that you allow can answer.'
      : `Only ${ref === null ? '' : `${shownName(o.facts()?.all() ?? [], ref)} of `}${agentName(r, o, only.profile)} answers${
          elsewhere === true ? ', and others when it cannot' : ''
        }.`;
  // One model alone has no smaller one beside it.
  return efficient === true && ref === null ? `${who} Small work goes to a small model.` : who;
}

/** Why a model cannot be chosen for a bot that is kept to an agent. Null: it can. */
export function notOfAgent(r: Reader, o: AgentParts, bot: string, refs: readonly ModelRef[]): string | null {
  const own = o.roster()?.find(r, bot)?.file?.model;
  if (own?.only === undefined || own.elsewhere === true) return null;
  const { only } = own;
  const provider = o
    .control()
    .profiles()
    .find((p) => p.profile === only.profile)?.provider;
  const one = modelOf(only);
  const isOf = (ref: ModelRef): boolean =>
    (ref.profile === undefined ? ref.provider === provider : ref.profile === only.profile) &&
    (one === null || sameModel(one, ref));
  const stray = refs.find((ref) => !isOf(ref));
  return stray === undefined
    ? null
    : `this bot uses only ${agentName(r, o, only.profile)}, so ${stray.model} cannot be chosen for it: choose another agent for the bot first`;
}

/** Refuses what would leave the bot without anybody. What only cannot be used now can be chosen all the same. */
export function checkRouting(r: Reader, o: AgentParts, bot: string, { only }: Pick<Routing, 'only'>): void {
  const spaces = o.roster()?.find(r, bot)?.rights.spaces;
  if (spaces === undefined) throw new XinuError('not_found', 'there is no such bot', { bot });
  if (only !== undefined) checkOnly(r, o, only, spaces);
}
export function checkOnly(r: Reader, o: AgentParts, only: Only, spaces: readonly string[]): void {
  const control = o.control();
  const state = control.profiles().find((p) => p.profile === only.profile);
  const wrong = (why: string): never => {
    throw new XinuError('invalid_argument', why, { field: 'only' });
  };
  if (state === undefined) return wrong('there is no such sign-in');
  const name = agentName(r, o, only.profile);
  const out = signInOut(control, state);
  // The door of its plan is shut on this daemon (R-714), and no sign-in and no time opens it.
  if (out !== null && ![REASONS.auth, REASONS.paused, NO_MODELS].includes(out))
    throw new XinuError('unsupported', `${name} ${out}`, { profile: only.profile });
  const offered = offeredBy(control, state);
  const one = modelOf(only);
  if (one === null && only.model !== undefined) return wrong('a model is named with its provider');
  if (one !== null && offered.length > 0 && !offered.some((ref) => sameModel(ref, one)))
    return wrong(`${name} does not offer ${one.model}`);
  const refs = one === null ? offered : [one];
  if (refs.length > 0 && !spaces.some((space) => mayBeUsed(control, refs, space)))
    throw new XinuError(
      'provider_not_allowed',
      `${capital(listed(spaces))} may not use ${one === null ? name : `${one.model} of ${name}`} yet`,
      { spaces: [...spaces] },
    );
}
