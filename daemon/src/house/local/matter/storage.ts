import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryStorageDriver, type SupportedStorageTypes, fromJson, toJson } from '@matter/general';
import type { Clock } from '../../../ports.ts';
import { ownFolder } from '../folder.ts';
import { FABRIC_SECRET, type SecretSide } from '../../ports.ts';

type Contexts = Record<string, Record<string, SupportedStorageTypes>>;
type Spaces = Record<string, Contexts>;

/**
 * What may lie in a file: what our controller knows of the devices, and what it is itself. All else is a key or could
 * be one, so it goes to the helper; a context that a later version of matter.js adds is a secret until it stands here.
 */
const isPlain = (context: string): boolean =>
  /^(nodes(\.|$)|events$)/.test(context) ||
  /^root(\.(basicInformation|network|controller|descriptor|parts)(\.|$)|$)/.test(context);

/** Changes that come together are written together, and a report of a lamp does not write to the disk each time. */
const WRITE_MS = 5_000;

const FILE = 'matter.json';

/** matter.js's own storage, held in memory: the keys go to the helper by name, the rest to one file in `house/`. */
export class MatterStorage {
  readonly #o: { dir: string; secrets: SecretSide; clock: Clock };
  readonly #spaces = new Map<string, Space>();
  #written = { plain: '', secret: '' };
  #timer: { cancel(): void } | null = null;
  #writing: Promise<void> = Promise.resolve();

  private constructor(o: { dir: string; secrets: SecretSide; clock: Clock }) {
    this.#o = o;
  }

  static async open(o: { dir: string; secrets: SecretSide; clock: Clock }): Promise<MatterStorage> {
    const s = new MatterStorage(o);
    const secret = await o.secrets.secretRead(FABRIC_SECRET);
    // Without the keys nothing here is of use, so what a file still says is not believed.
    if (secret === null || secret.byteLength === 0) return s;
    const keys = Buffer.from(secret).toString('utf8');
    const plain = readOr(join(o.dir, FILE), '{}');
    for (const text of [plain, keys])
      for (const [name, contexts] of Object.entries(fromJson(text) as unknown as Spaces))
        Object.assign(s.space(name).data, contexts);
    s.#written = { plain, secret: keys };
    return s;
  }

  space(name: string): Space {
    const found = this.#spaces.get(name) ?? new Space(() => this.#later());
    this.#spaces.set(name, found);
    return found;
  }

  #later(): void {
    this.#timer ??= this.#o.clock.setTimer(WRITE_MS, () => void this.flush().catch(() => undefined));
  }

  /** Writes now what has changed. After an adding and a removal nothing may be lost. */
  flush(): Promise<void> {
    this.#timer?.cancel();
    this.#timer = null;
    this.#writing = this.#writing.catch(() => undefined).then(() => this.#write());
    return this.#writing;
  }

  async #write(): Promise<void> {
    const secret = this.#part((context) => !isPlain(context));
    if (secret !== this.#written.secret) {
      await this.#o.secrets.secretStore(FABRIC_SECRET, Buffer.from(secret));
      this.#written.secret = secret;
    }
    const plain = this.#part(isPlain);
    if (plain === this.#written.plain) return;
    if (!ownFolder(this.#o.dir)) return;
    const path = join(this.#o.dir, FILE);
    writeFileSync(`${path}.new`, plain, { mode: 0o600 });
    renameSync(`${path}.new`, path);
    this.#written.plain = plain;
  }

  #part(wanted: (context: string) => boolean): string {
    const spaces = [...this.#spaces].map(([name, space]) => [
      name,
      Object.fromEntries(Object.entries(space.data).filter(([context]) => wanted(context))),
    ]);
    return toJson(Object.fromEntries(spaces) as SupportedStorageTypes);
  }

  async close(): Promise<void> {
    await this.flush();
  }

  /** Our controller is with no device any more: its keys and all that it knew go. */
  async forget(): Promise<void> {
    this.#timer?.cancel();
    this.#timer = null;
    await this.#writing.catch(() => undefined);
    this.#spaces.clear();
    // What nothing is written as: else the end of the program would write it.
    this.#written = { plain: '{}', secret: '{}' };
    rmSync(join(this.#o.dir, FILE), { force: true });
    await this.#o.secrets.secretStore(FABRIC_SECRET, new Uint8Array());
  }
}

/** One namespace of matter.js. */
class Space extends MemoryStorageDriver {
  readonly #changed: () => void;

  constructor(changed: () => void) {
    super({});
    this.#changed = changed;
    this.initialize();
  }

  override set(
    contexts: string[],
    keyOrValues: string | Record<string, SupportedStorageTypes>,
    value?: SupportedStorageTypes,
  ): void {
    super.set(contexts, keyOrValues, value);
    this.#changed();
  }
  override delete(contexts: string[], key: string): void {
    super.delete(contexts, key);
    this.#changed();
  }
  override clearAll(contexts: string[]): void {
    super.clearAll(contexts);
    this.#changed();
  }
  /** matter.js closes it with its node, and the same node may be opened again. */
  override close(): Promise<void> {
    return Promise.resolve();
  }
}

function readOr(path: string, otherwise: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return otherwise;
    throw e;
  }
}
