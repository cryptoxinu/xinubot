import type { GrantBody, Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { SEND_KEY, isAccessKey, isOfAccess } from './access-items.ts';
import { checkAccess } from './access.ts';
import { wordsOfItem } from './signed-words.ts';
import { oddCharacters } from './odd-characters.ts';
import { applierOf, changeRulesOf } from './registries.ts';
import { SETTING_KEY, TOOLS_KEY, loosenedBy } from './loosens.ts';
import { SECOND_LOOK, isBrake, isLocalOnlyKey, isSetting, mcpServer } from './settings.ts';
import {
  HOST_APPROVAL,
  MAX_REPLIES,
  MAX_UNDO_SECONDS,
  REPLIES_PER_DAY,
  countingValue,
  itemLine,
  signedItem,
} from './signed-items.ts';
import { refusedWhom } from './untold.ts';

/** What one change may hold (R-143). */
const MAX_ITEMS = 20;
/** Of a connector: the server, each of its tools and the bots that get it are read and signed as one (L28a, rule 4). */
const MAX_OF_SERVER = 250;

/** One form for every key, so that none can write a second line into the text that the owner signs. */
export const ITEM_KEY = /^[\w:.*/@+-]{1,512}$/;
/** Kinds that a file on the disk may change. */
export const FILE_KINDS = ['thing_setting', 'bot_permission', 'provider_entry'] as const;
/** `denial`: takes one "Never" back, by its id. */
const ITEM_KINDS = [...FILE_KINDS, 'denial'] as const;

/** One item of a change. A value of null takes the item out of force. */
export type SettingItem = { kind: (typeof ITEM_KINDS)[number]; key: string; value: Json };
export type FolderItem = {
  kind: 'folder';
  folderId: string;
  hostChoice?: string;
  path: string;
  access: 'read' | 'write';
  space: string;
  /** What was found when it was asked for. The sheet shows it, and `copiedBy` is signed. */
  place?: 'own' | 'copied' | 'shared' | 'unknown';
  copiedBy?: string;
} & JsonObject;
export type FoundPlace = Pick<FolderItem, 'place' | 'copiedBy' | 'hostChoice'>;
const SPACE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The items of one change, all of one kind. Anything that nobody would read later is refused here. */
export function settingItems(given: readonly Json[]): SettingItem[] {
  if (given.length < 1 || given.length > MAX_OF_SERVER) wrong('a change has 1 to 20 items');
  const items = given.map(settingItem);
  if (!isOfOneServer(items)) {
    if (items.length > MAX_ITEMS) wrong('a change has 1 to 20 items');
    if (new Set(items.map((i) => i.kind)).size > 1) wrong('the items of a change are of one kind');
  }
  if (new Set(items.map((i) => i.key)).size < items.length) wrong('an item is there twice');
  // Its sheet says "Turn on full access", so nothing else stands on it.
  if (items.some(isOfAccess) && !items.every(isOfAccess))
    wrong('full access and whom bots may write to are changed by themselves');
  return items;
}

/** Whether they are what the owner signs of one connector, and the bots that may use it. */
function isOfOneServer(items: readonly SettingItem[]): boolean {
  const servers = items.flatMap((i) => (i.kind === 'thing_setting' ? [mcpServer(i.key)] : []));
  const [server] = servers;
  if (server === undefined || server === null || servers.some((s) => s !== server)) return false;
  return items.every(
    (i) => i.kind === 'thing_setting' || (i.kind === 'bot_permission' && TOOLS_KEY.test(i.key)),
  );
}

export function settingItem(v: Json): SettingItem {
  if (!isObject(v) || Object.keys(v).sort().join() !== 'key,kind,value') return wrong('this is no item');
  const { kind, key, value } = v;
  const known = ITEM_KINDS.find((k) => k === kind);
  if (known === undefined || typeof key !== 'string' || !ITEM_KEY.test(key) || value === undefined)
    return wrong('this is no item');
  checkValue(known, key, value);
  // Off is how each of these begins, so no row has to go on saying it.
  return { kind: known, key, value: isBrake(key) && value === false ? null : value };
}

/**
 * A suggested entry of a provider speaks of one sign-in. What the entry in force says of the others stays, and the owner
 * sees and signs the whole.
 */
export function wholeEntry(r: Reader, i: SettingItem): SettingItem {
  if (i.kind !== 'provider_entry' || !isObject(i.value)) return i;
  // What the owner did not sign is not carried over into what they sign next.
  const before = signedItem(r, i.kind, i.key);
  if (!isObject(before)) return i;
  // Nor does a suggestion that says nothing of what the owner chose for this space take that away.
  const chosen = i.value['chosen'] ?? before['chosen'];
  // Of its own sign-in it can take the yes for every model back with null; that of the others stays (R-563).
  const { everyModel: every } = i.value;
  const had = before['everyModel'];
  const everyModel = { ...(isObject(had) ? had : {}), ...(isObject(every) ? every : {}) };
  const value = {
    ...i.value,
    ...(chosen === undefined ? {} : { chosen }),
    ...(Object.keys(everyModel).length === 0 ? {} : { everyModel }),
  };
  const said = before['profiles'];
  if (!isObject(said)) return { ...i, value };
  const { profiles = {} } = i.value;
  if (!isObject(profiles)) return wrong('an entry names each sign-in');
  return { ...i, value: { ...value, profiles: { ...said, ...profiles } } };
}

function checkValue(kind: SettingItem['kind'], key: string, value: Json): void {
  if (kind === 'denial') {
    if (value !== null) wrong('a refusal can only be taken back');
    return;
  }
  if (kind === 'thing_setting') {
    if (SETTING_KEY.test(key)) {
      if (value !== null && !isSetting(value)) wrong('a setting is allow, always_ask or block');
      return;
    }
    if (key === 'undo_seconds') {
      const fits =
        typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_UNDO_SECONDS;
      if (value !== null && !fits) wrong('the undo time is a whole number from 0 to 30');
      return;
    }
    if (key === REPLIES_PER_DAY) {
      const fits = typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_REPLIES;
      if (value !== null && !fits) wrong('the messages of a day are a whole number from 0 to 200');
      return;
    }
    if (isLocalOnlyKey(key)) {
      if (value !== null && typeof value !== 'boolean') wrong('"This Mac only" is on or off');
      return;
    }
    if (key === SECOND_LOOK) {
      if (value !== null && typeof value !== 'boolean') wrong('the second look is on or off');
      return;
    }
    if (isAccessKey(key) || SEND_KEY.test(key)) return checkAccess(key, value);
    if (key === HOST_APPROVAL) {
      if (value !== null && value !== 'allow') wrong('this is allowed or not set');
      return;
    }
  }
  if (kind === 'bot_permission' && TOOLS_KEY.test(key)) {
    const names =
      Array.isArray(value) && value.every((x) => typeof x === 'string' && x !== '' && !x.includes('*'));
    if (value !== null && !names) wrong('the tools of a bot are a list of names');
    return;
  }
  if (applierOf(kind, key) === undefined)
    throw new XinuError('unsupported', 'no part of this version reads this item');
}

export function folderItem(given: readonly Json[], newId: () => string, found?: FoundPlace): FolderItem {
  const [v] = given;
  if (given.length !== 1 || !isObject(v)) return wrong('one folder is one change');
  if (applierOf('folder', '') === undefined)
    throw new XinuError('unsupported', 'no part of this version reads folders');
  const { path, access, space } = v;
  if (typeof space !== 'string' || !SPACE.test(space)) return wrong('a folder belongs to a space');
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 4096)
    return wrong('a folder has a path');
  if (access !== 'read' && access !== 'write') return wrong('a folder is for reading or writing');
  if (Object.hasOwn(v, 'place') || Object.hasOwn(v, 'copiedBy'))
    return wrong('who else has a folder is found out here');
  if (v['hostChoice'] !== undefined && v['hostChoice'] !== found?.hostChoice)
    return wrong('Choose this folder again in Xinu Host.');
  // ULIDs start with 0..7. H and a prefix of the random host choice bind the signed id to that choice,
  // even if a restored row says daemon. The suffix distinguishes signatures for the same folder.
  const id = newId();
  const folderId = found?.hostChoice ? 'fld_H' + found.hostChoice.slice(4, 19) + id.slice(-10) : id;
  return { ...v, kind: 'folder', folderId, path, access, space, ...found };
}

/** What each item changes: the line that is signed letter by letter, and what it means in sentences of code. */
export function itemTexts(r: Reader, items: readonly SettingItem[]): string[][] {
  const loose = loosenedBy(r, items);
  return items.map(({ kind, key, value }) =>
    kind === 'denial'
      ? [takenBack(r, key)]
      : [
          itemLine(kind, key, countingValue(r, kind, key), value, loose.has(key)),
          ...sentencesOf(r, { kind, key, value }, items),
        ],
  );
}

/** What an item does. None is signed by its letters alone (R-536). */
function sentencesOf(r: Reader, { kind, key, value }: SettingItem, items: readonly SettingItem[]): string[] {
  const more = changeRulesOf(kind, key)
    .flatMap((rule) => rule.words?.(r, { key, value }, items) ?? [])
    .map(under);
  // A connector is described by whoever reads its server.
  if (kind === 'thing_setting' && mcpServer(key) !== null && more.length > 0) return more;
  const own = wordsOfItem(r, kind, key, value, items);
  // The app cuts the change of a connector into its items by the lines that stand further in.
  return [...(isOfOneServer(items) ? own.map(under) : own), ...more];
}

/** One line that stands further in. Some of its words can be those of a stranger. */
const under = (line: string): string => `  ${line.replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')}`;

function takenBack(r: Reader, id: string): string {
  const row = r.prepare('SELECT tool, operation, subject, bot FROM denials WHERE id = ?').get([id]);
  if (row === undefined) throw new XinuError('conflict', 'this refusal is no longer there');
  const who = row['bot'] === null ? 'every bot' : String(row['bot']);
  const what = `${String(row['tool'])}.${String(row['operation'])} to ${refusedWhom(id, String(row['subject']))}`;
  return `No longer "Never": ${who} may ask again for ${what} (loosens)`;
}

/** `before`: what the owner had signed for the same folder, which ends with the new signature. */
export function folderDiff(f: FolderItem, before?: string): string {
  const space = f.space.slice(0, 1).toUpperCase() + f.space.slice(1);
  const how = (access: string): string => (access === 'read' ? 'to read' : 'to read and to write');
  return textOf([
    [
      `${space} may use the folder ${f.path}, ${how(f.access)}`,
      ...(before === undefined ? [] : [`Until now: ${how(before)}`]),
      ...placeText(f),
    ],
  ]);
}
function placeText({ access, place, copiedBy }: FolderItem): string[] {
  if (access === 'read') return [];
  if (place === 'copied')
    return [`${copiedBy ?? 'A service'} copies it, so bots ask before each change unless you allow it here.`];
  if (place === 'shared') return ['Others can read it, so bots ask before each change.'];
  return place === 'unknown' ? ['Nobody could tell who else can read it.'] : [];
}

const doing = (b: GrantBody): string =>
  `${b.bot} may do ${b.tool}.${b.operation} in ${b.space} for ${canonicalJson({ ...b.subject })}`;
export const endedGrantText = (b: GrantBody): string => `No longer without asking: ${doing(b)}`;

/** The parts of a change as one text, and what is odd about its characters. */
export function textOf(parts: readonly (readonly string[])[]): string {
  const lines = parts.flat();
  return [...lines, ...oddCharacters(lines.join('\n'), { target: {}, words: lines })].join('\n');
}
