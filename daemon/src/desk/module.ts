import type { HealthComponent } from '@xinu/proto';
import { isSpace } from '../bots/names.ts';
import { withDeadline } from '../clock.ts';
import { putNotice } from '../engine/health.ts';
import { isPaused } from '../engine/rows.ts';
import type { BigPieces } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule, Host } from '../host.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { HostMac } from './host-mac.ts';
import { MacLife, type MacState, type StartAnswer } from './lifecycle.ts';
import type { MacAdmission, MacKept, MacProxy } from './ports.ts';
import { macWord, registerMacSettings } from './settings.ts';

declare module '../host.ts' {
  interface PortMap {
    /** The life of the bot's own Mac, for the view (L54). */
    ownMac: MacLife;
  }
}

/** The space that is asked for where only the guest matters, as Xinu Host names the guest's own space in its answer. */
const ANY_SPACE = 'personal';
/** Until somebody has said whether there is a guest, it is asked again. */
const AGAIN_MS = 60_000;
/** A purge card waits so long for that answer, and then names the Mac. */
const CARD_MS = 2000;
const FAILURES_KEY = 'own_mac_failures';
/** How the card of a purge calls it. */
const LEFT_OUT_AS = 'own_mac';
const BROKEN =
  "The bot's own Mac did not start three times in a row. Open Xinu Host at the Mac and choose Reset. It goes back to how it was after the setup.";

/** The filtering proxy knows no guest as a client yet (L17). Until it does, no guest gets a way out, so none starts. */
const NO_WAY: MacProxy = {
  isUp: false,
  issue: () => Promise.reject(new XinuError('unsupported', 'the proxy has no way out for a guest yet')),
  revoke: () => undefined,
};

/** The bot's own Mac (L60a): one macOS guest on this host. With no guest, or no Xinu Host that can run one, it does nothing. */
export function macModule(o: { proxy?: MacProxy } = {}): DaemonModule {
  let life: MacLife;
  let isStopped = false;
  let unhook = (): void => undefined;
  let again: { cancel(): void } | null = null;
  /** Null: nobody has said yet. */
  let isThere: boolean | null = null;

  /** What there is of a guest. A volume that is closed may hide one. */
  const look = async (space = ANY_SPACE): Promise<void> => {
    try {
      const facts = await life.look(space);
      isThere = facts.guestSpace !== null || facts.place === 'closed';
    } catch (error) {
      if (!(error instanceof XinuError) || error.code !== 'unsupported') throw error;
      isThere = false;
    }
  };

  return {
    name: 'mac',
    // Everything else works without it.
    core: false,
    requires: ['helper', 'hostAnswers', 'bigPieces', 'purger'],
    wire(h) {
      const store = (): Store => h.store;
      life = new MacLife({
        ...{ clock: h.clock, log: h.log, proxy: o.proxy ?? NO_WAY },
        machine: new HostMac({
          helper: { call: (m, p) => h.port('helper').call(m, p) },
          word: (space) => store().readTx((r) => macWord(r, space)),
        }),
        admission: roomFrom(() => h.port('bigPieces')),
        kept: keptIn(store, h.clock),
        isPaused: () => store().readTx(isPaused),
        onBroken: () => void store().tx((t) => putNotice(t, { code: 'own_mac_broken', text: BROKEN })),
      });
      h.provide('ownMac', life);
      const quietly = (what: Promise<void>): void =>
        void what.catch((error: unknown) => h.log.error('desk.failed', error));
      registerMacSettings(() => quietly(life.stop()));
      h.extend('bigPieces', (p) =>
        p.onShort('machine', () => life.leave('other work on this Mac needs the memory or the disk')),
      );
      h.extend('purger', (p) =>
        p.leavesOut(LEFT_OUT_AS, async () => {
          if (isThere === null)
            await withDeadline(h.clock, CARD_MS, look(), () => new XinuError('timeout', 'no answer')).catch(
              (error: unknown) => h.log.error('desk.look', error),
            );
          // Nobody could say, so the card does not leave it out.
          return isThere ?? true;
        }),
      );
      h.extend('healthParts', (health) => health.also(() => healthRows(life)));
      answer(h, () => life, look);
    },
    work(h) {
      unhook();
      unhook = h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'system.paused')) void life.pause();
      });
      const find = async (): Promise<void> => {
        try {
          await life.begin();
          await look();
        } catch (error) {
          h.log.error('desk.look', error);
          if (!isStopped) again = h.clock.setTimer(AGAIN_MS, () => void find());
        }
      };
      // Nobody waits for it: a Xinu Host that is slow holds up no other part.
      void find();
      return Promise.resolve();
    },
    async stop() {
      isStopped = true;
      again?.cancel();
      unhook();
      const stopping = life.stop();
      life.close();
      await stopping;
    },
  };
}

/** The one place among the large parts of this host (R-560). */
const roomFrom = (pieces: () => BigPieces): MacAdmission => ({
  async take(need) {
    try {
      return { ok: true, giveBack: await pieces().take('machine', need) };
    } catch (error) {
      if (error instanceof XinuError) return { ok: false, code: error.code, why: error.message };
      throw error;
    }
  },
});

/** Three attempts in a row that failed are three, also with a restart between them. */
function keptIn(store: () => Store, clock: Clock): MacKept {
  const read = (): number =>
    store().readTx((r) =>
      Number(r.prepare('SELECT value FROM meta WHERE key = ?').get([FAILURES_KEY])?.['value'] ?? 0),
    );
  return {
    get failures() {
      return read();
    },
    set failures(n) {
      if (n === read()) return;
      store().tx((t) =>
        t
          .prepare(
            `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
          )
          .run([FAILURES_KEY, String(n), clock.now()]),
      );
    },
  };
}

const STATES: Readonly<Record<Exclude<MacState, 'not_configured'>, string>> = {
  off: 'Off. It holds no memory.',
  starting: 'It is starting.',
  awake: 'It is on.',
  stopping: 'It is shutting down.',
  failed: 'It did not start three times in a row. Choose Reset in Xinu Host, at the Mac.',
};

/** Its line in Health. Without a guest there is nothing to say. */
function healthRows(life: MacLife): HealthComponent[] {
  const { facts, state } = life;
  const row = (is: 'ok' | 'degraded', detail: string): HealthComponent[] => [
    { component: 'mac', title: "The bot's own Mac", state: is, detail },
  ];
  if (facts?.place === 'closed')
    return row('degraded', 'Its volume is not open, so it does not start. Everything else works.');
  if (state === 'not_configured') return [];
  return row(state === 'failed' ? 'degraded' : 'ok', STATES[state]);
}

/** What Xinu Host asks for the page at the Mac. */
function answer(h: Host, life: () => MacLife, look: (space?: string) => Promise<void>): void {
  const spaceIn = (space: string): string => {
    if (!isSpace(space)) throw new XinuError('invalid_argument', 'there is no such space');
    return space;
  };
  const attemptOf = (a: StartAnswer): { attempt: number } => {
    if (!a.ok) throw new XinuError(a.code, a.why);
    return { attempt: a.attempt };
  };
  h.extend('hostAnswers', (host) => {
    host.handle('daemon.mac_look', async ({ space, op }) => {
      const { ok, checks } = await life().precheck(spaceIn(space), op);
      return { state: life().state, ok, checks };
    });
    host.handle('daemon.mac_make', async ({ space }) =>
      attemptOf(await life().reserveForMaking(spaceIn(space))),
    );
    host.handle('daemon.mac_start', async ({ space }) => attemptOf(await life().start(spaceIn(space))));
    host.handle('daemon.mac_stop', async ({ force }) => {
      await life().stop({ force });
      return { ok: true };
    });
    // The page has made a guest, set it back or deleted it.
    host.handle('daemon.mac_changed', async () => {
      life().repaired();
      await look();
      return { ok: true };
    });
  });
}
