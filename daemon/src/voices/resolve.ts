import { SPACE_NAMES } from '../bots/names.ts';
import {
  type Channel,
  type KnownBy,
  type MapRow,
  REGISTERS,
  type Recipient,
  type Register,
  type Resolved,
  type VoiceSet,
} from './types.ts';
import { without } from './without.ts';

/** What the choice of a voice needs beside the people. */
export interface VoiceContext {
  space: string;
  /** `voices[]` of the bot. */
  overrides: readonly MapRow[];
  set: Pick<VoiceSet, 'audiences' | 'voices'>;
}

const rank = (r: Register): number => REGISTERS.indexOf(r);
/** An exact channel counts before `*`. */
function rowFor(rows: readonly MapRow[], space: string, channel: Channel, audience: string): string | null {
  const fit = rows.filter((r) => r.space === space && r.audience === audience);
  return (fit.find((r) => r.channel === channel) ?? fit.find((r) => r.channel === '*'))?.voice ?? null;
}
const HOW: Readonly<Record<KnownBy, string>> = {
  ...{ confirmed: '', suggested: ', as it seems', fact: ', as you once said', said: ', from what you said' },
  ...{ before: ', as in the message before', guess: ', if I understood you right' },
  domain: ', by the address',
};
const words = (slug: string): string => slug.replaceAll(/[-_]/g, ' ');

/** Who the owner may take somebody for in a space. */
export const audiencesIn = (set: Pick<VoiceSet, 'audiences'>, space: string): string[] =>
  set.audiences.audiences
    .map((a) => a.slug)
    .filter((slug) => set.audiences.map.some((m) => m.space === space && m.audience === slug));

/**
 * The voice for these people (R-050). Each is resolved alone: what was chosen for this thread, what is pinned to the
 * person, what the bot has of its own, what the space says, its neutral voice. The most formal of them is used for all.
 */
export function resolveVoice(
  ctx: VoiceContext,
  channel: Channel,
  to: readonly Recipient[],
  threadAudience?: string,
): Resolved {
  const { space, set, overrides } = ctx;
  /** Never a voice of the other space, whoever names it. */
  const here = (name: string | null | undefined): string | null => {
    const voice = name == null ? undefined : set.voices.get(name);
    return voice !== undefined && (voice.space ?? space) === space ? voice.slug : null;
  };
  const neutral = set.audiences.defaults[space] ?? '';
  const mapped = (audience: string): { voice: string; reason: Resolved['reason'] } | null => {
    const own = here(rowFor(overrides, space, channel, audience));
    if (own !== null) return { voice: own, reason: 'bot_override' };
    const voice = here(rowFor(set.audiences.map, space, channel, audience));
    return voice === null ? null : { voice, reason: 'space_map' };
  };
  const place = `${SPACE_NAMES[space] ?? space} ${channel}`;
  const each = to.map((r) => {
    const base = {
      handle: r.handle,
      ...(r.entity === undefined ? {} : { entity: r.entity }),
      ...(r.audience === undefined ? {} : { audience: r.audience }),
    };
    const chosen = threadAudience === undefined ? null : mapped(threadAudience);
    if (chosen !== null && threadAudience !== undefined)
      return {
        ...{ ...base, audience: threadAudience, voice: chosen.voice, reason: 'thread' as const },
        text: `${words(threadAudience)}, chosen for this thread`,
      };
    const pinned = here(r.pin);
    if (pinned !== null)
      return { ...base, voice: pinned, reason: 'pinned' as const, text: 'pinned to this person' };
    const found = r.audience === undefined ? null : mapped(r.audience);
    if (found !== null && r.audience !== undefined) {
      const by = found.reason === 'bot_override' ? ', as this bot has it' : '';
      const how = HOW[r.knownBy ?? 'confirmed'];
      return { ...{ ...base, ...found }, text: `${words(r.audience)} in ${place}${by}${how}` };
    }
    const text =
      r.audience === undefined
        ? 'no audience set'
        : `no voice for ${words(r.audience)} in ${SPACE_NAMES[space] ?? space}`;
    return { ...base, voice: neutral, reason: 'neutral' as const, text };
  });
  const registerOf = (voice: string): Register => set.voices.get(voice)?.register ?? 'neutral';
  const [first, ...others] = each;
  const most = others.reduce(
    (a, b) => (a !== undefined && rank(registerOf(a.voice)) <= rank(registerOf(b.voice)) ? a : b),
    first,
  );
  const voice = most?.voice ?? neutral;
  const isUnknown =
    threadAudience === undefined && to.some((r) => r.audience === undefined && r.pin === undefined);
  const spread = new Set(each.map((e) => e.voice)).size > 1;
  return {
    ...{ voice, register: registerOf(voice), reason: most?.reason ?? 'neutral' },
    reasonText: spread
      ? `most formal of ${each.length}: ${most?.text ?? ''}`
      : (most?.text ?? 'no audience set'),
    mostFormalOf: each.length,
    flags: isUnknown ? ['unknown_audience'] : [],
    each: each.map((e) => without(e, 'text')),
  };
}
