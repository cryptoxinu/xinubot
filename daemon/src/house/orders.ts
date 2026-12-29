import { isDeepStrictEqual } from 'node:util';
import type { MessageBlock } from '@xinu/proto';
import { orderRun, runsOfOrder } from '../engine/again.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import { FORWARDED } from '../memory/pass/own-words.ts';
import { saidIn } from '../runtime/history.ts';
import { messageParts } from '../runtime/input.ts';
import { requiresProof } from '../policy/closed-app.ts';
import { GIVEN_BACK } from '../tools/labels.ts';
import type { Target } from './acts.ts';
import { houseCommands, languageOf } from './commands.ts';
import { Phrases, type Words, wordsOf } from './grammar.ts';
import type { House } from './house.ts';
import { Names } from './names.ts';
import { askedIn } from './results.ts';

/**
 * Whether the owner has ordered an act that needs their signature (R-709). `ordered`: one plain sentence of theirs names
 * the thing and the act and nothing else, so what they have chosen for it counts. `perhaps`: anything less certain, and
 * their signature on one card settles it. `unnamed`: they have written, and spoken of nothing at home, and something that
 * was read beside their words may have asked for it: one card for the whole run, which says so. `not`: no message of theirs
 * is there at all.
 */
export type Order = 'ordered' | 'perhaps' | 'unnamed' | 'not';

/** Of the owner's words, for finding the names in them. */
const MOST_WORDS = 200;
const LONGEST_NAME = 6;

const phrases = (text: string): Phrases => new Phrases(text.split('|'));
/** Words about a way in, or about warmth, beside the names, the rooms and the kinds of things that the house knows. */
const OF_HOME = phrases(
  'open|opened|opening|unlock|unlocked|unlocks|unlocking|disarm|disarmed|lock|locked|key|keys|door|doors|gate|gates|garage|entrance|shutter|alarm|home|house|heat|heating|heater|warm|warmer|hot|cold|routine|routines|rule|rules|automation|let me in|let us in|let him in|let her in|let them in',
);
/** These go on with what was said just before. */
const GOES_ON = phrases('yes|yeah|yep|sure|ok|okay|please|go ahead|do it|do that|again|it|that|this|them');
/** Of a look through a camera, with a word about the home or without one. */
const CAMERAS = phrases('camera|cameras|cam|webcam|doorbell|cctv');
const LOOKS = phrases('look|looks|looking|see|watch|show|check|peek|who|anyone|anybody|someone|somebody');
const KEEPS = phrases(
  'keep|keeps|kept|save|saves|store|photo|photos|snapshot|snapshots|send me a picture|send me the picture',
);
/** What tells somebody else's words, or begins something to be written down, wherever it stands. */
const TELLS = /[:;"“”„«»‹›`>\n\r]|(?:^|[^\p{L}\p{N}])['‘’‚‛]|['‘’](?![\p{L}\p{N}])/u;

export interface OrderAt {
  house: House;
  runId: string;
  /** Whether text that is not the owner's has been read beside their words. */
  isMarked: boolean;
}

/**
 * The one place that says whether the owner has ordered something at home. What a device calls itself and what plays on it
 * give no order here and take none away: only what the owner typed or spoke is read. It stands in for the port of the lock,
 * `ownerOrder`, which takes its place. So it knows no more words: what it cannot read for certain is one card, no refusal.
 */
export function orderOf(r: Reader, at: OrderAt, target: Target): Order {
  // An app order is read by the policy. Leave the old wording check out of that path.
  if (requiresProof(r)) return 'perhaps';
  const { said, isAbove } = wordsAround(r, at.runId);
  // All that they typed: a message that also brings a mail along is no plain one.
  const all = isAbove ? '' : ownWords(r, at.runId);
  if (isPlainOrder(at.house, r, all, target) && !isCarriedOut(r, at.runId, target)) return 'ordered';
  if (!at.isMarked) return 'perhaps';
  const names = namesOf(at.house, r);
  const isOfHome = (text: string): boolean => {
    const words = bare(wordsOf(text));
    return OF_HOME.isIn(words) || speaksOfHouse(names, words);
  };
  const isMeant = isOfHome(said) || (GOES_ON.isIn(wordsOf(said)) && before(r, at.runId).some(isOfHome));
  if (isMeant) return 'perhaps';
  return hasWritten(r, at.runId) ? 'unnamed' : 'not';
}
/** Whether a text can be somebody's own order at all: one line, and nothing in it is told or quoted. */
export const isPlain = (said: string): boolean => !TELLS.test(said.trim());
/**
 * Whether a bot may take a still of this camera now (R-726), whose picture the owner has switched on. `yes`: they are here
 * and want something that it may be of use for, or a routine of theirs names the camera in its own task. `unnamed`: a text
 * of somebody else has been read, and they have not spoken of looking. `no`: nobody has ordered it.
 */
export function mayLook(r: Reader, at: OrderAt, part: string): 'yes' | 'unnamed' | 'no' {
  const names = namesOf(at.house, r);
  const isNamed = (words: Words): boolean => callsIn(names, words, false).flat().includes(part);
  const isOfOne = (text: string): boolean => isNamed(wordsOf(text)) || CAMERAS.isIn(wordsOf(text));
  if (tasksOf(r, at.runId).some(isOfOne)) return 'yes';
  if (!hasWritten(r, at.runId)) return 'no';
  if (!at.isMarked) return 'yes';
  const isMeant = (text: string): boolean => {
    const words = bare(wordsOf(text));
    if (isNamed(words) || CAMERAS.isIn(words)) return true;
    return LOOKS.isIn(words) && (OF_HOME.isIn(words) || speaksOfHouse(names, words));
  };
  const { said } = wordsAround(r, at.runId);
  const goesOn = GOES_ON.isIn(wordsOf(said)) && before(r, at.runId).some(isMeant);
  return isMeant(said) || goesOn ? 'yes' : 'unnamed';
}
/** What the routine that this run belongs to was set for, in the words that the owner has allowed. */
function tasksOf(r: Reader, runId: string): string[] {
  const task = r.prepare(
    `SELECT m.blocks FROM messages m JOIN runs o ON o.id = m.run_id
     WHERE o.id = ? AND o.source = 'automation' AND m.source = 'automation' AND m.origin = 'system'`,
  );
  const all: string[] = [];
  for (let run = findRun(r, runId); run !== null; run = findRun(r, run.parentId)) {
    all.push(...task.all([run.id]).map((m) => textIn(String(m['blocks']))));
    if (run.parentId === undefined) break;
  }
  return all;
}
/** Whether they have said that a picture is to be kept, themselves or in the task of their routine. */
export const wantsKept = (r: Reader, runId: string): boolean =>
  [ownWords(r, runId), ...tasksOf(r, runId)].some((text) => KEEPS.isIn(wordsOf(text)));
/** Quoted with single marks, a word still is that word. */
const bare = (words: Words): Words => words.map((word) => word.replace(/^'+|'+$/g, ''));

/** Whether the whole text is one sentence that code reads in full, and it asks for this and for nothing else. */
function isPlainOrder(house: House, r: Reader, said: string, { part, ability, value }: Target): boolean {
  if (!isPlain(said)) return false;
  const c = houseCommands.read(said, house.view(r), 'en');
  return (
    c?.do === 'act' &&
    !c.many &&
    c.ability === ability &&
    isDeepStrictEqual([...c.parts, ...c.same], [part]) &&
    isDeepStrictEqual(c.value, value)
  );
}
/** One order is one act: what this order has asked of the thing already is not asked of it again by itself. */
export function isCarriedOut(r: Reader, runId: string, { part, ability, value }: Target): boolean {
  return r
    .prepare(
      `SELECT ability, value_to FROM house_log WHERE part_id = ?2 AND ability = ?3
         AND result NOT IN ('refused', 'failed')
         AND cause IN (SELECT 'bot:' || id FROM ${runsOfOrder(orderRun('?1'))})`,
    )
    .all([runId, part, ability])
    .some((row) => isDeepStrictEqual(askedIn(row).asked, value));
}

/**
 * Whether it is the owner whom a bot follows here, for what needs no signature: a light, music, a scene. Their message is
 * enough, also one that names nothing, as "make it cosy" does. In a run that has read a page or a mail, or whose message
 * brings a text along, that could be what asks for it: then their own words have to speak of something at home.
 */
export function isTheirWish(r: Reader, { house, runId }: Omit<OrderAt, 'isMarked'>): boolean {
  const { said } = wordsAround(r, runId);
  if (said.trim() === '') return false;
  return !hasReadOther(r, runId) || speaksOfHouse(namesOf(house, r), wordsOf(said));
}
/** A step that has read what somebody else wrote. What a camera shows can be a sheet of paper that somebody holds up. */
const OF_OTHERS = `s.kind = 'tool' AND (s.tool IS NOT 'house' OR s.operation = 'look')
  AND s.labels ->> '$.untrusted' = 1 AND ifnull(s.labels ->> '$.ownFiles', 0) = 0`;
/** The same of the whole talk. Its labels name the first that brought such a text, and that can be a thing at home. */
export const hasOtherInTalk = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM runs o JOIN steps s ON s.run_id = o.id
       WHERE o.thread_id = (SELECT thread_id FROM runs WHERE id = ?) AND ${OF_OTHERS} LIMIT 1`,
    )
    .get([runId]) !== undefined;
/**
 * Whether this run, one above it or a helper of these has read what somebody else wrote. What a device calls itself does
 * not count. Some of it comes as an input and not as the result of a step: what a computer shows that the owner has given
 * back, and what a helper reports.
 */
function hasReadOther(r: Reader, runId: string): boolean {
  const reads = r.prepare(
    `WITH RECURSIVE at(id) AS (SELECT ?1 UNION SELECT x.id FROM runs x JOIN at ON x.parent_id = at.id)
     SELECT 1 AS n FROM steps s WHERE s.run_id IN (SELECT id FROM at) AND ${OF_OTHERS}
     UNION ALL
     SELECT 1 FROM runs o JOIN threads t ON t.id = o.thread_id, json_each(t.taint_sources) s
       JOIN steps x ON x.id = s.value ->> '$.stepId'
     WHERE o.id = ?1 AND x.run_id = o.id AND s.value ->> '$.tool' = ?2 LIMIT 1`,
  );
  for (let run = findRun(r, runId); run !== null; run = findRun(r, run.parentId)) {
    if (reads.get([run.id, GIVEN_BACK]) !== undefined || bringsOther(r, run.id)) return true;
    if (run.parentId === undefined) break;
  }
  return false;
}
const bringsOther = (r: Reader, runId: string): boolean =>
  messagesOf(r, runId).some((blocks) => {
    const said = saidIn(messageParts(JSON.parse(blocks) as MessageBlock[]));
    return said.some((s) => s.by === 'pasted') || FORWARDED.test(ownIn(blocks));
  });
/** Whether words name a thing, a room, a kind or a scene of the house. "Everything" can be anything. */
function speaksOfHouse(names: Names, said: Words): boolean {
  const words = said.slice(0, MOST_WORDS);
  return words.some((_, from) =>
    Array.from({ length: Math.min(LONGEST_NAME, words.length - from) }, (__, n) =>
      words.slice(from, from + n + 1),
    ).some((phrase) => {
      const m = names.resolve(phrase);
      return (m !== null && !('how' in m && m.how === 'everything')) || names.scene(phrase) !== null;
    }),
  );
}

/** What the owner typed or spoke in this run. */
export const ownWords = (r: Reader, runId: string): string => messagesOf(r, runId).map(ownIn).join('\n');
const messagesOf = (r: Reader, runId: string): string[] =>
  r
    .prepare(
      `SELECT blocks FROM messages WHERE run_id IN (?1, ${orderRun('?1')}) AND role = 'owner' ORDER BY n`,
    )
    .all([runId])
    .map((m) => String(m['blocks']));
function ownIn(blocks: string): string {
  return saidIn(messageParts(JSON.parse(blocks) as MessageBlock[]))
    .filter((s) => s.by === 'owner')
    .map((s) => s.text)
    .join('\n');
}
/** The same, or for a run that a bot was given by another one what began the work. */
function wordsAround(r: Reader, runId: string): { said: string; isAbove: boolean } {
  let isAbove = false;
  for (let run = findRun(r, runId); run !== null; isAbove = true) {
    const said = ownWords(r, run.id);
    if (said.trim() !== '' || run.parentId === undefined) return { said: without(said), isAbove };
    run = findRun(r, run.parentId);
  }
  return { said: '', isAbove };
}
/** Whether a message of the owner is there, whatever stands in it, in this run or in one that it works for. */
function hasWritten(r: Reader, runId: string): boolean {
  for (let run = findRun(r, runId); run !== null; run = findRun(r, run.parentId)) {
    if (messagesOf(r, run.id).length > 0) return true;
    if (run.parentId === undefined) break;
  }
  return false;
}
/** Without a mail that they forwarded in what they typed. */
function without(said: string): string {
  const mail = FORWARDED.exec(said);
  return mail === null ? said : said.slice(0, mail.index);
}
const textIn = (blocks: string): string =>
  (JSON.parse(blocks) as MessageBlock[]).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
/** The last words of the bot and of the owner before this run. */
function before(r: Reader, runId: string): string[] {
  const last = r.prepare(
    `SELECT blocks FROM messages WHERE role = ?2 AND thread_id = (SELECT thread_id FROM runs WHERE id = ?1)
       AND n < (SELECT min(n) FROM messages WHERE run_id IN (?1, ${orderRun('?1')}) AND role = 'owner')
     ORDER BY n DESC LIMIT 1`,
  );
  const [bot, owner] = [last.get([runId, 'bot']), last.get([runId, 'owner'])];
  return [
    ...(bot === undefined ? [] : [textIn(String(bot['blocks']))]),
    ...(owner === undefined ? [] : [without(ownIn(String(owner['blocks'])))]),
  ];
}

/** The parts that a text of the owner's names: by their name, by a room with a kind, by a group, or as "all the lights". */
export const namedIn = (house: House, r: Reader, said: string): Set<string> =>
  namedBy(namesOf(house, r), wordsOf(said));
const namesOf = (house: House, r: Reader): Names => new Names(house.view(r), languageOf('en'));
const namedBy = (names: Names, said: Words): Set<string> => new Set(callsIn(names, said).flat());
/** What each call in the words stands for. `hasAll`: "everything" is a call too. */
function callsIn(names: Names, said: Words, hasAll = true): (readonly string[])[] {
  const words = said.slice(0, MOST_WORDS);
  const found: (readonly string[])[] = [];
  for (let from = 0; from < words.length; from++)
    for (let n = 1; n <= LONGEST_NAME && from + n <= words.length; n++) {
      const m = names.resolve(words.slice(from, from + n));
      if (m === null || ('how' in m && (m.how === 'room' || (m.how === 'everything' && !hasAll)))) continue;
      // A room by itself names none of the things in it.
      found.push('ask' in m ? m.ask : m.parts);
    }
  return found;
}
