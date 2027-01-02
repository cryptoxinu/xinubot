import type { Only, Routing } from '../bots/bot-file.ts';
import { planDoors } from '../models/plan-door.ts';
import type { ModelControl, ModelRef, ProfileState, Skipped } from '../models/types.ts';
import { REASONS, reasonOf, sameModel } from './labels.ts';
import { AUTOMATIC, type Layer, type Role, type Within } from './types.ts';

// A bot that the owner keeps to one sign-in, or to one model of it (R-736). It holds for every role and every way in
// which a model is found for that bot; only what the owner names for one message goes past it.

export const modelOf = ({ profile, provider, model }: Only): ModelRef | null =>
  provider === undefined || model === undefined ? null : { provider, model, profile };

/** Whether a model is the one, or of the sign-in, that the bot is kept to. */
export function isWithin(only: Only, ref: ModelRef): boolean {
  const own = modelOf(only);
  return ref.profile === only.profile && (own === null || sameModel(own, ref));
}

/** One without a sign-in is meant through that of the bot, where that is at the same provider. */
export const through = (only: Only, provider: string | undefined, ref: ModelRef): ModelRef =>
  ref.profile === undefined && ref.provider === provider ? { ...ref, profile: only.profile } : ref;

/**
 * What is left of the choices for a bot. What is wider than a message says only which of the models of its own sign-in
 * it is, and with none of them named the task decides among those. `provider`: that of the sign-in, when it is there.
 */
export function keptTo(
  layers: readonly Layer[],
  routing: Routing & { only: Only },
  role: Role,
  provider: string | undefined,
): Layer[] {
  const { only, elsewhere } = routing;
  const own = modelOf(only);
  const within: Within = { only, ...(elsewhere === true ? { goesOn: true as const } : {}) };
  const isNamed = (l: Layer): boolean => l.from === 'message' && l.choice.mode !== 'automatic';
  const named = role === 'talk' ? layers.filter(isNamed) : [];
  const inside = layers.flatMap((l): Layer[] => {
    if (named.includes(l)) return [];
    if (l.choice.mode === 'automatic') return own === null ? [{ ...l, within }] : [];
    const refs = l.choice.refs
      .map((ref) => through(only, provider, ref))
      .filter((ref) => isWithin(only, ref));
    return refs.length === 0 ? [] : [{ ...l, choice: { ...l.choice, refs }, within }];
  });
  const last: Layer = {
    ...{ from: 'bot', role, within },
    choice: own === null ? AUTOMATIC : { refs: [own], mode: 'fixed' },
  };
  // Other roles without a choice of their own ask that of the talk, which always ends so.
  const kept = role === 'talk' ? [...named, ...inside, last] : inside;
  // Once the owner has said so, what would have answered without all this stands behind it.
  return elsewhere === true ? [...kept, ...layers.filter((l) => !named.includes(l))] : kept;
}

export const NO_MODELS = 'offers no model now';
/** What stands in the way of a sign-in as a whole. Null: nothing that is known of it. */
export function signInOut(control: ModelControl, p: ProfileState | undefined): string | null {
  if (p === undefined) return 'is not connected any more';
  if (p.state === 'paused') return REASONS.paused;
  const door = p.runtime === undefined ? undefined : planDoors.get(p.runtime);
  if (p.runtime !== undefined && door?.program().step !== 'ready') return 'cannot be used on this daemon now';
  const step = door?.signIn(p.profile).step;
  // One that was turned down is tried again after a while, as only a good answer shows that it works.
  const isLost = p.state === 'sign_in_lost' && !p.usable;
  if (isLost || (step !== undefined && step !== 'signed_in')) return REASONS.auth;
  return control.models(p.profile).length === 0 ? NO_MODELS : null;
}

/** The reason that the most of these models share, for a sentence about all of them. */
export function sharedReason(skipped: readonly (Skipped | undefined)[]): Skipped | null {
  const [first] = skipped;
  return first !== undefined && skipped.every((s) => s !== undefined) ? first : null;
}
export const outOf = (s: Skipped): string =>
  s.why === 'policy' ? 'may not be used in this space' : reasonOf(s);

/** What an answer needs that not every model can give. */
export type Need = 'picture' | 'vault' | 'length';
/** What a model does that gives it, behind "one that". */
const GIVES: Readonly<Record<Need, string>> = {
  picture: 'can see the picture',
  vault: 'is given what the vault holds, which this talk goes on with',
  length: 'can hold a talk as long as this one',
};
export const SEES_NOT = 'cannot see the picture';
export const NOT_OF_ITS_AGENT = 'is not of the agent that this bot is kept to';
/** Of an agent, behind its name. */
export const hasNone = (need: Need): string => `has no model that ${GIVES[need]}`;
export const noneThat = (need: Need): string =>
  `Automatic may take no model here that ${GIVES[need]}. Nobody else was asked. Choose a model for this chat, or begin a new one.`;

export const NEEDS_LEAVE =
  'works on a plan, and nothing that you have signed lets this work use it without you';
/** The one sentence when a bot that is kept to an agent has nobody. Nobody else was asked, and it says what helps. */
export const keptWords = (name: string, reason: string, back = ''): string =>
  `This bot uses only ${name}, which ${reason}.${back} Nobody else was asked. Set that right under Models, or choose another agent for this bot.`;
/** The same for an agent that the owner named in a message. */
export const namedWords = (name: string, reason: string, back = ''): string =>
  `You asked for ${name}, which ${reason}.${back} Nobody else was asked. Send it again without the name, or name another.`;
