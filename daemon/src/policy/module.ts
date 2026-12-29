import { join } from 'node:path';
import type { CardRecord, Labels, RunState } from '@xinu/proto';
import { CHECKED_AT_START, type Checked } from '../audit/chain.ts';
import { StoredAuditLog } from '../audit/log.ts';
import { HealthReports, putNotice } from '../engine/health.ts';
import { onActionState, onMandateLimit, registerSystemJob } from '../engine/registry.ts';
import { isActive, readRun } from '../engine/rows.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { DataDir } from '../store/datadir.ts';
import { type EventRow, type Tx, openOf } from '../store/index.ts';
import { UNREAD_RULES, oweAction } from '../tasks/rules/unread.ts';
import { callParts } from '../tasks/teach/call-parts.ts';
import { Approvals } from './approvals.ts';
import { Bots } from './bots.ts';
import { CardAnswers } from './card-answers.ts';
import { PolicyChanges } from './changes.ts';
import { StoredAccess } from './access.ts';
import { StoredCorrespondents } from './correspondents.ts';
import { dropCounts } from './composed.ts';
import { Decisions } from './decision.ts';
import { takeBackRules } from './disowned.ts';
import { StoredPolicy } from './engine.ts';
import { CODE as FLOOD, release } from './flood.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { acknowledged, cardAnswers } from '../gateway/ports.ts';
import { StoredGrants } from './grants.ts';
import { HostRules, requireCounts } from './host-rules.ts';
import { isUntold } from './host-view.ts';
import { onMandateChoice } from './mandates/binding.ts';
import { StoredMandates } from './mandates/index.ts';
import { mandateLine } from './mandates/lines.ts';
import { STOPPED_THINGS } from './mandates/restored.ts';
import { mountMandates } from './mandates/routes.ts';
import { promptPart } from '../prompt/parts.ts';
import { isWorkRead, registerFacts, setBotNames, setUnreadWork } from './registries.ts';
import { SignedByOwner } from './owner-authority.ts';
import { type ReadOrder, orderReader } from './order-reader.ts';
import { type ReadOwner, ownerReader } from './owner-reader.ts';
import { type SecondLook, secondLook } from './second-look.ts';
import { ownerOutcome } from './owner-outcome.ts';
import { mountPolicy } from './routes.ts';
import { RulesFiles } from './rules-files.ts';
import { brokenItems, hostMayApprove } from './signed-items.ts';
import { endedRuns, followActions } from './transitions.ts';
import { forgetInOrders } from './standing-purge.ts';
import { StoredTrustFeed } from './trust-feed.ts';
import { verifier } from './verify.ts';

export * from './index.ts';

const TRUST_EVENTS: ReadonlySet<string> = new Set(['device.changed', 'grant.changed']);
/** The answer to a card about a device can make its word count. */
const isAnswered = (e: { type: string; payload: unknown }): boolean =>
  e.type === 'card.updated' && (e.payload as { card: CardRecord }).card.kind === 'notice';

/** After these something may have to be signed again. */
const MAY_END: ReadonlySet<string> = new Set(['grant.changed', 'mandate.changed']);
const isChoice = ({ type, payload }: EventRow): boolean => {
  if (type !== 'card.updated') return false;
  const { card } = payload as unknown as { card: CardRecord };
  return card.kind === 'question' && card.state !== 'open';
};

const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
const MOST_NAMED = 5;
/** When a Xinu Host that did not take the list of ended trust gets it again. */
const HOST_AGAIN_MS = 30_000;
/** Of a right of a bot the bot, as it has several and all of them end together. */
const nameOf = (key: string): string => {
  const bot = /^([\w-]+)\.(?:spaces|primary|mode|tools\.\w+|peers_readable)$/.exec(key)?.[1];
  return bot === undefined ? key : `the bot ${bot}`;
};

/** How often the groups of contacts that permissions name are read when nothing is sent to them (R-630). */
const GROUPS_MS = 60 * 60_000;

/** Everything between a bot and an effect outside: the policy, the approvals, the grants and the audit log. */
export function policyModule(o: {
  dir: DataDir;
  /** Who says which words of the owner order an act, in place of the model. */
  readOrder?: ReadOrder;
  /** The same for an order in the owner's open app. */
  readOwner?: ReadOwner;
  /** Who looks at an act a second time, in place of the model. */
  secondLook?: SecondLook;
}): DaemonModule {
  let parts: ReturnType<typeof build> | null = null;
  const built = (): ReturnType<typeof build> => {
    if (parts === null) throw new Error('the policy module is not wired');
    return parts;
  };
  return {
    name: 'policy',
    core: true,
    requires: ['labels', 'actionStates', 'signals', 'effects'],
    wants: ['taskRules'],
    wire(h) {
      parts = build(h, o);
      const isUnread = (): boolean => !isWorkRead() && h.without().includes('task-rules');
      setUnreadWork(() => (isUnread() ? UNREAD_RULES : null));
      onActionState('*', '*', (t, a) => {
        if (isUnread()) oweAction(t, a, h.clock.now());
      });
    },
    async reconcile(h) {
      const p = built();
      await p.whenBroken(p.auditLog.verifyLast(CHECKED_AT_START));
      h.store.tx((t) => {
        h.optional('taskRules')?.payOwed(t);
        for (const run of endedRuns(t)) p.grants.endRun(t, run);
        p.changes.dropOlder(t);
        p.mandates.firstLook(t);
        p.mandates.settleChoices(t);
        // An acknowledged summary whose requests a crash held back.
        release(t, (t, id) => p.approvals.requestIn(t, id));
      });
      h.store.onCommit((events) => p.saw(events));
    },
    async work(h) {
      const p = built();
      p.upkeep();
      // A sheet is drawn only for a bot that is there. The bots begin after this module, and not earlier for its sake.
      const isLooking = h.store.readTx((r) => p.mandates.isLooking(r));
      if (isLooking && h.optional('botList') !== null) void h.settled(['bots']).then(p.upkeep);
      await p.whenBroken(p.auditLog.verify());
      // One that hangs would use up the whole time that this module has to start, and leave the policy off.
      void p.attachHost();
    },
    stop() {
      parts?.trust.close();
      parts?.hostRules.stop();
      parts?.leaveHost();
      return Promise.resolve();
    },
  };
}

function build(h: Host, given: Parameters<typeof policyModule>[0]) {
  const { dir } = given;
  const { clock, log } = h;
  const store = (): Host['store'] => h.store;
  const labels = () => h.port('labels');
  const states = () => h.port('actionStates');
  const newId = idMaker(clock);
  const where = { dataRoot: dir.root, blobs: dir.blobs };

  const auditLog = new StoredAuditLog({ store, clock });
  const audit = auditLog;
  const bots = new Bots(() => h.optional('botList'));
  setBotNames((t, bot) => bots.nameOf(t, bot));
  onMandateChoice({ clock });
  const approvals: Approvals = new Approvals({
    ...{ store, clock, audit, labels, newId, blobs: dir.blobs },
    botName: (t, bot) => bots.nameOf(t, bot),
    mandates: () => mandates,
    vaultUse: () => h.optional('vaultUse'),
  });
  const checks = { clock, audit, log, labels, ...where };
  const call = callParts(h, 'background');
  const readOrder = given.readOrder ?? orderReader(call);
  const readOwner = given.readOwner ?? ownerReader(call);
  const look = given.secondLook ?? secondLook(call, { store, choice: () => h.optional('modelChoice') });
  const hasModel = (): boolean => h.optional('modelClient') !== null;
  const policy = new StoredPolicy({
    ...{ store, clock, log, audit, labels, approvals, dataRoot: dir.root, verify: verifier(checks) },
    readOrder: () => (given.readOrder !== undefined || hasModel() ? readOrder : null),
    readOwner: () => (given.readOwner !== undefined || hasModel() ? readOwner : null),
    secondLook: () => (given.secondLook !== undefined || hasModel() ? look : null),
  });
  const grants: StoredGrants = new StoredGrants({
    ...{ audit, now: () => clock.now(), waiting: () => changes, mandates: () => mandates },
  });
  const mandates: StoredMandates = new StoredMandates({
    ...{ clock, log, audit, bots, newId, store, states, grants: () => grants },
    owner: () => h.optional('ownerSigned'),
    ledger: () => h.optional('revocationLedger'),
    redrawAction: (t, actionId) => approvals.redrawOpen(t, actionId),
  });
  const changes: PolicyChanges = new PolicyChanges({
    ...{ clock, audit, newId, bots, grants: () => grants },
    digests: () => h.optional('automationDigests'),
    ledger: () => h.optional('ledgerPort'),
  });
  const health = new HealthReports();
  let hostAgain: ReturnType<typeof clock.setTimer> | null = null;
  let hasStopped = false;
  const authority = new SignedByOwner(() => h.optional('ownerSigned'));
  // A key that Xinu Host has learned of may be the one of a signature that it refused before.
  const trust = new StoredTrustFeed({ store, clock, log, onKeys: () => void hostRules.ask() });
  const hostRules: HostRules = new HostRules({
    ...{ store, clock, log, audit, changes: () => changes, grants: () => grants },
    ...{ host: () => h.optional('policyHost'), devices: () => h.optional('devices') },
    foldersChanged: () => h.optional('folders')?.changed(),
    answered() {
      // A restart without Host left the wording of pending Notes removals to check.
      store().tx((t) => changes.dropOlder(t));
      files.sync();
      h.port('signals').limitChanged();
    },
  });
  const answers = new CardAnswers({ ...checks, store, approvals, effects: () => h.port('effects'), states });
  const files = new RulesFiles({
    ...{ store, clock, log, changes, folder: join(dir.root, 'home', 'rules') },
  });

  h.provide('gate', policy);
  h.provide('policy', policy);
  h.provide('ownerOrder', policy);
  h.provide('audit', auditLog);
  h.provide('auditLog', auditLog);
  h.provide(
    'decision',
    new Decisions({ clock, audit, states, newId, mandates, vaultUse: () => h.optional('vaultUse') }),
  );
  h.provide('hostApproval', { allowed: () => store().readTx(hostMayApprove) });
  h.provide('ownerAuthority', authority);
  h.provide('grants', grants);
  h.provide('mandates', mandates);
  h.provide('policyChanges', changes);
  const correspondents = new StoredCorrespondents(store, clock);
  h.provide('contactsSent', correspondents);
  h.provide('correspondents', correspondents);
  h.provide('access', new StoredAccess(store));
  h.provide('trust', trust);
  h.provide('hostRules', hostRules);

  /** The keys of a Mac beside Xinu Host stop counting with the item, and then they go (rule 28). */
  function dropHostKeys(): void {
    const devices = h.optional('devices');
    if (devices === null) return;
    const keys = store().readTx((r) =>
      hostMayApprove(r)
        ? []
        : r
            .prepare(
              `SELECT k.key_id, k.device_id FROM approval_keys k JOIN devices d ON d.id = k.device_id
               WHERE d.host_installed = 1 AND d.state = 'enrolled' AND k.state <> 'retired'`,
            )
            .all(),
    );
    for (const k of keys) devices.dropApproval(String(k['device_id']), String(k['key_id']), 'policy');
  }

  followActions({ clock, audit });
  // A server's tool is judged as "any other place" by its name alone, so it has nothing to state.
  registerFacts('mcp:*', '*', []);
  h.extend('revocationLedger', (l) => {
    for (const thing of STOPPED_THINGS) l.onStopped(thing, (t, line) => mandates.replay(t, thing, line));
  });
  h.extend('purger', (p) => p.onRecord(forgetInOrders));
  h.extend('devices', (d) => {
    d.onRevoked((t, _, { keyIds }) => keysGone(t, keyIds));
    d.onDisowned((t, gone) => {
      openOf(t).afterCommit.push(upkeep);
      return takeBackRules(t, { audit, grants, changes, mandates }, gone);
    });
  });
  cardAnswers.add('approval', (t, card, answer) => answers.approval(t, card, answer));
  cardAnswers.add('grant_renewal', (_, __, answer) => answers.dismissed(answer));
  cardAnswers.add('mandate', (t, card, answer, c) => {
    const outcome = answers.dismissed(answer);
    mandates.putAway(t, card.id, c.deviceId);
    return outcome;
  });
  onMandateLimit((t, id, limit) => mandates.offerMore(t, id, limit));
  acknowledged.add(FLOOD, (t) => release(t, (t, id) => approvals.requestIn(t, id)));
  onNoticeAction('outcome_unknown', ownerOutcome({ states, engine: () => h.port('engine'), audit, log }));
  mountPolicy({
    store,
    ...{ clock, log, audit, auditLog, authority, changes, grants, mandates, states },
    signals: () => h.port('signals'),
    async confirmed() {
      await hostRules.heard();
      upkeep();
    },
    counts: (rules) => store().readTx((r) => requireCounts(r, rules)),
  });
  promptPart(
    'volatile',
    ({ runId }) => {
      const line = store().readTx((r) => {
        const id = readRun(r, runId).mandate;
        const mine = id === undefined ? undefined : mandates.view(r).find((m) => m.mandateId === id);
        return mine === undefined ? '' : mandateLine(mine);
      });
      // Words of ours, and names that the owner signed.
      return Promise.resolve({ mandate: line, labels: NO_LABELS });
    },
    ['mandate'],
  );
  mountMandates({ mandates, now: () => h.clock.now(), confirmed });
  let readAt = -Infinity;
  /** Whatever is signed or taken back. The new terms about groups begin with whoever is in them by now. */
  async function confirmed(): Promise<void> {
    files.sync();
    await mandates.readAllGroups();
  }
  registerSystemJob('policy.renewal', 'daily@09:00', () =>
    Promise.try(() =>
      store().tx((t) => {
        mandates.refresh(t);
        changes.sweep(t);
        dropCounts(t);
      }),
    ),
  );
  registerSystemJob('policy.audit_chain', 'daily@04:10', () => whenBroken(auditLog.verify()));
  registerSystemJob('policy.upkeep', 'every@10m', async () => {
    upkeep();
    offerAgain();
    // Where a book did not answer, the next round asks again.
    const at = clock.now();
    if (at - readAt >= GROUPS_MS && (await mandates.readAllGroups())) readAt = at;
    await attachHost();
  });

  /** Rule 19: nothing that these keys signed counts any more. */
  function keysGone(t: Tx, keyIds: readonly string[]): void {
    for (const keyId of keyIds) {
      grants.signerGone(t, keyId);
      const unused = t
        .prepare(
          `SELECT a.id FROM actions a JOIN approvals p ON a.authorised_by = 'approval:' || p.id
           WHERE p.key_id = ? AND p.consumed_at IS NULL AND a.state = 'approved'`,
        )
        .all([keyId]);
      for (const { id } of unused) states().supersede(t, String(id), 'device_revoked');
    }
  }

  /** What follows from the rules as they are now. One part that fails stops neither the others nor a start. */
  function upkeep(): void {
    safely('policy.mandates', () => {
      store().tx((t) => mandates.upkeep(t));
    });
    safely('policy.files', () => {
      files.sync();
    });
    safely('policy.host_keys', dropHostKeys);
    safely('policy.items', checkItems);
  }
  function safely(what: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      log.error(what, e);
    }
  }

  /** An item without a good signature is as if it were not there, and the owner hears of it (SH-14). */
  function checkItems(): void {
    store().tx((t) => {
      const broken = [...new Set(brokenItems(t).map(nameOf))];
      const more = broken.length > MOST_NAMED ? ` and ${broken.length - MOST_NAMED} more` : '';
      const detail = `These do not count, as they are not signed as they stand or a newer change was signed: ${broken.slice(0, MOST_NAMED).join(', ')}${more}.`;
      if (broken.length === 0) health.report(t, 'policy', 'ok');
      else health.report(t, 'policy', 'degraded', detail);
    });
  }

  /** Not before the bots are read, whose lane calls it at a start: a right of a bot that is gone is not asked for. */
  function offerAgain(): void {
    store().tx((t) => changes.offerAgain(t));
  }

  /** A silent Xinu Host hears of it later: the owner's own answers do not wait for it. */
  async function attachHost(): Promise<void> {
    const send = h.optional('hostTrust');
    if (send === null || trust.isAttached('host')) return;
    try {
      await trust.attach('host', send);
    } catch (e) {
      if (hasStopped) return;
      log.error('policy.trust', e, { receiver: 'host' });
      hostAgain?.cancel();
      hostAgain = clock.setTimer(HOST_AGAIN_MS, () => void attachHost());
    }
  }

  function leaveHost(): void {
    hasStopped = true;
    hostAgain?.cancel();
  }

  /** Rule 22: a log that is not whole stops everything until the owner has seen it. */
  async function whenBroken(found: Checked): Promise<void> {
    if (found.ok) return;
    log.error('policy.audit_chain', new Error('the audit log is not whole'), { row: found.brokenAt });
    try {
      // First: what follows may fail on the very same table.
      await h.port('engine').pause('audit');
    } finally {
      tellBroken(found.brokenAt);
    }
  }

  function tellBroken(brokenAt: number): void {
    store().tx((t) => {
      const open = (code: string): string[] =>
        t
          .prepare(
            "SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
          )
          .all([code])
          .map((c) => String(c['id']));
      // Where the end is gone the engine cannot write either, and has said so. This says why.
      for (const id of open('audit_broken')) t.updateCard(id, { state: 'superseded' });
      t.append({
        type: 'health.changed',
        payload: {
          component: 'audit',
          state: 'broken',
          detail: 'The record of what Xinu Bot did was changed after it was written.',
        },
      });
      if (open('audit_changed').length > 0) return;
      putNotice(t, {
        code: 'audit_changed',
        text: `The record of what Xinu Bot did was changed from row ${brokenAt} on. Everything is paused.`,
      });
    });
  }

  /** What a commit of anybody asks of this module. It runs after the commit, so each part has a transaction of its own. */
  function saw(events: readonly EventRow[]): void {
    health.saw(events);
    const has = (fn: (e: EventRow) => boolean): boolean => events.some(fn);
    for (const e of events)
      if (e.type === 'approval.resolved')
        safely('policy.decided', () =>
          h.port('signals').decided((e.payload as { actionId: string }).actionId),
        );
    if (has((e) => e.type === 'run.state' && !isActive((e.payload as { state: RunState }).state)))
      safely('policy.task_grants', () =>
        store().tx((t) => {
          for (const run of endedRuns(t)) grants.endRun(t, run);
        }),
      );
    if (has((e) => MAY_END.has(e.type) && (e.payload as { state: string }).state !== 'in_force'))
      safely('policy.renewal', () => store().tx((t) => mandates.refresh(t)));
    if (has(isChoice))
      safely('policy.mandate_choice', () => store().tx((t) => void mandates.settleChoices(t)));
    if (has((e) => e.type === 'grant.changed')) files.sync();
    if (has((e) => TRUST_EVENTS.has(e.type) || isAnswered(e))) trust.changed();
    if (store().readTx(isUntold)) hostRules.tell();
    if (has((e) => e.type === 'device.changed')) safely('policy.offer_again', offerAgain);
  }

  return {
    ...{ auditLog, approvals, changes, grants, mandates, trust, hostRules },
    ...{ saw, upkeep, attachHost, leaveHost, whenBroken },
  };
}
