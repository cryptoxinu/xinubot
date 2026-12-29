import type {
  AuditHead,
  AuditPage,
  GrantBody,
  Json,
  JsonObject,
  LimitRaise,
  Operation,
  OwnerSigned,
  PolicyConfirmRequest,
  PolicyDeclineRequest,
  PolicyPendingAnswer,
  PolicyPendingRequest,
  SignedOperation,
} from '@xinu/proto';
import { canonicalJson, parseSignedBody } from '@xinu/proto/signing';
import type { StoredAuditLog } from '../audit/log.ts';
import { type Reader, epochOf, findRun, readAction } from '../engine/rows.ts';
import type { ActionStates, EngineSignals } from '../engine/types.ts';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import { Visibility } from '../gateway/private.ts';
import { visibleCard } from '../gateway/routes/cards.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, CallContext, Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Row, Store, Tx } from '../store/index.ts';
import { accessNow } from './access.ts';
import type { PolicyChanges } from './changes.ts';
import { policyVersion } from './earlier.ts';
import { accountOf, checkGrant, closedFolderOf, readGrant, renewedSince } from './grants.ts';
import { calledIn, changeRulesOf, folderPlace } from './registries.ts';
import { hostRule, isWidening } from './host-view.ts';
import { itemWords } from './item-words.ts';
import { requireHost } from './keys.ts';
import type { StoredMandates } from './mandates/index.ts';
import { noteRule } from './rule-log.ts';
import {
  findItem,
  hostMayApprove,
  isBroken,
  itemsInForce,
  limitKey,
  limitNow,
  noteSigned,
  raises,
} from './signed-items.ts';
import { type FoundPlace, settingItems } from './staging.ts';
import { type Waiting, grantsNotes, itemsOf } from './waiting.ts';
import type { Grants, OwnerAuthority } from './types.ts';

const AUDIT_PAGE = 200;
/** How far the end of a signed limit may lie ahead, as Xinu Host has it too (`PolicyRules.swift`). */
const LIMIT_AHEAD_MS = 15 * 60_000;

export interface RouteParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  audit: AuditSink;
  auditLog: StoredAuditLog;
  authority: OwnerAuthority;
  changes: PolicyChanges;
  grants: Grants;
  mandates: Pick<StoredMandates, 'stop'>;
  states: () => ActionStates;
  signals: () => EngineSignals;
  /** After a confirmed change is stored: the files, and the keys that no longer count, and Xinu Host. */
  confirmed: () => Promise<void>;
  /** Throws when one of these rules does not count as it was signed, so that nobody reads that it was saved. */
  counts: (rules: readonly string[]) => void;
}

type Answer = Record<string, Json>;
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** The routes of the policy (rule 20). The gateway has checked who asks and, where one is needed, the signature. */
export function mountPolicy(o: RouteParts): void {
  mount<RouteInput, Json>('GET /policy', {
    handle(t, _, c) {
      const seen = new Visibility(t, c.deviceId);
      return ok({
        ...policyOf(t, o.changes, o.clock.now(), seen, c.deviceId),
        fullAccess: accessNow(t, o.changes.bots(t)),
      });
    },
  });

  mount<RouteInput<PolicyPendingRequest>, PolicyPendingAnswer>('POST /policy/pending', {
    async prepare({ body }) {
      const [first] = body.items;
      if (first && typeof first === 'object' && !Array.isArray(first) && first['kind'] === 'thing_setting') {
        const items = settingItems(body.items);
        for (const item of items) {
          const rules = changeRulesOf(item.kind, item.key);
          if (grantsNotes(item) && !rules.some((rule) => rule.beforeStage !== undefined))
            throw new XinuError('unsupported', 'Notes is not available');
          for (const rule of rules) await rule.beforeStage?.(item);
        }
        if (items.some(grantsNotes)) return 'notesChecked';
      }
      return placeIn(o, body.items);
    },
    handle: (t, { body }, c, found) =>
      ok(o.changes.stage(t, body.items, c.deviceId, found as FoundPlace | 'notesChecked' | undefined)),
    after: async ({ inForce }) => {
      if (inForce === true) await o.confirmed();
    },
  });

  mount<RouteInput<PolicyDeclineRequest>, Answer>('POST /policy/pending/{id}/decline', {
    handle(t, { params, body }, c) {
      const pendingId = params['id'] ?? '';
      o.changes.decline(t, pendingId, body.lines, c.deviceId);
      return ok({ pendingId });
    },
    after: () => o.confirmed(),
  });

  mount<RouteInput<PolicyConfirmRequest>, Answer>('POST /policy/confirm', {
    async prepare(_, c) {
      if (c.signed?.kind !== 'policy') return;
      const { pendingId } = c.signed;
      const items = o.store().readTx((r) => {
        const row = r
          .prepare("SELECT source FROM proposals WHERE id=? AND kind='rule' AND state='open'")
          .get([pendingId]);
        return row === undefined ? [] : itemsOf(JSON.parse(String(row['source'])) as Waiting);
      });
      for (const item of items)
        for (const rule of changeRulesOf(item.kind, item.key)) await rule.beforeConfirm?.(item);
    },
    handle(t, { body }, c) {
      const { authority, grants = [] } = body;
      if (grants.length > 0)
        throw new XinuError('unsupported', 'what a bot may do without asking is signed as a mandate now');
      if (authority === undefined) throw new XinuError('needs_approval', 'this needs a signature');
      ownerActed(t, c.deviceId, o.clock.now());
      const rules = confirmChange(t, o, authority, c);
      return ok({ policyVersion: policyVersion(t), rules });
    },
    async after({ rules }) {
      await o.confirmed();
      o.counts(rules as string[]);
    },
  });

  mount<RouteInput<Operation>, Answer>('POST /grants/{id}/revoke', {
    handle(t, { params }, c) {
      const grantId = params['id'] ?? '';
      const mandateId = hiddenMandateOf(t, new Visibility(t, c.deviceId), grantId);
      if (mandateId === null) o.grants.revoke(t, renewedSince(t, grantId), 'owner');
      else {
        // This device was told of one permission, which is all of it.
        ownerActed(t, c.deviceId, o.clock.now());
        o.mandates.stop(t, mandateId, c.deviceId);
      }
      return ok({ grantId });
    },
    after: () => o.confirmed(),
  });

  mount<RouteInput<LimitRaise>, Answer>('POST /limits/raise', {
    handle(t, { body }, c) {
      const { limit, runId, ceilingMicro } = o.authority.require(c, 'limit', {});
      const key = keyOfLimit(t, limit, runId);
      const now = o.clock.now();
      ownerActed(t, c.deviceId, now);
      const card = body.card === undefined ? null : visibleCard(t, body.card, c.deviceId);
      // A card offers more. Its figures may be those of a while ago, and its button never takes anything away.
      if (card !== null && !raises(t, key, ceilingMicro)) {
        o.signals().raiseTapped(t, card);
        return ok({ limit: key, ceilingMicro: limitNow(t, key) ?? 0, stands: true });
      }
      const newest = hostRule(t, 'limit', key);
      const { epoch, expiresAt } = parseSignedBody(body.authority.body, ['limit']);
      if (expiresAt > now + LIMIT_AHEAD_MS)
        throw new XinuError('invalid_argument', 'the clock of this device is ahead of the one of the Mac');
      // Limits go by the time of their signature, so one from a slow clock would lie before the one it replaces.
      if (newest !== null && newest.epoch === epoch && newest.revision >= expiresAt)
        throw new XinuError('conflict', 'a newer limit was signed already; try it again in a moment');
      if (!isLower(t, key, ceilingMicro)) requireHost(t);
      noteRule(t, {
        ...{ kind: 'limit', key, after: { ceilingMicro }, deviceId: c.deviceId, at: now },
        loosens: raises(t, key, ceilingMicro),
      });
      noteSigned(t, { kind: 'limit', key, value: { ceilingMicro } }, body.authority);
      t.prepare("DELETE FROM policy_items WHERE kind = 'limit' AND key = ? AND state = 'in_force'").run([
        key,
      ]);
      t.prepare(
        `INSERT INTO policy_items (id, kind, key, value, state, confirmed_by, signature, seq, created_at)
         VALUES (?, 'limit', ?, ?, 'in_force', ?, ?, (SELECT ifnull(max(seq), 0) FROM events), ?)`,
      ).run([
        `limit:${key}`,
        key,
        JSON.stringify({ ceilingMicro }),
        c.deviceId,
        JSON.stringify(body.authority),
        now,
      ]);
      o.audit.append(t, {
        kind: 'limit',
        body: { limit: key, ceilingMicro, deviceId: c.deviceId, keyId: body.authority.keyId },
      });
      if (card !== null) o.signals().raiseTapped(t, card);
      return ok({ limit: key, ceilingMicro });
    },
    async after({ limit, stands }) {
      if (stands !== true) await o.confirmed();
      o.signals().limitChanged();
      if (stands !== true) o.counts([`limit ${limit as string}`]);
    },
  });

  mount<RouteInput<SignedOperation>, Answer>('POST /actions/{id}/resolve', {
    handle(t, { params, body }, c) {
      const actionId = params['id'] ?? '';
      const { outcome } = o.authority.require(c, 'resolve', { actionId });
      const a = readAction(t, actionId);
      o.states().resolve(t, actionId, outcome, 'owner');
      o.audit.append(t, {
        kind: 'resolve',
        body: { actionId, runId: a.runId, outcome, deviceId: c.deviceId, keyId: body.authority.keyId },
      });
      return ok({ actionId, state: outcome });
    },
  });

  mountAudit(o.auditLog);
}

const PLACE_MS = 5_000;
/** Of a folder: who else may have it, for the sheet. Whoever does not answer by then has said nothing. */
async function placeIn(o: RouteParts, items: readonly Json[]): Promise<FoundPlace | undefined> {
  const [item] = items;
  const look = folderPlace();
  if (typeof item !== 'object' || item === null || Array.isArray(item) || look === undefined)
    return undefined;
  const { kind, path } = item;
  if (kind !== 'folder' || typeof path !== 'string' || !path.startsWith('/')) return undefined;
  let selected: string | undefined;
  try {
    const found = Promise.try(() =>
      look(path, typeof item['hostChoice'] === 'string' ? item['hostChoice'] : undefined, (id) => {
        selected = id;
      }),
    );
    return await withDeadline(o.clock, PLACE_MS, found, () => new XinuError('timeout', 'no answer'));
  } catch (e) {
    o.log.error('policy.folder_place', e, {});
    return { place: 'unknown', ...(selected && { hostChoice: selected }) };
  }
}

/** The log as a device reads it, a page at a time and without the rows about what only another one sees, and its end. */
export function mountAudit(log: StoredAuditLog): void {
  mount<RouteInput<unknown, { after?: unknown; q?: unknown }>, AuditPage>('GET /audit', {
    handle(t, { query }, c) {
      let after = Number(query.after ?? 0);
      if (!Number.isSafeInteger(after) || after < 0)
        throw new XinuError('invalid_argument', 'a page starts after a row');
      const q = typeof query.q === 'string' && query.q !== '' ? query.q : null;
      const seen = new Visibility(t, c.deviceId);
      // A page that is hidden as a whole would leave the client without a number to go on from.
      for (;;) {
        const page = log.page(t, { after, q, limit: AUDIT_PAGE });
        const entries = page.entries.filter((e) => seen.audit(e));
        if (entries.length > 0 || !page.more) return ok({ entries, more: page.more });
        after = page.entries.at(-1)?.n ?? after;
      }
    },
  });

  mount<RouteInput, AuditHead>('GET /audit/head', {
    handle: (t) => ok(log.headIn(t)),
  });
}

function confirmChange(t: Tx, o: RouteParts, authority: OwnerSigned, c: CallContext): string[] {
  if (c.signed?.kind === 'folder') {
    o.changes.confirmFolder(t, o.authority.require(c, 'folder', {}), authority);
    return [];
  }
  return o.changes.confirm(t, o.authority.require(c, 'policy', {}), authority);
}

/** Whether this limit lets no more out than what counts before it. */
function isLower(r: Reader, key: string, ceilingMicro: number): boolean {
  // The limit of a run may be one that was said, and it always has one.
  if (key.startsWith('run:')) return !raises(r, key, ceilingMicro);
  const item = findItem(r, 'limit', key);
  if (item === null) return !isWidening(key);
  const { ceilingMicro: before } = (item.value ?? {}) as { ceilingMicro?: unknown };
  return (
    item.trust !== false && item.trust !== 'lapsed' && typeof before === 'number' && ceilingMicro <= before
  );
}

/** The key under which the budget reads it. A raise for one run names the run. */
function keyOfLimit(r: Reader, limit: string, runId: string | undefined): string {
  const key = limitKey(limit, runId);
  if (key === null) throw new XinuError('invalid_argument', 'no such limit');
  if (runId !== undefined && findRun(r, runId) === null) throw new XinuError('not_found', 'no such run');
  return key;
}

/** Whether a grant would allow anything at this moment, and if not, why. */
function countsNow(r: Reader, row: Row, now: number): { counts: boolean; why?: string } {
  if (row['state'] !== 'in_force') return { counts: false, why: 'suspended' };
  try {
    checkGrant(r, readGrant(row), now);
    return { counts: true };
  } catch (e) {
    return { counts: false, why: e instanceof XinuError ? e.code : 'bad_signature' };
  }
}

/** Why an item does not count, where it is not that its signer or a restore ended it. */
const WHY: Readonly<Record<string, string>> = {
  ...{ false: 'unsigned', old: 'not_the_newest', unheard: 'not_confirmed' },
};
/** What was signed, and beside it the owner's name for the account or folder, whose id alone says nothing to them. */
function withPlace(r: Reader, body: Partial<GrantBody>): { body: Json; place?: string } {
  const { subject } = body;
  if (subject === undefined) return { body: body as unknown as Json };
  const account = accountOf(subject);
  const row =
    subject.kind === 'folder'
      ? r.prepare('SELECT label FROM folders WHERE id = ?').get([subject.folderId])
      : account !== null && r.prepare('SELECT label FROM accounts WHERE id = ?').get([account]);
  return { body: body as unknown as Json, ...(row ? { place: String(row['label']) } : {}) };
}
/** The mandate of this grant, where this device is told only that there is one. */
function hiddenMandateOf(r: Reader, seen: Visibility, grantId: string): string | null {
  const id = r.prepare('SELECT mandate_id AS id FROM grants WHERE id = ?').get([grantId])?.['id'];
  return typeof id !== 'string' || seen.mandate(id) ? null : id;
}
/**
 * What is allowed to a talk that is private to another device: that there is something, so that it can be ended here too.
 * Not how much, until when, how often it was used or why it rests. A mandate is one of these, however many terms it has.
 */
const elsewhere = (grantId: string): Json => ({
  ...{ id: grantId, state: 'in_force', counts: true },
  words: 'A permission for work of a talk that is only on another device.',
});
function grantsFor(r: Reader, now: number, seen: Visibility): Json[] {
  const rows = r.prepare("SELECT * FROM grants WHERE state <> 'revoked' ORDER BY created_at, id").all();
  const hidden = new Map<string, string>();
  const shown = rows.flatMap((g): Json[] => {
    const id = String(g['id']);
    if (!seen.grant(id)) {
      const what = hiddenMandateOf(r, seen, id) ?? id;
      if (!hidden.has(what)) hidden.set(what, id);
      return [];
    }
    const body = JSON.parse(String(g['body'])) as Partial<GrantBody>;
    const folder = closedFolderOf(r, body);
    return [
      {
        ...{ id, state: String(g['state']), uses: Number(g['uses']), notAfter: Number(g['not_after']) },
        ...(g['state_reason'] === null ? {} : { reason: String(g['state_reason']) }),
        ...(folder === null ? countsNow(r, g, now) : { counts: false, why: 'folder_closed', folder }),
        ...withPlace(r, body),
      },
    ];
  });
  return [...shown, ...[...hidden.values()].map(elsewhere)];
}

/** What is in force and what waits, for the screen "Rules and grants". */
function policyOf(
  r: Reader,
  changes: PolicyChanges,
  now: number,
  seen: Visibility,
  deviceId: string,
): JsonObject {
  const items = itemsInForce(r).map((i) => {
    const { id, kind, key, value, since, revision, trust } = i;
    const why = i.waits === true ? 'not_confirmed' : (WHY[String(trust)] ?? 'signer_or_restore');
    return {
      id,
      kind,
      key,
      ...{ value, words: itemWords(kind, key, value, calledIn(r, kind, key)) },
      ...{ since, revision },
      ...(isBroken(r, i) ? { counts: false, why } : { counts: true }),
    };
  });
  const denials = r
    .prepare(
      `SELECT d.id, d.tool, d.operation, d.subject, d.bot, d.created_at, a.run_id
       FROM denials d LEFT JOIN actions a ON a.id = d.id ORDER BY d.created_at, d.id`,
    )
    .all()
    // A refusal in a talk that is private to another device goes on everywhere, and is told of there.
    .filter((d) => typeof d['run_id'] !== 'string' || seen.run(d['run_id']))
    .map((d) => ({
      ...{ id: String(d['id']), tool: String(d['tool']), operation: String(d['operation']) },
      ...{ bot: d['bot'] === null ? null : String(d['bot']), since: Number(d['created_at']) },
      subject: JSON.parse(String(d['subject'])) as Json,
    }));
  // The ones that `xinud` opens by itself: a connector on this Mac is copied out of one of them.
  const folders = r
    .prepare(
      `SELECT id AS folderId, space, label, path, access FROM folders
       WHERE revoked_at IS NULL ORDER BY label, id`,
    )
    .all()
    .map((f): Json => ({
      ...{ folderId: String(f['folderId']), space: String(f['space']), label: String(f['label']) },
      ...{ path: String(f['path']), access: String(f['access']) },
    }));
  const all = {
    ...{ policyVersion: policyVersion(r), epoch: epochOf(r), hostApproval: hostMayApprove(r) },
    ...{ items, grants: grantsFor(r, now, seen), denials, folders },
    pending: changes.waiting(r, (id) => seen.shows('proposalId', id), deviceId),
  };
  return JSON.parse(canonicalJson(all)) as JsonObject;
}
