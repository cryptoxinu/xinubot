import type { HouseAsk, HouseCandidate, HouseElsewhere, HousePart } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { NewId } from '../../ids.ts';
import type { Logger } from '../../log.ts';
import type { Nodes } from '../../nodes/ports.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { Acts, Cause, Far, Started, Target } from '../acts.ts';
import { readPart } from '../rows.ts';
import { FarHouse, dropHome } from './house.ts';
import { Waiting } from './waiting.ts';
import { isHomeElsewhere } from './where.ts';

export interface HomesOptions {
  /** The further Macs. Null: that part is not here, and there is one house. */
  nodes: () => Nodes | null;
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  newId: NewId;
  acts: Acts;
  notice: (t: Tx, line: string, parts: string[], ask?: HouseAsk) => string | null;
  say: (...parts: (string | null)[]) => void;
  onRooms: (t: Tx) => void;
  onAdded: (t: Tx) => void;
  onPlaced: () => void;
}

/** The houses of the owner in which another Mac of theirs stands, beside the one of the server (L92g, R-683). */
export class Homes {
  readonly #o: HomesOptions;
  readonly #waiting: Waiting;
  readonly #all = new Map<string, FarHouse>();
  #hasBegun = false;

  constructor(o: HomesOptions) {
    this.#o = o;
    const { clock, log, store, acts, notice } = o;
    const nameOf = (r: Reader, home: string): string => this.#all.get(home)?.nameIn(r) ?? 'Another house';
    this.#waiting = new Waiting({
      clock,
      log,
      store,
      acts,
      nameOf,
      notice,
      allowed: (r, id) => (o.nodes()?.houseOf(r, id) ?? null) !== null,
    });
  }

  async begin(): Promise<void> {
    this.#hasBegun = true;
    const { store, nodes } = this.#o;
    const there = nodes();
    if (there === null || !there.isOpen) return;
    store().tx((t) => this.#waiting.recover(t));
    const ids = store().readTx((r) => there.list(r).filter(({ id }) => this.#isKnown(r, there, id)));
    await Promise.all(ids.map(({ id }) => this.#house(there, id).begin()));
  }
  async end(): Promise<void> {
    this.#hasBegun = false;
    this.#waiting.end();
    await Promise.all([...this.#all.values()].map((h) => h.end()));
  }
  /** One that was signed once stays known: its things are there, and say why they cannot be reached. */
  #isKnown = (r: Reader, nodes: Nodes, id: string): boolean =>
    nodes.houseOf(r, id) !== null || isHomeElsewhere(r, id);

  /** That Mac came or went, or the owner has signed something else for it. */
  changed(id: string): void {
    const nodes = this.#o.nodes();
    if (!this.#hasBegun || nodes === null) return;
    this.#o.store().tx((t) => this.#waiting.check(t, id));
    const isKnown = this.#o.store().readTx((r) => this.#isKnown(r, nodes, id));
    const there = this.#all.get(id);
    if (!isKnown) {
      if (there === undefined) return;
      this.#all.delete(id);
      void there.end();
    } else if (there === undefined) void this.#house(nodes, id).begin();
    else {
      if (there.keeper.place !== 'here') this.#waiting.left(id);
      void there.keeper.settle();
    }
    this.#o.say(null);
    this.#o.onPlaced();
  }

  #house(nodes: Nodes, id: string): FarHouse {
    const there = this.#all.get(id);
    if (there !== undefined) return there;
    const { clock, log, store, newId, acts, notice, say, onRooms, onAdded, onPlaced } = this.#o;
    const made = new FarHouse({
      ...{ id, clock, log, store, newId, acts, notice, say, onRooms, onAdded, onPlaced },
      host: nodes.hostOf(id),
      signed: (r) => nodes.houseOf(r, id),
      onUp: () => this.#waiting.back(id),
      onWord: () => queueMicrotask(() => this.#waiting.heard(id)),
    });
    this.#all.set(id, made);
    return made;
  }

  /** The house elsewhere with this id. Throws: there is none. */
  of(id: string): FarHouse {
    const there = this.#all.get(id);
    if (there === undefined) throw new XinuError('not_found', 'there is no such house');
    return there;
  }
  find = (id: string | undefined): FarHouse | undefined => (id === undefined ? undefined : this.#all.get(id));
  far = (r: Reader, id: string): Far | undefined => this.#all.get(id)?.far(r);

  views = (r: Reader, parts: readonly HousePart[]): HouseElsewhere[] =>
    [...this.#all.values()].map((h) =>
      h.view(
        r,
        parts.filter((p) => p.home === h.id),
      ),
    );
  candidates = (r: Reader): HouseCandidate[] => [...this.#all.values()].flatMap((h) => h.candidates(r));

  deferGuarded(t: Tx, home: string, target: Target, cause: Cause): string | null {
    this.#waiting.replace(t, target);
    return this.#waiting.put(t, home, target, cause);
  }

  /** What the owner asked of a thing whose Mac is away waits for it, and the answer says so (R-683, point 7). */
  waits(t: Tx, { steps }: Started, cause: Cause): void {
    for (const { target, outcome } of steps) {
      if (!cause.startsWith('you:') || outcome?.result === 'replaced') continue;
      const home = readPart(t, target.part)?.home;
      const house = this.find(home);
      if (home === undefined || house === undefined) continue;
      this.#waiting.replace(t, target);
      if (outcome?.result !== 'away') continue;
      const words = this.#waiting.put(t, home, target, cause);
      if (words !== null) outcome.words = words;
    }
  }

  /** The owner has removed this device. When it is a Mac in a house, that house goes with all that is known of it. */
  revoked(t: Tx, device: string): void {
    this.#waiting.forget(t, device);
    t.prepare('DELETE FROM house_whereabouts WHERE device_id = ?').run([device]);
    // By its row, for the house may not have begun yet.
    if (isHomeElsewhere(t, device)) dropHome(t, device, this.#o);
  }
  sweep(t: Tx): void {
    this.#waiting.sweep(t);
    t.prepare('DELETE FROM house_whereabouts WHERE at < ?').run([
      this.#o.clock.now() - 30 * 24 * 60 * 60_000,
    ]);
  }
}
