import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Handle, parseHandle } from '../connectors/shared/handles.ts';
import { handleOf } from '../policy/case.ts';

/** An address of somebody as others see it. */
export interface KnownHandle extends Handle {
  /** The card that it came from has it no more. Whoever writes from it is known, and nobody is written to there unasked. */
  old?: true;
}
/** The same as it is kept, with where it came from. */
export interface Entry extends Handle {
  /** The cards that have it now, see `cardRef`. */
  from?: string[];
  /** The cards that had it once. */
  had?: string[];
  /** It was known before any card named it, or the owner has said it. */
  said?: true;
  /** It came when several records were one already, so it tells nothing of which of them had it. */
  late?: true;
  /**
   * The owner has said that it is theirs; `who`: only who the one is that has it, so the address comes from elsewhere. `said`
   * holds for what was known before any card as well.
   */
  given?: true | 'who';
}
/** A card whose account was forgotten. That it had let go of the address holds on, and nobody has the address for that. */
const NOBODYS = '-';

/** One card of one address book. Its own name can hold an address, so only the account can be read here. */
export const cardRef = (account: string, card: string): string =>
  `${account}/${sha256Hex(card).slice(0, 16)}`;

/** The address that somebody wrote down without saying of which kind it is. */
export function handleFrom(value: string): Handle {
  const parsed = value.includes('@') ? parseHandle('email', value) : parseHandle('phone', value);
  if (parsed !== null) return parsed;
  const kind = /^[UW][A-Z0-9]{5,}$/.test(value)
    ? 'slack_user'
    : /^[CDG][A-Z0-9]{5,}$/.test(value)
      ? 'slack_conversation'
      : 'text_chat';
  return { kind, value: value.trim() };
}
const KINDS: readonly string[] = ['email', 'phone', 'slack_user', 'slack_conversation', 'text_chat'];
const refsIn = (v: Json | undefined): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];

/** An entry of `entities.handles` is the address itself, or an object with more about it. */
function entryIn(entry: Json): Entry | null {
  if (typeof entry === 'string') return entry === '' ? null : handleFrom(entry);
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
  const value = entry['value'] ?? entry['handle'];
  if (typeof value !== 'string' || value === '') return null;
  const { kind, accountId } = entry;
  const base = typeof kind === 'string' && KINDS.includes(kind) ? { kind, value } : handleFrom(value);
  return withFrom(
    {
      ...(base as Handle),
      ...(typeof accountId === 'string' ? { accountId } : {}),
      ...(entry['late'] === true ? { late: true as const } : {}),
      ...(entry['given'] === true || entry['given'] === 'who' ? { given: entry['given'] } : {}),
    },
    { from: refsIn(entry['from']), had: refsIn(entry['had']), isSaid: entry['said'] === true },
  );
}
function withFrom(
  { kind, value, accountId, late, given }: Entry,
  o: { from: readonly string[]; had: readonly string[]; isSaid: boolean },
): Entry {
  const from = [...new Set(o.from)];
  const had = [...new Set(o.had)].filter((x) => !from.includes(x));
  return {
    ...{ kind, value },
    ...(accountId === undefined ? {} : { accountId }),
    ...(from.length === 0 ? {} : { from }),
    ...(had.length === 0 ? {} : { had }),
    // Where no card is named there is nothing to tell it from.
    ...(o.isSaid && from.length + had.length > 0 ? { said: true as const } : {}),
    ...(late === undefined ? {} : { late }),
    ...(given === undefined ? {} : { given }),
  };
}
export function lateOf(e: Entry, isLate: boolean): Entry {
  if (isLate) return { ...e, late: true };
  const own = { ...e };
  delete own.late;
  return own;
}
const detailsOf = (e: Entry): { from: string[]; had: string[]; isSaid: boolean } => ({
  ...{ from: e.from ?? [], had: e.had ?? [] },
  isSaid: e.said === true || (e.from ?? e.had) === undefined,
});

/** A row in another form names nobody, and a purge takes it whole. */
export function entriesIn(json: unknown): Entry[] {
  const all = JSON.parse(String(json)) as Json;
  return Array.isArray(all) ? all.flatMap((x) => entryIn(x) ?? []) : [];
}
export const textOfEntries = (all: readonly Entry[]): string =>
  JSON.stringify(
    all.map((e) => {
      const { kind, value } = e;
      const isPlain = (kind === 'email' || kind === 'phone') && Object.keys(e).length === 2;
      return isPlain ? value : e;
    }),
  );
export const knownIn = ({ kind, value, accountId, from, had }: Entry): KnownHandle => ({
  ...{ kind, value },
  ...(accountId === undefined ? {} : { accountId }),
  ...(from === undefined && had !== undefined ? { old: true as const } : {}),
});

export const isSame = (a: Handle, b: Handle): boolean =>
  handleOf(a.value) === handleOf(b.value) &&
  (a.accountId === undefined || b.accountId === undefined || a.accountId === b.accountId);
export const isAmong = (all: readonly Handle[], h: Handle): boolean => all.some((x) => isSame(x, h));
export const without = <T extends Handle>(all: readonly T[], some: readonly Handle[]): T[] =>
  all.filter((h) => !isAmong(some, h));

// -- What a card says, and what it says no more

/** `card` has these addresses now. */
export const heldBy = (all: readonly Entry[], card: string, given: readonly Handle[]): Entry[] =>
  all.map((e) => {
    const d = detailsOf(e);
    return isAmong(given, e) ? withFrom(e, { ...d, from: [...d.from, card] }) : e;
  });
/** `card` has no others than these any more. */
export const letGoBy = (all: readonly Entry[], card: string, given: readonly Handle[]): Entry[] =>
  all.map((e) => {
    if (e.from?.includes(card) !== true || isAmong(given, e)) return e;
    const d = detailsOf(e);
    return withFrom(e, { ...d, from: d.from.filter((x) => x !== card), had: [...d.had, card] });
  });
/** The owner gives this address, so it holds whatever a card says of it. */
export const saidOf = (all: readonly Entry[], h: Handle): Entry[] =>
  all.map((e) =>
    isSame(e, h) ? { ...withFrom(e, { from: e.from ?? [], had: [], isSaid: true }), given: true } : e,
  );
/** The owner has said who has this address. */
export const heldFor = (all: readonly Entry[], h: Handle): Entry[] =>
  all.map((e) => (isSame(e, h) && e.given === undefined ? { ...e, given: 'who' as const } : e));
/** Those of both, each address once. */
export const joined = (into: readonly Entry[], from: readonly Entry[]): Entry[] => [
  ...into.map((e) => {
    const others = from.filter((x) => isSame(x, e));
    if (others.length === 0) return e;
    const all = [e, ...others].map(detailsOf);
    const words = [e, ...others].flatMap((x) => x.given ?? []);
    const [word] = words.includes(true) ? [true as const] : words;
    return withFrom(word === undefined ? e : { ...e, given: word }, {
      ...{ from: all.flatMap((x) => x.from), had: all.flatMap((x) => x.had) },
      isSaid: all.some((x) => x.isSaid),
    });
  }),
  ...without(from, into),
];
/** These accounts are forgotten: an address that only they had goes with them. */
export function forgotten(all: readonly Entry[], accounts: readonly string[]): Entry[] {
  const isTheirs = (ref: string): boolean => accounts.some((id) => ref.startsWith(`${id}/`));
  return all.flatMap((e) => {
    const d = detailsOf(e);
    if (![...d.from, ...d.had].some(isTheirs)) return [e];
    const from = d.from.filter((x) => !isTheirs(x));
    const others = d.had.filter((x) => !isTheirs(x) && x !== NOBODYS);
    if (!d.isSaid && from.length + others.length === 0) return [];
    return [withFrom(e, { ...d, from, had: others.length < d.had.length ? [...others, NOBODYS] : others })];
  });
}
/** The address books whose cards have one of these, or had it. */
export const accountsOf = (all: readonly Entry[]): string[] => [
  ...new Set(
    all.flatMap((e) => [...(e.from ?? []), ...(e.had ?? [])].filter((ref) => ref !== NOBODYS).map(bookOf)),
  ),
];
const bookOf = (ref: string): string => ref.slice(0, ref.indexOf('/'));
/** Whether a card has it or had it. Without one it is the word of whoever made the row. */
export const isOfCard = (e: Entry): boolean => (e.from ?? e.had) !== undefined;
/** The cards of an account that some of these came from. */
export const cardsOf = (all: readonly Entry[], account: string): string[] =>
  all.flatMap((e) => (e.from ?? []).filter((ref) => ref.startsWith(`${account}/`)));
