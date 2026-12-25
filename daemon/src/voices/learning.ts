import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { ProposalDraft, Proposals } from '../bots/proposals.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { VoiceBook } from './book.ts';
import { ENOUGH_EXEMPLARS } from './grant-may-send.ts';
import { ownOf } from './exemplars.ts';
import { changesOf, inCard, measured } from './habits.ts';
import { habitsOf, takenOut } from './lessons.ts';
import { cardPath } from './load.ts';
import { sameHandle } from './relations.ts';
import type { StoredStyleEvents } from './style-events.ts';
import type { Features, Voice } from './types.ts';

/** So many different drafts must show the same before it is offered for the card. */
const AGREE = 3;
const LOOKS_BACK = 30 * 86_400_000;

/** What a `voice_rule` puts into a voice. */
export interface VoiceRule {
  voice: string;
  /** As the card writes them. */
  features?: Record<string, Json>;
  banned?: string[];
  corrections?: string[];
}
export interface LearningParts {
  clock: Clock;
  store: () => Store;
  book: VoiceBook;
  styles: StoredStyleEvents;
  proposals: () => Proposals;
}

/** What three drafts or more agree on, as a change of the card. The next drafts follow single edits without it. */
export async function learn(o: LearningParts): Promise<string[]> {
  const { voices } = o.store().readTx((r) => o.book.voices(r));
  const made: string[] = [];
  for (const voice of voices.values()) {
    const edits = await o.styles.edits(voice.slug, o.clock.now() - LOOKS_BACK);
    if (edits.length < AGREE) continue;
    const rule = agreed(voice, edits);
    if (rule === null) continue;
    const { change, events } = rule;
    const id = o.store().tx((t) =>
      offer(t, o.proposals(), voice, change, {
        ...{ events, why: `You made the same change in ${events.length} drafts` },
        tainted: edits.some((e) => e.tainted && events.includes(e.id)),
      }),
    );
    if (id !== null) made.push(id);
  }
  return made;
}

export interface Edit {
  id: string;
  draft: string;
  final: string;
  /** Who gets it, as in `Correction`. */
  handles: readonly string[];
  tainted: boolean;
}
export function agreed(voice: Voice, edits: readonly Edit[]): { change: VoiceRule; events: string[] } | null {
  const events = new Set<string>();
  const phrases = new Map<string, string[]>();
  const habits = new Map<string, Map<string, string[]>>();
  const add = <K>(m: Map<K, string[]>, key: K, id: string): void =>
    void m.set(key, [...(m.get(key) ?? []), id]);
  for (const e of edits) {
    for (const phrase of new Set(takenOut(e))) add(phrases, phrase, e.id);
    const changed = habitsOf(e);
    const card = inCard({ ...voice.features, ...changed });
    for (const key of Object.keys(changed)) {
      const name = KEY[key as keyof Features] ?? key;
      const values = habits.get(name) ?? new Map<string, string[]>();
      add(values, JSON.stringify(card[name]), e.id);
      habits.set(name, values);
    }
  }
  const banned = [...phrases].flatMap(([phrase, ids]) => {
    if (ids.length < AGREE || voice.banned.includes(phrase)) return [];
    ids.forEach((id) => events.add(id));
    return [phrase];
  });
  const before = inCard(voice.features);
  const features = Object.fromEntries(
    [...habits].flatMap(([name, values]): [string, Json][] => {
      const [only, ...others] = [...values];
      // Edits that go two ways are no habit.
      if (only === undefined || others.length > 0 || only[1].length < AGREE) return [];
      if (JSON.stringify(before[name]) === only[0]) return [];
      if (OF_A_PERSON.has(name) && !areApart(edits.filter((e) => only[1].includes(e.id)))) return [];
      only[1].forEach((id) => events.add(id));
      return [[name, JSON.parse(only[0]) as Json]];
    }),
  );
  if (banned.length === 0 && Object.keys(features).length === 0) return null;
  return {
    change: {
      voice: voice.slug,
      ...(Object.keys(features).length === 0 ? {} : { features }),
      ...(banned.length === 0 ? {} : { banned }),
    },
    events: [...events],
  };
}
/** What one says to somebody and not to everybody: "Love you" three times to one person is no habit of a voice. */
const OF_A_PERSON: ReadonlySet<string> = new Set(['greeting', 'sign_off']);
/** They went to people of whom one got the first and not the second. Nobody can tell that of a draft that has moved. */
const areApart = (edits: readonly Edit[]): boolean => {
  const known = edits.filter((e) => e.handles.length > 0);
  return known.some((a) =>
    known.some((b) => !a.handles.some((h) => b.handles.some((x) => sameHandle(x, h)))),
  );
};
const KEY: Partial<Record<keyof Features, string>> = { signOff: 'sign_off', endStop: 'end_stop' };

/** Once a voice has five texts of the owner, its card says how they write and not what we guessed (rule 23). */
export function offerMeasured(
  t: Tx,
  o: Pick<LearningParts, 'book' | 'proposals'>,
  slug: string,
): string | null {
  const voice = o.book.voices(t).voices.get(slug);
  if (voice === undefined) return null;
  const own = ownOf(voice);
  if (own.length < ENOUGH_EXEMPLARS) return null;
  const now = measured(voice.features, own);
  const card = inCard(now);
  const changed = changesOf(voice.features, now);
  if (changed.length === 0) return null;
  // The one that waits was measured from fewer.
  for (const id of waiting(t, slug, 'measured')) o.proposals().lapse(t, id);
  const features = Object.fromEntries(changed.map(({ key }) => [key, card[key] as Json]));
  return offer(
    t,
    o.proposals(),
    voice,
    { voice: slug, features },
    {
      ...{ measured: true, why: `Measured from ${own.length} of your own messages`, tainted: false },
    },
  );
}
const waiting = (r: Reader, voice: string, field: string): string[] =>
  r
    .prepare(
      `SELECT id FROM proposals WHERE kind = 'voice_rule' AND state = 'open' AND change ->> 'voice' = ?1
         AND json_extract(source, '$.' || ?2) IS NOT NULL`,
    )
    .all([voice, field])
    .map((p) => String(p['id']));

/** Null when the owner has said no to the same before. */
function offer(
  t: Tx,
  proposals: Proposals,
  voice: Voice,
  change: VoiceRule,
  { tainted, ...source }: JsonObject & { why: string; tainted: boolean },
): string | null {
  const before = inCard(voice.features);
  const said = (v: unknown): string =>
    Array.isArray(v) ? (v.length === 0 ? 'none' : v.join(', ')) : String(v);
  const lines = [
    ...Object.entries(change.features ?? {}).map(([key, v]) =>
      `${key.replaceAll('_', ' ')}: ${said(before[key])} becomes ${said(v)}`.replaceAll('\n', ' / '),
    ),
    ...(change.banned ?? []).map((p) => `never "${p}"`),
    ...(change.corrections ?? []),
  ];
  const labels: Labels = {
    ...{ spaces: voice.space === null ? [] : [voice.space], private: true, untrusted: tainted },
    privateSources: [`voice:${voice.slug}`],
  };
  const draft: ProposalDraft = {
    ...{ kind: 'voice_rule', target: cardPath(voice.slug), diff: `${source.why}.\n${lines.join('\n')}\n` },
    // It waits in the list alone: the drafts follow the owner's edits already, and nobody has to be asked.
    ...{ spaces: [], origin: 'system', tainted, labels, source: { ...source, voice: voice.slug } },
    ...{ change: change as unknown as Json, oneLine: `The voice "${voice.name}": ${lines.join('; ')}` },
  };
  try {
    return t.savepoint(() => proposals.queue(t, draft));
  } catch (e) {
    if (e instanceof XinuError && e.details?.['reason'] === 'rejected_before') return null;
    throw e;
  }
}
