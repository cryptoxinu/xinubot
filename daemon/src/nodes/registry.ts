import type { JsonObject, NodeCapabilities, NodeLentNow } from '@xinu/proto';
import { othersFirst } from '../clock.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { epochOf } from '../gateway/meta.ts';
import type { NodeSocket, SocketHandler } from '../gateway/ports.ts';
import { CLOSE } from '../gateway/stream.ts';
import type { Logger } from '../log.ts';
import {
  LENDINGS,
  type Lending,
  NAMESPACES,
  type Namespace,
  houseIn,
  isLending,
  mayLendIn,
  nodeKey,
} from '../policy/node-items.ts';
import { signedItem } from '../policy/signed-items.ts';
import type { CallContext, Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { NodeHouse } from './house.ts';
import type { Ask, DeskEars, NodeDesks, NodeFiles, NodeInfo, Nodes, SignedHome } from './ports.ts';
import { NodeSession, offline } from './session.ts';

/** So many further Macs may help at once. */
export const MOST_NODES = 3;

/** What a Mac has to be able to do for each thing that it can help with, all of it or nothing. */
const OPERATIONS: Readonly<Record<Namespace, readonly string[]>> = {
  house: ['house_mark', 'house_start', 'house_stop', 'house_say'],
  files: ['file_folders', 'file_list', 'file_find', 'file_read'],
  desk: [
    ...['desk_lend', 'desk_end', 'desk_sight', 'desk_programs', 'desk_launch', 'desk_act', 'desk_look'],
    ...['desk_unlook', 'desk_freeze', 'desk_input', 'desk_release'],
  ],
  shell: ['desk_lend', 'desk_end', 'shell_start', 'shell_look', 'shell_stop'],
};
/** Until a lane listens nobody looks at anything. */
const DEAF: DeskEars = {
  ...{ frame: () => false, held: () => undefined, over: () => undefined },
  ...{ now: () => null, end: () => Promise.resolve() },
};

type Trust = (deviceId: string, challenge: string) => Promise<JsonObject>;
interface Line {
  session: NodeSession;
  /** What it says that it can do and has switched on. Null: it has not said it yet, so it is not there yet. */
  can: ReadonlySet<Namespace> | null;
}

/** The further Macs: who is there, what each may do, and the way to it. Nothing that is meant for one goes to another. */
export class Registry implements Nodes, SocketHandler {
  readonly isOpen: boolean;
  readonly files: NodeFiles;
  readonly desks: NodeDesks;
  #ears: DeskEars = DEAF;
  readonly #clock: Clock;
  readonly #trust: Trust | undefined;
  readonly #log: () => Logger;
  readonly #store: () => Store;
  readonly #lines = new Map<string, Line>();
  readonly #houses = new Map<string, NodeHouse>();
  readonly #seen = new Map<string, number>();
  readonly #listeners: ((deviceId: string) => void)[] = [];

  constructor(o: {
    trust?: Trust;
    isOpen: boolean;
    /** Whether bots may use one of them for a piece of work (R-730). */
    isLent: boolean;
    clock: Clock;
    log: () => Logger;
    store: () => Store;
  }) {
    this.isOpen = o.isOpen;
    this.#trust = o.trust;
    this.#clock = o.clock;
    this.#log = o.log;
    this.#store = o.store;
    const at = (mac: string): NodeSession => this.#session(mac, 'files');
    this.files = {
      macs: (r) => this.list(r).filter(({ id }) => this.#isSigned(r, id, 'files')),
      folders: async (mac, o?: Ask) => (await at(mac).call('node.file_folders', {}, o)).folders,
      list: async (mac, p, o) => at(mac).call('node.file_list', p, o),
      find: async (mac, p, o) => at(mac).call('node.file_find', p, o),
      read: async (mac, p, o) => at(mac).call('node.file_read', p, o),
    };
    const each = (is: (what: Lending) => boolean): Record<Lending, boolean> => ({
      desk: is('desk'),
      shell: is('shell'),
    });
    const isLent = o.isOpen && o.isLent;
    this.desks = {
      isOpen: isLent,
      may: (r, mac) => each((what) => isLent && this.#isThere(r, mac) && this.#isSigned(r, mac, what)),
      can: (mac) => each((what) => isLent && this.can(mac, what)),
      call: async (mac, what, m, p, o) => this.#session(mac, what).call(m, p, o),
      end: async (mac, lend) => {
        const line = this.#lines.get(mac);
        if (line === undefined || !LENDINGS.some((what) => line.can?.has(what) === true)) return;
        await line.session.call('node.desk_end', { lend });
      },
      hears: (ears) => {
        this.#ears = ears;
      },
    };
  }
  /** What a bot does in that Mac now. */
  lentNow(mac: string): NodeLentNow | null {
    return this.#ears.now(mac);
  }
  endLent(mac: string): Promise<void> {
    return this.#ears.end(mac);
  }

  onChange(fn: (deviceId: string) => void): void {
    this.#listeners.push(fn);
  }
  changed(deviceId: string): void {
    this.#houses.get(deviceId)?.check();
    for (const fn of this.#listeners) {
      try {
        fn(deviceId);
      } catch (e) {
        this.#log().error('nodes.changed', e);
      }
    }
  }

  list(r: Reader): NodeInfo[] {
    if (!this.isOpen) return [];
    return r
      .prepare(
        "SELECT id, name, last_seen_at FROM devices WHERE kind = 'node' AND state = 'enrolled' ORDER BY id LIMIT ?",
      )
      .all([MOST_NODES])
      .map((x) => {
        const id = String(x['id']);
        const seen = Math.max(Number(x['last_seen_at']), this.#seen.get(id) ?? 0);
        return { id, name: String(x['name']), online: this.isOnline(id), lastSeenAt: seen };
      });
  }
  isOnline(deviceId: string): boolean {
    return (this.#lines.get(deviceId)?.can ?? null) !== null;
  }
  can(deviceId: string, what: Namespace): boolean {
    return this.#lines.get(deviceId)?.can?.has(what) === true;
  }

  mayPair(r: Reader, deviceId: string | null): void {
    if (!this.isOpen) throw new XinuError('unsupported', 'a further Mac cannot pair yet');
    const there = this.list(r);
    if (there.length >= MOST_NODES && !there.some(({ id }) => id === deviceId))
      throw new XinuError('conflict', `there are ${MOST_NODES} further Macs already. Remove one first`, {
        reason: 'too_many',
      });
  }

  houseOf(r: Reader, deviceId: string): SignedHome | null {
    if (!this.isOpen || !this.#isThere(r, deviceId)) return null;
    const signed = houseIn(signedItem(r, 'thing_setting', nodeKey(deviceId, 'house')));
    return signed === null ? null : { id: deviceId, ...signed };
  }
  #isSigned(r: Reader, deviceId: string, what: Namespace): boolean {
    if (what === 'house') return this.houseOf(r, deviceId) !== null;
    const value = signedItem(r, 'thing_setting', nodeKey(deviceId, what));
    if (isLending(what)) return mayLendIn(value);
    return value !== undefined && value !== null;
  }
  #isThere(r: Reader, deviceId: string): boolean {
    return (
      r
        .prepare("SELECT 1 FROM devices WHERE id = ? AND kind = 'node' AND state = 'enrolled'")
        .get([deviceId]) !== undefined
    );
  }

  /** The three gates (R-683, point 3), in the order in which the owner can do something about them. */
  #session(deviceId: string, what: Namespace): NodeSession {
    const [isThere, isSigned] = this.#store().readTx((r) => {
      const there = this.isOpen && this.#isThere(r, deviceId);
      return [there, there && this.#isSigned(r, deviceId, what)] as const;
    });
    if (!isThere) throw new XinuError('not_found', 'there is no such Mac');
    if (!isSigned) throw new XinuError('policy_blocked', 'the owner has not allowed that Mac to do this');
    const line = this.#lines.get(deviceId);
    if (line === undefined || line.can === null) throw offline();
    if (!line.can.has(what)) throw new XinuError('permission_missing', 'that Mac does not do this');
    return line.session;
  }

  hostOf(deviceId: string): NodeHouse {
    const there = this.#houses.get(deviceId);
    if (there !== undefined) return there;
    const made = new NodeHouse({
      log: this.#log,
      session: () => (this.can(deviceId, 'house') ? (this.#lines.get(deviceId)?.session ?? null) : null),
      isSigned: (mark) => this.#store().readTx((r) => this.houseOf(r, deviceId))?.mark === mark,
    });
    this.#houses.set(deviceId, made);
    return made;
  }

  open(socket: NodeSocket, { deviceId, kind }: CallContext): void {
    if (!this.isOpen || kind !== 'node') return socket.close(CLOSE.refused);
    // It began anew before the end of its last line was noticed here.
    this.#lines.get(deviceId)?.session.end(CLOSE.shutdown);
    const house = this.hostOf(deviceId);
    const session: NodeSession = new NodeSession({
      ...{ deviceId, socket, clock: this.#clock, log: this.#log() },
      heard: {
        'node.hello': async ({ challenge }) => {
          const approved =
            challenge === undefined || this.#trust === undefined
              ? {}
              : await this.#trust(deviceId, challenge);
          if (this.#lines.get(deviceId) !== line) throw offline();
          void othersFirst().then(() => {
            if (this.#lines.get(deviceId) === line) void this.#ask(deviceId, line);
          });
          return { epoch: this.#store().readTx(epochOf), approved, approvers: [] };
        },
        'node.house_said': (p) => {
          house.said(p);
          return { ok: true };
        },
        'node.house_ended': (p) => {
          house.ended(p);
          return { ok: true };
        },
        'node.house_moved': (p) => {
          if (house.moved(p)) this.changed(deviceId);
          return { ok: true };
        },
        'node.desk_frame': (p) => ({ wanted: this.#ears.frame(deviceId, p) }),
        'node.desk_held': (p) => {
          this.#ears.held(deviceId, p);
          return { ok: true };
        },
        'node.desk_over': (p) => {
          this.#ears.over(deviceId, p);
          return { ok: true };
        },
      },
      onEnd: () => this.#ended(deviceId, line),
    });
    const line: Line = { session, can: null };
    this.#lines.set(deviceId, line);
  }

  /** What it can do now. It says hello once more when a switch of its own has changed. */
  async #ask(deviceId: string, line: Line): Promise<void> {
    let said: NodeCapabilities;
    try {
      said = await line.session.call('node.capabilities', {});
    } catch (e) {
      this.#log().error('node.capabilities', e);
      return line.session.end(CLOSE.refused);
    }
    if (this.#lines.get(deviceId) !== line) return;
    line.can = namespacesIn(said);
    this.#seen.set(deviceId, this.#clock.now());
    const house = this.hostOf(deviceId);
    if (line.can.has('house')) await house.came();
    else house.left();
    this.changed(deviceId);
  }

  #ended(deviceId: string, line: Line): void {
    if (this.#lines.get(deviceId) !== line) return;
    this.#lines.delete(deviceId);
    this.#seen.set(deviceId, this.#clock.now());
    this.#houses.get(deviceId)?.left();
    this.changed(deviceId);
  }

  /** It is a device of the owner no more. Its line ends with a word of the gateway's own. */
  forget(deviceId: string): void {
    this.#lines.get(deviceId)?.session.end(CLOSE.revoked);
    this.#seen.delete(deviceId);
    this.changed(deviceId);
    this.#houses.delete(deviceId);
  }

  refreshApprovals(): void {
    for (const { session } of [...this.#lines.values()]) session.end(CLOSE.shutdown);
  }
  close(): void {
    for (const { session } of [...this.#lines.values()]) session.end(CLOSE.shutdown);
  }
}

/** Only what this version knows, and only with every operation of it. */
function namespacesIn({ namespaces }: NodeCapabilities): ReadonlySet<Namespace> {
  const has = (what: Namespace): boolean =>
    namespaces.some(
      (n) =>
        n.name === what &&
        n.switchOn &&
        n.permission !== 'missing' &&
        OPERATIONS[what].every((o) => n.operations.includes(o)),
    );
  return new Set(NAMESPACES.filter(has));
}
