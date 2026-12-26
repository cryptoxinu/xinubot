import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** Of the files that a starter makes, those that go on being ours. What a bot knows is its own from its first day. */
export const isOurs = (part: string): boolean =>
  part === 'BOT.yaml' || part === 'SOUL.md' || /^(?:skills|automations)\//.test(part);

/** The texts of a bot by their place below its folder. */
export type Parts = ReadonlyMap<string, string>;
export interface Given {
  recipe: string;
  version: string;
  parts: Parts;
  /** The change with which it was given last. */
  changeId: string;
}

/** Null: the owner's own bot. */
export function givenTo(r: Reader, bot: string): Given | null {
  const rows = r.prepare('SELECT * FROM shipped_parts WHERE bot = ? ORDER BY part').all([bot]);
  const [first] = rows;
  if (first === undefined) return null;
  return {
    ...{ recipe: String(first['recipe']), version: String(first['version']) },
    changeId: String(first['change_id']),
    parts: new Map(
      rows.map((x) => [String(x['part']), String(x['given'])] as const).filter(([part]) => isOurs(part)),
    ),
  };
}
/** Each bot that came from a starter, with the version of it that it was given last. */
export const versionsGiven = (r: Reader): { bot: string; version: string }[] =>
  r
    .prepare('SELECT DISTINCT bot, version FROM shipped_parts ORDER BY bot')
    .all()
    .map((x) => ({ bot: String(x['bot']), version: String(x['version']) }));

/** From here on this is what the bot was given, also where the owner has kept their own. */
export function putGiven(t: Tx, bot: string, g: Given, at: number): void {
  t.prepare('DELETE FROM shipped_parts WHERE bot = ?').run([bot]);
  const put = t.prepare(
    `INSERT INTO shipped_parts (bot, part, recipe, version, given, change_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [part, text] of g.parts) put.run([bot, part, g.recipe, g.version, text, g.changeId, at]);
}

/** `skipped`: something is wrong with the bot or with its starter. It is tried again at each start. */
export type UpdateOfBot = 'given' | 'skipped' | 'taken_back';
export interface BotUpdate {
  bot: string;
  version: string;
  state: UpdateOfBot;
  /** What was written at once. Null: there were only offers, or nothing at all. */
  changeId: string | null;
  at: number;
}
const updateOf = (x: Record<string, unknown>): BotUpdate => ({
  ...{ bot: String(x['bot']), version: String(x['version']), state: x['state'] as UpdateOfBot },
  ...{ changeId: x['change_id'] === null ? null : String(x['change_id']), at: Number(x['created_at']) },
});
/** The newest first. */
export const updatesOfBots = (r: Reader): BotUpdate[] =>
  r.prepare('SELECT * FROM shipped_updates ORDER BY created_at DESC, bot').all().map(updateOf);
export function updateOfBot(r: Reader, bot: string, version: string): BotUpdate | null {
  const row = r.prepare('SELECT * FROM shipped_updates WHERE bot = ? AND version = ?').get([bot, version]);
  return row === undefined ? null : updateOf(row);
}
export function putUpdate(t: Tx, u: BotUpdate): void {
  t.prepare(
    `INSERT INTO shipped_updates (bot, version, state, change_id, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (bot, version) 
       DO UPDATE SET state = excluded.state, change_id = excluded.change_id, created_at = excluded.created_at`,
  ).run([u.bot, u.version, u.state, u.changeId, u.at]);
}
/** One that was skipped and then had nothing new is no news. */
export function dropUpdate(t: Tx, bot: string, version: string): void {
  t.prepare('DELETE FROM shipped_updates WHERE bot = ? AND version = ?').run([bot, version]);
}
