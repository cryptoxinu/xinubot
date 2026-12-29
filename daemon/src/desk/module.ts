import { SPACES, isSpace } from '../bots/names.ts';
import { withDeadline } from '../clock.ts';
import { putNotice } from '../engine/health.ts';
import { ownerZone } from '../engine/zone.ts';
import { mayBegin } from '../engine/background.ts';
import { findRun, isPaused } from '../engine/rows.ts';
import { beganAll, begunAt } from '../engine/links.ts';
import type { BigPieces } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule, Host } from '../host.ts';
import { registerFacts } from '../policy/index.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { callParts } from '../tasks/teach/call-parts.ts';
import { COMPUTER_TOOL, computerTool } from '../tools/computer/computer.ts';
import { TERMS, ask, isAsked } from './ask.ts';
import { GuestFiles } from './files.ts';
import { GuestNode } from './guest-node.ts';
import { MAC_HANDS } from './hands-open.ts';
import { Hands } from './hands.ts';
import { daysBehind, healthRows, metaOf, putMeta, sawOs, shortInside, wayLines } from './health.ts';
import { HomeSeen } from './home.ts';
import { HostMac } from './host-mac.ts';
import { MacLife, type StartAnswer } from './lifecycle.ts';
import type { MacAdmission, MacKept, MacProxy } from './ports.ts';
import { pressReader } from './presses.ts';
import { MacReady } from './ready.ts';
import { macWord, readyWord, registerMacSettings } from './settings.ts';
import { mostMemory, sizesOf } from './size.ts';
import { MacSource } from './source.ts';
import { homeKept, wayOut, wayPace } from './way-out.ts';
import { WORK } from './work-open.ts';
import { SHUTDOWN_KEY, goesOnIn } from './work-rows.ts';

declare module '../host.ts' {
  interface PortMap {
    /** The life of the bot's own Mac, for the view (L54). */
    ownMac: MacLife;
    /** Its one folder, for the hands of a bot (`computer.files`, L60b). */
    ownMacFiles: GuestFiles;
  }
}

/** The space that is asked for where only the guest matters, as Xinu Host names the guest's own space in its answer. */
const ANY_SPACE = 'personal';
/** Until somebody has said whether there is a guest, it is asked again. */
const AGAIN_MS = 60_000;
/** A purge card waits so long for that answer, and then names the Mac. */
const CARD_MS = 2000;
const FAILURES_KEY = 'own_mac_failures';
/** The sizes, in MB, that stood a whole day on the host (R-586, point 9). None yet. */
const MEASURED_MB: readonly number[] = [];
/**
 * Whether this version makes a guest, whatever was signed. It stays off until the second audit has read how one is made,
 * stopped and cleaned away (CHANGES 1218), and until the shipping programs have done it on the Mac that Xinu Host lives on:
 * a guest was made and started there, and it came back whole after each of three kills, of the daemon, of `xinu-vm` and of
 * the keeper (CHANGES 1819).
 */
const MAKING_IS_OPEN = false;
/** How the card of a purge calls it. */
const LEFT_OUT_AS = 'own_mac';
const BROKEN =
  "The bot's own Mac did not start three times in a row. Open Xinu Host at the Mac and choose Set Back. It goes back to how it was after the setup.";

/** The bot's own Mac (L60a): one macOS guest on this host. With no guest, or no Xinu Host that can run one, it does nothing. */
export function macModule(o: {
  folder: string;
  proxy?: MacProxy;
  isMakingOpen?: boolean;
  /** For a test. A shipped daemon goes by `MAC_HANDS`. */
  areHandsOpen?: boolean;
  isWorkOpen?: boolean;
}): DaemonModule {
  const isWorkOpen = o.isWorkOpen ?? WORK.open;
  /** Work in the guest outlives this daemon, so the guest does too. */
  let stays = (): boolean => false;
  let life: MacLife;
  let ready: MacReady;
  let home: HomeSeen;
  let source: MacSource;
  let files: GuestFiles;
  let isStopped = false;
  let unhook = (): void => undefined;
  let hasBegun = false;
  let again: { cancel(): void } | null = null;
  /** Null: nobody has said yet. */
  let isThere: boolean | null = null;
  let guestSpace: string | null = null;

  const look = async (changed = false): Promise<void> => {
    try {
      if (!isStopped) await life.look(ANY_SPACE, changed);
    } catch (error) {
      if (!(error instanceof XinuError) || error.code !== 'unsupported') throw error;
    }
  };

  return {
    name: 'mac',
    // Everything else works without it.
    core: false,
    wants: ['workspace', 'pathGuard', 'pictures'],
    requires: [
      'helper',
      'hostAnswers',
      'bigPieces',
      'purger',
      'policyChanges',
      'quotas',
      'toolRegistry',
      'leases',
    ],
    wire(h) {
      const store = (): Store => h.store;
      const way = wayPace(h, store);
      const proxy = o.proxy ?? wayOut(h, store, way.pace);
      home = new HomeSeen({
        ...{ clock: h.clock, kept: homeKept(store, h.clock) },
        ask: () => proxy.knowsHome(),
      });
      const isEnabled = (space: string): boolean => store().readTx((r) => macWord(r, space)).isEnabled;
      const shutdown = (): string | null => store().readTx((r) => metaOf(r, SHUTDOWN_KEY));
      life = new MacLife({
        ...{ clock: h.clock, log: h.log, proxy, mayGoOut: () => home.mayGoOut() },
        machine: new HostMac({
          helper: { call: (m, p) => h.port('helper').call(m, p) },
          word: (space) => store().readTx((r) => macWord(r, space)),
          isMakingOpen: o.isMakingOpen ?? MAKING_IS_OPEN,
        }),
        admission: roomFrom(() => h.port('bigPieces')),
        kept: keptIn(store, h.clock),
        goesOn: () => (isWorkOpen ? store().readTx(goesOnIn) : null),
        onShutdown() {
          store().tx((t) => {
            const last = t.prepare('SELECT max(seq) AS n FROM events').get();
            putMeta(t, h.clock, SHUTDOWN_KEY, String(last?.['n'] ?? 0));
            t.prepare(
              "UPDATE desk_jobs SET can_retry = 0, ended_by = 'shutdown' WHERE ended_at IS NULL AND stop_requested IS NULL",
            ).run([]);
          });
          ready.stopped();
        },
        control() {
          const id = source.list()[0]?.id;
          if (id === undefined) return null;
          if (h.optional('computers')?.get(id).gate.isClosed) return 'owner';
          return source.isFrozen && life.state === 'awake' ? 'returning' : null;
        },
        onDemand(runId) {
          if (shutdown() !== null)
            store().tx((t) => {
              const seq = Number(metaOf(t, SHUTDOWN_KEY));
              if (runId !== undefined) {
                const run = findRun(t, runId);
                if (run === null || begunAt(t, beganAll(t, run)) <= seq)
                  throw new XinuError(
                    'conflict',
                    "The owner shut down the bot's Mac. Wait for a new request.",
                  );
              }
              t.prepare('DELETE FROM meta WHERE key = ?').run([SHUTDOWN_KEY]);
            });
          ready.wanted();
        },
        isPaused: () => h.optional('pauseSwitch')?.isHeld === true || store().readTx(isPaused),
        isEnabled,
        keeper: () => ready,
        onFacts(facts, changed) {
          // A poll can settle discovery while startup is waiting to retry. Status still needs its own answer.
          if (hasBegun) again?.cancel();
          const previous = guestSpace;
          guestSpace = facts?.guestSpace ?? null;
          // A closed volume belongs on the purge card, but only a confirmed guest needs discovery.
          const hasGuest = guestSpace !== null;
          isThere = hasGuest || facts?.place === 'closed';
          if (hasGuest) void home.begin();
          else home.stop();
          if (facts !== null) sawOs(store(), h.clock, facts);
          // Keeping a guest ready asks for facts itself. Only a change needs another decision.
          if (changed) {
            // Making or resetting a guest is a new owner request after Shut Down.
            if (hasGuest) life.wanted();
            ready.goOn();
          } else if (previous !== guestSpace) ready.look();
        },
        onState: () => source.look(),
        onBroken: () => void store().tx((t) => putNotice(t, { code: 'own_mac_broken', text: BROKEN })),
      });
      ready = new MacReady({
        ...{ clock: h.clock, log: h.log, life: () => life },
        word: (space) => store().readTx((r) => readyWord(r, space)),
        // It starts and airs the guest by itself, so it goes through the gate of all that nobody waits for.
        mayBegin: () => shutdown() === null && mayBegin(h, 'desk-ready'),
        memory: () => h.port('bigPieces'),
        localTime: (at) => localTime(at, store().readTx(ownerZone)),
        onShortInside: () => store().tx((t) => shortInside(t, h.clock, ready.wish, h.port('bigPieces'))),
      });
      h.provide('ownMac', life);
      stays = () => {
        const at = isWorkOpen ? store().readTx((r) => (isPaused(r) ? null : goesOnIn(r))) : null;
        return at !== null && life.attempt?.id === at.attempt && !life.attempt.isGoing;
      };
      const node = new GuestNode({ call: (m, p) => h.port('helper').call(m, p) });
      files = new GuestFiles({
        ...{ node, folder: o.folder, life: () => life, store, clock: h.clock, log: () => h.log },
        computers: () => h.optional('computers'),
        allowance: () => h.optional('downloads'),
        room: () => h.port('quotas').assertRoom('files'),
      });
      h.provide('ownMacFiles', files);
      const hands = new Hands({
        ...{ clock: h.clock, life: () => life, source: () => source, node, files },
        ...{ computers: () => h.optional('computers'), leases: () => h.port('leases') },
      });
      const areOpen = o.areHandsOpen ?? MAC_HANDS.open;
      source = new MacSource({
        ...(areOpen ? { hands } : {}),
        ...{ clock: h.clock, log: () => h.log, node, files, life: () => life },
        wanted: (runId) => life.wanted(runId),
        isKept: () => ready.memoryMb !== null,
      });
      h.extend('computers', (c) => c.add(source));
      if (areOpen) {
        registerFacts(COMPUTER_TOOL, '*', []);
        h.extend('leases', (l) => l.onExpire('vm', ({ id }) => Promise.try(() => hands.end(id))));
        const reads = pressReader(callParts(h, 'background'), async (blob) => {
          const pictures = h.optional('pictures');
          if (pictures === null) return undefined;
          try {
            return (await pictures.modelCopy(blob)).blob;
          } catch (error) {
            if (!(error instanceof XinuError)) throw error;
            h.log.info('desk.unread_picture', { code: error.code });
            return undefined;
          }
        });
        h.extend('toolRegistry', (r) =>
          r.register(
            computerTool({
              ...{ hands, files, reads, store },
              ...{ workspace: () => h.port('workspace'), guard: () => h.port('pathGuard') },
            }),
          ),
        );
      }
      const quietly = (what: Promise<void>): void =>
        void what.catch((error: unknown) => h.log.error('desk.failed', error));
      registerMacSettings({ onOff: () => quietly(life.stop()), onChange: () => ready.look() });
      h.extend('bigPieces', (p) => p.onShort('machine', (level) => ready.shortage(level)));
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
      h.extend('healthParts', (health) =>
        health.also(() =>
          healthRows(life, ready, {
            way: wayLines({ isHomeUnknown: home.isUnknown, isHeld: way.pace.isHeld }),
            isWanted: SPACES.some(isEnabled),
            daysBehind: store().readTx((r) => daysBehind(r, h.clock)),
          }),
        ),
      );
      answer(h, () => ({ life, source, letGoOn: way.letGoOn }), look);
    },
    work(h) {
      unhook();
      unhook = h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'system.paused')) void life.pause();
        if (events.some((e) => e.type === 'system.resumed')) ready.goOn();
      });
      const find = async (): Promise<void> => {
        try {
          await life.begin();
          hasBegun = true;
          if (isThere === null) await look();
        } catch (error) {
          h.log.error('desk.look', error);
          if (!isStopped && (!hasBegun || isThere === null))
            again = h.clock.setTimer(AGAIN_MS, () => void find());
        }
      };
      files.tidy().catch((error: unknown) => h.log.error('desk.files', error));
      // Nobody waits for it: a Xinu Host that is slow holds up no other part.
      void find();
      return Promise.resolve();
    },
    async stop() {
      isStopped = true;
      again?.cancel();
      unhook();
      home.close();
      ready.close();
      source.close();
      // Xinu Host keeps it for a few minutes, without a way out, and the next daemon takes it over (L60c).
      const stopping = stays() ? Promise.resolve() : life.stop();
      life.close();
      await stopping;
    },
  };
}

/** The one place among the large parts of this host (R-560). */
const roomFrom = (pieces: () => BigPieces): MacAdmission => ({
  async recheck(need) {
    try {
      await pieces().recheckMachine(need);
      return { ok: true };
    } catch (error) {
      if (error instanceof XinuError) return { ok: false, code: error.code, why: error.message };
      throw error;
    }
  },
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
  const read = (): number => store().readTx((r) => Number(metaOf(r, FAILURES_KEY) ?? 0));
  return {
    get failures() {
      return read();
    },
    set failures(n) {
      if (n === read()) return;
      store().tx((t) => putMeta(t, clock, FAILURES_KEY, String(n)));
    },
  };
}
function localTime(at: number, zone: string): { day: string; hour: number } {
  const t = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  return { day: t.toPlainDate().toString(), hour: t.hour };
}

/** The largest size that fits this host for good. One that E11 has not measured for a whole day is not offered. */
const proposed = (life: MacLife, room: BigPieces): number | undefined =>
  sizesOf(life.facts?.hostMemoryMb ?? 0).find(
    (s) => MEASURED_MB.includes(s.memoryMb) && room.fitsForGood(mostMemory(s)),
  )?.memoryMb;

/** What Xinu Host asks for the page at the Mac. */
function answer(
  h: Host,
  own: () => { life: MacLife; source: MacSource; letGoOn: (t: Tx) => void },
  look: (changed?: boolean) => Promise<void>,
): void {
  const spaceIn = (space: string): string => {
    if (!isSpace(space)) throw new XinuError('invalid_argument', 'there is no such space');
    return space;
  };
  const attemptOf = (a: StartAnswer): { attempt: number } => {
    if (!a.ok) throw new XinuError(a.code, a.why);
    return { attempt: a.attempt };
  };
  h.extend('hostAnswers', (host) => {
    host.handle('daemon.mac_look', async ({ space, op, memoryMb }) => {
      const { life } = own();
      const { ok, checks } = await life.precheck(spaceIn(space), op, memoryMb ?? null);
      const proposes = proposed(life, h.port('bigPieces'));
      const hostMemoryMb = life.facts?.hostMemoryMb ?? 0;
      return {
        ...{ state: life.state, ok, checks, terms: TERMS },
        sizes: sizesOf(hostMemoryMb).map((s) => ({
          memoryMb: s.memoryMb,
          holdsMb: mostMemory(s) / 1024 ** 2,
        })),
        ...h.store.readTx((r) => {
          const ready = readyWord(r, space)?.memoryMb;
          return {
            asked: isAsked(r, h.port('policyChanges')),
            ...(ready === undefined ? {} : { ready }),
          };
        }),
        ...(proposes === undefined ? {} : { proposes }),
      };
    });
    host.handle('daemon.mac_ask', async ({ space, memoryMb }) => {
      const { hostMemoryMb } = await own().life.look(spaceIn(space));
      const choice = { space, memoryMb: memoryMb ?? null };
      const offers = h.port('policyChanges');
      const state = h.store.tx((t) => ask(t, { offers, choice, now: h.clock.now(), hostMemoryMb }));
      return { state };
    });
    host.handle('daemon.mac_make', async ({ space, memoryMb }) =>
      attemptOf(await own().life.reserveForMaking(spaceIn(space), memoryMb ?? null)),
    );
    host.handle('daemon.mac_start', async ({ space }) => {
      // Only the owner's tap at the Mac comes this way.
      h.store.tx((t) => own().letGoOn(t));
      spaceIn(space);
      own().life.wanted();
      return attemptOf(await own().life.start(space));
    });
    host.handle('daemon.mac_stop', async ({ force }) => {
      await own().life.stop({ force, owner: true });
      return { ok: true };
    });
    // Its answer lets the next picture come, so a daemon that is behind gets fewer of them.
    host.handle('daemon.mac_frame', (p) => ({ wanted: own().source.frame(p) }));
    // The page has made a guest, set it back or deleted it.
    host.handle('daemon.mac_changed', async () => {
      own().life.repaired();
      await look(true);
      return { ok: true };
    });
  });
}
