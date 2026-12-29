import { type Audience, audienceOfThreads, mayHear } from '../../engine/automation-visibility.ts';
import { type Reader, isPaused } from '../../engine/rows.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../../runtime/turn-handlers.ts';
import { isByHand } from '../../scheduler/registries.ts';
import { holdWords } from '../../scheduler/holds.ts';
import { firstOf } from '../../scheduler/occurrences.ts';
import { type Occurrence, audienceOf, automationsWhere, occurrencesWhere } from '../../scheduler/rows.ts';
import type { Stored } from '../../scheduler/rows.ts';
import type { Automations } from '../../scheduler/versions.ts';
import { languageOf } from '../commands.ts';
import { asWords } from '../grammar.ts';
import type { House } from '../house.ts';
import { Names } from '../names.ts';
import { readPart } from '../rows.ts';
import type { HouseTalk } from '../talk.ts';
import { NO_PHONE_SAYS, listed, together } from '../words.ts';
import { startWords } from './overlap.ts';
import { houseOf, zoneOfHouse } from './place.ts';
import { type Phones, isToldAtAll, readPhones } from './presence.ts';
import { allTargets } from './reach.ts';
import { quoted, timeAt } from './runner.ts';
import { condWords } from './sentence.ts';
import { ruleIn } from './triggers.ts';
import type { HouseRule, RuleHouse } from './types.ts';
import { goesByPresence } from './when.ts';
import { ASKED, DID, MOVES, STATES, type State, heardIn, lookFor, span } from './why.ts';

// "Why did the hall light not go off?" is answered from the rules and their starts by code, with no model (R-483).

const NOT = new Set(['not', 'never']);
/** What a routine does, and a lamp does not. */
const RAN = new Set(['run', 'ran', 'start', 'started', 'happen', 'happened', 'work', 'worked']);
const DAY = 86_400_000;
const MOST_RULES = 2;

export interface NotAsked {
  thing: string[];
  /** Null: a routine is meant, by its name. */
  state: State | null;
  when: string | null;
}
/** Null: it is no such question, and somebody else reads it. */
export function whyNotIn(text: string): NotAsked | null {
  const heard = heardIn(text);
  const [first = '', second = ''] = heard.words;
  if (first !== 'why') return null;
  // "... when I left" says what the owner had in mind, and the rule itself knows what starts it.
  const clause = heard.words.indexOf('when', 3);
  const words = clause < 0 ? heard.words : heard.words.slice(0, clause);
  const stem = second.replace(/n'?t$/, '');
  const isShort = stem !== second && (DID.has(stem) || ['do', 'have', 'would'].includes(stem));
  const at = isShort ? 1 : words.findIndex((w, i) => i > 1 && NOT.has(w));
  if (!isShort && (at < 0 || !(DID.has(second) || ['do', 'have'].includes(second)))) return null;
  const rest = words.slice(2).filter((_, i) => isShort || i + 2 !== at);
  const last = rest.at(-1) ?? '';
  const state = RAN.has(last) ? null : STATES[last];
  let end = rest.length - 1;
  while (state !== null && MOVES.has(rest[end - 1] ?? '')) end -= 1;
  return state === undefined || end < 1 ? null : { thing: rest.slice(0, end), state, when: heard.when };
}

export interface WhyNotParts {
  house: House;
  talk: () => HouseTalk;
  now: () => number;
  automations: () => Automations;
}
interface Known {
  s: Stored;
  name: string;
  rule: HouseRule;
  /** It is of a talk that who asks may not see. Its name and what became of it are not told here. */
  isHidden: boolean;
}

export function whyNotHandler(p: WhyNotParts) {
  return (m: FirstMessage, ctx: HandlerContext): HandlerAnswer => {
    const q = whyNotIn(m.words);
    if (q === null) return 'pass';
    const found = ctx.read((r) => answerTo(r, p, q, audienceOfThreads(r, [m.threadId])));
    if (found === null) return 'pass';
    const at = { threadId: m.threadId, runId: m.runId };
    return { handled: (t) => void p.talk().says(t, at, found.line, found.parts) };
  };
}

function answerTo(
  r: Reader,
  p: WhyNotParts,
  q: NotAsked,
  there: Audience,
): { line: string; parts: string[] } | null {
  const h = houseOf(p.house, r);
  const all = automationsWhere(r, 'true').flatMap((s): Known[] => {
    const a = p.automations().latest(r, s, () => true)?.a ?? null;
    const rule = ruleIn(a);
    return a === null || rule === null
      ? []
      : [{ s, name: a.name, rule, isHidden: !mayHear(there, audienceOf(r, s)) }];
  });
  const { state } = q;
  if (state === null) {
    const named = bare(q.thing.join(' '));
    const meant = all.filter((x) => !x.isHidden && bare(asWords(x.name)) === named);
    return meant.length === 0 ? null : { line: linesOf(r, p, h, meant, q, []), parts: [] };
  }
  const meant = new Names(p.house.view(r), languageOf('en')).resolve(q.thing);
  const parts = (meant === null || 'ask' in meant ? [] : meant.parts).flatMap((id) => {
    const part = readPart(r, id);
    const look = part === null ? null : lookFor(part, state);
    return part === null || look === null ? [] : [{ part, look }];
  });
  if (parts.length === 0) return null;
  const setsIt = all.filter(({ rule }) =>
    [
      ...allTargets(rule.do, rule.except ?? [], h),
      ...allTargets(rule.then?.do ?? [], rule.except ?? [], h),
    ].some((x) =>
      parts.some(({ part, look }) => part.id === x.part && look.ability === x.ability && look.is(x.value)),
    ),
  );
  const ids = parts.map(({ part }) => part.id);
  const what = together(parts.map(({ part }) => part));
  const shown = setsIt.filter((x) => !x.isHidden);
  if (shown.length > 0) return { parts: ids, line: linesOf(r, p, h, shown, q, ids) };
  const act = `${ASKED[state]} ${what}`;
  return {
    parts: ids,
    line:
      setsIt.length === 0
        ? `No routine of yours is there to ${act}.`
        : `Another routine is there to ${act}, and this chat does not show it.`,
  };
}
const bare = (words: string): string => words.replace(/^(the|my) /, '').replace(/ (routine|rule)$/, '');

/** Those that are on come first, and of them the one that started last. */
function linesOf(
  r: Reader,
  p: WhyNotParts,
  h: RuleHouse,
  rules: readonly Known[],
  q: NotAsked,
  parts: readonly string[],
): string {
  const now = p.now();
  const zone = zoneOfHouse(r);
  const [from, to] = q.when === null ? [now - DAY, now] : span(q.when, now, zone);
  const all = rules.map((x) => ({ x, last: lastStart(r, x.s, from, to) }));
  const isOn = ({ s }: Known): number => (s.enabled ? 1 : 0);
  return all
    .sort((a, b) => isOn(b.x) - isOn(a.x) || (b.last?.dueAt ?? 0) - (a.last?.dueAt ?? 0))
    .slice(0, MOST_RULES)
    .map(({ x, last }) => reasonOf(r, h, x, { last, parts, zone, phones: readPhones(r, now) }))
    .join(' ');
}
/** Not the later step of another start, and not one that the owner began by hand. */
const lastStart = (r: Reader, { bot, slug }: Stored, from: number, to: number): Occurrence | undefined =>
  occurrencesWhere(r, 'bot = ? AND automation = ? AND due_at BETWEEN ? AND ?', [bot, slug, from, to])
    .filter((o) => firstOf(o.key) === null && !isByHand(o.key))
    .at(-1);

function reasonOf(
  r: Reader,
  h: RuleHouse,
  { s, name, rule }: Known,
  o: { last: Occurrence | undefined; parts: readonly string[]; zone: string; phones: Phones },
): string {
  const it = quoted(name);
  if (!s.enabled) return `${it} is not on.`;
  if (isPaused(r)) return `${it} did not run, because Xinu Bot is paused.`;
  const [hold] = s.holds;
  if (hold !== undefined) return `${it} is held. ${holdWords(hold.cause)}`;
  if (goesByPresence(rule) && !isToldAtAll(o.phones)) return `${it} goes by who is home. ${NO_PHONE_SAYS}`;
  const { last } = o;
  if (last === undefined) {
    const starts = rule.when === null ? 'at its times' : startWords(rule.when, h);
    const still = rule.when !== null && 'presence' in rule.when && rule.when.presence === 'last_leaves';
    return `${it} did not start in that time. It starts ${starts}.${still ? stillHome(r, o.phones) : ''}`;
  }
  const at = timeAt(last.dueAt, o.zone);
  if (last.state === 'skipped' || last.state === 'coalesced') {
    if (last.reason === 'missed')
      return `${it} was due at ${at} and was left out: it was too late to run it.`;
    if (last.reason !== 'unseen') return `${it} was due at ${at} and was left out.`;
    return `${it} was left out at ${at}, because nobody could say when that happened.${stillHome(r, o.phones)}`;
  }
  if (last.state === 'failed') return `${it} started at ${at} and failed.`;
  if (last.state === 'due' || last.state === 'running') return `${it} started at ${at} and is still at it.`;
  const did = r
    .prepare(
      `SELECT part_id, result FROM house_log WHERE cause = ?1
         AND (json_array_length(?2) = 0 OR part_id IN (SELECT value FROM json_each(?2)))`,
    )
    .all([`rule:${last.id}`, JSON.stringify(o.parts)]);
  if (did.length === 0) {
    const { onlyIf = [] } = rule;
    return onlyIf.length === 0
      ? `${it} ran at ${at} and had nothing to change there.`
      : `${it} started at ${at} and did nothing, because it runs only if ${listed(onlyIf.map((c) => condWords(c, h)))}.`;
  }
  const silent = did.filter((x) => x['result'] !== 'confirmed' && x['result'] !== 'told');
  const rows = [...new Set(silent.map((x) => String(x['part_id'])))].flatMap((id) => readPart(r, id) ?? []);
  return rows.length === 0
    ? `${it} did it at ${at}, and something else changed it after that.`
    : `${it} ran at ${at}, and ${together(rows)} did not confirm it.`;
}
/** Which phones keep "the last of us leaves" from being so. */
function stillHome(r: Reader, phones: Phones): string {
  const named = (state: string): string[] =>
    [...phones].flatMap(([id, said]) => {
      const name =
        said === state ? r.prepare('SELECT name FROM devices WHERE id = ?').get([id])?.['name'] : null;
      return typeof name === 'string' && name !== '' ? [quoted(name)] : [];
    });
  const [home, unknown] = [named('home'), named('unknown')];
  return [
    ...(home.length === 0 ? [] : [` ${listed(home)} last said that it is home.`]),
    ...(unknown.length === 0 ? [] : [` I do not know where ${listed(unknown)} is.`]),
  ].join('');
}
