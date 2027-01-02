import type {
  OwnerBody,
  OwnerSigned,
  VaultChip,
  VaultKeysParams,
  VaultKeysResult,
  VaultWord,
} from '@xinu/proto';
import { registerOfferToKeep } from '../connectors/shared/sent.ts';
import { XinuError } from '../errors.ts';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { onBotRemoved } from '../bots/ends.ts';
import { HealthReports } from '../engine/health.ts';
import type { DaemonModule, Host } from '../host.ts';
import type { AuditSink, Clock } from '../ports.ts';
import { registerFacts } from '../policy/index.ts';
import { registerBriefSection } from '../scheduler/brief.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { asksIn, checkPaper, noteAsk, noteHost } from './asks.ts';
import { CATCH_TOOL, catchTool } from './catch.ts';
import { type Wanted, disownChoices, isClosing, remindOutdated, withoutBot } from './choice.ts';
import { type Chosen, Choices } from './choices.ts';
import { VAULT_EXPIRY, runningOut } from './expiry.ts';
import { keptInFiles, leaveFiles, withoutItem } from './files.ts';
import {
  type Rename,
  countsNow,
  forgetAgain,
  forgottenIn,
  keptWords,
  leftOpen,
  rename,
  throwAway,
  writeSettled,
} from './items.ts';
import { lostAnswer, openHere } from './lost.ts';
import type { ReaderFault, VaultReader } from './reader/child.ts';
import { dropRekey, finishRekey, noteRekey, opensNext, sealsFor, waitingRekey } from './rekey.ts';
import { reconcileReminders } from './restore.ts';
import { inParts } from './sealing.ts';
import { offerToKeep } from './sent.ts';
import {
  dropDevice,
  dropSetup,
  inUse,
  isKeyLost,
  letInByPaper,
  noteSetup,
  openers,
  ownerKeyOf,
  paperLock,
  setupWaits,
  wasSetUp,
} from './setup.ts';
import { tellUnseen } from './unseen.ts';

FAULT: defineFaultPoints('vault_setup', ['vault.setup_noted', 'vault.setup_held']);
FAULT: defineFaultPoints('vault_rekey', ['vault.rekey_noted', 'vault.rekey_held']);

type Setup = Extract<OwnerBody, { kind: 'vault_setup' }>;
type Rekey = Extract<OwnerBody, { kind: 'vault_rekey' }>;
export interface VaultPort {
  /**
   * Seals for the owner alone what this Mac opens and nobody chose "Always" for, and drops the host's way in: what was
   * taken in before the owner had a key (R-313), and an item whose "Always" ended while the daemon stopped. A start does
   * it as well. Without a key of the owner it does nothing.
   */
  settle(): Promise<void>;
  /** The same in a moment, for what Xinu Host may hold otherwise than the rows say. */
  settleSoon(): void;
  /**
   * The owner's key, once Xinu Host has checked who signed it (R-314). The wraps of it are kept first, so that no key is
   * ever in use that no device holds.
   */
  setUp(body: Setup, signed: OwnerSigned): Promise<void>;
  /**
   * Another key of the owner for everything in the vault (rule 33). What a stop or a lost answer leaves is finished by
   * `settle`.
   */
  rekey(body: Rekey, signed: OwnerSigned): Promise<void>;
  /** Whether the owner's key can be set up or changed only once an update has settled. */
  keyWaits(t: Tx): boolean;
  /** What the owner wants of one item, from the row to Xinu Host. `writeChoice` ends it. */
  choose(by: string, read: (t: Tx) => Wanted): Promise<Chosen>;
  /** What Xinu Host says of the public halves, signed for the device that sent the nonce. */
  keysFor(nonce: string): Promise<VaultWord>;
  /** Tells Xinu Host that an item is gone, so that nothing is chosen for its id any more. */
  removed(item: string): Promise<void>;
  /** A device with a new vault key asks to be let in, in the route's own step. True: it opens the vault already. */
  ask(t: Tx, deviceId: string, ask: VaultWord): boolean;
  /** Asks Xinu Host to let a device in with the paper key, if that was typed there (rule 31). */
  letIn(deviceId: string): Promise<void>;
  /** The one change a model may make, from the owner's own words (rule 16). */
  rename(t: Tx, o: Rename): VaultChip;
}
declare module '../host.ts' {
  interface PortMap {
    vault: VaultPort;
    /** Reads on this Mac what code could not decide (R-312, step 4). A build without it has no such port. */
    vaultReader: VaultReader;
  }
}
export interface VaultOptions {
  /** Of a daemon that waits for the owner's word (R-542): see `vaultModule`. */
  isCopy?: boolean;
  reader?: (h: Host) => VaultReader & { stop(): void };
}

/** What the owner reads of a reader that does not read. Its parts of a message stay in the vault meanwhile. */
const NOT_READ: Readonly<Record<ReaderFault, string>> = {
  missing: 'This build came without the reader of messages.',
  changed:
    'The file of the reader of messages is not the one that belongs to this build. Install Xinu Bot again.',
  memory: 'This Mac is short of memory, so the reader of messages does not run.',
  fails: 'The reader of messages does not run on this Mac.',
};
const WITHOUT =
  'What could be a password in a message goes into the vault unread, with Undo, and a secret in unusual words may reach a model.';

/** How long until Xinu Host is asked again, once it did not answer. */
const WAITS = [2_000, 5_000, 15_000, 60_000] as const;
/** Items in one call. Each brings its versions, and what the owner said of each. */
const AT_ONCE = 10;

const REFUSED: ReadonlySet<string> = new Set([
  ...['conflict', 'bad_signature', 'approval_mismatch', 'approval_expired', 'stale_epoch', 'device_revoked'],
  ...['invalid_argument', 'unsupported'],
]);
const away = (): XinuError =>
  new XinuError('vault_unavailable', 'The vault on your Mac does not answer. Check that the Mac is on.');
const NOBODY_OPENS =
  'No device here can open the vault, as after a restore or when the last device was removed. Titles are there, values stay closed. What you save now waits on this Mac until a device opens the vault.';

/** How often the run has used the tool before this step. What was refused has taken nothing. */
const catchesOf = (r: Pick<SqlDriver, 'prepare'>, runId: string, stepId: string): number =>
  Number(
    r
      .prepare(
        `SELECT count(*) AS n FROM steps WHERE run_id = ?1 AND tool = ?2 AND status IN ('done', 'started')
           AND n < (SELECT n FROM steps WHERE id = ?3)`,
      )
      .get([runId, CATCH_TOOL, stepId])?.['n'],
  );

const notOpened = (n: number): string =>
  `${n === 1 ? '1 item' : `${n} items`} of the vault cannot be opened on this Mac, so I left ${n === 1 ? 'it' : 'them'} as ${n === 1 ? 'it is' : 'they are'}. This happens after a backup of another Mac was read back.`;

/** For the owner, of what a device gave which was never theirs. */
const saidOf = ({ values, names }: ReturnType<typeof throwAway>): string[] => {
  const things = (n: number): string => (n === 1 ? 'one thing' : `${n} things`);
  return [
    ...(values === 0
      ? []
      : [
          `Thrown away: what it gave as another value for ${things(values)} in your vault. Yours stayed in use.`,
        ]),
    ...(names === 0
      ? []
      : [`Thrown away: what it gave as another name for ${things(names)} in your vault. Yours stayed.`]),
  ];
};

/**
 * The part of the daemon that keeps the vault between messages. What takes a value in is the gateway's `Intake`.
 * `isCopy`: of a daemon that waits for the owner's word (R-542). It works on older rows, and a choice or a change of the
 * key that still waits in them may have ended since. So it tells Xinu Host nothing and answers it nothing.
 */
export function vaultModule({ isCopy = false, reader }: VaultOptions = {}): DaemonModule {
  let host: Host;
  let child: (VaultReader & { stop(): void }) | null = null;
  let health = new HealthReports();
  let follows = false;
  let hasStopped = false;

  const choices = new Choices({
    ...{ store: () => host.store, helper: () => host.optional('helper'), clock: () => host.clock },
    ...{ audit: () => host.port('audit'), log: () => host.log, later: () => later(WAITS[0]) },
  });
  let timer: { cancel(): void } | null = null;
  let tries = 0;
  /** What Xinu Host does not hold yet is brought to it as soon as it answers again. */
  function later(ms: number): void {
    if (timer !== null || hasStopped || isCopy) return;
    timer = host.clock.setTimer(ms, () => {
      timer = null;
      void settle().then(
        () => (tries = 0),
        (e: unknown) => {
          host.log.error('vault.settle_failed', e);
          later(WAITS[Math.min(++tries, WAITS.length - 1)] ?? ms);
        },
      );
    });
  }

  /**
   * A key that waits first, as nothing is sealed meanwhile. Then the choices: which versions this Mac may still open hangs
   * on them.
   */
  async function settle(): Promise<void> {
    try {
      await inTurn(finishWaiting);
    } finally {
      await lookAtPaper();
      await choices.settle();
      await settleVersions();
    }
  }
  const lookAtPaper = (): Promise<void> => checkPaper(host.store, host.optional('helper'), host.clock);

  /** Said once for each change (rule 28), after the first message that nobody read. */
  function told(why: ReaderFault | null): void {
    if (health.is('vault_reader', why === null ? 'ok' : 'degraded')) return;
    host.store.tx((t) => {
      if (why === null) health.report(t, 'vault_reader', 'ok');
      else health.report(t, 'vault_reader', 'degraded', `${NOT_READ[why]} ${WITHOUT}`);
    });
  }
  const watched = (r: VaultReader): VaultReader => ({
    wake: () => r.wake(),
    get why() {
      return r.why;
    },
    async read(work) {
      try {
        const answer = await r.read(work);
        told(null);
        return answer;
      } catch (e) {
        if (r.why !== null) told(r.why);
        throw e;
      }
    },
  });

  /** Each start tries all of them again, so what this Mac cannot open now is sealed once it can. */
  async function settleVersions(): Promise<void> {
    const helper = host.optional('helper');
    // Before the set-up nobody has a key, after the last device went nobody has it any more, and what is sealed for a
    // key that is about to go would open for nobody.
    if (host.store.readTx(sealsFor) === undefined) return;
    let last = { item: '', version: 0 };
    let closed = 0;
    for (;;) {
      const [open = []] = inParts(
        host.store.readTx((r) => leftOpen(r, last, AT_ONCE)),
        AT_ONCE,
      );
      if (open.length === 0) {
        host.store.tx((t) => {
          if (closed === 0) health.report(t, 'vault', 'ok');
          else health.report(t, 'vault', 'degraded', notOpened(closed));
        });
        return;
      }
      if (helper === null) throw new XinuError('vault_unavailable', 'Xinu Host is not there');
      let items;
      try {
        ({ items } = await helper.call('vault.settle', { items: open.map((o) => o.call) }));
      } catch (e) {
        // The vault is not set up yet, so there is nobody to seal it for.
        if (e instanceof XinuError && e.code === 'needs_device') return;
        throw e;
      }
      closed += host.store.tx((t) => writeSettled(t, open, items));
      last = open.at(-1) ?? last;
    }
  }

  const parts = (): { clock: Clock; audit: AuditSink } => ({
    ...{ clock: host.clock, audit: host.port('audit') },
  });

  async function setUp(body: Setup, signed: OwnerSigned): Promise<void> {
    const helper = host.optional('helper');
    if (helper === null) throw away();
    // The one before may only have lost its answer, and then the vault is set up.
    await tryFinish();
    // The word of Xinu Host and not of the device: which paper key there is now.
    const isNew = host.store.readTx(ownerKeyOf) === null;
    const recoveryPub = isNew ? (await askKeys())?.recoveryPub : undefined;
    host.store.tx((t) => {
      if (noteSetup(t, body, host.clock, recoveryPub) === 'waits') keyChanges(t);
    });
    FAULT: fault('vault.setup_noted');
    let keys: VaultKeysResult;
    try {
      keys = await helper.call('vault.setup', { owner: signed });
    } catch (e) {
      // Only a clear no: after any other failure Xinu Host may hold the key, so it is asked in a moment.
      if (e instanceof XinuError && REFUSED.has(e.code)) host.store.tx((t) => dropSetup(t, body.ownerPub));
      else later(WAITS[0]);
      throw e;
    }
    if (keys.ownerPub !== body.ownerPub) {
      later(WAITS[0]);
      throw away();
    }
    noteHost(host.store, keys, host.clock.now());
    FAULT: fault('vault.setup_held');
    host.store.tx((t) => {
      inUse(t, body.ownerPub, { ...parts(), by: body.deviceId });
      sayWhoOpens(t);
    });
  }

  /** The public halves that Xinu Host has. Which key of the owner it holds is noted for the list. */
  async function askKeys(p: VaultKeysParams = {}): Promise<VaultKeysResult | null> {
    const helper = host.optional('helper');
    if (helper === null) return null;
    const keys = await helper.call('vault.keys', p);
    noteHost(host.store, keys, host.clock.now());
    return keys;
  }

  async function keysFor(nonce: string): Promise<VaultWord> {
    // A device begins a change of the key with this, and it can begin none while another one waits.
    await tryFinish();
    const asks = host.store.readTx(asksIn).map((x) => x.ask);
    const { said } = (await askKeys({ nonce, ...(asks.length === 0 ? {} : { asks }) })) ?? {};
    if (said === undefined) throw away();
    return said;
  }

  async function letIn(deviceId: string): Promise<void> {
    // Or the paper would bring the old key back to Xinu Host.
    await tryFinish();
    const ask = host.store.readTx(asksIn).find((x) => x.deviceId === deviceId)?.ask;
    const lock = host.store.readTx(paperLock);
    const helper = host.optional('helper');
    if (ask === undefined || lock === null || helper === null) return;
    try {
      const { ownerPub, let: wrap } = await helper.call('vault.let_in', { ask, ...lock });
      host.store.tx((t) => {
        letInByPaper(t, ownerPub, wrap, parts());
        sayWhoOpens(t);
      });
    } catch (e) {
      // Nobody has typed the paper key, so the question waits for another device.
      if (!(e instanceof XinuError && e.code === 'needs_device')) throw e;
      return;
    }
    // What came in while nobody opened the vault is sealed for its owner now.
    await settle();
  }

  /** The paper key was typed at Xinu Host: whoever waits is let in, and what it alone opens is sealed for the owner. */
  async function paperTyped(): Promise<void> {
    for (const { deviceId } of host.store.readTx(asksIn)) await letIn(deviceId);
    await settle();
  }

  /** An update may stand in the way: the data that a way back brings would not know the new key. */
  const keyChanges = (t: Tx): void => host.optional('updates')?.keyChanges(t, isKeyLost(t));

  /** One change of the key at a time, or two would ask Xinu Host for the same. */
  let turn: Promise<unknown> = Promise.resolve();
  function inTurn(work: () => Promise<void>): Promise<void> {
    const run = turn.then(work);
    turn = run.catch(() => undefined);
    return run;
  }

  async function rekey(body: Rekey, signed: OwnerSigned): Promise<void> {
    if (host.optional('helper') === null) throw away();
    // The one before may only have lost its answer. A repeat of the same is done with it.
    await finishWaiting();
    const noted = host.store.tx((t) => {
      const how = noteRekey(t, body, signed, parts());
      if (how === 'waits') keyChanges(t);
      return how;
    });
    if (noted === 'done') return;
    FAULT: fault('vault.rekey_noted');
    await takeOver({ body, signed });
  }

  /** Xinu Host takes the new key, and then every lock for it is in force at once. */
  async function takeOver({ body, signed }: { body: Rekey; signed: OwnerSigned }): Promise<void> {
    const helper = host.optional('helper');
    if (helper === null) throw away();
    let keys: VaultKeysResult;
    try {
      keys = await helper.call('vault.rekey', { owner: signed });
    } catch (e) {
      // Only a clear no: after any other failure Xinu Host may have the new key already.
      if (e instanceof XinuError && REFUSED.has(e.code))
        host.store.tx((t) => dropRekey(t, body, host.clock.now()));
      else later(WAITS[0]);
      throw e;
    }
    if (keys.ownerPub !== body.ownerPub) throw away();
    noteHost(host.store, keys, host.clock.now());
    FAULT: fault('vault.rekey_held');
    host.store.tx((t) => {
      finishRekey(t, body, parts());
      sayWhoOpens(t);
    });
  }

  /** Which key of the owner Xinu Host has: what was written for that one is in force from now on. */
  async function findKey(): Promise<void> {
    const { ownerPub } = (await askKeys()) ?? {};
    // A new Mac has no key of the owner until a device gives it, and the devices of before are paired again first.
    if (ownerPub === undefined) return;
    const how = host.store.tx((t) => {
      const found = inUse(t, ownerPub, { ...parts(), by: 'start' });
      sayWhoOpens(t);
      return found;
    });
    if (how === 'new') host.log.info('vault.key_found', {});
    else host.log.info('vault.same_key', { how });
    if (how === 'lost')
      host.log.error('vault.key_without_device', new Error('no device here opens the vault'));
  }

  /**
   * Whether a set-up or a new key waits, which a stop or a lost answer has left so. A new key ends with one of the two in
   * force. A set-up that Xinu Host does not hold may still be on its way there, so it stays.
   */
  async function finishWaiting(): Promise<void> {
    if (host.store.readTx(setupWaits)) await findKey();
    const waiting = host.store.readTx(waitingRekey);
    if (waiting === null) return;
    if (!host.store.readTx(opensNext)) {
      host.store.tx((t) => dropRekey(t, waiting.body, host.clock.now()));
      host.log.info('vault.rekey_dropped', {});
      return;
    }
    const keys = await askKeys();
    if (keys === null) throw away();
    if (keys.ownerPub === waiting.body.ownerPub)
      host.store.tx((t) => {
        finishRekey(t, waiting.body, parts());
        sayWhoOpens(t);
      });
    else
      await takeOver(waiting).catch((e: unknown) => {
        if (host.store.readTx(waitingRekey) !== null) throw e;
        host.log.info('vault.rekey_refused', {});
      });
  }

  /** The same where the work at hand goes on without it. */
  async function tryFinish(): Promise<void> {
    await inTurn(finishWaiting).catch((e: unknown) => {
      host.log.error('vault.rekey_waits', e);
      later(WAITS[0]);
    });
  }

  /** A start looks which key Xinu Host has, as the daemon can have stopped before it wrote that down. */
  async function sameKey(): Promise<void> {
    // Before the first signature nobody opens it, which is no fault.
    host.store.tx((t) => (wasSetUp(t) ? sayWhoOpens(t) : undefined));
    if (host.optional('helper') === null) return;
    await inTurn(finishWaiting);
    await findKey();
  }

  /** Only once the vault is set up. Before that it waits for the first signature, which is no fault. */
  function sayWhoOpens(t: Tx): void {
    if (openers(t).length > 0) health.report(t, 'vault_key', 'ok');
    else health.report(t, 'vault_key', 'degraded', NOBODY_OPENS);
  }

  /**
   * A device ends, in the step that ends it. It is also told again of one that has ended before, and after a restore for
   * each line of the ledger, before this module has begun. An error here would keep the device, or stop the start, so it
   * is logged. The device opens nothing all the same: whatever row is left, `lockOf` and `openers` ask if it approves.
   */
  function hasEnded(t: Tx, id: string, approvalOnly: boolean): void {
    const tried = (work: () => void): void => {
      try {
        work();
      } catch (e) {
        host.log.error('vault.revoke_failed', e, { device: id });
      }
    };
    if (!approvalOnly) tried(() => dropDevice(t, id, host.clock.now()));
    // In this step and not at the next start: from here on nobody may open what is in the vault. Before `work` it is not
    // known what was said already, and `sameKey` says it then, once.
    tried(() => {
      if (follows && wasSetUp(t)) sayWhoOpens(t);
    });
    // What it signed for as "Always" ends with its key, and the owner is told.
    tried(() => {
      remindOutdated(t);
    });
    // The same holds for what only this device could see.
    if (!approvalOnly)
      tried(() => {
        if (follows) tellUnseen(t, host.clock.now());
      });
  }

  return {
    name: 'vault',
    core: true,
    requires: ['redactor'],
    wire(h) {
      host = h;
      // Wired anew it begins anew, as in a new process.
      [health, follows, hasStopped] = [new HealthReports(), false, false];
      h.extend('devices', (d) => {
        d.onRevoked((t, id, { approvalOnly }) => hasEnded(t, id, approvalOnly));
        d.onVouched((t, id) => countsNow(t, id, parts()));
        d.onDisowned((t, { devices }) => {
          const said = saidOf(throwAway(t, devices, parts()));
          disownChoices(t, devices);
          // Some of what only they could see is thrown away with them.
          if (follows) tellUnseen(t, h.clock.now());
          return said;
        });
      });
      h.provide('vault', {
        ...{ settle, setUp, keysFor, letIn },
        settleSoon: () => later(WAITS[0]),
        rekey: (body, signed) => inTurn(() => rekey(body, signed)),
        keyWaits: (t) => h.optional('updates')?.keyMayChange(t, isKeyLost(t)) === false,
        async choose(by, read) {
          await lookAtPaper().catch((e: unknown) => h.log.error('vault.keys_failed', e));
          return choices.choose(by, read);
        },
        removed: (item) => choices.removed(item),
        ask(t, deviceId, ask) {
          const isSetUp = ownerKeyOf(t) !== null;
          const opens = noteAsk(t, deviceId, ask, h.clock);
          // Its former key opens nothing any more, and it may have been the last that did.
          if (!opens && isSetUp) sayWhoOpens(t);
          return opens;
        },
        rename: (t, o) => rename(t, { ...o, clock: h.clock, audit: h.port('audit') }),
      });
      registerTurnHandler('vault', 50, lostAnswer);
      h.extend('lossList', (x) => x.source(() => h.store.readTx(openHere)));
      onBotRemoved((t, { slug }) => {
        if (withoutBot(t, slug, { clock: h.clock, audit: h.port('audit') })) later(0);
      });
      h.extend('hostAnswers', (x) => {
        if (isCopy) return;
        x.handle('daemon.vault_paper', () => {
          const [now, lock] = h.store.readTx((r) => [ownerKeyOf(r), paperLock(r)] as const);
          return lock ?? (now === null ? {} : { ownerPub: now.pub });
        });
        x.handle('daemon.vault_opened', async () => {
          await paperTyped();
          return { ok: true };
        });
      });
      // The vault of that time lacks the value, and the message of that time has it in clear: so the message goes (R-545).
      h.extend('updates', (u) =>
        u.onAgain('vault', async (sources, ours) => {
          // It looks through `home/` too.
          await h.need('bots');
          const purger = h.port('purger');
          const gathered = await purger.gather(sources);
          if (gathered.named.length === 0) return;
          await purger.written(
            h.store.tx((t) => {
              const id = purger.begin(t, gathered, true);
              ours(id);
              return id;
            }),
          );
        }),
      );
      child = reader?.(h) ?? null;
      if (child !== null) h.provide('vaultReader', watched(child));
      h.extend('toolRegistry', (r) =>
        r.register(
          catchTool({
            late: () => h.port('lateWords'),
            isUntrusted: (threadId) => h.port('labels').read(threadId).labels.untrusted,
            before: ({ runId, stepId }) => h.store.readTx((r) => catchesOf(r, runId, stepId)),
          }),
        ),
      );
      registerFacts(CATCH_TOOL, '*', []);
      registerBriefSection('Vault', (space, now, since) =>
        Promise.try(() =>
          VAULT_EXPIRY.open
            ? h.store.readTx((r) => runningOut(r, space, now, since))
            : { items: [], accounts: [] },
        ),
      );
      registerOfferToKeep(offerToKeep(() => h.store));
      h.extend('revocationLedger', (ledger) =>
        ledger.onPurged('itm_', {
          entries: forgottenIn,
          again(t, e, line) {
            for (const { path, standIn } of e.refs.flatMap((item) => leaveFiles(t, item)))
              h.optional('homeWords')?.reword(t, path, 'ledger', (text) =>
                text.includes(standIn) ? withoutItem(text, standIn) : null,
              );
            forgetAgain(t, e, { line, clock: h.clock, audit: h.port('audit') });
          },
        }),
      );
    },
    /** What the owner has said is no secret stays none (rule 14). */
    reconcile(h) {
      const redactor = h.port('redactor');
      for (const words of h.store.readTx((r) => [...keptWords(r), ...keptInFiles(r)])) redactor.keep(words);
      h.store.tx((t) => {
        reconcileReminders(t);
        remindOutdated(t);
        tellUnseen(t, h.clock.now());
      });
      return Promise.resolve();
    },
    async work(h) {
      if (isCopy) return;
      if (!follows)
        h.store.onCommit((events) => {
          health.saw(events);
          // A new value took an item off "Always", and Xinu Host has still to hear it.
          const isOther = events.some((e) => e.type === 'vault.saved' || e.type === 'vault.changed');
          if (isOther && h.store.readTx(isClosing)) later(0);
        });
      follows = true;
      await sameKey().catch((e: unknown) => h.log.error('vault.keys_failed', e));
      await settle().catch((e: unknown) => {
        h.log.error('vault.settle_failed', e);
        later(WAITS[0]);
      });
    },
    stop() {
      hasStopped = true;
      timer?.cancel();
      child?.stop();
      return Promise.resolve();
    },
  };
}
