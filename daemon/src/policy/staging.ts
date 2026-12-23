import type { GrantBody, Json, JsonObject, Subject } from '@xinu/proto';
import { canonicalJson, parseSignedBody } from '@xinu/proto/signing';
import { type Reader, epochOf, policyItem } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { findAccount } from './case.ts';
import { accountOf, bindingOf, longestGrant } from './grants.ts';
import { mint } from './minting.ts';
import { oddCharacters } from './odd-characters.ts';
import { applierOf } from './registries.ts';
import { isSetting } from './settings.ts';
import { HOST_APPROVAL, itemLine } from './signed-items.ts';

/** What one change may hold (R-143). */
const MAX_ITEMS = 20;
const MAX_UNDO_SECONDS = 30;

const SETTING_KEY = /^(?:\*|[\w-]{1,64})\/(?:\*|[\w-]{1,64})\/[\w:.-]{1,256}\.[\w-]{1,128}$/;
const TOOLS_KEY = /^[\w-]{1,64}\.tools\.allow$/;
const ITEM_KINDS = ['thing_setting', 'bot_permission', 'provider_entry'] as const;

/** One item of a change. A value of null takes the item out of force. */
export type SettingItem = { kind: (typeof ITEM_KINDS)[number]; key: string; value: Json };
export type FolderItem = {
  kind: 'folder';
  folderId: string;
  path: string;
  access: 'read' | 'write';
} & JsonObject;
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
  if (given.length < 1 || given.length > MAX_ITEMS) wrong('a change has 1 to 20 items');
  const items = given.map((v) => {
    if (!isObject(v) || Object.keys(v).sort().join() !== 'key,kind,value') return wrong('this is no item');
    const { kind, key, value } = v;
    const known = ITEM_KINDS.find((k) => k === kind);
    if (known === undefined || typeof key !== 'string' || key.length > 512 || value === undefined)
      return wrong('this is no item');
    checkValue(known, key, value);
    return { kind: known, key, value };
  });
  if (new Set(items.map((i) => i.kind)).size > 1) wrong('the items of a change are of one kind');
  if (new Set(items.map((i) => i.key)).size < items.length) wrong('an item is there twice');
  return items;
}

/**
 * A suggested entry of a provider speaks of one sign-in. What the entry in force says of the others stays, and the owner
 * sees and signs the whole.
 */
export function wholeEntry(r: Reader, i: SettingItem): SettingItem {
  if (i.kind !== 'provider_entry' || !isObject(i.value)) return i;
  const before = policyItem(r, i.kind, i.key);
  const said = isObject(before) ? before['profiles'] : undefined;
  if (!isObject(said)) return i;
  const { profiles = {} } = i.value;
  if (!isObject(profiles)) return wrong('an entry names each sign-in');
  return { ...i, value: { ...i.value, profiles: { ...said, ...profiles } } };
}

function checkValue(kind: SettingItem['kind'], key: string, value: Json): void {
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

export function folderItem(given: readonly Json[], newId: () => string): FolderItem {
  const [v] = given;
  if (given.length !== 1 || !isObject(v)) return wrong('one folder is one change');
  if (applierOf('folder', '') === undefined)
    throw new XinuError('unsupported', 'no part of this version reads folders');
  const { path, access } = v;
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 4096)
    return wrong('a folder has a path');
  if (access !== 'read' && access !== 'write') return wrong('a folder is for reading or writing');
  return { ...v, kind: 'folder', folderId: newId(), path, access };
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
  r: Reader,
  given: readonly Json[],
  o: { grantId: string; now: number },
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
    const account = findAccount(r, id);
    if (account === null) throw new XinuError('not_found', 'no such account');
    if (account.space !== space) return wrong('the account is of another space');
  }
  const kind = accountOf(subject) === null ? null : (findAccount(r, accountOf(subject) ?? '')?.kind ?? null);
  const minted = mint({
    ...{ grantId: o.grantId, tool, operation, subject, bot, space, epoch: epochOf(r) },
    ...{ binding: bindingOf(r, subject), notAfter: o.now + longestGrant({ tool, operation, kind }) },
    ...(codeSource === undefined ? {} : { codeSource }),
  });
  try {
    // The check of a signed body, so that what the device signs is known to pass it.
    return { item, body: parseSignedBody(canonicalJson(minted as unknown as Json), ['grant']) };
  } catch {
    return wrong('this is no grant');
  }
}

const RANK = { block: 0, always_ask: 1, allow: 2 } as const;
/** Whether more is allowed after it than before. What nobody can compare counts as looser. */
function loosens(kind: SettingItem['kind'], key: string, before: Json | undefined, after: Json): boolean {
  if (kind === 'thing_setting' && SETTING_KEY.test(key)) {
    const rank = (v: Json | undefined): number =>
      v === undefined || v === null ? 2 : isSetting(v) ? RANK[v] : 0;
    return rank(after) > rank(before);
  }
  if (key === HOST_APPROVAL) return after !== null;
  if (kind === 'bot_permission' && TOOLS_KEY.test(key)) {
    if (after === null) return before !== undefined;
    if (!Array.isArray(before)) return false;
    return Array.isArray(after) && after.some((x) => !before.includes(x));
  }
  return true;
}

/** Accepted risk 20 in words. The sheet shows them before the owner signs. */
const HOST_RISK =
  'Accepted risk 20: a program that runs as you on the Mac with Xinu Host could cover or forge what is shown while ' +
  'you touch the sensor, so that your touch approves something else.';

/** What changes, in words that code writes: this is what the owner signs, by its digest. */
export function diffOf(r: Reader, items: readonly SettingItem[]): string {
  const lines = items.flatMap(({ kind, key, value }) => {
    const before = policyItem(r, kind, key) as Json | undefined;
    return [
      itemLine(kind, key, before, value, loosens(kind, key, before, value)),
      ...(kind === 'thing_setting' && key === HOST_APPROVAL && value === 'allow' ? [HOST_RISK] : []),
    ];
  });
  return withOdd(lines);
}

export function folderDiff(f: FolderItem): string {
  return withOdd([`A bot may ${f.access === 'read' ? 'read' : 'read and write'} the folder ${f.path}`]);
}

export function grantDiff(
  body: GrantBody,
  item: Pick<GrantItem, 'coversTainted' | 'coversDisclosure'>,
): string {
  const { subject } = body;
  return withOdd([
    `Without asking again, ${body.bot} may do ${body.tool}.${body.operation} in ${body.space} for ${canonicalJson({ ...subject })}`,
    ...(subject.kind === 'contact' ? ['This covers every conversation with this person.'] : []),
    ...(item.coversTainted === true
      ? ['Also after reading something from outside, if you turn that on.']
      : []),
    ...(item.coversDisclosure === true ? ['Also when it tells something private, if you turn that on.'] : []),
    ...(body.codeSource === undefined ? [] : [`Codes are read from the account ${body.codeSource}`]),
    `It ends on ${new Date(body.notAfter).toISOString().slice(0, 10)}`,
  ]);
}

const withOdd = (lines: string[]): string => [...lines, ...oddCharacters(lines.join('\n'))].join('\n');
