import type { DateRow, Operation, SignedOperation, UpdateStatus } from '@xinu/proto';
import { registerResumeGuard, registerSystemJob } from '../engine/registry.ts';
import type { Reader } from '../engine/rows.ts';
import { offAfterRescue } from '../features/after-rescue.ts';
import { keepOffWhen } from '../features/switches.ts';
import type { DaemonModule, Host } from '../host.ts';
import { requireOwn } from '../installation/offered.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { DataDir } from '../store/datadir.ts';
import { Http } from '../web/http.ts';
import { type Known, agesOf, known, upkeepOf } from './ages.ts';
import { type Releases, readerIn, releasesOver } from './fetch.ts';
import type { Waits } from './listener.ts';
import { type ProvenanceCheck, checkProvenance } from './provenance.ts';
import { readyRescue, wasInRescue, writeDoor } from './rescue.ts';
import { TRIAL_MS, Updates } from './service.ts';
import { stateIn } from './state.ts';
import { isFeatureToRest } from './to-rest.ts';

declare module '../host.ts' {
  interface PortMap {
    updates: Updates;
  }
}

export interface UpdateOptions {
  dir: DataDir;
  version: () => string;
  judged: (inTrial: boolean) => readonly string[];
  /** For tests: how long the bots work on a new build before it is good. */
  trialMs?: number;
  shutdown: () => void;
  waits: Waits | null;
  /** For tests: who signed the certificates of the internet that they play. */
  ca?: string;
  /** For tests: made-up releases are signed by a key of the test. */
  proves?: ProvenanceCheck;
  /** For tests: what is known of the age of this build and of what it stands on. */
  ages?: () => Known;
  /** For tests: the bytes that are free on the disk. */
  free?: () => Promise<number>;
}

/** The update of Xinu Host with this daemon (L86). It works while everything else is paused, as it is what pauses it. */
export function updateModule(o: UpdateOptions): DaemonModule {
  let host: Host;
  let updates: Updates;
  let unfollow: (() => void) | null = null;
  /** For a start that only says what is wrong. What waits for the owner works on a copy, which is no source for that. */
  const noteDoor = (): void => {
    if (o.waits === null) host.store.readTx((r) => readyRescue(o.dir.root, r));
  };
  /**
   * Whoever has just paired is on the list at once, and whoever was just removed is not. The pairing stands already, so a
   * list that cannot be written is only logged, and the hourly turn writes it.
   */
  const followDevices = (): void => {
    if (o.waits !== null) return;
    unfollow ??= host.store.onCommit((events) => {
      if (events.some((e) => e.type === 'device.changed' || e.type === 'device.enrolled')) tryDoor();
    });
  };
  const tryDoor = (): void => {
    try {
      host.store.readTx((r) => writeDoor(o.dir.root, r));
    } catch (e) {
      host.log.error('update.door', e);
    }
  };
  return {
    name: 'update',
    core: true,
    requires: ['helper', 'hostStatus', 'engine', 'pauseSwitch', 'audit', 'botList'],
    wire(h) {
      host = h;
      let releases: Releases | null = null;
      updates = new Updates({
        host: () => host,
        ...{ root: o.dir.root, database: o.dir.database, blobs: o.dir.blobs },
        ...{ version: o.version, judged: o.judged, shutdown: o.shutdown, waits: o.waits },
        ...{ proves: o.proves ?? checkProvenance, trialMs: o.trialMs ?? TRIAL_MS },
        ...(o.free === undefined ? {} : { free: o.free }),
        releases: () =>
          (releases ??= releasesOver(
            new Http({
              ...{ dialer: () => host.port('guardedDialer'), clock: host.clock },
              ...(o.ca === undefined ? {} : { ca: o.ca }),
            }),
            host.clock,
            () => readerIn(o.dir.root),
          )),
      });
      h.provide('updates', updates);
      h.extend('healthParts', (health) =>
        health.also(() => {
          const { state, detail } = updates.health();
          return [{ component: 'update', state, ...(detail === undefined ? {} : { detail }) }];
        }),
      );
      const ages = o.ages ?? known;
      let its: Known | undefined;
      h.extend('dates', (dates) =>
        dates.register('ages', () => {
          its ??= ages();
          return agesIn(host, its);
        }),
      );
      // Without its switches nobody could switch a part on trial off again. What a way back has still to switch off is off.
      keepOffWhen((r, id, bot) => h.without().includes('features') || isFeatureToRest(r, id, bot));
      registerResumeGuard('update', (r) => {
        if (o.waits !== null) return { reason: 'update_waits', text: 'an update waits for your word' };
        if (stateIn(r)?.state === 'installing')
          return { reason: 'update_running', text: 'a new build is being put in place' };
        const text = updates.restHoldsUp(r);
        return text === null ? null : { reason: 'update_settles', text };
      });
      mountUpdate(
        () => updates,
        () => host.settled(['update']),
        () => requireOwn(host),
        (r) => ({ ...host.optional('botUpdates')?.said(r), ...upkeepIn(host) }),
      );
      // A look at a list, once a week. Whatever it finds, nothing is fetched before the owner has signed.
      registerSystemJob('update-look', 'weekly@mon@10:00', () => updates.look());
      // A repair of a fault in safety may not wait for that week.
      registerSystemJob('update-safety', 'daily@10:10', () => updates.lookForSafety());
      // A few minutes are no matter, and an hour that is quiet may be short.
      registerSystemJob('update-night', 'every@5m', () => updates.night());
      registerSystemJob('update-tidy', 'every@60m', () =>
        Promise.try(() => {
          updates.tidy();
          noteDoor();
        }),
      );
    },
    reconcile(h) {
      if (o.waits === null && wasInRescue(o.dir.root))
        h.store.tx((t) => offAfterRescue(t, h, h.port('botList').list(t)));
      return Promise.resolve();
    },
    async work() {
      followDevices();
      noteDoor();
      await updates.settle();
      await updates.night();
    },
    async stop() {
      // The gateway answers before this has its turn to work, so a device may have come or gone that nobody followed.
      if (unfollow === null && o.waits === null) tryDoor();
      unfollow?.();
      await updates.stop();
    },
  };
}

const agesIn = (host: Host, its: Known): DateRow[] => {
  const now = host.clock.now();
  return host.store.readTx((r) => agesOf(r, now, its));
};
/** What runs out, for the page. Nothing while nothing is near. */
function upkeepIn(host: Host): Pick<UpdateStatus, 'upkeep'> {
  const upkeep = upkeepOf(host.optional('dates')?.read().rows ?? [], host.clock.now());
  return upkeep.length === 0 ? {} : { upkeep };
}

/**
 * `settled`: what the last process left has been seen to. Before that the page would show its last word, and a new journal
 * would be taken for an old one. While all is paused the gateway does not wait for this by itself. `own`: throws where
 * the computer is another person's.
 */
function mountUpdate(
  updates: () => Updates,
  settled: () => Promise<unknown>,
  own: () => void,
  others: (r: Reader) => Pick<UpdateStatus, 'news' | 'bots' | 'upkeep'>,
): void {
  const prepare = async (): Promise<void> => {
    await settled();
    await updates().see();
  };
  const ownOnly = (): Promise<void> => {
    own();
    return prepare();
  };
  mount<RouteInput, UpdateStatus>('GET /update', {
    async prepare() {
      await prepare();
      updates().lookSoon();
    },
    handle: (t) => ({ status: 200, response: { ...updates().status(t), ...others(t) } }),
  });
  mount<RouteInput<SignedOperation>, { started: true }>('POST /update/start', {
    prepare: ownOnly,
    handle(t, { body }, c) {
      if (c.signed?.kind !== 'release') throw new TypeError('the gateway let another body through');
      updates().accept(t, c.signed, body.authority);
      return { status: 200, response: { started: true } };
    },
  });
  mount<RouteInput<SignedOperation>, { started: true }>('POST /update/back', {
    prepare: ownOnly,
    handle(t, { body }, c) {
      if (c.signed?.kind !== 'rollback') throw new TypeError('the gateway let another body through');
      updates().acceptBack(t, c.signed, body.authority);
      return { status: 200, response: { started: true } };
    },
  });
  mount<RouteInput<Operation>, { started: true }>('POST /update/again', {
    prepare,
    handle(t) {
      updates().acceptAgain(t);
      return { status: 200, response: { started: true } };
    },
  });
  mount<RouteInput<Operation>, { dropped: true }>('DELETE /update/tonight', {
    prepare: () => settled().then(() => undefined),
    handle(t) {
      updates().notTonight(t);
      return { status: 200, response: { dropped: true } };
    },
  });
  mount<RouteInput<Operation>, { deleted: true }>('DELETE /update/aside/{id}', {
    prepare: () => settled().then(() => undefined),
    handle(t, { params }) {
      updates().dropAside(t, params['id'] ?? '');
      return { status: 200, response: { deleted: true } };
    },
  });
}
