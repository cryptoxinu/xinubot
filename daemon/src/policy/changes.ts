import type {
  AutomationRef,
  GrantBody,
  Json,
  OwnerSigned,
  PolicyPendingAnswer,
  ProposalRecord,
  SignedAuthority,
} from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { type Reader, meta } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Row, Tx } from '../store/index.ts';
import { sameJson } from './case.ts';
import type { LedgerPort } from './gateway-ports.ts';
import { checkSigned } from './keys.ts';
import { checkMinted, putGrant } from './minting.ts';
import { applierOf } from './registries.ts';
import { HOST_APPROVAL, type KeptSignature, hostMayApprove } from './signed-items.ts';
import {
  type FolderItem,
  type SettingItem,
  diffOf,
  folderDiff,
  folderItem,
  grantDiff,
  mintFrom,
  settingItems,
  wholeEntry,
} from './staging.ts';
import type { AutomationDigests, OwnerBodyOf } from './types.ts';

const KEEP_MS = 7 * 24 * 60 * 60_000;

/** A change that waits, as its `proposals` row of kind `rule` keeps it in `source`. */
type Waiting =
  | { of: 'items'; items: SettingItem[]; policyVersion: number }
  | { of: 'folder'; item: FolderItem }
  | { of: 'grant'; body: GrantBody; switches: { tainted: boolean; disclosure: boolean } };

export interface ChangeParts {
  clock: Clock;
  audit: AuditSink;
  newId: ReturnType<typeof idMaker>;
  digests: () => AutomationDigests | null;
  ledger: () => LedgerPort | null;
}

export const policyVersion = (r: Reader): number => Number(meta(r, 'policy_version') ?? 0);

/** Changes of the policy (rules 20, 28, 33 and 34). Nothing is in force before the owner has signed exactly that. */
export class PolicyChanges {
  readonly #o: ChangeParts;

  constructor(o: ChangeParts) {
    this.#o = o;
  }

  /** `from`: the device that asked, or the file that was changed on the disk. */
  stage(t: Tx, given: readonly Json[], from: { device: string } | { file: string }): PolicyPendingAnswer {
    const [first] = given;
    const kind = typeof first === 'object' && first !== null && !Array.isArray(first) ? first['kind'] : null;
    const id = this.#o.newId('prp');
    if (kind === 'grant') {
      const { item, body } = mintFrom(t, given, { grantId: this.#o.newId('grt'), now: this.#o.clock.now() });
      const switches = { tainted: item.coversTainted === true, disclosure: item.coversDisclosure === true };
      return this.#keep(t, id, { of: 'grant', body, switches }, grantDiff(body, item), from);
    }
    if (kind === 'folder') {
      const item = folderItem(given, () => this.#o.newId('fld'));
      return this.#keep(t, id, { of: 'folder', item }, folderDiff(item), from);
    }
    const items = settingItems(given).map((i) => wholeEntry(t, i));
    const waiting: Waiting = { of: 'items', items, policyVersion: policyVersion(t) };
    const automations = this.#affected(items);
    return {
      ...this.#keep(t, id, waiting, diffOf(t, items), from),
      ...(automations.length === 0 ? {} : { automations }),
    };
  }

  #keep(
    t: Tx,
    id: string,
    waiting: Waiting,
    text: string,
    from: { device: string } | { file: string },
  ): PolicyPendingAnswer {
    const diff = 'file' in from ? `Changed in the file ${from.file}\n${text}` : text;
    const source = canonicalJson(waiting as unknown as Json);
    if (t.clean(diff) !== diff || t.clean(source) !== source)
      throw new XinuError('invalid_argument', 'a rule holds no secret');
    // What was changed on the disk could have been changed by any program.
    const [origin, tainted] = 'file' in from ? ['untrusted', 1] : ['owner', 0];
    t.prepare(
      `INSERT INTO proposals (id, kind, target, diff, origin, source, tainted, wanted_count, state, created_at)
       VALUES (?, 'rule', ?, ?, ?, ?, ?, 0, 'open', ?)`,
    ).run([id, targetOf(waiting), diff, origin, source, tainted, this.#o.clock.now()]);
    this.#tell(t, 'proposal.created', id);
    return { pendingId: id, diff, diffDigest: sha256Hex(diff), policyVersion: policyVersion(t) };
  }

  /** Puts a change in force. `body` is what the gateway has checked, `signed` the bytes that are kept. */
  confirm(t: Tx, body: OwnerBodyOf<'policy'>, signed: OwnerSigned): void {
    checkSigned(t, signed, body);
    const { row, waiting } = this.#open(t, body.pendingId);
    if (waiting.of !== 'items')
      throw new XinuError('approval_mismatch', 'this change is signed in another form');
    const version = policyVersion(t);
    if (waiting.policyVersion !== version || body.policyVersion !== version)
      throw new XinuError('conflict', 'the rules have changed since this was shown', {
        policyVersion: version,
      });
    const text = diffOf(t, waiting.items);
    const diff = String(row['diff']);
    if (body.diffDigest !== sha256Hex(diff) || (diff !== text && !diff.endsWith(`\n${text}`)))
      throw new XinuError('approval_mismatch', 'the change is not the one that was shown');
    const automations = this.#named(waiting.items, body.automations ?? []);

    const hostCounted = hostMayApprove(t);
    for (const item of waiting.items) this.#apply(t, item, body.deviceId, { ...signed, diff });
    if (automations.length > 0) this.#o.digests()?.approve(t, automations);
    if (hostCounted && !hostMayApprove(t)) this.#o.ledger()?.hostApprovalOff(t, HOST_APPROVAL);
    this.#bump(t, version + 1);
    this.#settle(t, body.pendingId, 'accepted', body.deviceId);
    this.#lapse(t, "json_extract(source, '$.policyVersion') < ?", version + 1);
    this.#o.audit.append(t, {
      kind: 'policy',
      body: {
        ...{ pendingId: body.pendingId, diffDigest: body.diffDigest, policyVersion: version + 1 },
        ...{ deviceId: body.deviceId, keyId: signed.keyId },
        items: waiting.items.map(({ kind, key, value }) => ({
          ...{ kind, key, set: value !== null, valueSha256: sha256Hex(canonicalJson(value)) },
        })),
        ...(automations.length === 0 ? {} : { automations: automations.map((a) => `${a.bot}/${a.slug}`) }),
      },
    });
  }

  /** A folder is signed by its path, so that the helper can check the same body. */
  confirmFolder(t: Tx, body: OwnerBodyOf<'folder'>, signed: OwnerSigned): void {
    checkSigned(t, signed, body);
    const row = t
      .prepare("SELECT id FROM proposals WHERE kind = 'rule' AND state = 'open' AND target = ?")
      .get([`folder:${body.folderId}`]);
    const { waiting } = this.#open(t, String(row?.['id'] ?? ''));
    if (waiting.of !== 'folder' || waiting.item.path !== body.path || waiting.item.access !== body.access)
      throw new XinuError('approval_mismatch', 'another folder was signed');
    const applier = applierOf('folder', '');
    if (applier === undefined) throw new XinuError('unsupported', 'no part of this version reads folders');
    applier.fn(t, { ...waiting.item, authority: { ...signed } });
    this.#bump(t, policyVersion(t) + 1);
    this.#settle(t, String(row?.['id']), 'accepted', body.deviceId);
    this.#o.audit.append(t, {
      kind: 'policy',
      body: {
        ...{ folderId: body.folderId, access: body.access, deviceId: body.deviceId, keyId: signed.keyId },
        policyVersion: policyVersion(t),
      },
    });
  }

  /** Rule 33. False when no such grant waits here. */
  confirmGrant(t: Tx, grantId: string, signed: SignedAuthority, deviceId: string): boolean {
    const row = t
      .prepare("SELECT id FROM proposals WHERE kind = 'rule' AND state = 'open' AND target = ?")
      .get([`grant:${grantId}`]);
    if (row === undefined) return false;
    const { waiting } = this.#open(t, String(row['id']));
    if (waiting.of !== 'grant') return false;
    const now = this.#o.clock.now();
    const body = checkMinted(t, signed, {
      ...{ minted: waiting.body, switches: waiting.switches, deviceId, now },
    });
    putGrant(t, this.#o.audit, signed, body, now);
    this.#settle(t, String(row['id']), 'accepted', deviceId);
    return true;
  }

  /** Those that wait, for `GET /policy`. */
  waiting(r: Reader): Json[] {
    return r
      .prepare("SELECT * FROM proposals WHERE kind = 'rule' AND state = 'open' ORDER BY id")
      .all()
      .map((row) => {
        const waiting = JSON.parse(String(row['source'])) as Waiting;
        const diff = String(row['diff']);
        return {
          ...{
            pendingId: String(row['id']),
            diff,
            diffDigest: sha256Hex(diff),
            createdAt: Number(row['created_at']),
          },
          fromDisk: row['tainted'] === 1,
          ...(waiting.of === 'items' ? { items: waiting.items, policyVersion: waiting.policyVersion } : {}),
          ...(waiting.of === 'folder' ? { folder: { ...waiting.item } } : {}),
          ...(waiting.of === 'grant'
            ? { grant: { ...waiting.body } as unknown as Json, switches: { ...waiting.switches } }
            : {}),
        };
      });
  }

  /** What nobody has confirmed for a week is asked for again when it is still wanted. */
  sweep(t: Tx): void {
    this.#lapse(t, 'created_at <= ?', this.#o.clock.now() - KEEP_MS);
  }

  #open(t: Tx, id: string): { row: Row; waiting: Waiting } {
    const row = t.prepare("SELECT * FROM proposals WHERE id = ? AND kind = 'rule'").get([id]);
    if (row === undefined) throw new XinuError('not_found', 'no such change');
    if (row['state'] !== 'open')
      throw new XinuError('conflict', 'the change is no longer open', { state: String(row['state']) });
    return { row, waiting: JSON.parse(String(row['source'])) as Waiting };
  }

  #apply(t: Tx, item: SettingItem, deviceId: string, signed: KeptSignature): void {
    const { kind, key, value } = item;
    t.prepare("DELETE FROM policy_items WHERE kind = ? AND key = ? AND state = 'in_force'").run([kind, key]);
    if (value !== null)
      t.prepare(
        `INSERT INTO policy_items (id, kind, key, value, state, confirmed_by, signature, created_at)
         VALUES (?, ?, ?, ?, 'in_force', ?, ?, ?)`,
      ).run([
        ...[`${this.#o.newId('prp')}`, kind, key, JSON.stringify(value), deviceId, JSON.stringify(signed)],
        this.#o.clock.now(),
      ]);
    applierOf(kind, key)?.fn(t, { ...item });
  }

  #bump(t: Tx, version: number): void {
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES ('policy_version', ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([String(version), this.#o.clock.now()]);
  }

  /** The automations whose digest these items alter, as the lane of bots and that of automations see it. */
  #affected(items: readonly SettingItem[]): AutomationRef[] {
    const digests = this.#o.digests();
    if (digests === null) return [];
    const found = new Map<string, AutomationRef>();
    for (const item of items) {
      const after = applierOf(item.kind, item.key)?.bot?.({ ...item });
      if (after === undefined || after === null) continue;
      for (const ref of digests.affected(after.bot, { tools: after.tools, mode: after.mode }))
        found.set(`${ref.bot}/${ref.slug}`, ref);
    }
    return [...found.values()];
  }

  /** Rule 34: each automation that was signed is still touched by this change, and is the one that was shown. */
  #named(items: readonly SettingItem[], named: readonly AutomationRef[]): AutomationRef[] {
    const affected = named.length === 0 ? [] : this.#affected(items);
    if (named.some((n) => !affected.some((a) => sameJson(a, n))))
      throw new XinuError('conflict', 'an automation has changed since, or is not touched by this');
    return [...named];
  }

  #lapse(t: Tx, where: string, p: number): void {
    const rows = t
      .prepare(`SELECT id FROM proposals WHERE kind = 'rule' AND state = 'open' AND ${where}`)
      .all([p]);
    for (const { id } of rows) this.#settle(t, String(id), 'lapsed', null);
  }

  #settle(t: Tx, id: string, state: 'accepted' | 'lapsed', by: string | null): void {
    t.prepare('UPDATE proposals SET state = ?, decided_by = ? WHERE id = ?').run([state, by, id]);
    this.#tell(t, 'proposal.resolved', id);
  }

  #tell(t: Tx, type: 'proposal.created' | 'proposal.resolved', id: string): void {
    const row = t.prepare('SELECT * FROM proposals WHERE id = ?').get([id]);
    if (row === undefined) return;
    const proposal: ProposalRecord = {
      ...{ id, kind: 'rule', target: String(row['target']), diff: String(row['diff']) },
      ...{
        origin: row['origin'] as ProposalRecord['origin'],
        source: JSON.parse(String(row['source'])) as Json,
      },
      ...{ tainted: row['tainted'] === 1, state: row['state'] as ProposalRecord['state'] },
      ...(row['decided_by'] === null ? {} : { decidedBy: String(row['decided_by']) }),
      createdAt: Number(row['created_at']),
    };
    t.append({ type, payload: { proposal } });
  }
}

/** By which a signed folder or grant finds its change. */
function targetOf(w: Waiting): string {
  if (w.of === 'grant') return `grant:${w.body.grantId}`;
  return w.of === 'folder' ? `folder:${w.item.folderId}` : 'policy';
}
