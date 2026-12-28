import type { Json } from '@xinu/proto';
import { ASK_FIRST, SEND_KEY, isAccessKey } from './access-items.ts';
import { sameJson } from './case.ts';
import {
  DEFAULT_REPLIES,
  DEFAULT_UNDO_SECONDS,
  MODES,
  REPLIES_PER_DAY,
  SETTING_KEY,
  isListOfFirst,
  isLocalOnlyKey,
  isWidening,
} from './host-view.ts';

const LISTS = /\.(?:spaces|tools\.allow|tools\.pinned|peers_readable)$/;
/** From the least to the most. */
const SETTINGS: readonly Json[] = ['block', 'always_ask', 'allow'];
type Value = Json | undefined;

/**
 * Of two values of one rule, the one before a change and the one after it, what lets no more happen than either. It
 * stands while Xinu Host is silent: what takes away holds at once, and what gives waits. Undefined: as if nothing were set.
 */
export function narrower(kind: string, key: string, before: Value, after: Value): Value {
  if (sameJson(before ?? null, after ?? null)) return after;
  if (kind === 'limit') return lowerLimit(key, ceilingIn(before), ceilingIn(after));
  if (kind === 'thing_setting') return narrowerSetting(key, before, after);
  if (kind !== 'bot_permission') return undefined;
  if (key.endsWith('.mode')) return MODES[Math.min(modeAt(before), modeAt(after))];
  if (!LISTS.test(key)) return undefined;
  if (Array.isArray(before) && Array.isArray(after))
    return after.filter((x) => before.some((y) => sameJson(x, y)));
  // Without a list the first bot has everything, and any other bot nothing.
  return isListOfFirst(key) ? (after ?? before) : undefined;
}

const modeAt = (v: Value): number => {
  const at = MODES.findIndex((m) => m === (v ?? 'ask'));
  return at < 0 ? 0 : at;
};

function ceilingIn(v: Value): number | null {
  const { ceilingMicro } = (v ?? {}) as { ceilingMicro?: Json };
  return typeof ceilingMicro === 'number' ? ceilingMicro : null;
}
function lowerLimit(key: string, before: number | null, after: number | null): Value {
  // Without one of these no money goes out, and without any other nothing holds it.
  if (isWidening(key) && (before === null || after === null)) return undefined;
  const ceilingMicro = Math.min(before ?? Infinity, after ?? Infinity);
  return Number.isFinite(ceilingMicro) ? { ceilingMicro } : undefined;
}

function narrowerSetting(key: string, before: Value, after: Value): Value {
  if (SETTING_KEY.test(key)) {
    // Unset lets as much happen as `allow` does, and a word that nobody knows nothing.
    const [had, has] = [before, after].map((v) => (v === undefined ? 2 : Math.max(0, SETTINGS.indexOf(v))));
    const least = Math.min(had ?? 0, has ?? 0);
    return least === 2 ? undefined : SETTINGS[least];
  }
  if (isLocalOnlyKey(key)) return before === true || after === true ? true : undefined;
  if (SEND_KEY.test(key)) return 'show';
  // Of two lists of full access, the one that counted already.
  if (isAccessKey(key))
    return before === ASK_FIRST || after === ASK_FIRST ? ASK_FIRST : after === undefined ? undefined : before;
  if (key === 'undo_seconds')
    return Math.max(Number(before ?? DEFAULT_UNDO_SECONDS), Number(after ?? DEFAULT_UNDO_SECONDS));
  if (key === REPLIES_PER_DAY)
    return Math.min(Number(before ?? DEFAULT_REPLIES), Number(after ?? DEFAULT_REPLIES));
  if (key.startsWith('skill:')) return isOff(after) ? after : isOff(before) ? before : undefined;
  return undefined;
}
/** Of a skill that is switched off, whatever else its setting says. */
export const isOff = (v: Value): boolean =>
  v === false || (typeof v === 'object' && v !== null && !Array.isArray(v) && v['enabled'] === false);
