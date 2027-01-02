import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inventory } from './support/places.ts';

/**
 * ST-173, SEC-270: one owner for each installation, checked in the names. A name that could say whose a thing is stands
 * here with what it does say. One that nobody has judged fails, and one that would tell owners apart is never added.
 */
const SCHEMA = join(import.meta.dirname, '../../../proto/schema');
const WORDS = new Set([
  ...[
    'owner',
    'owners',
    'tenant',
    'installation',
    'install',
    'customer',
    'org',
    'organization',
    'organisation',
  ],
  ...['operator', 'principal', 'household', 'member', 'person', 'user', 'realm', 'hosted'],
]);
const YES_OR_NO = 'whether the one owner did it, or something else did';
const KEYS = 'the key of the one owner, and no name of anybody';
const HANDOVER = 'whether the one owner is being called or has taken over the call';
const JUDGED: Readonly<Record<string, string>> = {
  'table owner_pin': 'the verifier and retry limits for the one owner’s PIN',
  'table owner_attempts': 'what tried to act for the one owner and what came of it',
  'table owner_state': 'what the one owner has read and folded',
  'column devices.is_owners': YES_OR_NO,
  'column devices.last_owner_act_at': 'when the one owner last did something there',
  'column approval_keys.owner': KEYS,
  'column call_talks.owner': HANDOVER,
  'column call_talks.owner_by': 'whether the one owner is speaking through the app or by phone',
  'column runs.lease_owner': 'the process that works on it',
  'column site_pace.person': 'the constant owner, so all bots and spaces share one limit at each site',
  'column contacts_sent.owner_send_at': 'when the one owner wrote there',
  'column contacts_sent.owner_confirmed_at': 'when the one owner said yes to it',
  'column wiki_sources.by_owner': YES_OR_NO,
  'column wiki_lines.by_owner': YES_OR_NO,
  'column vault_items.person': 'content: whom a card or a paper is made out to',
  'column vault_versions.next_owner': KEYS,
  'column vault_keys.owner_pub': KEYS,
  'column watches.member': 'the number of one of the sources that a watch joins',
  'type WikiLine.byOwner': YES_OR_NO,
  'type DraftCard.samePerson': 'whether a mail goes to somebody known',
  'type DigestItem.asksOwner': YES_OR_NO,
  'type VaultHint.user': 'content: the name at a site',
  'type VaultItem.person': 'content: whom a card or a paper is made out to',
  'type VmLeft.ownerApps': 'how many apps the one owner has open',
  'type ComputerTake.owner': YES_OR_NO,
  'type CallLive.owner': HANDOVER,
  'type TrackerPage.ownerOnly': YES_OR_NO,
  'type TextChat.ownerWrote': 'whether the one owner has written in that chat',
  'type ModelSignIn.userCode': 'the code that a vendor shows',
  'type PinRequest.owner': 'what the one owner signed to change the PIN',
  'type EnrolRequest.owner': 'what the one owner has signed',
  'type DeviceEnrolParams.owner': 'what the one owner has signed',
  'type PairCompleteAnswer.hosted': 'a word about this computer, not about a row',
  'type InstallationView.hosted': 'a word about this computer, not about a row',
  'type InstallationView.operatorName': 'who runs this computer',
  'type InstallationView.operatorActs': 'what the one who runs this computer did with it',
  'type HostedSeen.operatorName': 'who runs this computer',
  'type InstallationReport.installId': 'its own name, for the one status file of this installation',
  'type PairCompleteAnswer.operatorName': 'who runs this computer',
  // Bound into the seal, so that nothing of another vault opens here. Nothing is chosen or shown by it.
  'type VaultEnvelope.installation': 'the random name of the vault that made the seal',
  'type VaultLock.installation': 'the random name of the vault that made the seal',
};
/** Every other name with `owner` in the parts of the vault is a key of the one owner, or what was locked with it. */
const isVaultKey = (type: string, words: readonly string[]): boolean =>
  /^(Vault|OwnerVault|StageKeep)/.test(type) &&
  words[0] === 'owner' &&
  (words.length === 1 || ['pub', 'wrap'].includes(words[1] ?? ''));

const wordsOf = (name: string): string[] =>
  name
    .replaceAll(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z]+/);
const isAsked = (name: string): boolean => wordsOf(name).some((w) => WORDS.has(w));

/** Each named field below a part of a schema, however deep it lies. */
function fieldsOf(part: unknown): string[] {
  if (Array.isArray(part)) return part.flatMap(fieldsOf);
  if (typeof part !== 'object' || part === null) return [];
  return Object.entries(part).flatMap(([key, value]) => [
    ...(key === 'properties' ? Object.keys(value as object) : []),
    ...fieldsOf(value),
  ]);
}

function names(): string[] {
  const inv = inventory();
  const stored = Object.entries(inv.tables).flatMap(([table, columns]) => [
    ...(isAsked(table) ? [`table ${table}`] : []),
    ...Object.keys(columns).flatMap((c) => (isAsked(c) ? [`column ${table}.${c}`] : [])),
  ]);
  const files = Object.keys(inv.paths).flatMap((path) => (isAsked(path) ? [`file ${path}`] : []));
  const types = readdirSync(SCHEMA)
    .filter((f) => f !== 'store.json')
    .flatMap((f) => {
      const { $defs = {} } = JSON.parse(readFileSync(join(SCHEMA, f), 'utf8')) as { $defs?: object };
      return Object.entries($defs).flatMap(([type, body]) =>
        fieldsOf(body).flatMap((field) =>
          isAsked(field) && !isVaultKey(type, wordsOf(field)) ? [`type ${type}.${field}`] : [],
        ),
      );
    });
  return [...new Set([...stored, ...files, ...types])];
}

test('one_owner.schema: no table, type, route or file says whose of several owners a thing is', () => {
  const there = names();
  const unjudged = there.filter((name) => JUDGED[name] === undefined);
  assert.deepEqual(unjudged, [], 'say what it means, or leave it out');
  assert.deepEqual(
    Object.keys(JUDGED).filter((name) => !there.includes(name)),
    [],
    'these are gone, so nothing is to be said of them',
  );
});

test('one_owner.schema: a name is asked about in whatever way it is written', () => {
  for (const name of ['owner_id', 'tenantId', 'installation', 'forCustomer', 'operator_name'])
    assert.ok(isAsked(name), name);
  for (const name of ['downer', 'userland', 'host_state', 'installed']) assert.ok(!isAsked(name), name);
});
