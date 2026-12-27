import type { HostAnswer, Json, Operation, SignedOperation } from '@xinu/proto';
import { PARK_MS } from '../engine/lease.ts';
import type { Reader } from '../engine/rows.ts';
import { registerSystemJob } from '../engine/registry.ts';
import type { HelperLink } from '../helper/host-ports.ts';
import type { DaemonModule } from '../host.ts';
import { type RouteInput, mount } from '../routes.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Tx } from '../store/index.ts';
import { HostCare } from './care.ts';
import { TITLES, readinessHealth, setUpHost } from './readiness.ts';
import { HostRestart } from './restart.ts';
import { HostSpace } from './room.ts';
import { HostTalk } from './talk.ts';
import { lastUp } from './up.ts';

declare module '../host.ts' {
  interface PortMap {
    /** L85b: whether work that nobody waits for may begin on what this Mac is fed with. */
    hostPower: { allowsBackground(): boolean };
    /** L85b: ends the pause before a restart of the Mac, in the transaction of the recovery. */
    hostReturn: { letGo(t: Tx): void };
    /** L85b: on a disk that is nearly full, takes away what nobody misses, and names what takes the most of it. */
    makesRoom: { clear(): Promise<void>; largest(): Promise<string[]> };
  }
}

/** The answer to a restart waits for the last thing on its way, and a moment longer. */
const PREPARE_MS = PARK_MS + 10_000;
/** What was missed is judged by the scheduler once everything stands, one thing after the other. */
const SETTLES_MS = 5_000;

/**
 * The Mac under Xinu Bot (L85b): what it needs to be left alone, its battery, and a restart by its administrator. It
 * changes no setting of the Mac and it restarts nothing (SEC-340).
 */
export function hostModule(o: { link: () => HelperLink; dir: DataDir }): DaemonModule {
  let care: HostCare;
  let restart: HostRestart;
  let unhear: (() => void) | null = null;
  let telling: { cancel(): void } | null = null;
  let stopped = false;
  return {
    name: 'host',
    // It speaks before anything goes on after a restart of the Mac.
    core: true,
    requires: ['healthParts', 'pauseSwitch', 'blobs'],
    wire(h) {
      const { client } = o.link();
      restart = new HostRestart(h);
      care = new HostCare(h, client, restart);
      const failed = (e: unknown): void => h.log.error('host.power', e);
      h.provide('hostPower', care);
      h.provide('hostReturn', restart);
      h.provide(
        'makesRoom',
        new HostSpace({
          ...{ dir: o.dir, clock: h.clock, log: h.log },
          ...{ store: () => h.store, blobs: () => h.port('blobs') },
        }),
      );
      client.handle('daemon.power_changed', (said) => {
        care.powerChanged(said).catch(failed);
        return { ok: true };
      });
      const rows = (r: Reader) => care.now(r);
      h.extend('healthParts', (parts) =>
        parts.also(() => readinessHealth(h.store.readTx(rows)), ['host.ready']),
      );
      h.extend('setupRows', (setup) =>
        setup.fill('host_ready', () => {
          const all = h.store.readTx(rows);
          const { next, isDone } = setUpHost(all);
          if (isDone) return { state: 'done' };
          const row = all.find((x) => x.id === next);
          return row === undefined
            ? { state: 'later', reason: 'Not everything about this Mac is known yet.' }
            : { state: 'next', reason: `${TITLES[row.id]}: ${row.detail}` };
        }),
      );
      const talk = new HostTalk({ clock: h.clock, rows });
      // Behind a second opinion (15), before the reminders (20), which know no sentence of these.
      registerTurnHandler('host', 18, talk.answer);
      registerSystemJob('host-look', 'every@60m', () => care.look());

      const present = (t: Tx): HostAnswer => care.view(t);
      mount<RouteInput, HostAnswer>('GET /host', {
        handle: (t) => ({ status: 200, response: present(t) }),
      });
      mount<RouteInput<Operation>, HostAnswer>('POST /host/readiness/{id}/leave', {
        handle(t, { params }) {
          care.leave(t, params['id'] ?? '');
          return { status: 200, response: present(t) };
        },
      });
      mount<RouteInput<SignedOperation>, HostAnswer>('POST /host/restart/prepare', {
        handle(t, _q, c) {
          restart.accept(t, c);
          return { status: 200, response: present(t) };
        },
        // A client that hears a yes may restart the Mac, so it hears it when everything has stopped.
        after: () => restart.finish(),
        afterMs: PREPARE_MS,
        present: (t) => present(t) as unknown as Json,
      });
    },
    reconcile(h) {
      const { bootTime } = o.link().health;
      // 0: this Xinu Host does not say it.
      restart.begin(bootTime > 0 ? bootTime : null, lastUp(o.dir));
      care.begin();
      unhear = h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'system.resumed')) restart.resumed();
      });
      return Promise.resolve();
    },
    work(h) {
      const failed = (e: unknown): void => h.log.error('host.begin', e);
      // Nobody waits for it, however slow the Mac is.
      care.look().catch(failed);
      if (h.store.readTx((r) => care.view(r)).restart.state === 'stopping') restart.finish().catch(failed);
      else restart.watch();
      if (restart.hasNews())
        h.settled(['engine', 'scheduler'])
          .then(() => {
            if (!stopped) telling = h.clock.setTimer(SETTLES_MS, () => restart.tell());
          })
          .catch(failed);
      return Promise.resolve();
    },
    stop() {
      stopped = true;
      unhear?.();
      telling?.cancel();
      restart.stop();
      care.stop();
      return Promise.resolve();
    },
  };
}
