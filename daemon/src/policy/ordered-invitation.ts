import { isReserved } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Reader } from '../engine/rows.ts';
import { meaning } from '../reminders/meaning.ts';
import { halfWord, tokensOf } from '../reminders/words.ts';
import { isAmong, namesHandle, sameHandle } from '../voices/addresses.ts';
import { type Person, namedLike, peopleOf } from '../voices/relations.ts';
import type { Case } from './case.ts';
import { isKnown } from './correspondents.ts';
import { type Span, isWholeThing } from './ordered-content.ts';
import { EN, words } from './ordered-lists.ts';
import { type OwnersWords, calledIn, isUsed, saidByOwner } from './ordered-share.ts';
import {
  folded,
  isKept,
  keepsWording,
  placeOf,
  placeOfAct,
  plain,
  saysNoMore,
  withMarks,
} from './ordered-words.ts';
import type { OrderAsked } from './order-reader.ts';
import { type Invited, invitedRule, partsOfDay } from './registries.ts';
import type { OrderRead } from './types.ts';

// "Put dinner with Sam on Friday at 7 and invite him", typed by the owner, is an order as one for a mail is (R-608, point 4).
// A model says which words are the event, its time, its guests and the wish that they are invited (`order-reader.ts`), and
// that alone counts for nothing. The code here holds each of them against the message and the event:
//
// - the title, the place and the notes are quoted whole, so that no word goes out that the owner has not written, and none of
//   them takes in a word that says when, how or whether (`ordered-content.ts`);
// - the words for the time mean exactly this beginning, by the reader that reminders have, and nothing was said of an end;
// - the message says "invite", and each guest is somebody whom it names and whom the owner knows by one address alone;
// - no word is left over that could make it later, never, perhaps, or about somebody else;
// - nothing was refused since, and nothing has gone out by this order yet.
//
// Whatever fails one of these is one question.

/** The event that is made, where it has guests and code can read all of it. */
export const invitedBy = (c: Case): Invited | null =>
  c.a.effect === 'read' ? null : (invitedRule(c.where)?.(c.a.target) ?? null);

const eventTexts = ({ title, location, notes }: Invited): string[] =>
  [title, location, notes].filter((x) => x !== '');

/** Whether there is anything to ask a model about: the event and an invitation can stand in the newest message at all. */
export function mayBeInvited(c: Case): { said: OwnersWords[]; event: Invited } | null {
  const event = invitedBy(c);
  const said = event === null ? null : saidByOwner(c);
  const newest = said?.at(-1);
  if (event === null || said === null || newest === undefined) return null;
  const text = folded(newest.text);
  const isThere = eventTexts(event).every((x) => text.includes(folded(x)));
  return isThere && INVITE.test(text) ? { said, event } : null;
}

/**
 * The same, as the question to the model. It hears how many guests there are and not who: an address that was looked up for
 * a name is no part of what the owner has said, and code compares it.
 */
export function invitationAsked(c: Case): Pick<OrderAsked, 'said' | 'out' | 'event'> | null {
  const found = mayBeInvited(c);
  if (found === null) return null;
  const { said, event } = found;
  const begins = Temporal.Instant.fromEpochMilliseconds(event.start)
    .toZonedDateTimeISO(ownerZone(c.t))
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' });
  return {
    ...{ said, out: { receivers: [], values: eventTexts(event), ...NO_TOOL } },
    event: { guests: event.guests.length, begins },
  };
}

const NO_TOOL = { fields: [], known: [], isSent: false, says: [] };

/** The order that this event with its guests is, held against the message at this moment. Null: it is none, or it was used. */
export function invitationOf(c: Case): OrderRead | null {
  const { order } = c.a;
  if (order?.time !== 'now') return null;
  const found = mayBeInvited(c);
  const newest = found?.said.at(-1);
  if (found === null || newest === undefined || newest.id !== order.message) return null;
  const { said, event } = found;
  const people = peopleOf(c.t, c.run.space);
  const isOrdered =
    !said.slice(0, -1).some(({ text }) => isReserved(text) || holdsBack(text, order.receivers)) &&
    saysWhatIsMade(order, event) &&
    areTheGuests(c, people, order.receivers, event.guests) &&
    beginsAsSaid(c.t, order.begins ?? [], newest, { start: event.start, space: c.run.space }) &&
    accountsFor(newest.text, order, event, calledIn(c), people) &&
    !isUsed(c, newest);
  return isOrdered ? order : null;
}

// -- The event against the quotations

/** Everything that goes out is quoted, and nothing is quoted beside it. */
function saysWhatIsMade({ content }: OrderRead, event: Invited): boolean {
  const [quoted, made] = [content.map(folded), eventTexts(event).map(folded)];
  return (
    new Set(made).size === made.length &&
    made.length === quoted.length &&
    made.every((x) => x !== '' && quoted.includes(x))
  );
}

/** Each name means one of them, and each of them is named. */
function areTheGuests(
  c: Case,
  people: readonly Person[],
  named: readonly string[],
  guests: readonly string[],
): boolean {
  if (named.length === 0 || named.length !== guests.length) return false;
  const known = people.filter((p) => p.isKnown);
  const meant = named.map((name) => addressOf(c, known, name));
  return (
    meant.every((h) => h !== null && isAmong(guests, h)) &&
    guests.every((g) => meant.some((h) => h !== null && sameHandle(h, g)))
  );
}
/**
 * The one address that a name of the owner's stands for. Null: nobody whom they know is called so, or two are, or the one
 * has two addresses, or none but an old one. An address that they have typed stands for itself, where they know it.
 */
function addressOf(c: Case, people: readonly Person[], name: string): string | null {
  if (name.includes('@')) {
    const isTheirs =
      people.some((p) => isAmong(p.handles, name) && !isAmong(p.old, name)) ||
      c.recipients.some((p) => sameHandle(p.handle, name) && isKnown(c.t, p.account, p.handle)) ||
      c.a.audience?.recipients.some((p) => sameHandle(p.handle, name) && isKnown(c.t, p.account, p.handle));
    return isTheirs === true ? name : null;
  }
  const [one, other] = namedLike(people, name);
  if (one === undefined || other !== undefined) return null;
  const [mail, second] = one.handles.filter((h) => h.includes('@') && !isAmong(one.old, h));
  return mail === undefined || second !== undefined ? null : mail;
}

/**
 * The words mean one time alone, and it is this one. The reader of reminders reads them, as strictly as it does there: an
 * hour has to be said, and one that can be of the morning or the evening needs a word that tells ("dinner", "pm").
 */
function beginsAsSaid(
  r: Reader,
  quoted: readonly string[],
  { text, at }: OwnersWords,
  event: { start: number; space: string },
): boolean {
  const all = tokensOf(quoted.join(' '));
  const zone = ownerZone(r);
  const word = halfWord(tokensOf(text));
  const found = meaning(all, 0, all.length, { now: at, zone, parts: partsOfDay(), space: event.space, word });
  if (found === null || !('at' in found.when)) return false;
  const { bare, readAs, when } = found;
  if (readAs === 'day' || readAs?.startsWith('part:') === true) return false;
  // From seven to eleven the table only guesses.
  if (bare?.why === 'table' && bare.hour >= 7 && bare.hour <= 11) return false;
  // With an offset, or a day and an hour on the owner's clock.
  const begins = /(?:Z|[+-]\d\d:\d\d)$/.test(when.at)
    ? Temporal.Instant.from(when.at).epochMilliseconds
    : Temporal.PlainDateTime.from(when.at).toZonedDateTime(zone).epochMilliseconds;
  return begins === event.start;
}

// -- The quotations against the message

const INVITE = /(?<!\p{L})invit(?:e|ing)(?!\p{L})/iu;
/** What puts something into a calendar. "Move" and "cancel" speak of an event that is there. */
const ACTS = words('put add create make schedule plan set enter note invite');
/** The wish itself: "invite", and behind it "him" or the names. What stands there besides is another wish. */
const WISH = /^invite(?:\s+(?<who>.+?))?(?:\s+(?:too|also|as well|along))?$/isu;
const ONE = words('him her them');
const SEVERAL = words('them both');
/** Between two of the guests. */
const BETWEEN = /^\s*(?:,|,?\s*(?:and|&))\s*$/i;
/** Right before the first of them, so that they are those with whom it is. */
const WITH = /(?<!\p{L})(?:with|to|for)\s+/iu;
/** What an event is put into, and what it is. "Today" is none of these: it is the time, and has to be quoted as that. */
const EMPTY = words('to in into on onto at with for it calendar diary event entry');

// A place or a note needs its own introduction. Otherwise a name left out of the guest list could be
// passed off as another field. The title needs no label, but must come first.
const LOCATION = /(?<!\p{L})(?:at|in|location)\s*:?\s+$/iu;
const NOTES = /(?<!\p{L})(?:with\s+)?notes?\s*:?\s+$/iu;
const ANOTHER_FIELD = /(?:^|[\s,;])(?:at|location|notes?)(?:\s*:|\s+)/iu;
const TO_EVENT = /^\s+to\s+(?:(?:a|an|the)\s+)?$/iu;

/** The complete span covers the marks. A guest named inside ends just before the closing mark. */
interface Title extends Span {
  contentEnd: number;
}

/** Whether the message is these quotations and nothing more that matters. */
function accountsFor(
  message: string,
  order: OrderRead,
  event: Invited,
  bot: readonly string[],
  people: readonly Person[],
): boolean {
  const text = plain(message);
  const quoted = (x: string): string => plain(x).trim();
  const [invites, begins] = [quoted(order.invites ?? ''), (order.begins ?? []).map(quoted)];
  if (!ACTS.has(order.act.toLowerCase()) || begins.length === 0) return false;
  const invite = placeOf(text, invites, []);
  const who = WISH.exec(invites)?.groups?.['who']?.trim();
  if (invite === null || who === undefined) return false;

  const spans: Span[] = [invite];
  const texts: Span[] = [];
  const marked: Span[] = [];
  let clearDetails = true;
  const placed = new Map<string, Span>();
  const fields = new Set(order.content.map(quoted));
  if (begins.some((x) => fields.has(x))) return false;
  let title: Title | undefined;
  // The longest first, so that a word of one is not taken for another.
  for (const quote of [...new Set([...fields, ...begins])].toSorted((a, b) => b.length - a.length)) {
    const at = placeOf(text, quote, spans);
    if (at === null) return false;
    let span = fields.has(quote) ? withMarks(text, at) : at;
    if (fields.has(quote)) {
      // A title takes in no word that says when, how or whether.
      const kind = { isMarked: span.from !== at.from, isPoint: false, isLed: false };
      const thing = { ...span, ...kind, value: folded(quote), raw: quote };
      if (!keepsWording(message, at, thing.isMarked, eventTexts(event))) return false;
      if (!isWholeThing(text, thing, order.receivers, EN)) return false;
      if (!thing.isMarked && ANOTHER_FIELD.test(quote)) return false;
      if (thing.isMarked) marked.push(span);
      if (thing.value === folded(event.title)) title = { ...span, contentEnd: at.to };
      else {
        const label = thing.value === folded(event.location) ? LOCATION : NOTES;
        if (label === LOCATION || !thing.isMarked || !isSupplyList(quote, people)) clearDetails = false;
        const lead = label.exec(text.slice(0, span.from));
        if (lead === null || spans.some((s) => s.to > lead.index && s.from < span.from)) return false;
        span = { from: lead.index, to: span.to };
      }
      texts.push(span);
    }
    placed.set(quote, span);
    spans.push(span);
  }
  // "Invite Sam to dinner" does both with one word.
  const isAct = order.act.toLowerCase() === 'invite';
  const act = isAct ? invite : placeOfAct(text, quoted(order.act), EN, spans);
  if (act === null || title === undefined || title.from < act.to) return false;
  const first = title.from;
  if (texts.some((s) => s.from < first || (!isAct && s.to > invite.from))) return false;
  // A shortened "Invite Tom" cannot leave "and Anna" between the guest list and the title.
  if (isAct && !TO_EVENT.test(text.slice(invite.to, first))) return false;
  if (!isAct) spans.push(act);
  // Before the act a time says when it is to be done, and behind another wish when they are to be invited.
  const times = begins.flatMap((x) => placed.get(x) ?? []);
  const isAtEvent = times.every(
    (t, i) => t.from > (times[i - 1] ?? act).from && (isAct || t.to < invite.from),
  );
  if (!isAtEvent) return false;

  // An instruction within a verified literal is for the guests. Earlier messages and
  // everything outside the marks still count, including the words after a note.
  if (isKept(text, marked, order.receivers)) return false;
  const names = guestsIn(text, order, { invite, who, title, spans, clearDetails });
  return names !== null && saysNoMore(text, [...spans, ...names], EN, { bot, isKnown: (w) => EMPTY.has(w) });
}

/** For a pronoun the other fields must be free of possible guests. Accept a closed
 * list of things to bring. An unknown word could be a name, even in lower case. */
const SUPPLIES = words(`
  cake dessert fruit snacks food bread drinks coffee tea water ice lunch plates cups napkins
  tickets keys documents papers slides notes pens pencils
`);
function isSupplyList(notes: string, people: readonly Person[]): boolean {
  const items = /^(?:please )?(?:bring|pack|buy|prepare) (.+?)[.!]?$/iu.exec(notes)?.[1];
  if (items === undefined) return false;
  const list = items.split(/,? and |, /u);
  return list.every((item) => SUPPLIES.has(item) && namedLike(people, item).length === 0);
}

/**
 * Where the guests stand beside the other quotations. Null: the words do not say that these are invited and nobody else.
 * Either they are named behind "invite", or it says "him" or "them" of those with whom the event is.
 */
function guestsIn(
  text: string,
  order: OrderRead,
  o: { invite: Span; who: string; title: Title; spans: readonly Span[]; clearDetails: boolean },
): Span[] | null {
  const isPronoun = (order.receivers.length === 1 ? ONE : SEVERAL).has(o.who.toLowerCase());
  const [from, to] = isPronoun ? [0, o.invite.from] : [o.invite.from, o.invite.to];
  const within = text.slice(from, to);
  const names: Span[] = [];
  for (const name of order.receivers.toSorted((a, b) => b.length - a.length)) {
    const at = placeOf(within, plain(name).trim(), names);
    if (at === null || (name.includes('@') && !namesHandle(within, name))) return null;
    names.push(at);
  }
  names.sort((a, b) => a.from - b.from);
  const [first, last] = [names[0], names.at(-1)];
  if (first === undefined || last === undefined) return null;
  if (names.some((n, i) => i > 0 && !BETWEEN.test(within.slice(names[i - 1]?.to, n.from)))) return null;
  // Named with the wish itself, they are all that stands behind "invite".
  if (!isPronoun) return within.slice(first.from, last.to) === o.who ? [] : null;

  // Only the guest phrase in or immediately after the title can supply a pronoun. A later note or place
  // can name somebody else, and two such phrases leave it unclear which one the owner meant.
  if (!o.clearDetails) return null;
  const { title } = o;
  const before = text.slice(title.from, first.from);
  const lead = WITH.exec(before);
  if (lead === null || lead.index + lead[0].length !== before.length) return null;
  if (last.to === title.contentEnd) return [];
  const start = title.from + lead.index;
  if (start < title.to || text.slice(title.to, start).trim() !== '') return null;
  return names.some((n) => o.spans.some((s) => n.from < s.to && n.to > s.from)) ? null : names;
}
