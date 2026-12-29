import type { JsonObject, Labels } from '@xinu/proto';
import type { NewFact } from '../memory/types.ts';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import { putQuestion } from '../gateway/asked.ts';
import type { CodeQuestion } from '../gateway/ports.ts';
import type { CallContext } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { splitsIn } from './derive.ts';
import { type Known, mark, marksOf, predicateFor, rulesOf, unmark } from './known.ts';
import { type Key, type Said, type Split, areaOf, keyIn, keyText } from './types.ts';
import { DEPENDS, type NameOf, question, sideSaid } from './words.ts';

export const SPLIT = 'way_split';
export const TALK = 'way_talk';
/** Between two questions that nobody asked for. */
const REST_MS = 7 * 86_400_000;
const HOLDS = 'What I said still holds';
const OVER = 'It no longer holds';

/** In the transaction of the caller. */
export interface Keeps {
  write: (t: Tx, f: NewFact) => { id: string };
  /** What they said of a way, now and before, so that no search finds it either. No key: of all of them. */
  forget: (t: Tx, space: string, key?: Key) => void;
}

export interface Saying {
  space: string;
  key: Key;
  text: string;
  /** The device and the operation, or the card: with the device it is taken back too (R-530). */
  source: string;
  now: number;
}
const SHOWN: Labels = { ...NONE };
/**
 * What the owner says of how they decide becomes a fact of theirs and takes the place of what they said of it before.
 * False: memory takes no such words, as they hold a secret or nothing.
 */
export function say(t: Tx, { write }: Pick<Keeps, 'write'>, said: readonly Said[], s: Saying): boolean {
  const before = said.find((x) => keyText(x.key) === keyText(s.key));
  const fact: NewFact = {
    ...{ kind: 'preference', scope: `space:${s.space}`, space: s.space, subject: 'owner' },
    ...{ predicate: predicateFor(s.key), value: s.text, validFrom: s.now, origin: 'owner', labels: SHOWN },
    ...{ sensitive: false, knownTo: null, knownBy: 'rule', unsure: false, source: s.source },
    ...(before === undefined ? {} : { instead: before.factId }),
  };
  try {
    t.savepoint(() => write(t, fact));
  } catch (e) {
    if (e instanceof XinuError && (e.code === 'invalid_argument' || e.code === 'conflict')) return false;
    throw e;
  }
  unmark(t, { space: s.space, key: keyText(s.key), state: 'removed' });
  return true;
}
export const sourceOf = (c: Pick<CallContext, 'deviceId'>, op: string): string => `op:${c.deviceId}:${op}`;

/** The question for a split, or null where code has no words for it. */
function wordsFor(s: Split, nameOf: NameOf): { prompt: string; options: string[] } | null {
  if (s.against === undefined) return question(s.key, s.sides, nameOf);
  return {
    prompt: `You told me: “${s.against.text}” Lately you did it differently, several times. What holds now?`,
    options: [HOLDS, OVER, DEPENDS],
  };
}

/**
 * Asks about one thing that goes two ways, in the chat of the last act that shows it: at most one in seven days, and never
 * twice about the same. Null: there is nothing to ask, or no time for it.
 */
export function askOne(
  t: Tx,
  o: { space: string; known: Known; nameOf: NameOf; now: number },
): string | null {
  const { space, known, nameOf, now } = o;
  const asked = marksOf(t, space, 'asked');
  if ([...asked.values()].some((at) => now - at < REST_MS)) return null;
  if (marksOf(t, space, 'talking').size > 0) return null;
  const splits = splitsIn(known.signs, known.said, (s, sign) => sideSaid(s, sign, nameOf), now);
  for (const s of splits.toSorted((a, b) => b.at - a.at)) {
    const key = keyText(s.key);
    if (asked.has(key) || known.removed.has(key) || known.off.has(areaOf(s.key))) continue;
    const threadId = chatFor(t, space, s.threadId);
    const q = wordsFor(s, nameOf);
    if (q === null || threadId === null) continue;
    mark(t, { space, key, state: 'asked' }, now);
    const labels: Labels = { ...NONE, private: true, privateSources: [`memory:${space}`] };
    return putQuestion(t, {
      kind: SPLIT,
      asks: JSON.stringify([space, key]),
      legacyAsks: (kept) => JSON.stringify([kept['space'], kept['key']]),
      ...q,
      threadId,
      labels,
      kept: { space, key },
    });
  }
  return null;
}
/** That chat if it is still open, or else the newest one of the space. None that is private to a device. */
export function chatFor(t: Pick<Tx, 'prepare'>, space: string, threadId?: string): string | null {
  const row = t
    .prepare(
      `SELECT h.id FROM threads h WHERE h.space = ?1 AND h.private_to IS NULL AND h.archived_at IS NULL
       ORDER BY h.id = ?2 DESC, (SELECT max(n) FROM messages m WHERE m.thread_id = h.id) DESC, h.created_at DESC LIMIT 1`,
    )
    .get([space, threadId ?? '']);
  return row === undefined ? null : String(row['id']);
}

const wordIn = (kept: JsonObject, name: string): string => {
  const word = kept[name];
  return typeof word === 'string' ? word : '';
};

/** A question about two ways is over: its area is off, it or all was removed, or they have said since how they do it. */
function isSplitOver(
  r: Reader,
  said: readonly Said[],
  q: { space: string; key: Key; askedAt: number },
): boolean {
  const key = keyText(q.key);
  const { askedAt } = q;
  const { off, removed, from } = rulesOf(r, q.space);
  return (
    off.has(areaOf(q.key)) ||
    removed.has(key) ||
    askedAt <= from ||
    said.some((s) => keyText(s.key) === key && s.at > askedAt)
  );
}

export function splitOver(
  r: Reader,
  q: CodeQuestion,
  said: (r: Reader, space: string) => Said[],
): string | null {
  const space = wordIn(q.kept, 'space');
  const key = keyIn(wordIn(q.kept, 'key'));
  return key === null || isSplitOver(r, said(r, space), { space, key, askedAt: q.askedAt })
    ? 'That question no longer applies, so I left your preferences as they are.'
    : null;
}

export function onSplit(
  t: Tx,
  keeps: Keeps,
  said: (t: Tx, space: string) => Said[],
  a: { answer: string; kept: JsonObject; cardId: string },
  c: CallContext,
  now: number,
): void {
  const space = wordIn(a.kept, 'space');
  const key = keyIn(wordIn(a.kept, 'key'));
  if (key === null || a.answer === DEPENDS || a.answer === HOLDS) return;
  const before = said(t, space);
  const askedAt = Number(
    t.prepare('SELECT created_at FROM cards WHERE id = ?').get([a.cardId])?.['created_at'],
  );
  if (isSplitOver(t, before, { space, key, askedAt })) return;
  if (a.answer === OVER) return keeps.forget(t, space, key);
  say(t, keeps, before, { space, key, text: a.answer, source: sourceOf(c, a.cardId), now });
}

// -- The first talk

interface Step {
  key: Key;
  prompt: string;
  options: readonly string[];
  /** Before words of their own, so that these say by themselves what they are about. */
  about: string;
}
const SKIP = 'Skip';
const ENOUGH = "That's enough";
/** What helps most with the first tasks, in the order in which it is worth asking. */
export const STEPS: readonly Step[] = [
  {
    key: { name: 'start' },
    prompt: 'How early may a meeting begin?',
    options: [
      'I take no meetings before 09:00',
      'I take no meetings before 10:00',
      'I take no meetings before 11:00',
    ],
    about: 'How early a meeting may begin',
  },
  {
    key: { name: 'end' },
    prompt: 'And how late?',
    options: [
      'I take no meetings that begin at 16:00 or later',
      'I take no meetings that begin at 18:00 or later',
    ],
    about: 'How late a meeting may begin',
  },
  {
    key: { name: 'length' },
    prompt: 'How long do you make a meeting when nobody says?',
    options: [
      'I make meetings 25 minutes long',
      'I make meetings 30 minutes long',
      'I make meetings one hour long',
    ],
    about: 'How long a meeting is',
  },
  {
    key: { name: 'gaps' },
    prompt: 'Two meetings right after each other: is that fine?',
    options: [
      'Back to back is fine',
      'I want 15 minutes between meetings',
      'I want half an hour between meetings',
    ],
    about: 'Time between meetings',
  },
  {
    key: { name: 'price' },
    prompt: 'When there are several prices for the same thing, which do you take?',
    options: [
      'I take the cheapest when there are several prices',
      'I take one in the middle when there are several prices',
      'I take the dearest when there are several prices',
    ],
    about: 'Which price',
  },
  {
    key: { name: 'first' },
    prompt: 'Whose messages should come first?',
    options: ['Family first', 'Customers first', 'My team first'],
    about: 'Whose messages come first',
  },
  {
    key: { name: 'waits' },
    prompt: 'What can always wait until the evening?',
    options: ['Newsletters and offers can wait', 'Everything but my family can wait', 'Nothing should wait'],
    about: 'What can wait',
  },
  {
    key: { name: 'words' },
    prompt: 'When I draft a message for you, how long should it be?',
    options: ['Two or three sentences', 'As long as the one that it answers', 'Complete, with every detail'],
    about: 'How long a draft is',
  },
  {
    key: { name: 'always' },
    prompt: 'What should I always ask you about, even when I think I know?',
    options: [
      'Everything that costs money',
      'Everything that goes to other people',
      'Only what cannot be undone',
    ],
    about: 'What I am always asked about',
  },
  {
    key: { name: 'unsure' },
    prompt: 'And when I am not sure what you would want?',
    options: ['Ask me at once', 'Make a proposal and wait for my yes', 'Do what can be undone, and tell me'],
    about: 'When a bot is not sure',
  },
];

/** Puts the next question that has no answer yet, or ends the talk. */
export function nextStep(
  t: Tx,
  o: { space: string; threadId: string; from: number; known: Pick<Known, 'said' | 'off'>; now: number },
): string | null {
  const { space, threadId, from, known, now } = o;
  const there = new Set(known.said.map((s) => keyText(s.key)));
  const at = STEPS.findIndex(
    (s, i) => i >= from && !there.has(keyText(s.key)) && !known.off.has(areaOf(s.key)),
  );
  const step = STEPS[at];
  if (step === undefined) {
    endTalk(t, space, now);
    return null;
  }
  mark(t, { space, key: threadId, state: 'talking' }, now);
  return putQuestion(t, {
    kind: TALK,
    asks: JSON.stringify([space, at]),
    legacyAsks: (kept) => JSON.stringify([kept['space'], kept['step']]),
    prompt: step.prompt,
    options: [...step.options, SKIP, ENOUGH],
    threadId,
    labels: SHOWN,
    kept: { space, step: at },
    allowFreeText: true,
  });
}
export function talkOver(r: Reader, { kept, threadId, askedAt }: CodeQuestion): string | null {
  const space = wordIn(kept, 'space');
  return marksOf(r, space, 'talking').has(threadId) && rulesOf(r, space).from <= askedAt
    ? null
    : 'That conversation has ended, so I left your preferences as they are.';
}
function endTalk(t: Tx, space: string, now: number): void {
  t.prepare("DELETE FROM way_marks WHERE space = ? AND state = 'talking'").run([space]);
  mark(t, { space, key: 'talk', state: 'talked' }, now);
}

export function onTalk(
  t: Tx,
  keeps: Pick<Keeps, 'write'>,
  known: (t: Tx, space: string) => Pick<Known, 'said' | 'off'>,
  a: { answer: string; kept: JsonObject; cardId: string; threadId: string },
  c: CallContext,
  now: number,
): void {
  const space = wordIn(a.kept, 'space');
  // They said in the meantime that it is enough.
  if (!marksOf(t, space, 'talking').has(a.threadId)) return;
  const at = Number(a.kept['step']);
  const step = STEPS[at];
  if (step === undefined || a.answer === ENOUGH) return endTalk(t, space, now);
  if (a.answer !== SKIP) {
    // It stands alone in the notes of a run, so it says itself what it is about.
    const text = /^I /.test(a.answer) ? a.answer : `${step.about}: ${a.answer.trim()}`;
    say(t, keeps, known(t, space).said, { space, key: step.key, text, source: sourceOf(c, a.cardId), now });
  }
  nextStep(t, { space, threadId: a.threadId, from: at + 1, known: known(t, space), now });
}
