import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceId, HouseLinkId, PartId } from '@xinu/proto';
import { idMaker } from '../../ids.ts';
import type { Clock } from '../../ports.ts';
import { ownFolder } from './folder.ts';

interface Known {
  link?: HouseLinkId;
  /** By what the driver calls a device: a node, or a child of a bridge. */
  devices: Record<string, DeviceId>;
  parts: Record<string, PartId>;
}

/**
 * The ids of links, devices and parts, by what their driver calls them. A driver's own word for a thing never leaves
 * this program; the id does, and it stays the same over every restart. The file holds no key and no address.
 */
export class Things {
  readonly #path: string;
  readonly #dir: string;
  readonly #newId: ReturnType<typeof idMaker>;
  readonly #known: Record<string, Known>;

  constructor(o: { dir: string; clock: Clock }) {
    this.#dir = o.dir;
    this.#path = join(o.dir, 'things.json');
    this.#newId = idMaker(o.clock);
    this.#known = read(this.#path);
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
  /** A bridge is a link by itself. */
  isBridge = (owner: string): boolean => this.#known[owner]?.link !== undefined;
  /** A thing that is removed and added again is a new one. */
  forget(owner: string): void {
    if (this.#known[owner] === undefined) return;
    delete this.#known[owner];
    this.#save();
  }

  #save(): void {
    if (!ownFolder(this.#dir)) return;
    writeFileSync(`${this.#path}.new`, JSON.stringify(this.#known), { mode: 0o600 });
    renameSync(`${this.#path}.new`, this.#path);
  }
}

function read(path: string): Record<string, Known> {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, Known>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }
}
