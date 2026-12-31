import { sha256Hex } from '@xinu/proto/signing';
import type { FormFacts, FormField } from '../browser/types.ts';
import { plainWords } from '../browser/write-words.ts';
import { plainButton, without } from './map.ts';
import { saidOn } from './outcome.ts';
import type { Chat, KeptPage, PageMap } from './types.ts';
import { isFinalWord } from './words.ts';

/** What the owner signs for a chat begins so, and by that a phone knows what the permission to write in one is for. */
export const CHAT = 'Support chat: ';
/** The page of a sheet on which a chat stands. The form that opens one has the pages before it. */
export const CHAT_PAGE = 20;

/** So long a line of a desk is kept, and so many of them are read again. */
export const MOST_LINE = 2000;
export const TALK_READ = 40;

/** The window of a chat as it stands: where one writes, how it is sent, and what was said. */
export interface Talk {
  box: FormField;
  /** The button that sends. Without one it is the Enter key. */
  send?: { ref: string; name: string };
  /** Line by line what stands in the document of the chat. */
  lines: string[];
  /** The pieces of the window by their digests. A chat that was put in the place of this one has others. */
  places: string[];
  /** What names this very case or session, by its digests. Without one nobody can say that it stays the same. */
  cases: string[];
  /** Whoever reads what is written there. */
  receives: string[];
}

const wordsOf = (s: string): string[] => plainWords(s) ?? [];
/** On a field of one line: a chat calls it so, and a form asks for a name there. */
const WRITES = new Set(['message', 'messages', 'reply', 'chat', 'type', 'write', 'ask', 'say', 'question']);
const SENDS = new Set(['send', 'send message', 'send reply', 'send chat message', 'send your message']);
/** What opens the window of a chat. None of them refuses anything: they only find the button. */
const OPENS =
  /\b(?:live chat|chat now|start (?:a |the )?(?:live )?chat|open (?:the )?chat|chat with|chat to|message us|web chat|support chat)\b|^chat$/i;

function isBox(f: FormField): boolean {
  if (f.options !== undefined || f.group !== undefined || f.fires === true) return false;
  if (f.tag === 'input')
    return ['', 'text', undefined].includes(f.inputType) && wordsOf(f.label).some((w) => WRITES.has(w));
  // Everything else that takes words and is no box to tick: a field of several lines, or one that the page draws itself.
  return f.tag === 'textarea' || (f.tag !== 'select' && f.inputType === undefined);
}

/** The one field of the page in which somebody writes to a desk. Null: this is no window of a chat. */
export function talkOf(facts: FormFacts): Talk | null {
  const open = facts.fields.filter((f) => f.visible && f.isOff !== true);
  const [box, ...others] = open.filter(isBox);
  if (box === undefined || others.length > 0) return null;
  // A second question is one of a form, but for a file that may be sent along.
  if (open.some((f) => f !== box && (f.required || f.inputType !== 'file'))) return null;
  const controls = facts.controls.filter((c) => c.ref !== box.ref);
  const one = <T>(all: readonly T[]): T | undefined => (all.length === 1 ? all[0] : undefined);
  const send =
    one(controls.filter((c) => SENDS.has(wordsOf(c.name).join(' ')))) ??
    one(controls.filter((c) => isFinalWord(c.name))) ??
    one(controls.filter((c) => c.submits));
  const documents = facts.documents.length === 0 ? [facts.origin] : facts.documents;
  return {
    box,
    ...(send === undefined ? {} : { send: { ref: send.ref, name: send.name } }),
    lines: saidOn(facts, documents),
    places: placesIn(facts.places ?? []),
    cases: casesIn(facts.places ?? []),
    // A window without an address of its own is one of the page. What it sends goes to an address, and that is watched.
    receives: [...new Set([facts.origin, ...documents, ...facts.sendsTo])].filter((o) => o !== 'null').sort(),
  };
}

/** The one button that opens the chat of a page, when it is not open yet. */
export function opensChat(facts: FormFacts): string | null {
  const all = facts.controls.filter((c) => !c.submits && OPENS.test(c.name.trim()));
  return all.length === 1 ? (all[0]?.ref ?? null) : null;
}

/**
 * A page of which only the button counts that opens its chat. What that button does nobody knows before it is pressed: many
 * a desk opens a case by it. So it stands on the sheet, and is pressed once that is signed.
 */
export function openerMap(m: PageMap, facts: FormFacts): PageMap | null {
  const ref = opensChat(facts);
  const opens = m.controls.find((c) => c.ref === ref);
  if (opens?.class !== 'step') return null;
  const button = plainButton(opens);
  return {
    ...without(m, 'doubt', 'wants', 'pagesKnown'),
    ...{ fields: [], along: [], loose: [], errors: [], steps: [], to: [], unread: 0, skippedHidden: 0 },
    ...{ controls: [opens], buttons: [button], button, receives: m.own.filter((o) => o !== 'null') },
    ...{ money: NO_MONEY, obligation: 'none', puzzle: m.puzzle === 'wall' ? 'wall' : 'none' },
  };
}

const NO_MONEY = { said: [], count: 0, digest: sha256Hex(''), isDue: false };
/**
 * A chat on a sheet: whom it reaches, and the facts that may be told there. What the page around it says and offers
 * changes all the time, and nothing of it is pressed.
 */
export const talkPage = (m: PageMap, receives: readonly string[], o: { isPart: boolean }): KeptPage => ({
  ...{ page: CHAT_PAGE, url: m.url, origin: m.origin, own: [...m.own], receives: [...receives] },
  ...{ to: [], buttons: [], names: [], fields: [], money: NO_MONEY, scripts: m.scripts, skippedHidden: 0 },
  ...{ puzzle: 'none', obligation: 'none' },
  ...(o.isPart ? { isPart: true as const } : {}),
});

/** Of a window that stands open the page around it asks for nothing and sends nothing. */
export const quietMap = (m: PageMap, talk: Talk): PageMap => ({
  ...without(m, 'doubt', 'wants', 'button', 'pagesKnown'),
  ...{ page: CHAT_PAGE, receives: talk.receives, to: [], buttons: [], along: [], loose: [], unread: 0 },
  ...{ money: NO_MONEY, fields: [], controls: [], errors: [], steps: [], obligation: 'none', puzzle: 'none' },
});
/** The window stands open for the first time. What is there already was said to everybody who comes. */
export function begun(
  chat: Chat,
  { talk, visit }: { talk: Talk; visit: string | undefined },
  now: number,
  clean: (s: string) => string,
): Chat {
  const lines = talk.lines.slice(-TALK_READ).map((l) => clean(l.slice(0, MOST_LINE)));
  return {
    ...{ ...chat, seen: seenIn(talk.lines, chat.seen), window: visit, isRead: undefined },
    ...{ opening: marksIn(talk.lines), exchanged: [], places: talk.places, cases: talk.cases },
    log: lines.map((text) => ({ by: 'desk' as const, text, at: now, isOld: true as const })),
  };
}

/** It says when something was written, or that somebody is writing. Alone it is no answer. */
const PASSING =
  /^(?:(?:today|yesterday)?,?\s*\d{1,2}[:.]\d{2}(?:\s*[ap]\.?m\.?)?|just now|now|today|yesterday|\d+\s*(?:s|m|h|secs?|seconds?|mins?|minutes?|hours?)(?:\s+ago)?|sent|delivered|read|seen|.{0,60}\bis typing\W*|typing\W*|[.…•·\s]+)$/iu;
export const isPassing = (line: string): boolean => PASSING.test(line);

export type Seen = Readonly<Record<string, number>>;
const markOf = (line: string): string => sha256Hex(line).slice(0, 16);
/** How often each line stood there at most. A line that scrolls away and comes back is not said once more. */
export function seenIn(lines: readonly string[], before: Seen = {}): Record<string, number> {
  const now: Record<string, number> = {};
  for (const l of lines) now[markOf(l)] = (now[markOf(l)] ?? 0) + 1;
  for (const [k, n] of Object.entries(before)) now[k] = Math.max(now[k] ?? 0, n);
  return now;
}
/** Many a window says before a message whose it is: "You: yes". */
const isEchoOf = (line: string, mine: string): boolean =>
  line.replace(/^(?:you|me)\s*:\s*/iu, '') === mine ||
  line === mine ||
  (mine.length >= 8 && line.includes(mine));
/**
 * What has come since. `mine`: what was written from here and has not been seen there yet. Each of them is taken off once,
 * as the page shows it, and the rest was said by the other side.
 */
export function newLines(
  lines: readonly string[],
  seen: Seen,
  mine: readonly string[],
): { said: string[]; left: string[] } {
  const count: Record<string, number> = {};
  const said: string[] = [];
  let left = [...mine];
  for (const l of lines) {
    const mark = markOf(l);
    count[mark] = (count[mark] ?? 0) + 1;
    if ((count[mark] ?? 0) <= (seen[mark] ?? 0)) continue;
    const echo = left.findIndex((m) => isEchoOf(l, m));
    if (echo === -1) said.push(l);
    else left = left.filter((_, i) => i !== echo);
  }
  return { said, left };
}

/** What a line says beside the time in it, which goes on by itself. A window that is only just loading says nothing yet. */
const TIMES =
  /\b(?:just now|\d+\s*(?:s|m|h|secs?|seconds?|mins?|minutes?|hours?)\s+ago|\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?)/giu;
const LOADS = /^(?:connecting|loading|please wait)\b.{0,40}$/iu;
/** The lines by which a chat is known, in their order. */
export const marksIn = (lines: readonly string[]): string[] =>
  lines
    .filter((l) => !isPassing(l) && !LOADS.test(l.trim()))
    .map((l) => oneLine(l.replace(TIMES, '')))
    .filter((l) => l !== '')
    .map(markOf);
/** It is written anew all the while. */
const GOES_ON = /\b(?:just now|\d+\s*(?:s|m|h|secs?|seconds?|mins?|minutes?|hours?)\s+ago)\b/iu;
/** The pieces by which a window is known. Of one with a time in it only the place counts, and not what it says. */
export const placesIn = (all: NonNullable<FormFacts['places']>): string[] => [
  ...new Set(
    all
      .filter(({ text }) => !isPassing(text) && !LOADS.test(text) && !GOES_ON.test(text))
      .map(({ n, text }) => markOf(text.replace(TIMES, '') === text ? n : n.replace(/\/\d+$/, ''))),
  ),
];
/** A name of one case or session, and not of the window that shows it, of its page or of one message in it. */
const CASE =
  /^(?:.*-)?(?:(?:session|case|ticket|thread|conversation)s?(?:-?(?:id|key|no|nr|number|uuid|ref|token))?|chats?-?(?:id|key|no|nr|number|uuid|ref|token))$/;
const NO_CASE = /(?:^|-)(?:widget|site|account|app|embed|test|theme|message|msg)(?:-|$)/;
const CASE_ID = /^(.*(?:session|case|ticket|thread|conversation|chat))s?[-_:]+(.+)$/i;
const plainName = (name: string): string =>
  name
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/[_:.]+/g, '-')
    .toLowerCase();
/** A word such as "open" or "1" names no case. */
const isId = (value: string): boolean => /\d/.test(value) && value.replace(/[^a-z\d]/gi, '').length >= 4;
/** The names and values in an address: `?case=20417`, `/tickets/20417`, and the same behind its `#`. */
function namedIn(address: string): [string, string][] {
  const url = URL.parse(address);
  if (url === null) return [];
  const [path = '', ...more] = url.hash.slice(1).split('?');
  const steps = `${url.pathname}/${path}`.split('/').filter((x) => x !== '');
  return [
    ...url.searchParams,
    ...new URLSearchParams(more.length > 0 ? more.join('?') : path),
    ...steps.slice(1).map((x, i): [string, string] => [`${steps[i] ?? ''}-id`, x]),
  ];
}
/** What names the very case or session in which somebody writes: around the field, or in the address of its document. */
export function casesIn(all: NonNullable<FormFacts['places']>): string[] {
  const names = all.flatMap(({ n, holds }): [string, string][] => {
    if (holds !== true || !n.startsWith('@ ')) return [];
    const [, name = '', value = ''] = /^@ (\S+) ([^]*)$/.exec(n) ?? [];
    if (name === '') return namedIn(n.slice(2));
    if (name !== 'id') return [[name, value]];
    if (NO_CASE.test(plainName(value))) return [];
    const [, of = '', id = ''] = CASE_ID.exec(value) ?? [];
    return [[`${of}-id`, id]];
  });
  const own = names
    .map(([name, value]): [string, string] => [plainName(name), value])
    .filter(([name, value]) => CASE.test(name) && !NO_CASE.test(name) && isId(value));
  return [...new Set(own.map(([name, value]) => markOf(`${name} ${value}`)))].sort();
}
/** What stands there beyond what the window had when it was first seen: all that was said since, by either side. */
export function exchangedIn(lines: readonly string[], opening: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const m of opening) left.set(m, (left.get(m) ?? 0) + 1);
  return marksIn(lines).filter((m) => {
    const n = left.get(m) ?? 0;
    left.set(m, n - 1);
    return n <= 0;
  });
}
/** Every one of them stands there, in the same order. More can stand between them. */
function standsIn(known: readonly string[], now: readonly string[]): boolean {
  let at = 0;
  return known.every((m) => {
    const found = now.indexOf(m, at);
    at = found + 1;
    return found !== -1;
  });
}
/** Nothing has stood in the window yet by which it could be known again. */
export const isBlank = ({
  opening = [],
  exchanged = [],
  places = [],
  cases = [],
}: Pick<Chat, 'opening' | 'exchanged' | 'places' | 'cases'>): boolean =>
  opening.length + exchanged.length === 0 || places.length === 0 || cases.length === 0;
/**
 * Whether the conversation that the owner has signed for stands in the window still (rule 18). A site can end it and begin
 * another one in the same place, and every desk greets and asks alike, so words prove nothing alone. Before each message it
 * has to be the very same document, which names the very same case, with the pieces that the window was made of when the first
 * message was written, and with all that was said since, in its order. `unknown`: a message from here was never shown, or
 * there is nothing by which the window could be known.
 */
export function isSameTalk(
  chat: Pick<Chat, 'mine' | 'seen' | 'window' | 'opening' | 'exchanged' | 'places' | 'cases'>,
  is: { [K in 'lines' | 'places' | 'cases']: readonly string[] },
  visit: string | undefined,
): 'same' | 'other' | 'unknown' {
  const { opening = [], exchanged = [], places = [], cases = [] } = chat;
  const now = marksIn(is.lines);
  const { left } = newLines(is.lines, chat.seen, chat.mine);
  const isIts =
    visit !== undefined &&
    chat.window === visit &&
    cases.join(' ') === is.cases.join(' ') &&
    places.every((x) => is.places.includes(x)) &&
    standsIn(opening, now) &&
    standsIn(exchanged, now);
  if (!isIts) return 'other';
  return left.length > 0 || isBlank(chat) ? 'unknown' : 'same';
}

/** On one line, as a chat takes it: a second one would be the Enter key, which sends. */
export const oneLine = (s: string): string => s.replace(/\s+/gu, ' ').trim();
const addressesIn = (s: string): string[] =>
  (s.match(/[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+/g) ?? []).map((a) =>
    a.toLowerCase().replace(/[.!?)]+$/, ''),
  );
/**
 * The first number or mail address in a message that nobody has given: not the owner, not the sheet and not the desk
 * itself. A model that makes up an order number is caught here, whatever another model thinks of it. `year`: this one,
 * which everybody knows.
 */
export function unknownIn(message: string, known: readonly string[], year: number): string | null {
  const all = known.join('\n');
  // A number is known however it is written: "0170 123" says the same as "0170123".
  const runs = (all.match(/\d[\d\s().,/-]*/g) ?? []).map((n) => n.replace(/\D/g, ''));
  const mails = new Set(addressesIn(all));
  const number = (message.match(/\d{3,}/g) ?? []).find(
    (n) => n !== String(year) && !runs.some((r) => r.includes(n)),
  );
  return number ?? addressesIn(message).find((a) => !mails.has(a)) ?? null;
}
