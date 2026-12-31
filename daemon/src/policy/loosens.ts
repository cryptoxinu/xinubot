import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { ASK_FIRST, FULL_ACCESS, SEND_KEY, botOfAccess, isAccessKey, isWideAccess } from './access-items.ts';
import { SETTING_KEY, isBrake } from './host-view.ts';
import {
  MODES,
  isSetting,
  modeOf,
  primaryOf,
  spacesOf,
  spacesUnset,
  toolsOf,
  toolsUnset,
} from './settings.ts';
import { MAIL_KEYS, mailboxIn } from './mail-items.ts';
import { NODE_KEYS } from './node-items.ts';
import { NOTES_KEYS } from './notes-items.ts';
import { TELEGRAM_KEYS } from './telegram-items.ts';
import { SLACK_KEYS } from './slack-items.ts';
import { SHEET_KEYS } from './sheet-items.ts';
import { serverToolsRule } from './registries.ts';
import {
  DEFAULT_REPLIES,
  DEFAULT_UNDO_SECONDS,
  HOST_APPROVAL,
  REPLIES_PER_DAY,
  countingItems,
  countingValue,
} from './signed-items.ts';
import { WIKI_KEYS, readsMore } from './wiki-items.ts';

export { SETTING_KEY };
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
    if (
      !settings.includes(i) &&
      (i.kind === 'bot_permission'
        ? isLooserBot(r, i)
        : isLooser(i, countingValue(r, i.kind, i.key), () => countingValue(r, i.kind, FULL_ACCESS)))
    )
      loose.add(i.key);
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

function isLooser({ kind, key, value: after }: Change, before: unknown, ofAll: () => unknown): boolean {
  if (kind !== 'thing_setting') return true;
  if (SEND_KEY.test(key)) return after === 'send' && before !== 'send';
  if (isAccessKey(key)) {
    if (isWideAccess(after)) return true;
    // Without "Ask first" a bot goes by the choice of every bot, or by its mode where there is none.
    return after === null && before === ASK_FIRST && (botOfAccess(key) === null || ofAll() !== ASK_FIRST);
  }
  if (key === HOST_APPROVAL) return after !== null;
  if (key === 'undo_seconds')
    return Number(after ?? DEFAULT_UNDO_SECONDS) < Number(before ?? DEFAULT_UNDO_SECONDS);
  if (key === REPLIES_PER_DAY) return Number(after ?? DEFAULT_REPLIES) > Number(before ?? DEFAULT_REPLIES);
  if (isBrake(key)) return after !== true && before === true;
  // With whom a mailbox is changes what counts as the owner's, either way.
  if (mailboxIn(key) !== null) return true;
  // Switching it off holds at once, also while Xinu Host is silent.
  if (
    [MAIL_KEYS, TELEGRAM_KEYS, SHEET_KEYS, NOTES_KEYS, NODE_KEYS, 'mac-folders:'].some((keys) =>
      key.startsWith(keys),
    )
  )
    return after !== null;
  if (key.startsWith(WIKI_KEYS)) return readsMore(before, after);
  if (key.startsWith(SLACK_KEYS)) return after === null ? before === 'none' : after !== 'none';
  if (key.startsWith('mcp:')) return serverToolsRule()?.loosens(key, after) ?? true;
  return true;
}

/** Judged by what the bot has before and after, with what the first bot has of which nothing is said. */
function isLooserBot(r: Reader, { key, value }: Change): boolean {
  const dot = key.indexOf('.');
  const [bot, right] = [key.slice(0, dot), key.slice(dot + 1)];
  const isMore = (had: unknown, wanted: Json): boolean =>
    !Array.isArray(wanted) || wanted.some((x) => !Array.isArray(had) || !had.includes(x));
  switch (right) {
    case 'mode':
      return MODES.findIndex((m) => m === (value ?? 'ask')) > MODES.indexOf(modeOf(r, bot));
    case 'tools.allow': {
      const had = toolsOf(r, bot);
      return had !== null && isMore(had, value ?? toolsUnset(bot));
    }
    case 'spaces':
      return isMore(spacesOf(r, bot), value ?? spacesUnset(bot));
    case 'primary':
      return value !== null && primaryOf(r) !== bot;
    default:
      return value !== null && isMore(countingValue(r, 'bot_permission', key), value);
  }
}
