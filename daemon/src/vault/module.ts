import type { OwnerBody, OwnerSigned, VaultChip } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { HealthReports } from '../engine/health.ts';
import type { DaemonModule, Host } from '../host.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { keptInFiles, leaveFiles, withoutItem } from './files.ts';
import { type Rename, forgetAgain, forgottenIn, keptWords, leftOpen, rename, writeSettled } from './items.ts';
import { dropDevice, dropSetup, inUse, noteSetup, openers, ownerKeyOf, sealsFor } from './setup.ts';

FAULT: defineFaultPoints('vault_setup', ['vault.setup_noted', 'vault.setup_held']);

type Setup = Extract<OwnerBody, { kind: 'vault_setup' }>;
export interface VaultPort {
  /**
   * Seals for the owner alone what this Mac opens and nobody chose "Always" for, and drops the host's way in: what was
   * taken in before the owner had a key (R-313), and an item whose "Always" ended while the daemon stopped. A start does
   * it as well. Without a key of the owner it does nothing.
   */
  settle(): Promise<void>;
  /**
   * The owner's key, once Xinu Host has checked who signed it (R-314). The wraps of it are kept first, so that no key is
   * ever in use that no device holds.
   */
  setUp(body: Setup, signed: OwnerSigned): Promise<void>;
  /** The one change a model may make, from the owner's own words (rule 16). */
  rename(t: Tx, o: Rename): VaultChip;
}
declare module '../host.ts' {
  interface PortMap {
    vault: VaultPort;
  }
}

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

const notOpened = (n: number): string =>
  `${n === 1 ? '1 item' : `${n} items`} of the vault cannot be opened on this Mac, so I left ${n === 1 ? 'it' : 'them'} as ${n === 1 ? 'it is' : 'they are'}. This happens after a backup of another Mac was read back.`;

/** The part of the daemon that keeps the vault between messages. What takes a value in is the gateway's `Intake`. */
export function vaultModule(): DaemonModule {
  let host: Host;
  const health = new HealthReports();
  let follows = false;

  /** Each start tries all of them again, so what this Mac cannot open now is sealed once it can. */
  async function settle(): Promise<void> {
    const helper = host.optional('helper');
    // Before the set-up nobody has a key, and after the last device went nobody has it any more.
    if (host.store.readTx(sealsFor) === undefined) return;
    let last = { item: '', version: 0 };
    let closed = 0;
    for (;;) {
      const open = host.store.readTx((r) => leftOpen(r, last, AT_ONCE));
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
    host.store.tx((t) => noteSetup(t, body, host.clock));
    FAULT: fault('vault.setup_noted');
    let ownerPub: string | undefined;
    try {
      ({ ownerPub } = await helper.call('vault.setup', { owner: signed }));
    } catch (e) {
      // Only a clear no: after any other failure Xinu Host may hold the key, and the next start asks it.
      if (e instanceof XinuError && REFUSED.has(e.code)) host.store.tx((t) => dropSetup(t, body.ownerPub));
      throw e;
    }
    if (ownerPub !== body.ownerPub) throw away();
    FAULT: fault('vault.setup_held');
    host.store.tx((t) => inUse(t, body.ownerPub, { ...parts(), by: body.deviceId }));
  }

  /** A start looks which key Xinu Host has, as the daemon can have stopped before it wrote that down. */
  async function sameKey(): Promise<void> {
    const { ownerPub } = (await host.optional('helper')?.call('vault.keys', {})) ?? {};
    if (ownerPub === undefined) return;
    const how = host.store.tx((t) => inUse(t, ownerPub, { ...parts(), by: 'start' }));
    if (how === 'new') host.log.info('vault.key_found', {});
    if (how === 'lost')
      host.log.error('vault.key_without_device', new Error('no device here opens the vault'));
    host.store.tx(sayWhoOpens);
  }

  /** Only once the vault is set up. Before that it waits for the first signature, which is no fault. */
  function sayWhoOpens(t: Tx): void {
    if (openers(t).length > 0) health.report(t, 'vault_key', 'ok');
    else health.report(t, 'vault_key', 'degraded', NOBODY_OPENS);
  }

  return {
    name: 'vault',
    core: true,
    requires: ['redactor'],
    wire(h) {
      host = h;
      h.extend('devices', (d) =>
        d.onRevoked((t, id, { approvalOnly }) => {
          const isSetUp = ownerKeyOf(t) !== null;
          if (!approvalOnly) dropDevice(t, id, h.clock.now());
          // In this step and not at the next start: from here on nobody opens what is in the vault.
          if (isSetUp) sayWhoOpens(t);
        }),
      );
      h.provide('vault', {
        ...{ settle, setUp },
        rename: (t, o) => rename(t, { ...o, clock: h.clock, audit: h.port('audit') }),
      });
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
      return Promise.resolve();
    },
    async work(h) {
      if (!follows) h.store.onCommit((events) => health.saw(events));
      follows = true;
      await sameKey().catch((e: unknown) => h.log.error('vault.keys_failed', e));
      await settle().catch((e: unknown) => h.log.error('vault.settle_failed', e));
    },
  };
}
