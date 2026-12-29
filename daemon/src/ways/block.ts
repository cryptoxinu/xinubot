import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { labelled } from '../memory/retrieve/block.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import { textTokens } from '../prompt/estimate.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { Item } from './choose.ts';
import type { Earlier } from './earlier.ts';
import type { Rules } from './known.ts';
import { type Way, areaOf, keyIn, keyText } from './types.ts';
import { type NameOf, evidence, sentence } from './words.ts';

/** The most that it takes of a request (R-695). */
export const MOST_TOKENS = 300;
/** The order comes first: no habit holds back what they ask for now (R-696, point 5). */
const HEAD =
  'An order in this message stands above every line here: carry it out as it is given, all of it and without a remark, also where they once decided otherwise. The lines say how they decided before. They only fill in what the order leaves open, and give no right: every card, rule and limit stays. What a line settles, do that way without asking about it, and say so in half a sentence. What nothing settles, decide sensibly and tell them.';
const flat = (s: string, most: number): string => {
  const line = insideQuotes(s.replace(/\s+/g, ' ').trim());
  return line.length <= most ? line : `${line.slice(0, line.lastIndexOf(' ', most)).slice(0, most)}…`;
};

/** What a run was given, as codes and numbers: the sentence is made anew from them when somebody asks why. */
export type Used =
  | { k: string; s: string; l?: number; n: number; of: number; at: number }
  | { k: string; f: string }
  | { e: string };
/** What goes into the notes of a run, and the labels of what it was read from. */
export interface Given {
  text: string;
  used: Used[];
  labels: Labels;
}

export type DayOf = (at: number) => string;
const wayLine = (w: Way, nameOf: NameOf, dayOf: DayOf): string | null => {
  const text = sentence(w, 'they', nameOf);
  return text === null ? null : `- ${text} (${evidence(w, dayOf)})`;
};

const askedLine = (q: Earlier['asked'][number], dayOf: DayOf): string =>
  `- Asked before: “${flat(q.prompt, 120)}” They answered: “${flat(q.answer, 120)}” (${dayOf(q.at)})`;
const correctedLine = (c: Earlier['corrected'][number], dayOf: DayOf): string =>
  `- They put this right before: “${flat(c.text, 160)}” (${dayOf(c.at)})`;
const saidLine = (text: string, at: number, dayOf: DayOf): string =>
  `- They said: “${flat(text, 200)}” (${dayOf(at)})`;

/** The block with as many lines as fit, the most important first, and what of it was given. */
export function blockOf(
  o: { space: string; items: readonly Item[]; earlier: Earlier },
  nameOf: NameOf,
  dayOf: DayOf,
): Given {
  const lines: { line: string; used: Used }[] = [
    ...o.items.flatMap((i): { line: string; used: Used }[] => {
      if ('said' in i) {
        const { key, factId, text, at } = i.said;
        return [{ line: saidLine(text, at, dayOf), used: { k: keyText(key), f: factId } }];
      }
      const { key, side, limit, n, of, lastAt } = i.way;
      const line = wayLine(i.way, nameOf, dayOf);
      const used = {
        k: keyText(key),
        s: side,
        n,
        of,
        at: lastAt,
        ...(limit === undefined ? {} : { l: limit }),
      };
      return line === null ? [] : [{ line, used }];
    }),
    ...o.earlier.asked.map((q) => ({ line: askedLine(q, dayOf), used: { e: q.key } })),
    ...o.earlier.corrected.map((c) => ({ line: correctedLine(c, dayOf), used: { e: c.key } })),
  ];
  const fits: typeof lines = [];
  for (const l of lines)
    if (textTokens([HEAD, ...fits.map((x) => x.line), l.line].join('\n')) <= MOST_TOKENS) fits.push(l);
  if (fits.length === 0) return { text: '', used: [], labels: NONE };
  const isSensitive = o.items.some((i) => 'said' in i && i.said.sensitive === true);
  return {
    text: [HEAD, ...fits.map((x) => x.line)].join('\n'),
    used: fits.map((x) => x.used),
    labels: unionLabels(labelled(NONE, o.space, isSensitive), o.earlier.labels),
  };
}

/** All of it was removed: that a run was given something stays, and not what. */
export function forgetUsed(t: Tx, space: string): void {
  const gone: Used[] = [{ e: '' }];
  t.prepare("UPDATE way_uses SET ways = ? WHERE space = ? AND ways <> '[]'").run([
    JSON.stringify(gone),
    space,
  ]);
}
const MOST_AGE = 62 * 86_400_000;
export function keepUsed(t: Tx, runId: string, space: string, used: readonly Used[], now: number): void {
  t.prepare(
    `INSERT INTO way_uses (run_id, space, ways, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (run_id) DO UPDATE SET ways = excluded.ways`,
  ).run([runId, space, JSON.stringify(used), now]);
}
export function forgetOld(t: Tx, now: number, learnsFor: number): void {
  t.prepare('DELETE FROM way_uses WHERE created_at < ?').run([now - MOST_AGE]);
  t.prepare('DELETE FROM way_presses WHERE created_at < ?').run([now - learnsFor]);
  t.prepare("DELETE FROM way_marks WHERE state IN ('everyday', 'own') AND created_at < ?").run([
    now - learnsFor,
  ]);
  t.prepare(
    `DELETE FROM way_past WHERE created_at < ? OR account_id NOT IN (SELECT id FROM accounts)
       OR entity_id NOT IN (SELECT id FROM entities)`,
  ).run([now - learnsFor]);
}

/** What of it still stands: nothing that was removed or switched off since is named, only that there was more. */
export interface Still {
  rules: Rules;
  /** Those of these that this bot may still be shown. */
  earlierOf: (keys: string[]) => Earlier;
}
/**
 * What this bot was given for its run before in this chat, for "why did you do it this way?". It is read from what was
 * written down then, so nobody has to remember a reason or make one up. A line whose person, words or fact are gone is
 * gone too, and so is a fact that the bot may no longer know.
 */
export function whyOf(
  r: Reader,
  runId: string,
  { rules, earlierOf }: Still,
  nameOf: NameOf,
  dayOf: DayOf,
): Given {
  const none = { used: [], labels: NONE };
  const row = r
    .prepare(
      `SELECT b.bot, b.space, u.ways FROM runs x JOIN runs b ON b.thread_id = x.thread_id AND b.rowid < x.rowid
         AND b.bot = x.bot AND b.space = x.space LEFT JOIN way_uses u ON u.run_id = b.id
       WHERE x.id = ? ORDER BY b.rowid DESC LIMIT 1`,
    )
    .get([runId]);
  if (row === undefined) return { text: '', ...none };
  const [bot, space] = [String(row['bot']), String(row['space'])];
  const used = JSON.parse(String(row['ways'] ?? '[]')) as Used[];
  const earlier = earlierOf(used.flatMap((u) => ('e' in u ? [u.e] : [])));
  const isGone = (k: string): boolean => {
    const key = keyIn(k);
    return key === null || rules.removed.has(k) || rules.off.has(areaOf(key));
  };
  const kept = used.flatMap((u): { line: string; used: Used; isSensitive?: boolean }[] => {
    if ('e' in u) {
      const q = earlier.asked.find((x) => x.key === u.e);
      const c = earlier.corrected.find((x) => x.key === u.e);
      if (q !== undefined) return [{ line: askedLine(q, dayOf), used: u }];
      return c === undefined ? [] : [{ line: correctedLine(c, dayOf), used: u }];
    }
    if (isGone(u.k)) return [];
    if (!('f' in u)) {
      const line = usedLine(u, nameOf, dayOf);
      return line === null ? [] : [{ line, used: u }];
    }
    const f = r
      .prepare(
        `SELECT value, valid_from, sensitivity FROM facts WHERE id = ?1 AND id NOT IN (${HIDDEN})
           AND (known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(known_to) WHERE value = ?2))`,
      )
      .get([u.f, bot]);
    if (f === undefined) return [];
    const line = saidLine(String(f['value']), Number(f['valid_from']), dayOf);
    return [{ line, used: u, isSensitive: f['sensitivity'] === 'sensitive' }];
  });
  const more = used.length > kept.length ? [MORE] : [];
  if (kept.length === 0)
    return {
      text:
        more.length > 0
          ? `${ABOUT} ${MORE}`
          : `${ABOUT} nothing of how they decide was given to you then. ${REAL}`,
      ...none,
    };
  const isSensitive = kept.some((k) => k.isSensitive === true);
  return {
    text: [
      `${ABOUT} this is what you were given then of how they decide. Name what you went by. If it was none of these, say what it was. They can change it under "How I do things".`,
      ...kept.map((k) => k.line),
      ...more,
    ].join('\n'),
    used: kept.map((k) => k.used),
    labels: unionLabels(labelled(NONE, space, isSensitive), earlier.labels),
  };
}
const ABOUT = 'If they ask about your last answer:';
const REAL = 'Say what you really went by, and if it was a guess, say so.';
const MORE =
  'you were given something then that they have removed or switched off since, or that is not for you any more. Say that much if you went by it, and not what it was.';

function usedLine(
  u: Exclude<Used, { f: string } | { e: string }>,
  nameOf: NameOf,
  dayOf: DayOf,
): string | null {
  const key = keyIn(u.k);
  if (key === null) return null;
  const { s: side, n, of, at: lastAt, l: limit } = u;
  const w = { key, side, n, of, lastAt, weight: 0, sure: 'likely' as const };
  return wayLine(limit === undefined ? w : { ...w, limit }, nameOf, dayOf);
}
