import type { GrantBody, Json, JsonObject, Subject } from '@xinu/proto';
import { SEND_KEY, isAccessKey, isOfAccess } from './access-items.ts';
import { checkAccess } from './access.ts';
import { canonicalJson, parseSignedBody } from '@xinu/proto/signing';
import { type Reader, epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { Bots } from './bots.ts';
import { findAccount } from './case.ts';
import { accountOf, bindingOf, longestGrant, toolDigestOf } from './grants.ts';
import { wordsOfItem } from './signed-words.ts';
import { mint } from './minting.ts';
import { oddCharacters } from './odd-characters.ts';
import { applierOf, changeRulesOf } from './registries.ts';
import { SETTING_KEY, TOOLS_KEY, loosenedBy } from './loosens.ts';
import { isLocalOnlyKey, isSetting, mcpServer } from './settings.ts';
import { HOST_APPROVAL, MAX_UNDO_SECONDS, countingValue, itemLine, signedItem } from './signed-items.ts';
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
  path: string;
  access: 'read' | 'write';
  space: string;
  /** What was found when it was asked for. The sheet shows it, and `copiedBy` is signed. */
  place?: 'own' | 'copied' | 'shared' | 'unknown';
  copiedBy?: string;
} & JsonObject;
export type FoundPlace = Pick<FolderItem, 'place' | 'copiedBy'>;
const SPACE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export interface GrantItem {
  kind: 'grant';
  tool: string;
  operation: string;
  subject: Subject;
  bot: string;
  space: string;
  codeSource?: string;
  coversTainted?: boolean;
  coversDisclosure?: boolean;
}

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
  // Off is how a space begins, so no row has to go on saying it.
  return { kind: known, key, value: isLocalOnlyKey(key) && value === false ? null : value };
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
  const value = { ...i.value, ...(chosen === undefined ? {} : { chosen }) };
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
    if (isLocalOnlyKey(key)) {
      if (value !== null && typeof value !== 'boolean') wrong('"This Mac only" is on or off');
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
  return { ...v, kind: 'folder', folderId: newId(), path, access, space, ...found };
}

const GRANT_FIELDS = new Set([
  ...[
    'kind',
    'tool',
    'operation',
    'subject',
    'bot',
    'space',
    'codeSource',
    'coversTainted',
    'coversDisclosure',
  ],
]);

/** Rule 33: the grant that the owner asks for in Settings, as the daemon mints it. */
export function mintFrom(
  t: Tx,
  given: readonly Json[],
  o: { grantId: string; now: number; bots: Bots },
): { item: GrantItem; body: GrantBody } {
  const [v] = given;
  if (given.length !== 1 || !isObject(v)) return wrong('one grant is one change');
  if (Object.keys(v).some((k) => !GRANT_FIELDS.has(k))) return wrong('this is no grant');
  const item = v as unknown as GrantItem;
  if (!isObject(item.subject)) return wrong('a grant names its subject');
  const { tool, operation, subject, bot, space, codeSource } = item;
  if ([tool, operation, bot, space].some((x) => typeof x !== 'string' || x === '' || x.includes('*')))
    return wrong('a grant names its tool, operation, bot and space');
  for (const id of [accountOf(subject), codeSource ?? null]) {
    if (id === null) continue;
    const account = findAccount(t, id);
    if (account === null) throw new XinuError('not_found', 'no such account');
    if (account.space !== space) return wrong('the account is of another space');
  }
  o.bots.require(t, bot, space);
  const kind = accountOf(subject) === null ? null : (findAccount(t, accountOf(subject) ?? '')?.kind ?? null);
  const toolDigest = toolDigestOf(t, { tool, operation });
  if (toolDigest === null)
    throw new XinuError('superseded', 'this tool is not what you have signed, so there is nothing to allow');
  const minted = mint({
    ...{ grantId: o.grantId, tool, operation, subject, bot, space, epoch: epochOf(t) },
    ...{ binding: bindingOf(t, subject), notAfter: o.now + longestGrant({ tool, operation, kind }) },
    toolDigest,
    ...(codeSource === undefined ? {} : { codeSource }),
  });
  try {
    // The check of a signed body, so that what the device signs is known to pass it.
    return { item, body: parseSignedBody(canonicalJson(minted as unknown as Json), ['grant']) };
  } catch {
    return wrong('this is no grant');
  }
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
  const own = wordsOfItem(r, kind, key, value);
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

/** What a new grant would allow. `covers`: the switches that its sheet shows. */
export function grantText(body: GrantBody, covers: { tainted: boolean; disclosure: boolean }): string[] {
  const { subject } = body;
  return [
    `Without asking again, ${doing(body)}`,
    ...(subject.kind === 'contact' ? ['This covers every conversation with this person.'] : []),
    ...(covers.tainted ? ['Also after reading something from outside, if you turn that on.'] : []),
    ...(covers.disclosure ? ['Also when it tells something private, if you turn that on.'] : []),
    ...(body.codeSource === undefined ? [] : [`Codes are read from the account ${body.codeSource}`]),
    ...(body.toolDigest === undefined ? [] : ['It ends as soon as the tool is another one.']),
    `It ends on ${new Date(body.notAfter).toISOString().slice(0, 10)}`,
  ];
}

/** The parts of a change as one text, and what is odd about its characters. */
export function textOf(parts: readonly (readonly string[])[]): string {
  const lines = parts.flat();
  return [...lines, ...oddCharacters(lines.join('\n'), { target: {}, words: lines })].join('\n');
}
