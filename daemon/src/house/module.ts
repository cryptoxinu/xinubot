import { join } from 'node:path';
import { onActionState, registerSystemJob } from '../engine/registry.ts';
import { XinuError } from '../errors.ts';
import { onCardAnswer } from '../gateway/mount.ts';
import { acknowledged } from '../gateway/ports.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts } from '../policy/index.ts';
import { promptPart } from '../prompt/parts.ts';
import { saidIn } from '../runtime/history.ts';
import { registerTurnHandler } from '../runtime/module.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Store, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { ALL } from '../update/taken.ts';
import { registerKnownLines } from '../memory/known-lines.ts';
import { approvalsOf } from './approvals.ts';
import { namedOfHouse } from './disowned.ts';
import { HOUSE_STEP, Helped } from './helped.ts';
import { CONNECTORS, connectorFile, filesKept } from './describe/own.ts';
import { Describing } from './describing.ts';
import { homeName } from './far/where.ts';
import { House } from './house.ts';
import { knownNames } from './known.ts';
import type { HostSide, NearSide } from './ports.ts';
import { MediaTalk } from './media/talk.ts';
import { LateReceipts } from './receipts.ts';
import { mountHouse } from './routes.ts';
import { OWNER, readRoomRows, readRooms } from './rows.ts';
import { simulatedHost, simulatedNear } from './simulated-host.ts';
import { HouseTalk } from './talk.ts';
import { houseTool } from './tool.ts';
import { keepHouseSmall } from './upkeep.ts';

declare module '../host.ts' {
  interface PortMap {
    house: House;
  }
}

const MEDIA_MS = 3_000;
const ROOMS = 'house/rooms.json';
/** Who writes these copies, as the history of `home/` names it. */
const OURS = 'system:house';
/** A connector that the owner signed and has connected nothing with goes after this time. */
const UNUSED_MS = 7 * 24 * 60 * 60_000;

export interface HouseModuleOptions {
  dir: DataDir;
  /** In a test. Else a development build has a simulated house, and a release asks Xinu Host. */
  host?: HostSide;
  near?: NearSide;
}
/** What starts the house program, where nothing can: no network is known, so none is ever home. */
const NO_HOST: HostSide = {
  discoveryOff: () => true,
  mark: () => Promise.resolve(null),
  onMark: () => undefined,
  start: () => Promise.reject(new XinuError('house_not_home', 'nothing here can start the house')),
  stop: () => Promise.resolve(),
};

/** Xinu Host, which another module provides. The modules are still being wired here, so it is known a moment later. */
export function xinuHost(h: Pick<Host, 'extend'>): HostSide {
  let host = NO_HOST;
  h.extend('houseHost', (p) => {
    host = p;
  });
  return {
    discoveryOff: () => host.discoveryOff?.() === true,
    mark: () => host.mark(),
    onMark: (fn) => host.onMark(fn),
    start: (mark) => host.start(mark),
    stop: () => host.stop(),
  };
}

/** Xinu Host again, for the devices at home that a connector of a bot speaks to. */
function xinuNear(h: Pick<Host, 'extend'>): NearSide {
  let host: NearSide = {
    start: () => Promise.reject(new XinuError('house_away', 'nothing here can start it')),
    stop: () => Promise.resolve(),
  };
  h.extend('nearHost', (p) => {
    host = p;
  });
  return { start: (slot, port, mark) => host.start(slot, port, mark), stop: (slot) => host.stop(slot) };
}
/**
 * On since 2027-01-01 by the owner's decision. What their Mac has not shown yet (R-631): that macOS asks nothing a
 * second time, that the profile holds, and that the program sees the addresses of its Mac in it. Xinu Host starts none
 * of these programs until it has a plan for them (`Assembly.swift`), so until then the daemon hears that it cannot.
 */
export const PROVEN: { near: boolean } = { near: true };

/** The things of the home: found, added, switched and shown (R-460 to R-476). */
export function houseModule({ dir, host: given, near: givenNear }: HouseModuleOptions): DaemonModule {
  let house: House | null = null;
  let close = (): void => undefined;
  return {
    name: 'house',
    core: false,
    requires: ['toolRegistry', 'labels', 'actionStates'],
    wants: ['connections', 'nodes'],
    wire(h) {
      let host = given ?? xinuHost(h);
      let isSimulated = false;
      // Without one, whoever writes such a connector hears that it is not open yet.
      let near = givenNear ?? (PROVEN.near ? xinuNear(h) : undefined);
      SIMULATED: if (given === undefined) {
        const made = simulatedHost({
          ...{ dir: join(dir.root, 'house'), clock: h.clock, log: () => h.log },
          approvals: () => h.store.readTx(approvalsOf),
        });
        [host, close, isSimulated] = [made, made.close, true];
        near = givenNear ?? simulatedNear();
      }
      house = build(h, isSimulated ? alwaysHome(host, h, () => house) : host, near);
    },
    work: async () => {
      await house?.begin();
    },
    async stop() {
      close();
      await house?.end();
    },
  };
}

/** Nobody has to say of a simulated house that it is his. Of a real one only his signature says it (L92j). */
function alwaysHome(host: HostSide, h: Host, house: () => House | null): HostSide {
  const confirm = (mark: string): void => h.store.tx((t) => house()?.confirm(t, mark));
  return {
    ...host,
    async mark() {
      const m = await host.mark();
      if (m !== null && m !== 'unknown') confirm(m.mark);
      return m;
    },
    onMark: (fn) =>
      host.onMark((m) => {
        if (m !== null && m !== 'unknown') confirm(m.mark);
        fn(m);
      }),
  };
}

function build(h: Host, host: HostSide, near: NearSide | undefined): House {
  const { clock } = h;
  const store = (): Store => h.store;
  const log = () => h.log;
  const house = new House({
    host,
    ...(near === undefined ? {} : { near }),
    clock,
    log,
    store,
    newId: idMaker(clock),
    onRooms: (t) => rooms(h, t),
    live: (key, make) => h.optional('deltas')?.house(key, make),
    screen: (device) => h.optional('deltas')?.lookScreen(device),
    connections: () => h.port('connections'),
    code: () => h.optional('systems')?.code ?? null,
    up: () => h.optional('upRecord'),
    nodes: () => h.optional('nodes'),
    onReady: (t) => helped.ready(t),
    onAdded: (t) => helped.added(t),
    onDropped: (t, slug) => copy(h, t, connectorFile(slug), null),
  });
  house.accounts?.register();
  const talk = new HouseTalk({ house, clock, log, store });
  const helped = new Helped({ house, clock, connections: () => h.port('connections') });
  const media = new MediaTalk({ house, talk, clock, noSpotify: (t, at) => helped.refuses(t, at, 'Spotify') });

  const describing = new Describing({
    store,
    redactor: () => h.port('redactor'),
    copy: (t, slug, text) => copy(h, t, connectorFile(slug), text),
    thingAtHome: (thing) => house.thingAtHome(thing),
    code: () => h.optional('systems')?.code ?? null,
  });

  const late = new LateReceipts({ states: () => h.port('actionStates'), clock, log });
  house.acts.onEnd((t, row) => late.ended(t, row));
  for (const op of ['act', 'scene']) onActionState('house', op, (t, a) => late.noted(t, a));

  h.provide('house', house);
  h.provide('houseTalk', talk);
  h.extend('toolRegistry', (r) =>
    r.register(
      houseTool({
        ...{ house, talk, store, log, describing, labels: () => h.port('labels') },
        eyes: () => h.optional('pictures'),
        judgeLook: (act) => h.port('ownerOrder').look(act),
        rules: () => h.optional('houseRules'),
      }),
    ),
  );
  h.extend('updates', (u) =>
    u.onAgain('house', async (refs) => {
      await h.need('house');
      if (refs.includes(ALL)) return void (await house.removeAll());
      for (const ref of refs) await goesAgain(house, store(), ref);
    }),
  );
  h.extend('devices', (d) => {
    d.onDisowned(namedOfHouse);
    d.onRevoked((t, id, { approvalOnly }) => (approvalOnly ? undefined : house.homes.revoked(t, id)));
  });
  h.extend('nodes', (n) => n.onChange((id) => house.homes.changed(id)));
  registerFacts('house', '*', []);
  registerKnownLines('house', knownNames);
  registerTurnHandler(
    'house',
    40,
    async (m, ctx) => {
      // After a start of the daemon its turn comes within a minute, and he does not wait for that.
      await h.need('house');
      const ofMedia = await media.handle(m, ctx);
      const answer = ofMedia === 'pass' ? talk.handle(m, ctx) : ofMedia;
      return answer === 'pass' ? helped.handle(m, ctx) : answer;
    },
    // Only what is said of music may wait: for a word of speakers that were not heard for a while.
    { ms: MEDIA_MS },
  );
  // Only what he wrote himself in this message counts, and the text is made by code.
  promptPart(
    'volatile',
    ({ input }) => {
      const own = input.flatMap((e) => saidIn(e.parts).flatMap((s) => (s.by === 'owner' ? [s.text] : [])));
      return Promise.try(() => ({ house: store().readTx((r) => helped.note(r, own)), labels: NONE }));
    },
    ['house'],
  );
  acknowledged.add(HOUSE_STEP, (t, card) => helped.next(t, card));
  onCardAnswer('house', (t, card, answer, c) => talk.answer(t, card, answer, c));
  mountHouse({ house: () => house, talk: () => talk, store, clock, log });
  registerSystemJob('house.upkeep', 'daily@04:40', () =>
    Promise.try(() =>
      store().tx((t) => {
        keepHouseSmall(t, clock.now());
        helped.endOld(t);
        house.homes.sweep(t);
        house.accounts?.dropUnused(t, clock.now() - UNUSED_MS);
        connectorFiles(h, t);
      }),
    ),
  );
  return house;
}

/** The owner took it out of his home after the copy that this data comes from (R-542). It may be gone here already. */
async function goesAgain(house: House, store: Store, ref: string): Promise<void> {
  try {
    await house.leave(ref);
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return;
    throw e;
  }
  store.tx((t) => house.forget(t, ref));
}

/** The names of the rooms and their order in `home/`, where he can read them and see what they were. */
function rooms(h: Host, t: Tx): void {
  const home = h.optional('homeRepo');
  if (home === null) return;
  if (home.view(t) === null) return void afterFirstFiles(h);
  const rows = readRoomRows(t);
  // Of a house elsewhere its name stands beside the room: each can have a kitchen.
  const all = rows.map(({ name, order, home }) => ({
    ...{ name, order },
    ...(home === undefined ? {} : { house: homeName(t, home) }),
  }));
  const text = all.length === 0 ? null : `${JSON.stringify({ rooms: all }, null, 2)}\n`;
  // A room that a device or a maker has named is a text from outside, also for whoever reads the file.
  copy(h, t, ROOMS, text, rows.some((r) => r.by !== OWNER) ? 'untrusted' : 'system');
}
/**
 * A copy that could not be written or taken away at its time is made right here. A file that somebody else has put beside
 * them is no copy of ours: it does nothing, and it stays.
 */
function connectorFiles(h: Host, t: Tx): void {
  const there = h.optional('homeRepo')?.view(t) ?? null;
  if (there === null) return;
  const kept = new Map([...filesKept(t)].map(([slug, text]) => [connectorFile(slug), text]));
  for (const path of new Set([...there.list(CONNECTORS), ...kept.keys()])) {
    const text = kept.get(path) ?? null;
    if (there.read(path) === text) continue;
    const isOurs = text !== null || h.port('homeRepo').lastChange(t, path)?.actor === OURS;
    if (isOurs) copy(h, t, path, text);
    else h.log.info('house.not_a_copy', { path });
  }
}
/** What counts is in the database, and `home/` has a copy to read. With a full disk, say, it waits for the next change. */
function copy(
  h: Host,
  t: Tx,
  path: string,
  text: string | null,
  origin: 'system' | 'untrusted' = 'system',
): void {
  const home = h.optional('homeRepo');
  if (home === null || home.view(t) === null) return;
  try {
    t.savepoint(() =>
      home.commitIn(t, {
        ...{ verb: text === null ? 'remove' : 'edit', files: [{ path, text }], origin },
        actor: { kind: 'system', job: 'house' },
      }),
    );
  } catch (e) {
    h.log.error('house.copy', e, { path });
  }
}
/** The first commit is that of the first files, and the first bot is in it. A room that is there sooner waits for it. */
async function afterFirstFiles(h: Host): Promise<void> {
  try {
    // Not inside of the transaction that made the room: the bots begin with one of their own.
    await Promise.resolve();
    if ((await h.need('bots')) === 'off') return;
    h.store.tx((t) => {
      const isThere = (h.optional('homeRepo')?.view(t) ?? null) !== null;
      if (isThere && readRooms(t).length > 0) rooms(h, t);
    });
  } catch (e) {
    h.log.error('house.rooms', e);
  }
}
