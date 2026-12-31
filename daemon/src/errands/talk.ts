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
    ...{ ...chat, seen: seenIn(talk.lines, chat.seen), window: visit },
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
const isEchoOf = (line: string, mine: string): boolean =>
  line === mine || (mine.length >= 8 && line.includes(mine));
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

/** So many of the last words of either side are looked for in the window. */
const MOST_KNOWN = 10;
/**
 * Whether the conversation that the owner has signed for stands in the window still (rule 18). A site can end it and begin
 * another one in the same place. It is known by what was said in it: by a message from here that the window has shown, and
 * else by a word of the desk. Before anybody has said anything it is known by its documents. `unknown`: a message went out
 * that the window has never shown, and nothing else was said.
 */
export function isSameTalk(
  chat: Pick<Chat, 'log' | 'mine' | 'window'>,
  lines: readonly string[],
  visit: string | undefined,
): 'same' | 'other' | 'unknown' {
  const stands = (known: readonly string[]): 'same' | 'other' =>
    known.some((k) => lines.some((l) => isEchoOf(l, k))) ? 'same' : 'other';
  const said = (by: 'me' | 'desk'): string[] =>
    chat.log
      .filter((l) => l.by === by && l.isOld !== true)
      .slice(-MOST_KNOWN)
      .flatMap((l) => l.text.split('\n'))
      .map(oneLine)
      .filter((l) => l !== '' && !isPassing(l));
  const own = said('me');
  if (stands(own) === 'same') return 'same';
  if (own.some((l) => !chat.mine.includes(l))) return 'other';
  const theirs = said('desk');
  if (theirs.length > 0) return stands(theirs);
  if (visit === undefined || chat.window !== visit) return 'other';
  return own.length === 0 ? 'same' : 'unknown';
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
