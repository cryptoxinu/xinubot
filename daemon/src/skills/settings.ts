import type { Json } from '@xinu/proto';
import { WORK } from '../desk/work-open.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { writeMeta } from '../gateway/meta.ts';
import { type Trust, itemsInForce } from '../policy/signed-items.ts';
import { hidesNothing } from './hidden.ts';
import { ALLOWED, scriptIn, scriptKey } from './scripts.ts';
import { MAX_SUMMARY } from './listed.ts';
import type { Tx } from '../store/index.ts';
import type { ListedSkill, SkillOrigin } from './types.ts';

/** What the owner has signed of one skill: a signed item of the kind `thing_setting` with the key `skill:<source>:<name>`. */
export interface SkillSetting {
  enabled: boolean;
  /** Of the skill that was on the sheet. Another one is not enabled by it, but for a newer version of one that ships. */
  digest: string;
  localSummary?: string;
  /** By path: the digest of the bytes that may be copied. */
  scripts: Record<string, string>;
  /** Empty: every bot. */
  bots: string[];
  /**
   * The owner says of these very bytes that they are as their own words, although somebody else wrote some of them. Only
   * their signature says so, and never of an extension.
   */
  vouched?: string;
}
export const SKILL_KEY = 'skill:';
/** `skill:bot/<bot>:<name>` for a skill of one bot, as two bots can have one of the same name. */
const KEY = /^skill:(?:bot\/([a-z0-9][a-z0-9-]{0,63})|([a-z0-9][a-z0-9-]{0,63})):[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DIGEST = /^[0-9a-f]{64}$/;

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Throws for a setting that nobody would read, or that would allow what cannot be allowed. */
export function checkSetting(key: string, value: Json): void {
  if (scriptIn(key) !== null) {
    if (value !== null && value !== ALLOWED) wrong('value', `is "${ALLOWED}" for a script, or null`);
    return;
  }
  const [, , source] = KEY.exec(key) ?? wrong('key', 'names no skill');
  if (value === null) return;
  const s = settingIn(value) ?? wrong('value', 'is no setting of a skill');
  const { localSummary: line } = s;
  if (line !== undefined) {
    if (line.trim() === '' || [...line].length > MAX_SUMMARY)
      wrong('localSummary', `has 1 to ${MAX_SUMMARY} characters`);
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line)) wrong('localSummary', 'is one line of plain characters');
    if (/:\/\/|\bwww\.|\]\(|<[a-z!/]/i.test(line)) wrong('localSummary', 'holds no link');
  }
  const own = source === undefined || source === 'shared';
  if (s.vouched !== undefined) {
    if (!own) wrong('vouched', 'is only for a skill of your own bots, not for one that came as it is');
    if (s.vouched !== s.digest) wrong('vouched', 'is for the text that is on the sheet');
  }
  // With the bot's own Mac its programs run there, whatever stands here: never on this Mac (`mayCopy`).
  if (!own && !WORK.open && Object.keys(s.scripts).length > 0)
    throw new XinuError(
      'unsupported',
      'a script that came with a skill of somebody else is not run before the bot has a Mac of its own (L60c)',
      { kind: 'not_built', lane: 'L60c' },
    );
}

export function settingIn(v: unknown): SkillSetting | null {
  if (!isObject(v)) return null;
  const { enabled, digest, localSummary, scripts = {}, bots = [], vouched, ...more } = v;
  const fits =
    typeof enabled === 'boolean' &&
    typeof digest === 'string' &&
    DIGEST.test(digest) &&
    (localSummary === undefined || typeof localSummary === 'string') &&
    isObject(scripts) &&
    Object.values(scripts).every((x) => typeof x === 'string' && DIGEST.test(x)) &&
    Array.isArray(bots) &&
    bots.every((x) => typeof x === 'string') &&
    (vouched === undefined || (typeof vouched === 'string' && DIGEST.test(vouched))) &&
    Object.keys(more).length === 0;
  if (!fits) return null;
  return {
    ...{ enabled, digest, scripts: scripts as Record<string, string>, bots: bots },
    ...(localSummary === undefined ? {} : { localSummary }),
    ...(vouched === undefined ? {} : { vouched }),
  };
}

interface Item {
  value: SkillSetting | null;
  trust: Trust;
  since: number;
  /**
   * Later texts of the same skill for which the setting holds too: edits that let it be used at no other time, each taken
   * by the owner on a card that said that the skill stays on (rule 23). Of whose words they are it says nothing.
   */
  carried?: readonly string[];
}
export type SkillSettings = ReadonlyMap<string, Item>;
const CARRIED = 'skill_carried:';
export function settingsOf(r: Reader): SkillSettings {
  const carried = new Map(
    r
      .prepare(`SELECT key, value FROM meta WHERE key GLOB '${CARRIED}*'`)
      .all([])
      .map((x) => [String(x['key']).slice(CARRIED.length), JSON.parse(String(x['value'])) as Carried]),
  );
  return new Map(
    itemsInForce(r, 'thing_setting')
      .filter((i) => i.key.startsWith(SKILL_KEY) && i.value !== null && scriptIn(i.key) === null)
      .map((i) => {
        const value = settingIn(i.value);
        const more = carried.get(i.key);
        // It is of the one setting that was signed then, and of no later one.
        const to = more !== undefined && more.from === value?.digest ? { carried: more.to } : {};
        return [i.key, { value, trust: i.trust, since: i.since, ...to }];
      }),
  );
}
interface Carried {
  /** The digest that the owner has signed. */
  from: string;
  to: string[];
}
/** Whether the owner has switched it on by their signature, for the text that it has now. */
export function isSignedOn(
  s: Pick<ListedSkill, 'key' | 'digest' | 'origin'>,
  settings: SkillSettings,
): boolean {
  const item = settings.get(s.key);
  return item?.trust === 'in_force' && item.value?.enabled === true && isAbout(s, item);
}
const MOST_CARRIED = 20;
/** The setting that is in force holds for this text of the skill too. */
export function carrySetting(t: Tx, key: string, digest: string, now: number): void {
  const item = settingsOf(t).get(key);
  if (item?.value == null) return;
  const to = [...new Set([...(item.carried ?? []), digest])].slice(-MOST_CARRIED);
  writeMeta(t, `skill_carried:${key}`, { from: item.value.digest, to }, now);
}

const IMPORTED: readonly SkillOrigin[] = ['external', 'plugin'];
export const isImported = (s: Pick<ListedSkill, 'origin'>): boolean => IMPORTED.includes(s.origin);

/**
 * Whether the owner's word was about this text. For a skill that comes with the program it is about each of its versions:
 * its words came with a release that the owner signed (L95, rule 24). For any other it ends when a byte changes, but for
 * an edit of a skill of their own bots that is no wider and that they took themselves.
 */
const isAbout = (s: Pick<ListedSkill, 'digest' | 'origin'>, { value, carried = [] }: Item): boolean =>
  s.origin === 'builtin' || value?.digest === s.digest || (!isImported(s) && carried.includes(s.digest));

/** Why a skill is off, or null when it is on. What takes away counts without a signature; what gives needs one. */
export function whyOff(s: ListedSkill, settings: SkillSettings): OffReason | null {
  const item = settings.get(s.key);
  const set = item?.value ?? null;
  if (item !== undefined && (set === null || !set.enabled)) return 'switched_off';
  const signed = set !== null && item?.trust === 'in_force';
  if (signed && isAbout(s, item)) return null;
  if (isImported(s)) return signed ? 'changed' : 'not_enabled';
  return s.off === true ? 'not_enabled' : null;
}
export type OffReason = 'switched_off' | 'changed' | 'not_enabled';
/** Whether this bot is one of those that the owner has it for. */
export function isOnFor(s: ListedSkill, bot: string, settings: SkillSettings): boolean {
  const bots = settings.get(s.key)?.value?.bots ?? [];
  return bots.length === 0 || bots.includes(bot);
}

/** Whether the owner has signed that a text of a stranger, as it is now, counts as theirs. It has to be one that they saw. */
export function isVouched(
  s: Pick<ListedSkill, 'key' | 'digest' | 'hidden' | 'origin'>,
  settings: SkillSettings,
): boolean {
  const item = settings.get(s.key);
  return (
    !isImported(s) && item?.trust === 'in_force' && item.value?.vouched === s.digest && hidesNothing(s.hidden)
  );
}

/** The line that the owner wrote for a skill of somebody else, while the setting that holds it counts. */
export function lineOf(s: ListedSkill, settings: SkillSettings): string {
  const item = settings.get(s.key);
  const line = item?.trust === 'in_force' && isAbout(s, item) ? item.value?.localSummary : undefined;
  return line === undefined || line === '' ? s.line : line;
}

/** Whether these very bytes of a script may be copied. For no skill with words of others (rule 10). */
export function mayCopy(
  s: ListedSkill,
  { settings, scripts }: { settings: SkillSettings; scripts: ReadonlySet<string> },
  path: string,
  sha: string,
): boolean {
  if (!s.trusted || isImported(s)) return false;
  const item = settings.get(s.key);
  const isInSetting = item?.trust === 'in_force' && item.value?.scripts[path] === sha;
  return isInSetting || scripts.has(scriptKey(s.key, path, sha));
}
