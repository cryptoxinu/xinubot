import type { Reader } from '../engine/rows.ts';
import { textTokens } from '../prompt/estimate.ts';
import { type Entry, saidIn } from '../runtime/history.ts';
import type { Finding } from './find.ts';
import { HOW } from './index-text.ts';
import type { SkillSettings } from './settings.ts';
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

/**
 * Since when the skills may differ from what the conversation has said of them: the last run of this thread, or the
 * beginning of the session when there was none in it.
 */
export function sinceOf(r: Reader, runId: string): number | null {
  const run = r.prepare('SELECT thread_id, created_at FROM runs WHERE id = ?').get([runId]);
  if (run === undefined) return null;
  const thread = String(run['thread_id']);
  const session = r
    .prepare('SELECT started_at FROM sessions WHERE thread_id = ? ORDER BY session_no DESC LIMIT 1')
    .get([thread]);
  if (session === undefined) return null;
  const last = r
    .prepare('SELECT max(created_at) AS at FROM runs WHERE thread_id = ? AND id <> ? AND created_at <= ?')
    .get([thread, runId, Number(run['created_at'])]);
  return Math.max(Number(session['started_at']), Number(last?.['at'] ?? 0));
}

export interface News {
  /** Now there in another form, or for the first time. */
  changed: { name: string; line: string }[];
  gone: string[];
}
/** What has become of the skills of a bot since then. `on`: those that it can load now, each with its line. */
export function newsSince(
  r: Reader,
  o: {
    bot: string;
    since: number;
    on: readonly (Pick<ListedSkill, 'name' | 'origin' | 'key'> & { line: string })[];
    settings: SkillSettings;
  },
): News {
  const roots = [`bots/${o.bot}/skills/`, 'skills/'];
  const touched = new Set<string>();
  for (const root of roots) {
    const rows = r
      .prepare(
        `SELECT DISTINCT p.path FROM home_paths AS p JOIN home_changes AS c ON c.n = p.n
         WHERE c.created_at > ? AND p.path >= ? AND p.path < ?`,
      )
      // '0' comes after '/', so this is the end of everything below the folder.
      .all([o.since, root, root.replace(/\/$/, '0')]);
    for (const { path } of rows) touched.add(String(path).slice(root.length).split('/', 1)[0] ?? '');
  }
  for (const [key, { since }] of o.settings)
    if (since > o.since && (!key.startsWith('skill:bot/') || key.startsWith(`skill:bot/${o.bot}:`)))
      touched.add(key.slice(key.lastIndexOf(':') + 1));
  const now = new Map(o.on.map((s) => [s.name, s.line]));
  return {
    changed: [...touched].sort().flatMap((name) => {
      const line = now.get(name);
      return line === undefined ? [] : [{ name, line }];
    }),
    gone: [...touched].sort().filter((name) => !now.has(name)),
  };
}

/** The lines beside a message, made of names and of lines that the index could hold too. */
export function hintText(found: readonly Finding[], news: News): string {
  const names = found.map((f) => f.name).join(', ');
  const lines = [
    ...(found.length === 0
      ? []
      : found.some((f) => f.named)
        ? [`The owner names ${names}: load it before you begin, with ${HOW}.`]
        : [
            `Perhaps meant: ${names}. If that is what the owner asks for, load it before you begin, with ${HOW}.`,
          ]),
    ...news.changed.slice(0, MOST_NEWS).map((s) => `New or changed: ${s.name}: ${s.line}`),
    ...(news.gone.length === 0 ? [] : [`No longer there: ${news.gone.slice(0, MOST_NEWS).join(', ')}`]),
  ];
  while (lines.length > 1 && textTokens(lines.join('\n')) > MAX_TOKENS) lines.pop();
  return lines.join('\n');
}
