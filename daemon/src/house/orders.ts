import { isDeepStrictEqual } from 'node:util';
import type { HousePart, HouseView, MessageBlock } from '@xinu/proto';
import { orderRun, runsOfOrder } from '../engine/again.ts';
import { type Reader, findRun, isOwnersTurn, readRun } from '../engine/rows.ts';
import { FORWARDED } from '../memory/pass/own-words.ts';
import { saidIn } from '../runtime/history.ts';
import { messageParts } from '../runtime/input.ts';
import { requiresProof } from '../policy/closed-app.ts';
import { ownerSaid } from '../policy/owner-said.ts';
import { GIVEN_BACK } from '../tools/labels.ts';
import type { Target } from './acts.ts';
import { houseCommands, languageOf } from './commands.ts';
import { chosen, housesIn, readIn, thereIn } from './far/which.ts';
import { Phrases, type Words, wordsOf } from './grammar.ts';
import type { House } from './house.ts';
import { Names } from './names.ts';
import { askedIn } from './results.ts';
import { settingsOf } from './settings.ts';

/**
 * Whether the owner has ordered an act that needs their signature (R-709). `ordered`: one plain sentence of theirs names
 * the thing and the act and nothing else, so what they have chosen for it counts. `perhaps`: anything less certain, and
 * their signature on one card settles it. `unnamed`: they have written, and spoken of nothing at home, and something that
 * was read beside their words may have asked for it: one card for the whole run, which says so. `not`: no message of theirs
 * is there at all.
 */
export type Order = 'ordered' | 'perhaps' | 'unnamed' | 'not';
export type SignatureOrder = Exclude<Order, 'unnamed'>;

/** A sentence delayed by sleep or a restart is no longer a fresh order. */
export const FRESH_MS = 2 * 60_000;

/** Of the owner's words, for finding the names in them. */
const MOST_WORDS = 200;
const LONGEST_NAME = 6;

const phrases = (text: string): Phrases => new Phrases(text.split('|'));
/** Words about a way in, or about warmth, beside the names, the rooms and the kinds of things that the house knows. */
const LET_IN = phrases('let me in|let us in|let him in|let her in|let them in');
const OF_HOME = phrases(
  'open|opened|opening|unlock|unlocked|unlocks|unlocking|disarm|disarmed|lock|locked|key|keys|door|doors|gate|gates|garage|entrance|shutter|alarm|home|house|heat|heating|heater|warm|warmer|hot|cold|routine|routines|rule|rules|automation',
);
/** These go on with what was said just before. */
const GOES_ON = phrases('yes|yeah|yep|sure|ok|okay|please|go ahead|do it|do that|again|it|that|this|them');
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
    return OF_HOME.isIn(words) || LET_IN.isIn(words) || speaksOfHouse(names, words);
  };
  const isMeant = isOfHome(said) || (GOES_ON.isIn(wordsOf(said)) && before(r, at.runId).some(isOfHome));
  if (isMeant) return 'perhaps';
  return hasWritten(r, at.runId) ? 'unnamed' : 'not';
}

/** A late order, or one spread over several lines, still merits a signature. Quoted words do not. */
export function directOrder(text: string, age: number): SignatureOrder {
  if (age < 0 || !isPlain(text.replace(/[\r\n]/g, ' '))) return 'not';
  return age <= FRESH_MS && isPlain(text) ? 'ordered' : 'perhaps';
}

/** Only the owner's own message can ask once over Never. */
export function signatureOrder(
  r: Reader,
  house: House,
  runId: string,
  target: Target,
  now: number,
  order: Order,
): SignatureOrder {
  const run = readRun(r, runId);
  if (!isOwnersTurn(run) || order === 'not' || order === 'unnamed') return 'not';
  const here = ownerSaid(r, run, now)?.filter((m) => m.isHere);
  const [message] = here ?? [];
  if (
    here?.length !== 1 ||
    message === undefined ||
    message.isCut ||
    (requiresProof(r) && !message.isProved) ||
    isCarriedOut(r, runId, target)
  )
    return 'not';
  const fromOwner = directOrder(message.text, now - message.at);
  if (fromOwner === 'not' || isPlainOrder(house, r, message.text, target)) return fromOwner;
  return order === 'perhaps' && mentionsAct(house, r, message.text, target) ? 'perhaps' : 'not';
}

/** A bare 'perhaps' can also be the bot's idea. Look for both the thing and the act in what the owner said. */
function mentionsAct(house: House, r: Reader, text: string, target: Target): boolean {
  // Another house can have a door of the same name, so each is looked at by itself.
  const { readings } = readIn(text, housesIn(house.view(r)), (said, { view }) => {
    const found = calledForAct(view, said, target);
    return found.length === 0 ? null : found;
  });
  return readings.length === 1 && readings[0]?.means.includes(target.part) === true;
}
/** The things of one house that a text calls by a name of their own, and of which it says this act. */
function calledForAct(view: HouseView, text: string, { ability, value }: Target): string[] {
  const language = languageOf('en');
  const words = language.tidy(wordsOf(text)).slice(0, MOST_WORDS);
  const names = new Names(view, language);
  const { verbs, switched } = language.g;
  const isSaid = (part: HousePart): boolean => {
    if (ability === 'lock' && value === 'unlocked' && LET_IN.isIn(words)) return true;
    if (
      ability === 'power' &&
      (value === 'on' || value === 'off') &&
      language.of(verbs.set).isIn(words) &&
      language.of(switched[value]).isIn(words)
    )
      return true;
    return (['unlock', 'open', 'disarm', 'raise'] as const).some(
      (verb) =>
        language.of(verbs[verb]).isIn(words) &&
        (settingsOf(verb, [], [part]) ?? []).some((s) => s.ability === ability && s.value === value),
    );
  };
  // In "garage door", "door" alone would pick the front door.
  const called = callsIn(names, words, names.inside(words)).flatMap((ids) => (ids.length === 1 ? ids : []));
  return [...new Set(called)].filter((id) => {
    const part = names.part(id);
    return part !== undefined && isSaid(part);
  });
}

/** Whether a text can be somebody's own order at all: one line, and nothing in it is told or quoted. */
const isPlain = (said: string): boolean => !TELLS.test(said.trim());
/** Quoted with single marks, a word still is that word. */
const bare = (words: Words): Words => words.map((word) => word.replace(/^'+|'+$/g, ''));

/** Whether the whole text is one sentence that code reads in full, and it asks for this and for nothing else. */
function isPlainOrder(house: House, r: Reader, said: string, { part, ability, value }: Target): boolean {
  if (!isPlain(said)) return false;
  // Of two houses in which it means something nobody can say which one is meant, so it is no plain one.
  const { readings } = readIn(said, housesIn(house.view(r)), (words, { view }) =>
    houseCommands.read(words, view, 'en'),
  );
  const c = readings.length === 1 ? readings[0]?.means : undefined;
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
/**
 * The same of what the owner said in this run, in the one house of which it speaks. Where nobody can tell which house that
 * is, it names none, and a card lists what would be done. `last`: the house that the talk was about before.
 */
export function namedByOwner(house: House, r: Reader, runId: string, last: string | null) {
  const homes = housesIn(house.view(r));
  const said = ownWords(r, runId);
  const { readings } = readIn(said, homes, (words, { view }) => {
    const found = namedBy(new Names(view, languageOf('en')), wordsOf(words));
    return found.size === 0 ? null : [...found];
  });
  // Even a wish that names no part, such as “make it cosy”, belongs to just one house.
  const choices = readings.length > 0 ? readings : readIn(said, homes, (): string[] => []).readings;
  const one = chosen(r, choices, { device: deviceOf(r, runId), last });
  return { home: one?.house.id, named: new Set(one?.means) };
}
/**
 * The house in which the owner's own words want something that opens a way in. What the talk was about before does not
 * tell it. Null: nobody can say, and their signature on a card that names the house settles it.
 */
export function houseOfOrder(house: House, r: Reader, runId: string): string | null {
  const { said } = wordsAround(r, runId);
  const { readings, isNamed } = thereIn(said, housesIn(house.view(r)), ({ view }) => ({
    means: namedBy(new Names(view, languageOf('en')), wordsOf(said)).size > 0,
    names: view.parts.filter((p) => p.nameBy === 'owner').map((p) => p.name),
  }));
  const called = readings.filter((x) => x.means);
  const among = isNamed || called.length === 0 ? readings : called;
  return chosen(r, among, { device: deviceOf(r, runId), last: null })?.house.id ?? null;
}
/** The device on which the owner said it. */
export const deviceOf = (r: Reader, runId: string): string =>
  String(
    r
      .prepare(
        `SELECT device_id FROM messages WHERE run_id IN (?1, ${orderRun('?1')}) AND role = 'owner' ORDER BY n DESC LIMIT 1`,
      )
      .get([runId])?.['device_id'],
  );
const namesOf = (house: House, r: Reader): Names => new Names(house.view(r), languageOf('en'));
const namedBy = (names: Names, said: Words): Set<string> => new Set(callsIn(names, said).flat());
/** What each call in the words stands for. */
function callsIn(names: Names, said: Words, inside?: ReadonlySet<number>): (readonly string[])[] {
  const words = said.slice(0, MOST_WORDS);
  const found: (readonly string[])[] = [];
  for (let from = 0; from < words.length; from++)
    for (let n = 1; n <= LONGEST_NAME && from + n <= words.length; n++) {
      if (inside?.has(from) || inside?.has(from + n)) continue;
      const m = names.resolve(words.slice(from, from + n));
      if (m === null || ('how' in m && m.how === 'room')) continue;
      // A room by itself names none of the things in it.
      found.push('ask' in m ? m.ask : m.parts);
    }
  return found;
}
