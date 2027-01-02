import type { DeviceId, HouseLinkId, PartId } from '@xinu/proto';
import { idMaker } from '../../ids.ts';
import type { Clock } from '../../ports.ts';
import { type Found, KeptFile } from './kept.ts';

interface Known {
  link?: HouseLinkId;
  /** By what the driver calls a device: a node, or a child of a bridge. */
  devices: Record<string, DeviceId>;
  parts: Record<string, PartId>;
  /** The hour in which it was last told to do something. */
  used?: number;
}
/** Nobody needs it closer to know who comes first after a start, and each writing goes to the disk. */
const USED_MS = 3_600_000;

/**
 * The ids of links, devices and parts, by what their driver calls them. A driver's own word for a thing never leaves
 * this program; the id does, and it stays the same over every restart. The file holds no key and no address.
 */
export class Things {
  readonly #file: KeptFile;
  readonly #newId: ReturnType<typeof idMaker>;
  readonly #clock: Clock;
  /** How the file was found at the start. */
  readonly found: Found;
  #known: Record<string, Known>;

  constructor(o: { dir: string; clock: Clock }) {
    this.#file = new KeptFile(o.dir, 'things.json');
    this.#newId = idMaker(o.clock);
    this.#clock = o.clock;
    const { value, found } = this.#file.read(knownIn);
    this.#known = value ?? {};
    this.found = found;
    // Said once: from here on it is whole again.
    if (found === 'copy') this.#save();
    else if (found === 'gone') this.clear();
  }

  #of(owner: string): Known {
    return (this.#known[owner] ??= { devices: {}, parts: {} });
  }
  link(owner: string): HouseLinkId {
    const known = this.#of(owner);
    if (known.link === undefined) {
      known.link = this.#newId('hl');
      this.#save();
    }
    return known.link;
  }
  device(owner: string, name: string): DeviceId {
    const { devices } = this.#of(owner);
    if (devices[name] === undefined) {
      devices[name] = this.#newId('dev');
      this.#save();
    }
    return devices[name];
  }
  part(owner: string, name: string): PartId {
    const { parts } = this.#of(owner);
    if (parts[name] === undefined) {
      parts[name] = this.#newId('prt');
      this.#save();
    }
    return parts[name];
  }
  /** Whether this id was given to the owner's link or to a device of it. */
  holds(owner: string, id: string): boolean {
    const known = this.#known[owner];
    return known !== undefined && (known.link === id || Object.values<string>(known.devices).includes(id));
  }
  /** Whose id it is. */
  owners = (id: string): string[] => Object.keys(this.#known).filter((owner) => this.holds(owner, id));
  get all(): string[] {
    return Object.keys(this.#known);
  }
  /** A bridge is a link by itself. */
  isBridge = (owner: string): boolean => this.#known[owner]?.link !== undefined;
  used(owner: string): void {
    const known = this.#known[owner];
    const hour = Math.floor(this.#clock.now() / USED_MS) * USED_MS;
    if (known === undefined || known.used === hour) return;
    known.used = hour;
    this.#save();
  }
  usedAt = (owner: string): number => this.#known[owner]?.used ?? 0;
  /** A thing that is removed and added again is a new one. */
  forget(owner: string): void {
    if (this.#known[owner] === undefined) return;
    delete this.#known[owner];
    this.#save();
  }

  /** Nothing that was held is held any more. A device that comes back is another one. */
  clear(): void {
    this.#known = {};
    this.#file.remove();
  }

  #save(): void {
    if (Object.keys(this.#known).length === 0) this.#file.remove();
    else this.#file.write(JSON.stringify(this.#known));
  }
}

function knownIn(text: string): Record<string, Known> {
  const known = JSON.parse(text) as Record<string, Known> | null;
  if (typeof known !== 'object' || known === null || Array.isArray(known))
    throw new TypeError('this is no list of things');
  return known;
}
