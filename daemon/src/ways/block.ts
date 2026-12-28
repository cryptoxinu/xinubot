import type { Reader } from '../engine/rows.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import { textTokens } from '../prompt/estimate.ts';
import type { Tx } from '../store/index.ts';
import { type Item, areasIn } from './choose.ts';
import type { Earlier } from './earlier.ts';
import { type Way, keyIn, keyText } from './types.ts';
import { type NameOf, evidence, sentence } from './words.ts';

/** The most that it takes of a request (R-695). */
export const MOST_TOKENS = 300;
const HEAD =
  'How they decided before. It fills in only what their words leave open, and gives no right: every card, rule and limit stays. An order of theirs that goes another way is carried out as given, without a remark. Where one of these settles something, choose as they would, say so in half a sentence, and do not ask what stands here.';
const THIN =
  'Nothing is known yet of how they decide in this. Where their words leave open something that matters, ask once with ask_owner and options: it is kept for the next time.';
const flat = (s: string, most: number): string => {
  const line = insideQuotes(s.replace(/\s+/g, ' ').trim());
  return line.length <= most ? line : `${line.slice(0, line.lastIndexOf(' ', most)).slice(0, most)}…`;
};

/** What a run was given, as codes and numbers: the sentence is made anew from them when somebody asks why. */
export type Used =
  | { k: string; s: string; l?: number; n: number; of: number; at: number }
  | { k: string; f: string }
  | { q: string }
  | { m: string };

type DayOf = (at: number) => string;
const wayLine = (w: Way, nameOf: NameOf, dayOf: DayOf): string | null => {
  const text = sentence(w, 'they', nameOf);
  return text === null ? null : `- ${text} (${evidence(w, dayOf)})`;
};

/** The block with as many lines as fit, the most important first, and what of it was given. */
export function blockOf(
  o: { words: string; items: readonly Item[]; earlier: Earlier; asksOnce: boolean },
  nameOf: NameOf,
  dayOf: DayOf,
): { text: string; used: Used[] } {
  const lines: { line: string; used: Used }[] = [
    ...o.items.flatMap((i): { line: string; used: Used }[] => {
      if ('said' in i) {
        const { key, factId, text, at } = i.said;
        return [
          {
            line: `- They said: “${flat(text, 200)}” (${dayOf(at)})`,
            used: { k: keyText(key), f: factId },
          },
        ];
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
    ...o.earlier.asked.map((q) => ({
      line: `- Asked before: “${flat(q.prompt, 120)}” They answered: “${flat(q.answer, 120)}” (${dayOf(q.at)})`,
      used: { q: q.cardId },
    })),
    ...o.earlier.corrected.map((c) => ({
      line: `- They put this right before: “${flat(c.text, 160)}” (${dayOf(c.at)})`,
      used: { m: c.messageId },
    })),
  ];
  const fits: typeof lines = [];
  for (const l of lines)
    if (textTokens([HEAD, ...fits.map((x) => x.line), l.line].join('\n')) <= MOST_TOKENS) fits.push(l);
  if (fits.length > 0)
    return { text: [HEAD, ...fits.map((x) => x.line)].join('\n'), used: fits.map((x) => x.used) };
  const areas = areasIn(o.words);
  const isThin = o.asksOnce && (areas.includes('scheduling') || areas.includes('spending'));
  return { text: isThin ? THIN : '', used: [] };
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
  t.prepare(
    `DELETE FROM way_past WHERE created_at < ? OR account_id NOT IN (SELECT id FROM accounts)
       OR entity_id NOT IN (SELECT id FROM entities)`,
  ).run([now - learnsFor]);
}

/**
 * What this bot was given for its run before in this chat, for "why did you do it this way?". It is read from what was
 * written down then, so nobody has to remember a reason or make one up. A line whose person, words or fact are gone is
 * gone too, and so is a fact that the bot may no longer know.
 */
export function whyOf(
  r: Reader,
  runId: string,
  nameOf: NameOf,
  dayOf: DayOf,
): { text: string; used: Used[] } {
  const row = r
    .prepare(
      `SELECT b.id, b.bot, u.ways FROM runs x JOIN runs b ON b.thread_id = x.thread_id AND b.id <> x.id
         AND b.bot = x.bot AND b.created_at <= x.created_at AND b.space = x.space LEFT JOIN way_uses u ON u.run_id = b.id
       WHERE x.id = ? ORDER BY b.created_at DESC, b.id DESC LIMIT 1`,
    )
    .get([runId]);
  if (row === undefined) return { text: '', used: [] };
  const used = JSON.parse(String(row['ways'] ?? '[]')) as Used[];
  const kept = used.flatMap((u) => {
    const line = lineOf(r, u, String(row['bot']), nameOf, dayOf);
    return line === null ? [] : [{ line, used: u }];
  });
  if (kept.length === 0)
    return {
      text: 'If they ask about your last answer: nothing of how they decide was given to you then. Say what you really went by, and if it was a guess, say so.',
      used: [],
    };
  return {
    text: [
      'If they ask about your last answer: this is what you were given then of how they decide. Name what you went by. If it was none of these, say what it was. They can change it under "How I do things".',
      ...kept.map((k) => k.line),
    ].join('\n'),
    used: kept.map((k) => k.used),
  };
}
function lineOf(r: Reader, u: Used, bot: string, nameOf: NameOf, dayOf: DayOf): string | null {
  if ('q' in u) {
    const c = r.prepare('SELECT body FROM cards WHERE id = ?').get([u.q]);
    const { prompt, answer } = JSON.parse(String(c?.['body'] ?? '{}')) as {
      prompt?: string;
      answer?: string;
    };
    if (prompt === undefined || answer === undefined) return null;
    return `- Asked before: “${flat(prompt, 120)}” They answered: “${flat(answer, 120)}”`;
  }
  if ('m' in u)
    return r.prepare('SELECT 1 AS n FROM messages WHERE id = ?').get([u.m]) === undefined
      ? null
      : '- Something that they put right before';
  if ('f' in u) {
    const f = r
      .prepare(
        `SELECT value, valid_from FROM facts WHERE id = ?1 AND id NOT IN (${HIDDEN})
           AND (known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(known_to) WHERE value = ?2))`,
      )
      .get([u.f, bot]);
    return f === undefined
      ? null
      : `- They said: “${flat(String(f['value']), 200)}” (${dayOf(Number(f['valid_from']))})`;
  }
  const key = keyIn(u.k);
  if (key === null) return null;
  const { s: side, n, of, at: lastAt, l: limit } = u;
  const w = { key, side, n, of, lastAt, weight: 0, sure: 'likely' as const };
  return wayLine(limit === undefined ? w : { ...w, limit }, nameOf, dayOf);
}
