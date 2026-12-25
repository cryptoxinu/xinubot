import type { Destination, Stored } from '../../src/backup/destination.ts';
import { trouble } from '../../src/backup/destination.ts';
import { FolderDestination } from '../../src/backup/folder-destination.ts';

/** A folder that a test pulls out, fills up, holds or changes. */
export class FakeDestination implements Destination {
  readonly folder: FolderDestination;
  readonly root: string;
  /** Every call that changed something, as `put blobs/...`. */
  readonly calls: string[] = [];
  present = true;
  freeBytes: number | null = null;
  sameVolumeAsData = false;
  /** Runs before each put; what it throws is the answer. */
  before: ((name: string) => Promise<void> | void) | null = null;
  /** The same before each get. */
  beforeGet: ((name: string) => void) | null = null;

  constructor(root: string, dataDir: string) {
    this.root = root;
    this.folder = new FolderDestination({ root, dataDir });
  }

  stat(): ReturnType<Destination['stat']> {
    const { present, freeBytes, sameVolumeAsData } = this;
    return Promise.resolve({ present, freeBytes, sameVolumeAsData });
  }
  async list(prefix: string): ReturnType<Destination['list']> {
    this.#here();
    return this.folder.list(prefix);
  }
  async remove(name: string): Promise<void> {
    this.#here();
    this.calls.push(`remove ${name}`);
    await this.folder.remove(name);
  }
  async put(name: string, from: string): Promise<Stored> {
    this.#here();
    await this.before?.(name);
    this.calls.push(`put ${name}`);
    return this.folder.put(name, from);
  }
  async get(name: string, to: string): Promise<Stored> {
    this.#here();
    this.beforeGet?.(name);
    return this.folder.get(name, to);
  }
  #here(): void {
    if (!this.present) throw trouble('destination_missing');
  }
}
