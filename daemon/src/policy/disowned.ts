import type { Json, JsonObject } from '@xinu/proto';
import { named } from '../gateway/card-lines.ts';
import type { Disowned } from '../gateway/ports.ts';
import type { AuditSink } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { sameJson } from './case.ts';
import type { PolicyChanges } from './changes.ts';
import { policyVersion } from './earlier.ts';
import type { StoredMandates } from './mandates/index.ts';
import type { RuleItem } from './registries.ts';
import { effective, isOverruled } from './signed-items.ts';
import { type RuleChange, changesBy, putRuleRow, ruleRow } from './rule-log.ts';
import type { Grants } from './types.ts';

export interface TakeBackParts {
  audit: AuditSink;
  grants: Grants;
  changes: PolicyChanges;
  mandates: Pick<StoredMandates, 'notMe'>;
}

/**
 * Takes back what devices that were never the owner's have signed. A rule that they made looser is again the one that
 * stood before them, with the signature that it had, or is not there. Where that signature is not the newest that Xinu
 * Host knows, the owner is asked for it again. A rule by which they allowed no more stays as it
 * stands, for a tap takes trust away and never gives more. A rule that the owner has signed since over one of theirs is
 * the owner's own: it is named, and they decide.
 */
export function takeBackRules(t: Tx, p: TakeBackParts, d: Disowned): string[] {
  const back: RuleItem[] = [];
  const until = new Map<string, Json>();
  const stricter: RuleItem[] = [];
  const builtOn: RuleItem[] = [];
  for (const all of changesBy(t, d.devices)) {
    const last = all.at(-1);
    if (last === undefined) continue;
    const { kind, key } = last;
    // It went another way since, as with a bot that was removed.
    if (!sameJson(valueIn(ruleRow(t, kind, key)), last.after)) continue;
    const mine = all.findLastIndex((c) => !d.devices.includes(c.deviceId));
    const [first, ...more] = all.slice(mine + 1);
    if (first === undefined) {
      if (carriesOn(all, d.devices)) builtOn.push({ kind, key, value: last.after });
      continue;
    }
    if (![first, ...more].some((c) => c.loosens)) {
      // What stands as it stood before is nothing to tell.
      if (sameJson(valueIn(first.before), last.after)) continue;
      stricter.push({ kind, key, value: last.after });
      continue;
    }
    const was = d.devices.includes(String(first.before?.['confirmed_by'])) ? null : first.before;
    putRuleRow(t, kind, key, was);
    if (last.after !== null) until.set(key, last.after);
    back.push({ kind, key, value: valueIn(was) });
  }
  const asked = p.changes.takeBack(t, back, until, d);
  // Xinu Host remembers what they signed as the newest, so of what was there before only the least counts until the
  // owner has signed it again. Of a task for which they have said another limit since, that one counts again.
  const isShut = ({ kind, key, value }: RuleItem): boolean =>
    kind !== 'denial' && !isOverruled(t, kind, key) && !sameJson(effective(t, kind, key) ?? null, value);
  const shut = back.filter(isShut);
  const granted = endGrants(t, p.grants, d.devices);
  const renewed = renewedSince(t, d.devices);
  const sheets = p.mandates.notMe(t, d);
  if (back.length + granted + asked + sheets.ended.length + sheets.asked > 0)
    p.audit.append(t, {
      kind: 'policy',
      body: {
        ...{ notMe: [...d.devices], deviceId: d.by, policyVersion: policyVersion(t), grants: granted, asked },
        ...{ mandates: sheets.ended.length, sheets: sheets.asked },
        back: back.map(({ kind, key, value }) => ({ kind, key, set: value !== null })),
      },
    });
  return [
    ...line('As it was before', back.filter((i) => !shut.includes(i)).map(nameOf)),
    ...line('Shut until you sign it again, as it was before or as you want it now', shut.map(nameOf)),
    ...(granted === 0 ? [] : [`Ended: what it had allowed without asking (${granted}).`]),
    ...line('Ended for good, with the work under it', sheets.ended),
    ...line('Off until you sign it again, without what it had added', sheets.rests),
    ...(asked === 0 ? [] : [`Not asked any more: changes of the rules that it had begun (${asked}).`]),
    ...(sheets.asked === 0
      ? []
      : [`Not asked any more: sheets that it wanted signed, or that came from its talks (${sheets.asked}).`]),
    ...line(
      'It also changed this, and allowed no more by it. It stays so until you change it',
      stricter.map(nameOf),
    ),
    ...line('You have signed this since, over something that it had changed. Look whether you want it', [
      ...builtOn.map(nameOf),
      ...renewed,
      ...sheets.since,
    ]),
  ];
}

/** The value in a row of a rule. A "Never" has none: it is there or not. */
const valueIn = (row: RuleChange['before']): Json | null => {
  const value = row?.['value'];
  return typeof value === 'string' ? (JSON.parse(value) as Json) : null;
};

function line(what: string, names: readonly string[]): string[] {
  const all = [...new Set(names)];
  return all.length === 0 ? [] : [`${what}: ${named(all)}.`];
}

function nameOf({ kind, key }: RuleItem): string {
  if (kind === 'denial') return 'a “Never”';
  if (kind === 'limit') return key.startsWith('run:') ? 'the limit of one task' : `the limit “${key}”`;
  const bot = kind === 'bot_permission' ? key.split('.', 1)[0] : undefined;
  return bot === undefined ? `the rule “${key}”` : `the rights of the bot “${bot}”`;
}

/** Whether what the owner signed last still holds something that came from a change of theirs which gave more. */
function carriesOn(all: readonly RuleChange[], devices: readonly string[]): boolean {
  const now = all.at(-1)?.after ?? null;
  return all.some(
    (c) => c.loosens && devices.includes(c.deviceId) && carries(valueIn(c.before), c.after, now),
  );
}
const isObject = (v: Json | null | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
function carries(before: Json | null, theirs: Json | null, now: Json | null): boolean {
  if (theirs === null || now === null) return false;
  if (Array.isArray(now)) {
    const [had, gave] = [before, theirs].map((v) => (Array.isArray(v) ? v : []));
    const isIn = (all: readonly Json[] | undefined, x: Json): boolean =>
      all?.some((y) => sameJson(x, y)) ?? false;
    return now.some((x) => isIn(gave, x) && !isIn(had, x));
  }
  if (isObject(now) && isObject(theirs))
    return Object.entries(now).some(([k, v]) =>
      carries((isObject(before) ? before[k] : null) ?? null, theirs[k] ?? null, v),
    );
  return sameJson(now, theirs) && !sameJson(now, before);
}

/** For good, so that nobody is asked to sign them again. How many of them had counted until now. */
function endGrants(t: Tx, grants: Grants, devices: readonly string[]): number {
  const rows = t
    .prepare(
      `SELECT id FROM grants WHERE state <> 'revoked' AND device_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
    )
    .all([JSON.stringify(devices)]);
  for (const { id } of rows) grants.revoke(t, String(id), 'not_me');
  return rows.length;
}

/** What the owner has signed again of something that only one of these devices had allowed before. */
const renewedSince = (t: Tx, devices: readonly string[]): string[] =>
  t
    .prepare(
      `SELECT DISTINCT g.bot, g.tool, g.operation FROM grants g WHERE g.state = 'in_force' AND EXISTS (
         SELECT 1 FROM grants o WHERE o.device_id IN (SELECT value FROM json_each(?1)) AND o.tool = g.tool
           AND o.operation = g.operation AND o.subject = g.subject AND o.bot = g.bot AND o.space = g.space
           AND o.issued_at <= g.issued_at AND NOT EXISTS (
             SELECT 1 FROM grants e WHERE e.device_id NOT IN (SELECT value FROM json_each(?1)) AND e.tool = g.tool
               AND e.operation = g.operation AND e.subject = g.subject AND e.bot = g.bot AND e.space = g.space
               AND e.issued_at < o.issued_at))
       ORDER BY g.bot, g.tool, g.operation`,
    )
    .all([JSON.stringify(devices)])
    .map(
      (g) =>
        `that “${String(g['bot'])}” may do ${String(g['tool'])}.${String(g['operation'])} without asking`,
    );
