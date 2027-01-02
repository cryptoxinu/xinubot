import type { Reader } from '../engine/rows.ts';
import { textTokens } from '../prompt/estimate.ts';
import { type Entry, saidIn } from '../runtime/history.ts';
import type { Finding } from './find.ts';
import { HOW, type Listed, isLine } from './index-text.ts';
import type { ListedSkill } from './types.ts';

/** What stands beside a message is paid with each request of its run. */
const MAX_TOKENS = 150;
const MOST_NEWS = 5;

/** The words that the owner typed or spoke. What they pasted or attached names no skill. */
export const ownWords = (input: readonly Entry[]): string =>
  saidIn(input.flatMap((e) => e.parts))
    .filter((x) => x.by === 'owner')
    .map((x) => x.text)
    .join('\n');

/** The session of a run: when it began, and the blob of what each of its requests begins with. */
export function sessionOf(r: Reader, runId: string): { since: number; prefix: string } | null {
  const row = r
    .prepare(
      `SELECT s.started_at, s.prefix_blob FROM runs AS x JOIN threads AS t ON t.id = x.thread_id
       JOIN sessions AS s ON s.thread_id = t.id AND s.session_no = t.session_no WHERE x.id = ?`,
    )
    .get([runId]);
  return row === undefined ? null : { since: Number(row['started_at']), prefix: String(row['prefix_blob']) };
}

export interface News {
  /** Now there in another form, or for the first time. */
  changed: { name: string; line: string }[];
  gone: string[];
}
type On = Pick<ListedSkill, 'name' | 'origin'> & { line: string };
/**
 * In what the index that this conversation began with is wrong now. It is said beside every message as long as it is so:
 * what stood beside an earlier one is not kept for ever, and the index itself does not change.
 */
export function newsOf(frozen: Listed, on: readonly On[], touched: ReadonlySet<string>): News {
  const now = new Set(on.map((s) => s.name));
  return {
    changed: on
      .filter((s) => {
        if (touched.has(placeOf(s))) return true;
        const line = frozen.lines.get(s.name);
        return line === undefined ? !frozen.names.has(s.name) && !frozen.more : !isLine(line, s.line);
      })
      .map(({ name, line }) => ({ name, line })),
    // Only what was listed can be missed: of any other one the bot never heard.
    gone: [...frozen.names].filter((name) => !now.has(name)),
  };
}
const placeOf = (s: Pick<On, 'name' | 'origin'>): string => `${s.origin} ${s.name}`;

/** The skills of a bot in `home/` of which a file was written since then, but for what is learned of single sites. */
export function touchedSince(r: Reader, bot: string, since: number): Set<string> {
  const touched = new Set<string>();
  for (const [origin, root] of [
    ['bot', `bots/${bot}/skills/`],
    ['shared', 'skills/'],
  ] as const) {
    const rows = r
      .prepare(
        `SELECT DISTINCT p.path FROM home_paths AS p JOIN home_changes AS c ON c.n = p.n
         WHERE c.created_at > ? AND p.path >= ? AND p.path < ?`,
      )
      // '0' comes after '/', so this is the end of everything below the folder.
      .all([since, root, root.replace(/\/$/, '0')]);
    for (const { path } of rows) {
      const [name = '', folder] = String(path).slice(root.length).split('/');
      if (folder !== 'sites') touched.add(placeOf({ origin, name }));
    }
  }
  return touched;
}

/** Whether the index holds a skill without its line, or only counts it. */
export const lacksLine = (frozen: Listed, name: string): boolean =>
  !frozen.lines.has(name) && (frozen.names.has(name) || frozen.more);

/**
 * The lines beside a message, made of names and of lines that the index could hold too. `others`: those near the message
 * that the index has no room to say more of. A skill that only seems to be meant is not named: its line is in the index,
 * and in ordinary talk most of such guesses were wrong, each with the word "load" beside it.
 */
export function hintText(
  found: readonly Finding[],
  news: News,
  others: readonly { name: string; line: string }[] = [],
): string {
  const named = found.filter((f) => f.named).map((f) => f.name);
  const lines = [
    ...(named.length === 0
      ? []
      : [`The owner names ${named.join(', ')}: load it before you begin, with ${HOW}.`]),
    ...news.changed.slice(0, MOST_NEWS).map((s) => `New or changed: ${s.name}: ${s.line}`),
    ...(news.gone.length === 0 ? [] : [`No longer there: ${news.gone.slice(0, MOST_NEWS).join(', ')}`]),
    ...others.map((s) => `Also there: ${s.name}: ${s.line}`),
  ];
  while (lines.length > 1 && textTokens(lines.join('\n')) > MAX_TOKENS) lines.pop();
  return lines.join('\n');
}
