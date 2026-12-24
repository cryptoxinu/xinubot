import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { FIRST_BOT, isLocalOnlyKey, isSetting } from './settings.ts';
import { DEFAULT_UNDO_SECONDS, HOST_APPROVAL, countingItems, countingValue } from './signed-items.ts';

/** `<bot>/<space>/<tool>.<operation>`, where bot and space may be `*`. */
export const SETTING_KEY = /^(\*|[\w-]{1,64})\/(\*|[\w-]{1,64})\/([\w:.-]{1,256}\.[\w-]{1,128})$/;
export const TOOLS_KEY = /^[\w-]{1,64}\.tools\.allow$/;

interface Change {
  kind: string;
  key: string;
  value: Json;
}

/**
 * The keys of a change after which more is allowed than before, judged by the whole of it: an item that goes uncovers a
 * wider one, and two items of one change can hide each other. What nobody can compare counts as looser.
 */
export function loosenedBy(r: Reader, items: readonly Change[]): Set<string> {
  const settings = items.filter((i) => i.kind === 'thing_setting' && SETTING_KEY.test(i.key));
  const loose = new Set(loosenedSettings(r, settings));
  for (const i of items)
    if (!settings.includes(i) && isLooser(i, countingValue(r, i.kind, i.key))) loose.add(i.key);
  return loose;
}

const RANK = { block: 0, always_ask: 1, allow: 2 } as const;
const rankOf = (v: unknown): number => (v === undefined ? RANK.allow : isSetting(v) ? RANK[v] : RANK.block);

function loosenedSettings(r: Reader, changes: readonly Change[]): string[] {
  const before = new Map<string, unknown>(
    countingItems(r, 'thing_setting').map(({ key, value }) => [key, value]),
  );
  const after = new Map(before);
  for (const { key, value } of changes) {
    if (value === null) after.delete(key);
    else after.set(key, value);
  }
  const keys = [...new Set([...before.keys(), ...after.keys()])].flatMap((k) => {
    const [, bot, space, name] = SETTING_KEY.exec(k) ?? [];
    return bot === undefined || space === undefined || name === undefined ? [] : [{ bot, space, name }];
  });
  // Everybody whom some key names, and one whom none does.
  const bots = new Set([...keys.map((k) => k.bot), '*']);
  const spaces = new Set([...keys.map((k) => k.space), '*']);
  return changes
    .filter(({ key }) => {
      const [, bot, space, name = ''] = SETTING_KEY.exec(key) ?? [];
      const valueIn = (all: ReadonlyMap<string, unknown>, b: string, s: string): number =>
        rankOf(
          [`${b}/${s}`, `${b}/*`, `*/${s}`, '*/*']
            .map((who) => all.get(`${who}/${name}`))
            .find((v) => v !== undefined),
        );
      return [...bots]
        .filter((b) => bot === '*' || b === bot)
        .some((b) =>
          [...spaces]
            .filter((s) => space === '*' || s === space)
            .some((s) => valueIn(after, b, s) > valueIn(before, b, s)),
        );
    })
    .map(({ key }) => key);
}

function isLooser({ kind, key, value: after }: Change, before: unknown): boolean {
  if (kind === 'bot_permission') return isLooserBot(key, before, after);
  if (kind !== 'thing_setting') return true;
  if (key === HOST_APPROVAL) return after !== null;
  if (key === 'undo_seconds')
    return Number(after ?? DEFAULT_UNDO_SECONDS) < Number(before ?? DEFAULT_UNDO_SECONDS);
  if (isLocalOnlyKey(key)) return after !== true && before === true;
  return true;
}

const MODES: readonly unknown[] = ['read_only', 'ask', 'run_everything'];
const modeRank = (mode: unknown): number => MODES.indexOf(mode ?? 'ask');
/** Unset, a mode is `ask` and a list is empty, but for the first bot, which may ask for the use of any tool. */
function isLooserBot(key: string, before: unknown, after: Json): boolean {
  if (key.endsWith('.mode')) return modeRank(after) > modeRank(before);
  if (key === `${FIRST_BOT}.tools.allow`) {
    if (!Array.isArray(before)) return false;
    if (!Array.isArray(after)) return true;
  }
  if (after === null) return false;
  const had: unknown[] = Array.isArray(before) ? before : [];
  return !Array.isArray(after) || after.some((x) => !had.includes(x));
}
