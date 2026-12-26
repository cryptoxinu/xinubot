import type {
  AutomationRef,
  Json,
  Labels,
  OwnerSigned,
  PolicyPendingAnswer,
  SignedAuthority,
} from '@xinu/proto';
import { isLocalOnlyKey } from './settings.ts';
import { canonicalJson, parseSignedBody, sha256Hex } from '@xinu/proto/signing';
import { type Reader, epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Row, Tx } from '../store/index.ts';
import type { Bots } from './bots.ts';
import { sameJson } from './case.ts';
import { noticeThread } from '../engine/health.ts';
import { itemWords } from './item-words.ts';
import { settleCards } from './proposal-cards.ts';
import {
  ASK_FIRST,
  FULL_ACCESS,
  SEND_KEY,
  botOfAccess,
  isAccessKey,
  isOfAccess,
  ownKey,
} from './access-items.ts';
import { botsWithOwn, olderChoices } from './access.ts';
import { type RulesFile, settleEntries } from './file-state.ts';
import type { Disowned, LedgerPort } from '../gateway/ports.ts';
import { proposalRecord } from '../gateway/records.ts';
import { closeRule } from './closed.ts';
import { foldersAt } from './host-view.ts';
import { policyVersion } from './earlier.ts';
import { checkSigned, requireHost } from './keys.ts';
import { standingLike, toolDigestOf } from './grants.ts';
import { loosenedBy } from './loosens.ts';
import { checkMinted, putGrant } from './minting.ts';
import { type ChangeRule, type RuleItem, accessManifest, applierOf, changeRulesOf } from './registries.ts';
import { noteRule } from './rule-log.ts';
import {
  HOST_APPROVAL,
  type KeptSignature,
  effective,
  endedRights,
  findItem,
  hostMayApprove,
  noteSigned,
} from './signed-items.ts';
import {
  type SettingItem,
  folderDiff,
  type FoundPlace,
  folderItem,
  grantText,
  mintFrom,
  settingItems,
  textOf,
  wholeEntry,
} from './staging.ts';
import type { AutomationDigests, Grants, OwnerBodyOf } from './types.ts';
import { liftDenial } from './untold.ts';
import {
  type Asked,
  type FileChange,
  type FileLine,
  type Waiting,
  fileText,
  grantsOf,
  itemsOf,
  itemsText,
  shownLines,
  targetOf,
} from './waiting.ts';

/** The code of the contract for this card is `access_new`; "Turn on" is the signature, "Not now" the refusal. */
const NEWER = 'This version can do more with full access. Turn it on, or leave it off.';
const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
/** A change with more items than this stands once, in its proposal. */
const KEPT_WITH_EACH = 20;
const KEEP_MS = 7 * 24 * 60 * 60_000;
/** What the owner did not want is not asked for again for so long. */
const DECLINED_MS = 24 * 60 * 60_000;
/** By how much more than the last one Xinu Host lets a version go up, and the last that it takes (`PolicyRules.swift`). */
const VERSION_LEAP = 2 ** 20;
const TOP_VERSION = 2 ** 40;

export interface ChangeParts {
  clock: Clock;
  audit: AuditSink;
  newId: ReturnType<typeof idMaker>;
  digests: () => AutomationDigests | null;
  ledger: () => LedgerPort | null;
  bots: Bots;
  grants: () => Grants;
}

/** Changes of the policy (rules 20, 28, 33 and 34). Nothing is in force before the owner has signed exactly that. */
export class PolicyChanges {
  readonly #o: ChangeParts;

  constructor(o: ChangeParts) {
    this.#o = o;
  }

  /** The bots that a choice can be about. */
  bots(t: Tx): string[] {
    return this.#o.bots.active(t);
  }

  /** What a device asks for. */
  stage(t: Tx, given: readonly Json[], deviceId: string, found?: FoundPlace): PolicyPendingAnswer {
    const [first] = given;
    const kind = typeof first === 'object' && first !== null && !Array.isArray(first) ? first['kind'] : null;
    if (kind === 'grant') {
      const { bots, clock, newId } = this.#o;
      const { item, body } = mintFrom(t, given, { grantId: newId('grt'), now: clock.now(), bots });
      const switches = { tainted: item.coversTainted === true, disclosure: item.coversDisclosure === true };
      return this.#keep(
        t,
        { of: 'grant', body, switches, device: deviceId },
        textOf([grantText(body, switches)]),
      );
    }
    if (kind === 'folder') {
      const item = folderItem(given, () => this.#o.newId('fld'), found);
      const [before] = foldersAt(t, item.path, item.space);
      return this.#keep(t, { of: 'folder', item, device: deviceId }, folderDiff(item, before?.access));
    }
    const items = withOwn(
      t,
      settingItems(given).map((i) => wholeEntry(t, i)),
    );
    this.#check(t, items);
    const waiting = { of: 'items' as const, items, policyVersion: policyVersion(t), device: deviceId };
    if (items.every(keepsHere)) return this.#keepHere(t, waiting, items, deviceId);
    const automations = this.#affected(t, items);
    return {
      ...this.#keep(t, waiting, itemsText(t, waiting)),
      ...(automations.length === 0 ? {} : { automations }),
    };
  }

  /**
   * What a bot asks for in a talk. It waits as if the owner had begun it, with a card in that talk that leads to the
   * sheet, and holds only when the owner signs it. The same wish of a talk is there once.
   */
  stageFor(t: Tx, given: readonly Json[], asked: Asked, labels: Labels): string {
    const items = settingItems(given).map((i) => wholeEntry(t, i));
    this.#check(t, items);
    const isSame = (w: Waiting): boolean =>
      w.of === 'items' && w.threadId === asked.threadId && sameJson(w.items, items);
    const open = this.#waitingRows(t).find(({ w }) => isSame(w));
    if (open !== undefined) return open.id;
    const declined = t
      .prepare(
        `SELECT source FROM proposals WHERE kind = 'rule' AND state = 'rejected' AND json_extract(source, '$.runId') = ?`,
      )
      .all([asked.runId]);
    if (declined.some((x) => isSame(JSON.parse(String(x['source'])) as Waiting)))
      throw new XinuError('conflict', 'the owner did not want this', { reason: 'rejected_before' });
    const waiting = { of: 'items' as const, items, policyVersion: policyVersion(t), ...asked };
    const { pendingId, diff } = this.#keep(t, waiting, itemsText(t, waiting));
    t.putCard({
      ...{ kind: 'proposal', threadId: asked.threadId, runId: asked.runId, createdBy: 'engine', labels },
      body: { proposalId: pendingId, diff, oneLine: asked.reason },
    });
    return pendingId;
  }

  /** Refuses what cannot be signed as it is now, before the owner is asked and again before it holds. */
  #check(t: Tx, items: readonly SettingItem[]): void {
    for (const i of items) {
      const bot = i.kind === 'thing_setting' && i.value !== null ? botOfAccess(i.key) : null;
      if (bot !== null && !this.#o.bots.isThere(t, bot))
        throw new XinuError('not_found', 'there is no such bot', { bot });
      for (const rule of changeRulesOf(i.kind, i.key)) rule.check?.(t, i, items);
    }
  }

  /** What gives nobody more holds at once (R-163, R-266). Taking it back is signed. */
  #keepHere(
    t: Tx,
    waiting: Extract<Waiting, { of: 'items' }>,
    items: readonly SettingItem[],
    deviceId: string,
  ): PolicyPendingAnswer {
    const { pendingId, diff, diffDigest } = this.#keep(t, waiting, itemsText(t, waiting));
    for (const item of items) this.#apply(t, item, deviceId, { signed: null, loosens: false });
    const version = policyVersion(t) + 1;
    this.#bump(t, version);
    this.#settle(t, pendingId, 'accepted', deviceId);
    this.#lapseShown(t);
    this.#o.audit.append(t, {
      kind: logKind(items),
      body: { pendingId, diffDigest, policyVersion: version, deviceId, unsigned: items.map((i) => i.key) },
    });
    return { pendingId, diff, diffDigest, policyVersion: version, inForce: true };
  }

  /** What else waits was shown over the rules of before. What a stranger had changed is asked for anew. */
  #lapseShown(t: Tx, more: readonly SettingItem[] = []): void {
    const shut = [...more];
    for (const { id, w } of this.#waitingRows(t)) {
      if (!('policyVersion' in w)) continue;
      this.#settle(t, id, 'lapsed', null);
      if (w.of === 'items' && w.takenBack === true) shut.push(...w.items);
    }
    const items = shut
      .filter((i) => !sameJson(effective(t, i.kind, i.key) ?? null, i.value))
      .flatMap((i) => stillFit(t, i, shut));
    if (items.length > 0) {
      const waiting = {
        of: 'items' as const,
        items,
        policyVersion: policyVersion(t),
        takenBack: true as const,
      };
      this.#keep(t, waiting, itemsText(t, waiting));
    }
    this.offerAgain(t);
  }

  /**
   * After a restore, or when a key has ended: what bots had by signatures that no longer count, all of them in one change
   * that is signed once. It is asked for until the owner signs or declines it.
   */
  offerAgain(t: Tx): void {
    const [epoch, version] = [epochOf(t), policyVersion(t)];
    const ended = endedRights(t);
    const items = ended.flatMap((i) => stillFit(t, i, ended));
    this.#offerNewer(t, version);
    let isAsked = false;
    for (const { id, w } of this.#waitingRows(t)) {
      if (w.of !== 'items' || w.again === undefined || w.again.manifest !== undefined) continue;
      const stands = w.policyVersion === version && w.again.epoch === epoch && sameJson(w.items, items);
      if (stands) isAsked = true;
      else this.#settle(t, id, 'lapsed', null);
    }
    if (isAsked || items.length === 0 || this.#wasDeclined(t, items, epoch)) return;
    const waiting = { of: 'items' as const, items, policyVersion: version, again: { epoch } };
    this.#keep(t, waiting, itemsText(t, waiting));
  }
  /**
   * This version can do more than the owner signed for (R-196). One change with only what is new, and one card for it: until
   * it is signed the new things ask as before. "Not now" is kept until there is a newer list.
   */
  #offerNewer(t: Tx, version: number): void {
    const older = olderChoices(t);
    const manifest = accessManifest()?.current().digest ?? '';
    const items = older.map(({ key }): SettingItem => ({
      kind: 'thing_setting',
      key,
      value: { choice: 'on', manifest },
    }));
    let isAsked = false;
    for (const { id, w } of this.#waitingRows(t)) {
      if (w.of !== 'items' || w.again?.manifest === undefined) continue;
      if (w.policyVersion === version && sameJson(w.items, items)) isAsked = true;
      else this.#settle(t, id, 'lapsed', null);
    }
    const epoch = epochOf(t);
    if (isAsked || items.length === 0 || this.#wasDeclined(t, items, epoch)) return;
    const waiting = { of: 'items' as const, items, policyVersion: version, again: { epoch, manifest } };
    const { pendingId, diff } = this.#keep(t, waiting, itemsText(t, waiting));
    const threadId = noticeThread(t);
    if (threadId === null) return;
    t.putCard({
      ...{ kind: 'proposal', threadId, createdBy: 'engine', labels: NO_LABELS },
      body: { proposalId: pendingId, diff, oneLine: NEWER, fullAccess: true },
    });
  }
  #wasDeclined(t: Tx, items: readonly SettingItem[], epoch: number): boolean {
    const declined = t
      .prepare(
        `SELECT source FROM proposals WHERE kind = 'rule' AND state = 'rejected'
           AND json_extract(source, '$.again.epoch') = ?`,
      )
      .all([epoch])
      .map((x) => JSON.parse(String(x['source'])) as Waiting)
      .flatMap(itemsOf);
    return items.every((i) => declined.some((d) => sameJson(d, i)));
  }

  /**
   * What a part of Xinu Bot asks the owner for by itself. `about` names the thing it speaks of: for each there is one
   * change at most, and it is always what is wanted now, over the rules of now. Without items nothing is wanted any more.
   * Null also when the owner has declined exactly this a short while ago. `account`: whose words the items hold.
   */
  offer(t: Tx, about: string, given: readonly SettingItem[], account?: string): string | null {
    const items = given.length === 0 ? [] : settingItems(given.map((i) => ({ ...i })));
    const version = policyVersion(t);
    let open: string | null = null;
    for (const { id, w, diff } of this.#waitingRows(t)) {
      if (w.of !== 'items' || w.about !== about) continue;
      // Its text may tell of more than its items, and is signed as it was shown.
      const stands = w.policyVersion === version && sameJson(w.items, items) && textNow(t, w) === diff;
      if (open === null && stands) open = id;
      else this.#settle(t, id, 'lapsed', null);
    }
    this.#dropLapsed(t, about);
    if (open !== null || items.length === 0) return open;
    const declined = t
      .prepare(
        `SELECT source FROM proposals WHERE kind = 'rule' AND state = 'rejected' AND created_at > ?
           AND json_extract(source, '$.about') = ?`,
      )
      .all([this.#o.clock.now() - DECLINED_MS, about]);
    if (declined.some((x) => sameJson(itemsOf(JSON.parse(String(x['source'])) as Waiting), items)))
      return null;
    this.#check(t, items);
    const whose = account === undefined ? {} : { account };
    const waiting = { of: 'items' as const, items, policyVersion: version, about, ...whose };
    return this.#keep(t, waiting, itemsText(t, waiting)).pendingId;
  }
  /** Of what was asked for about one thing and is out of date, the last is kept: a device may still show it. */
  #dropLapsed(t: Tx, about: string): void {
    const lapsed = `FROM proposals WHERE kind = 'rule' AND state = 'lapsed' AND json_extract(source, '$.about') = ?1`;
    t.prepare(`DELETE ${lapsed} AND rowid < (SELECT max(rowid) ${lapsed})`).run([about]);
  }
  /** The change that waits about this thing. */
  offered(r: Reader, about: string): string | null {
    const row = r
      .prepare(
        `SELECT id FROM proposals WHERE kind = 'rule' AND state = 'open' AND json_extract(source, '$.about') = ?`,
      )
      .get([about]);
    return row === undefined ? null : String(row['id']);
  }

  /** What a file on the disk asks for now, in the place of what it asked for before. */
  proposeFile(t: Tx, file: RulesFile, lines: FileLine[]): void {
    const [open] = this.#waitingRows(t).filter(({ w }) => w.of === 'file' && w.file === file);
    if (open !== undefined) {
      if (open.w.of === 'file' && lines.length > 0 && this.#stands(t, open.w, open.diff, lines)) return;
      this.#settle(t, open.id, 'lapsed', null);
    }
    if (lines.length === 0) return;
    const change: FileChange = { of: 'file', file, lines, policyVersion: policyVersion(t) };
    this.#keep(t, change, fileText(t, change));
  }

  /** Whether the change that waits still says what the file does, over the rules of now. */
  #stands(t: Tx, w: FileChange, diff: string, lines: readonly FileLine[]): boolean {
    // Each reading mints a grant anew, with an id and an end of its own.
    const asked = (all: readonly FileLine[]): Json =>
      all.map(({ grant, ...line }) => ({
        ...line,
        ...(grant === undefined
          ? {}
          : { grant: { ...grant, body: { ...grant.body, grantId: '', notAfter: 0 } } }),
      })) as unknown as Json;
    const soon = this.#o.clock.now() + KEEP_MS;
    try {
      return (
        w.policyVersion === policyVersion(t) &&
        sameJson(asked(w.lines), asked(lines)) &&
        w.lines.every((l) => l.grant === undefined || l.grant.body.notAfter > soon) &&
        fileText(t, w) === diff
      );
    } catch {
      return false; // a grant of it has ended
    }
  }

  #keep(t: Tx, waiting: Waiting, diff: string): PolicyPendingAnswer {
    const id = this.#o.newId('prp');
    const source = canonicalJson(waiting as unknown as Json);
    if (t.clean(diff) !== diff || t.clean(source) !== source)
      throw new XinuError('invalid_argument', 'a rule holds no secret');
    // What was changed on the disk could have been changed by any program.
    const [origin, tainted] =
      waiting.of === 'file'
        ? ['untrusted', 1]
        : [ofItself(waiting) ? 'system' : 'runId' in waiting ? 'agent' : 'owner', 0];
    t.prepare(
      `INSERT INTO proposals (id, kind, target, diff, origin, source, tainted, wanted_count, state, created_at)
       VALUES (?, 'rule', ?, ?, ?, ?, ?, 0, 'open', ?)`,
    ).run([id, targetOf(waiting), diff, origin, source, tainted, this.#o.clock.now()]);
    this.#tell(t, 'proposal.created', id);
    return { pendingId: id, diff, diffDigest: sha256Hex(diff), policyVersion: policyVersion(t) };
  }

  /**
   * Puts a change in force, and gives the names of its rules. `body` is what the gateway has checked, `signed` the bytes
   * that are kept, and `grants` the signed body of every new grant that an edited file asks for.
   */
  confirm(
    t: Tx,
    body: OwnerBodyOf<'policy'>,
    signed: OwnerSigned,
    grants: readonly SignedAuthority[] = [],
  ): string[] {
    // Whether Xinu Host has to answer for it is known when the change itself is.
    checkSigned(t, signed, body, { onlyCloses: true });
    const { row, waiting } = this.#open(t, body.pendingId);
    if (waiting.of !== 'items' && waiting.of !== 'file')
      throw new XinuError('approval_mismatch', 'this change is signed in another form');
    const version = policyVersion(t);
    if (waiting.policyVersion !== version || body.policyVersion !== version)
      throw new XinuError('conflict', 'the rules have changed since this was shown', {
        policyVersion: version,
      });
    if (version >= TOP_VERSION) throw new XinuError('conflict', 'the version of the rules is out of range');
    const diff = String(row['diff']);
    const text = waiting.of === 'file' ? fileText(t, waiting) : textNow(t, waiting);
    if (body.diffDigest !== sha256Hex(diff) || diff !== text)
      throw new XinuError('approval_mismatch', 'the change is not the one that was shown');
    const items = itemsOf(waiting);
    this.#check(t, items);
    const automations = this.#named(t, items, body.automations ?? []);
    const lines = waiting.of === 'file' ? waiting.lines : [];
    // What only takes away holds at once and is told later. A row that waits to be told keeps it over a kill.
    if (grants.length > 0 || automations.length > 0 || loosenedBy(t, items).size > 0) requireHost(t);
    this.#exchange(t, lines, grants, body.deviceId);
    if (waiting.of === 'file') settleEntries(t, waiting.file, lines, this.#o.clock.now());

    const hostCounted = hostMayApprove(t);
    // With each of its items a large change would be there as many times as it has items. The proposal keeps it.
    const kept = items.length > KEPT_WITH_EACH ? { ...signed } : { ...signed, diff };
    const before = new Map(
      items.flatMap(({ kind, key }) => {
        const item = findItem(t, kind, key);
        return item === null ? [] : [[key, item.value as Json] as const];
      }),
    );
    const loose = loosenedBy(t, items);
    for (const item of items)
      this.#apply(t, item, body.deviceId, {
        signed: kept,
        loosens: item.kind === 'denial' || loose.has(item.key),
      });
    tellRules(t, items, body.deviceId, before);
    if (automations.length > 0) this.#o.digests()?.approve(t, automations);
    if (hostCounted && !hostMayApprove(t)) this.#o.ledger()?.hostApprovalOff(t, HOST_APPROVAL);
    this.#bump(t, version + 1);
    this.#settle(t, body.pendingId, 'accepted', body.deviceId);
    this.#lapseShown(t);
    this.#o.audit.append(t, {
      kind: logKind(items),
      body: {
        ...{ pendingId: body.pendingId, diffDigest: body.diffDigest, policyVersion: version + 1 },
        ...{ deviceId: body.deviceId, keyId: signed.keyId },
        ...(waiting.of === 'file' ? { file: waiting.file } : {}),
        items: items.map(({ kind, key, value }) => ({
          ...{ kind, key, set: value !== null, valueSha256: sha256Hex(canonicalJson(value)) },
        })),
        ...(automations.length === 0 ? {} : { automations: automations.map((a) => `${a.bot}/${a.slug}`) }),
      },
    });
    return items.map(({ kind, key }) => `${kind} ${key}`);
  }

  /** Of the ledger (L34): approving at the host was switched off after this copy of the database was made. */
  endHostApproval(t: Tx): void {
    if (!hostMayApprove(t)) return;
    this.#apply(t, { kind: 'thing_setting', key: HOST_APPROVAL, value: null }, 'ledger', {
      ...{ signed: null, loosens: false },
    });
    this.#bump(t, policyVersion(t) + 1);
    this.#lapseShown(t);
    const body = { policyVersion: policyVersion(t), by: 'ledger', items: [HOST_APPROVAL] };
    this.#o.audit.append(t, { kind: 'policy', body });
  }

  /** The grants of an edited file: those that go, and those that come, each with a signature of its own (R-106). */
  #exchange(t: Tx, lines: readonly FileLine[], signed: readonly SignedAuthority[], deviceId: string): void {
    const wanted = lines.flatMap((l) => (l.grant === undefined ? [] : [l.grant]));
    const byId = new Map(signed.map((s) => [grantIdOf(s), s]));
    if (byId.size !== wanted.length || signed.length !== wanted.length)
      throw new XinuError('approval_mismatch', 'each new grant of this change is signed, and nothing else');
    const now = this.#o.clock.now();
    for (const { body: minted, switches } of wanted) {
      const s = byId.get(minted.grantId);
      if (s === undefined) throw new XinuError('approval_mismatch', 'another grant was signed');
      this.#o.bots.require(t, minted.bot, minted.space);
      putGrant(t, this.#o.audit, s, checkMinted(t, s, { minted, switches, deviceId, now }), now);
    }
    for (const { ends } of lines) if (ends !== undefined) this.#o.grants().revoke(t, ends, 'replaced');
  }

  /**
   * The owner does not want this: all of it, or some lines of an edited file. It takes nothing but the device, for it
   * only leaves the rules as they are.
   */
  decline(t: Tx, id: string, keys: readonly string[] | undefined, deviceId: string): void {
    const { waiting } = this.#open(t, id);
    if (waiting.of === 'file') {
      const lines = waiting.lines.filter((l) => keys?.includes(l.key) ?? true);
      if (lines.length === 0 || (keys !== undefined && lines.length !== new Set(keys).size))
        throw new XinuError('invalid_argument', 'this change has no such line');
      settleEntries(t, waiting.file, lines, this.#o.clock.now());
    } else if (keys !== undefined)
      throw new XinuError('invalid_argument', 'only the change of a file is declined by the line');
    this.#settle(t, id, 'rejected', deviceId);
    const declined = keys === undefined ? 'all' : [...new Set(keys)];
    this.#o.audit.append(t, { kind: 'policy', body: { pendingId: id, declined, deviceId } });
  }

  /** In the transaction that removes a bot: what waits for it is for nobody any more. */
  endBot(t: Tx, bot: string): void {
    const names = (i: SettingItem): boolean => i.key.startsWith(`${bot}/`) || i.key.startsWith(`${bot}.`);
    for (const { id, w } of this.#waitingRows(t))
      if (grantsOf(w).some((g) => g.body.bot === bot) || itemsOf(w).some(names))
        this.#settle(t, id, 'lapsed', null);
  }

  /** This tool is another one now, so a permission that was prepared for it can no longer be signed. */
  endTool(t: Tx, tool: string): void {
    for (const { id, w } of this.#waitingRows(t))
      if (w.of === 'grant' && w.body.tool === tool && toolDigestOf(t, w.body) !== w.body.toolDigest)
        this.#settle(t, id, 'lapsed', null);
  }

  /** A folder is signed by its path, so that the helper can check the same body. */
  confirmFolder(t: Tx, body: OwnerBodyOf<'folder'>, signed: OwnerSigned): void {
    requireHost(t);
    checkSigned(t, signed, body);
    const row = t
      .prepare("SELECT id FROM proposals WHERE kind = 'rule' AND state = 'open' AND target = ?")
      .get([`folder:${body.folderId}`]);
    const { waiting } = this.#open(t, String(row?.['id'] ?? ''));
    const same = (['path', 'access', 'space', 'copiedBy'] as const).every(
      (k) => waiting.of === 'folder' && waiting.item[k] === body[k],
    );
    if (waiting.of !== 'folder' || !same)
      throw new XinuError('approval_mismatch', 'another folder was signed');
    if (body.editsCopied === true && (body.copiedBy === undefined || body.access !== 'write'))
      throw new XinuError('invalid_argument', 'this choice is for a folder that a service copies');
    const applier = applierOf('folder', '');
    if (applier === undefined) throw new XinuError('unsupported', 'no part of this version reads folders');
    const before = foldersAt(t, body.path, body.space).map((f) => f.id);
    applier.fn(t, { ...waiting.item, authority: { ...signed } });
    this.#bump(t, policyVersion(t) + 1);
    this.#settle(t, String(row?.['id']), 'accepted', body.deviceId);
    this.#lapseShown(t);
    this.#o.audit.append(t, {
      kind: 'policy',
      body: {
        ...{ folderId: body.folderId, access: body.access, space: body.space },
        ...(before.length === 0 ? {} : { inPlaceOf: before }),
        ...(body.copiedBy === undefined
          ? {}
          : { copiedBy: body.copiedBy, editsCopied: body.editsCopied === true }),
        ...(body.index === undefined ? {} : { index: body.index }),
        ...{ deviceId: body.deviceId, keyId: signed.keyId },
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
    this.#o.bots.require(t, waiting.body.bot, waiting.body.space);
    const now = this.#o.clock.now();
    const body = checkMinted(t, signed, {
      ...{ minted: waiting.body, switches: waiting.switches, deviceId, now },
    });
    // The owner said it anew for the same thing, so what was signed before, wider or narrower, is over.
    for (const id of standingLike(t, body)) this.#o.grants().revoke(t, id, 'replaced');
    putGrant(t, this.#o.audit, signed, body, now);
    this.#settle(t, String(row['id']), 'accepted', deviceId);
    return true;
  }

  /** Those that wait, for `GET /policy`. `sees`: whether this device may be told of it. */
  waiting(r: Reader, sees: (id: string) => boolean): Json[] {
    const rows = this.#waitingRows(r).filter(({ id }) => sees(id));
    return rows.map(({ id, w, diff, createdAt }) => {
      const automations = this.#affected(r, itemsOf(w));
      return {
        ...{ pendingId: id, diff, diffDigest: sha256Hex(diff), createdAt, fromDisk: w.of === 'file' },
        ...(w.of === 'items'
          ? {
              ...{ items: w.items, policyVersion: w.policyVersion },
              words: w.items.map((i) => itemWords(i.kind, i.key, i.value)),
            }
          : {}),
        ...(w.of === 'folder' ? { folder: { ...w.item } } : {}),
        ...(w.of === 'grant' ? { grant: w.body, switches: w.switches } : {}),
        ...(w.of === 'file' ? { file: w.file, policyVersion: w.policyVersion, lines: shownLines(r, w) } : {}),
        ...(automations.length === 0 ? {} : { automations }),
      } as unknown as Json;
    });
  }

  /** What nobody has confirmed for a week is asked for again when it is still wanted. Some of it still stands. */
  sweep(t: Tx): void {
    const old = this.#o.clock.now() - KEEP_MS;
    for (const { id, w, createdAt } of this.#waitingRows(t))
      if (w.of !== 'file' && !('again' in w) && !('takenBack' in w) && createdAt <= old)
        this.#settle(t, id, 'lapsed', null);
  }

  #waitingRows(r: Reader): { id: string; w: Waiting; diff: string; createdAt: number }[] {
    return r
      .prepare(
        "SELECT id, source, diff, created_at FROM proposals WHERE kind = 'rule' AND state = 'open' ORDER BY id",
      )
      .all()
      .map((x) => ({
        ...{ id: String(x['id']), w: JSON.parse(String(x['source'])) as Waiting },
        ...{ diff: String(x['diff']), createdAt: Number(x['created_at']) },
      }));
  }

  #open(t: Tx, id: string): { row: Row; waiting: Waiting } {
    const row = t.prepare("SELECT * FROM proposals WHERE id = ? AND kind = 'rule'").get([id]);
    if (row === undefined) throw new XinuError('not_found', 'no such change');
    if (row['state'] !== 'open')
      throw new XinuError('conflict', 'the change is no longer open', { state: String(row['state']) });
    return { row, waiting: JSON.parse(String(row['source'])) as Waiting };
  }

  /**
   * Devices that were never the owner's have ended. What they asked for and what their runs asked for waits no more, and
   * `back` are the rules whose rows are again as they were before them, or are not there. The owner is asked to sign
   * those anew that Xinu Host knows by another signature. `before`: what each of them said until now, by key.
   */
  takeBack(
    t: Tx,
    back: readonly RuleItem[],
    before: ReadonlyMap<string, Json>,
    { devices, runs, by }: Disowned,
  ): number {
    let lapsed = 0;
    for (const { id, w } of this.#waitingRows(t)) {
      if (w.of === 'file') continue;
      const isTheirs = w.device !== undefined && devices.includes(w.device);
      const isOfRun = w.of === 'items' && w.runId !== undefined && runs.includes(w.runId);
      if (!isTheirs && !isOfRun) continue;
      this.#settle(t, id, 'lapsed', null);
      lapsed += 1;
    }
    if (back.length === 0) return lapsed;
    for (const item of back) applierOf(item.kind, item.key)?.fn(t, { ...item });
    tellRules(t, back, by, before);
    this.#bump(t, policyVersion(t) + 1);
    this.#lapseShown(t, back.flatMap(asSetting));
    return lapsed;
  }

  #apply(
    t: Tx,
    item: SettingItem,
    deviceId: string,
    { signed, loosens }: { signed: KeptSignature | null; loosens: boolean },
  ): void {
    const { kind, key, value } = item;
    noteRule(t, { kind, key, after: value, deviceId, loosens, at: this.#o.clock.now() });
    if (kind === 'denial') {
      if (signed !== null) liftDenial(t, key, signed);
      return;
    }
    let kept = signed;
    if (signed === null) closeRule(t, kind, key);
    else {
      kept = noteSigned(t, item, signed);
      // Of what waited to be told this takes the place, but for a removal without a signature, which comes before it.
      t.prepare(
        `DELETE FROM policy_items WHERE kind = ? AND key = ? AND (state = 'in_force' OR signature IS NOT NULL)`,
      ).run([kind, key]);
    }
    // What was signed away waits as `pending` until Xinu Host has heard of it, so that a crash does not lose that.
    if (value !== null || signed !== null)
      t.prepare(
        `INSERT INTO policy_items (id, kind, key, value, state, confirmed_by, signature, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run([
        ...[`${this.#o.newId('prp')}`, kind, key, JSON.stringify(value)],
        ...[value === null ? 'pending' : 'in_force', deviceId],
        kept === null ? null : JSON.stringify(kept),
        this.#o.clock.now(),
      ]);
    applierOf(kind, key)?.fn(t, { ...item });
  }

  /**
   * Xinu Host has seen a later version than this database, which is an old copy then. What the owner signs next has to
   * come after everything that was signed before, so the count goes on from there. Also when the count here lies so far
   * ahead that nobody can have reached it: Xinu Host would take no version from there.
   */
  goOnFrom(t: Tx, version: number): void {
    const now = policyVersion(t);
    if (now >= version && now <= version + VERSION_LEAP / 2) return;
    this.#bump(t, version);
    for (const { id, w } of this.#waitingRows(t))
      if ('policyVersion' in w) this.#settle(t, id, 'lapsed', null);
  }

  #bump(t: Tx, version: number): void {
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES ('policy_version', ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([String(version), this.#o.clock.now()]);
  }

  /** The automations whose digest these items alter, as the lane of bots and that of automations see it. */
  #affected(r: Reader, items: readonly SettingItem[]): AutomationRef[] {
    const digests = this.#o.digests();
    if (digests === null) return [];
    const found = new Map<string, AutomationRef>();
    for (const item of items) {
      const after = applierOf(item.kind, item.key)?.bot?.({ ...item }, items, r);
      if (after === undefined || after === null) continue;
      for (const ref of digests.affected(after.bot, { tools: after.tools, mode: after.mode }))
        found.set(`${ref.bot}/${ref.slug}`, ref);
    }
    return [...found.values()];
  }

  /** Rule 34: each automation that was signed is still touched by this change, and is the one that was shown. */
  #named(r: Reader, items: readonly SettingItem[], named: readonly AutomationRef[]): AutomationRef[] {
    const affected = named.length === 0 ? [] : this.#affected(r, items);
    if (named.some((n) => !affected.some((a) => sameJson(a, n))))
      throw new XinuError('conflict', 'an automation has changed since, or is not touched by this');
    return [...named];
  }

  #settle(t: Tx, id: string, state: 'accepted' | 'rejected' | 'lapsed', by: string | null): void {
    t.prepare('UPDATE proposals SET state = ?, decided_by = ? WHERE id = ?').run([state, by, id]);
    this.#tell(t, 'proposal.resolved', id);
    settleCards(t, id, state, by);
  }

  #tell(t: Tx, type: 'proposal.created' | 'proposal.resolved', id: string): void {
    const row = t.prepare('SELECT * FROM proposals WHERE id = ?').get([id]);
    if (row === undefined) return;
    t.append({ type, payload: { proposal: proposalRecord(row) } });
  }
}

/** What is asked for as a line of a change. A limit is signed by itself, and a "Never" needs no signature. */
/** Whether Xinu Bot asks for it by itself. */
const ofItself = (w: Waiting): boolean => 'again' in w || 'takenBack' in w || 'about' in w;
const asSetting = ({ kind, key, value }: RuleItem): SettingItem[] =>
  kind === 'limit' || kind === 'denial' ? [] : [{ kind, key, value } as SettingItem];

/** What only takes away from what bots may do holds from the device alone: "This Mac only", and "Ask first" (R-163). */
const keepsHere = ({ kind, key, value }: SettingItem): boolean =>
  kind === 'thing_setting' &&
  ((isLocalOnlyKey(key) && value === true) ||
    (isAccessKey(key) && value === ASK_FIRST) ||
    (SEND_KEY.test(key) && value === 'show'));

/** The choice of full access has a kind of its own in the log. */
const logKind = (items: readonly SettingItem[]): 'access' | 'policy' =>
  items.length > 0 && items.every(isOfAccess) ? 'access' : 'policy';

/** "Ask first" for every bot means every bot: also each that has full access by a choice of its own (R-536). */
function withOwn(t: Tx, items: readonly SettingItem[]): SettingItem[] {
  if (!items.some((i) => i.key === FULL_ACCESS && i.value === ASK_FIRST)) return [...items];
  const said = new Set(items.map((i) => i.key));
  const own = botsWithOwn(t).map(ownKey);
  return [
    ...items,
    ...own
      .filter((key) => !said.has(key))
      .map((key): SettingItem => ({ kind: 'thing_setting', key, value: ASK_FIRST })),
  ];
}
/** The text over what is there now. Null when something of it is gone, so that nobody can put it into words. */
function textNow(t: Tx, w: Extract<Waiting, { of: 'items' }>): string | null {
  try {
    return itemsText(t, w);
  } catch (e) {
    if (e instanceof XinuError && e.code === 'unsupported') return null;
    throw e;
  }
}
/** Each part that has a rule for some of these hears of them once, together. */
function tellRules(
  t: Tx,
  items: readonly RuleItem[],
  deviceId: string,
  before: ReadonlyMap<string, Json>,
): void {
  const under = new Map<ChangeRule, RuleItem[]>();
  for (const i of items)
    for (const rule of changeRulesOf(i.kind, i.key)) under.set(rule, [...(under.get(rule) ?? []), i]);
  for (const [rule, its] of under) rule.after?.(t, its, deviceId, before);
}
/** The item as it can be asked for now: a list without what is gone meanwhile, and nothing when nothing is left. */
function stillFit(t: Tx, item: SettingItem, all: readonly SettingItem[]): SettingItem[] {
  if (isStillFit(t, item, all)) return [item];
  if (!Array.isArray(item.value)) return [];
  const value = item.value.filter((x) => isStillFit(t, { ...item, value: [x] }, all));
  const left = { ...item, value };
  return value.length > 0 && isStillFit(t, left, all) ? [left] : [];
}
/** What it names may be gone since, and then nobody can sign it. */
function isStillFit(t: Tx, item: SettingItem, all: readonly SettingItem[]): boolean {
  try {
    for (const rule of changeRulesOf(item.kind, item.key)) rule.check?.(t, item, all);
    return true;
  } catch (e) {
    if (e instanceof XinuError) return false;
    throw e;
  }
}

function grantIdOf(s: SignedAuthority): string {
  try {
    return parseSignedBody(s.body, ['grant']).grantId;
  } catch {
    throw new XinuError('approval_mismatch', 'this is no signed grant');
  }
}
