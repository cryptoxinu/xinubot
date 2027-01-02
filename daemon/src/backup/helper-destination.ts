import { mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import { type Destination, type Stored, trouble } from './destination.ts';
import { isStoredName, requireStoredName } from './set.ts';

/** `blobs/` in 16 parts, so that the names of many blobs fit into the lines of the channel. */
const PARTS = [...'0123456789abcdef'].map((c) => `blobs/${c}`);

/**
 * The folder that the owner chose in Xinu Host, which alone may read and write it. The daemon hands files over in
 * `backup/outbox/` and gets them in `backup/inbox/`, each under the name it has at the destination.
 */
export class HelperDestination implements Destination {
  readonly #helper: Helper;
  readonly #backup: string;

  constructor(o: { helper: Helper; dataDir: string }) {
    this.#helper = o.helper;
    this.#backup = join(o.dataDir, 'backup');
  }

  stat(): ReturnType<Destination['stat']> {
    return onTime(this.#helper.call('backup.stat', {}));
  }

  async list(prefix: string): ReturnType<Destination['list']> {
    const found = [];
    for (const part of prefix === 'blobs/' ? PARTS : [prefix]) {
      const { files } = await onTime(this.#helper.call('backup.list', { prefix: part }));
      found.push(...files);
    }
    // What we did not write is not ours, whatever Xinu Host says.
    return found.filter((f) => f.name.startsWith(prefix) && isStoredName(f.name));
  }

  async remove(name: string): Promise<void> {
    await onTime(this.#helper.call('backup.remove', { name: requireStoredName(name) }));
  }

  async put(name: string, fromOutbox: string): Promise<Stored> {
    const path = this.#at('outbox', name);
    if (path !== fromOutbox) renameSync(fromOutbox, path);
    try {
      return await onTime(this.#helper.call('backup.put', { name }));
    } finally {
      // The caller takes its file away under the name that it gave.
      if (path !== fromOutbox) renameSync(path, fromOutbox);
    }
  }

  async get(name: string, toInbox: string): Promise<Stored> {
    const path = this.#at('inbox', name);
    const got = await onTime(this.#helper.call('backup.get', { name }));
    try {
      if (path !== toInbox) renameSync(path, toInbox);
    } catch {
      throw new XinuError('tool_failed', 'Xinu Host fetched a file and it is not there');
    }
    return got;
  }

  #at(folder: 'outbox' | 'inbox', name: string): string {
    const path = join(this.#backup, folder, requireStoredName(name));
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    return path;
  }
}

/** A disk that hangs, often behind a question of macOS on the screen of the Mac, is neither away nor damaged. */
async function onTime<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (e) {
    throw e instanceof XinuError && NO_ANSWER.includes(e.code) ? trouble('destination_silent') : e;
  }
}
/** The second one: of a call that may have been carried out. */
const NO_ANSWER: readonly string[] = ['timeout', 'outcome_unknown'];
