import type { Json } from '@xinu/proto';
import type { Roster } from '../bots/roster.ts';
import type { Reader } from '../engine/rows.ts';
import { isFirstContact } from '../policy/correspondents.ts';
import type { Clock } from '../ports.ts';
import { isAmong, sameHandle } from './addresses.ts';
import type { VoiceBook } from './book.ts';
import { flagged } from './drafts.ts';
import { ownOf } from './exemplars.ts';
import { targetBuilder } from './ports.ts';
import { firstName } from './prompt.ts';
import { ownerWords } from './relations.ts';
import { resolveVoice } from './resolve.ts';
import type { Account, Draft, DraftContext, MapRow, Recipient, Resolved, SamePerson } from './types.ts';
import { type Named, whoGets } from './who.ts';
import { without } from './without.ts';

export interface PlacingParts {
  clock: Clock;
  book: VoiceBook;
  roster: () => Pick<Roster, 'find'>;
}
export interface Placed {
  recipients: Recipient[];
  same: SamePerson | null;
  resolved: Resolved;
  threadAudience: string | null;
}
/** What the owner chose for one thread, and the people that they chose it for. */
export interface Chosen {
  audience: string;
  recipients: readonly Pick<Recipient, 'handle'>[];
}
export const chosenFor = (d: Draft): Chosen | null =>
  d.threadAudience === null ? null : { audience: d.threadAudience, recipients: d.context.recipients };
export const areSame = (
  a: readonly Pick<Recipient, 'handle'>[],
  b: readonly Pick<Recipient, 'handle'>[],
): boolean => a.length === b.length && a.every((x) => b.some((y) => sameHandle(x.handle, y.handle)));
type Where = { space: string; bot: string; channel: string; account: Account; threadAudience: string | null };

/** The people a message is for, and the voice that follows from them. */
export class Placing {
  readonly #o: PlacingParts;
  constructor(o: PlacingParts) {
    this.#o = o;
  }

  #overrides(r: Reader, bot: string): readonly MapRow[] {
    return this.#o.roster().find(r, bot)?.file?.voices ?? [];
  }
  voiceFor(r: Reader, at: Omit<Where, 'account'>, to: readonly Recipient[]): Resolved {
    const { space, bot, channel, threadAudience } = at;
    const ctx = { space, overrides: this.#overrides(r, bot), set: this.#o.book.voices(r) };
    return resolveVoice(ctx, channel, to, threadAudience ?? undefined);
  }
  /** `chosen` holds for as long as the people are the same. */
  find(
    r: Reader,
    /** `thread`: who takes part in the conversation that is answered. */
    at: Omit<Where, 'threadAudience'> & {
      thread?: readonly string[] | undefined;
      /** Addresses that the owner has chosen or left on a card. */
      tapped?: readonly string[];
    },
    to: readonly Named[],
    runId: string,
    chosen: Chosen | null,
  ): Placed {
    const { space, account } = at;
    const builder = targetBuilder(account.kind);
    const { recipients, same } = whoGets(r, {
      ...{ space, to, account, audiences: this.#o.book.voices(r).audiences, said: ownerWords(r, runId) },
      fits: (handle) => builder?.fits?.(handle) ?? true,
      ...{ thread: at.thread ?? [], tapped: at.tapped ?? [], now: this.#o.clock.now() },
    });
    const threadAudience = chosen !== null && areSame(recipients, chosen.recipients) ? chosen.audience : null;
    const resolved = this.voiceFor(r, { ...at, threadAudience }, recipients);
    return { recipients, same, resolved, threadAudience };
  }

  /**
   * The draft with other people, or with other words of who they are: its voice, the reason and the flags that hang on
   * them. A text that the owner has not touched is out of date when the voice is another one, and is written again.
   */
  again(r: Reader, d: Draft, recipients: Recipient[], same: SamePerson | null): Draft {
    const resolved = this.voiceFor(r, d, recipients);
    const voice = this.#o.book.voices(r).voices.get(resolved.voice);
    const rest = without(d.context, 'samePerson', 'stale');
    const isOther = d.voice !== resolved.voice;
    const context: DraftContext = {
      ...{ ...rest, recipients, accepted: voice === undefined ? 0 : ownOf(voice).length },
      ...(same === null ? {} : { samePerson: same }),
      ...((isOther || d.context.stale === true) && rest.untouched ? { stale: true as const } : {}),
    };
    return {
      ...{ ...d, voice: resolved.voice, voiceVersion: voice?.version ?? 0, voiceReason: resolved.reasonText },
      context: withPeople(r, d.accountId, context, d.target, resolved),
    };
  }
}

/** The one room to which a target goes, whoever is in it. Null: it goes to people. */
export function roomOf(target: Json): string | null {
  const room =
    typeof target === 'object' && target !== null && !Array.isArray(target) ? target['conversation'] : null;
  return typeof room === 'string' ? room : null;
}
/** The addresses by which a send is remembered: those of the people, or the room that all of them are in. */
function rememberedAs(target: Json, recipients: readonly Recipient[]): string[] {
  const room = roomOf(target);
  return room === null ? recipients.map((p) => p.handle) : [room];
}

/** The flags that follow from who gets it. */
export function withPeople(
  r: Reader,
  account: string,
  c: DraftContext,
  target: Json,
  resolved: Pick<Resolved, 'flags'>,
): DraftContext {
  const isNew = rememberedAs(target, c.recipients).some((h) => isFirstContact(r, account, h, c.wrote ?? []));
  const same = c.samePerson;
  // Who it is, the owner may have said since.
  const strange = (c.outside ?? []).filter((h) =>
    c.recipients.some((p) => p.entity === undefined && sameHandle(p.handle, h)),
  );
  const elsewhere = c.answersTo ?? [];
  const readers = c.recipients.map((p) => p.handle);
  const chosen = elsewhere.filter((h) => isAmong(readers, h));
  // Of several the owner reads which of them get it, and not that one does.
  const goes =
    chosen.length === 0
      ? 'This draft does not go there.'
      : elsewhere.length === 1
        ? 'This draft goes there.'
        : `This draft goes to ${chosen.join(' and ')}.`;
  return (
    [
      ['unknown_audience', resolved.flags.includes('unknown_audience')],
      ['first_contact', isNew],
      [
        'same_person',
        same !== undefined,
        same === undefined
          ? undefined
          : `Is this the ${firstName(same.name) ?? same.name} you know? ${
              same.known === ''
                ? `No address of ${same.name} is known yet`
                : `${same.name} is known by ${same.known}`
            }`,
      ],
      [
        'answers_elsewhere',
        elsewhere.length > 0,
        `This message asks for answers to ${elsewhere.join(', ')}, which is not who wrote it. ${goes}`,
      ],
      [
        'from_outside',
        strange.length > 0,
        `You have not named ${strange.join(' or ')}, and nobody you know has that address. It was taken from a text from outside.`,
      ],
    ] as const
  ).reduce((all, [flag, on, text]) => flagged(all, flag, on, text), c);
}
