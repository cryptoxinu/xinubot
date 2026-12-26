import { closeSync, existsSync, fsyncSync, openSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { MemoryStorageDriver, type SupportedStorageTypes, fromJson, toJson } from '@matter/general';
import type { Clock } from '../../../ports.ts';
import { HouseError, aborted } from '../fault.ts';
import { ownFolder } from '../folder.ts';
import { type Found, KeptFile } from '../kept.ts';
import { FABRIC_SECRET, type SecretSide } from '../../ports.ts';

type Contexts = Record<string, Record<string, SupportedStorageTypes>>;
type Spaces = Record<string, Contexts>;

/**
 * What may lie in a file: what our controller knows of the devices, and what it is itself. All else is a key or could
 * be one, so it goes to the helper; a context that a later version of matter.js adds is a secret until it stands here. Of
 * a device that is what its clusters tell, which are numbers there, and where it is. What the library notes of it for
 * itself has a name, as `icdClient` with the key for a device that sleeps long.
 */
const PLAIN: readonly RegExp[] = [
  /^nodes(\.[^.]+(\.cache|\.endpoints(\.\d+(\.(\d+|commissioning|network))?)?)?)?$/,
  /^events$/,
  /^root(\.(basicInformation|network|controller|descriptor|parts)(\.|$)|$)/,
];
const isPlain = (context: string): boolean => PLAIN.some((p) => p.test(context));

/**
 * What was agreed on with a device for the next conversation. It would be 735 bytes for each, so that 81 devices filled the
 * one item of the Keychain. Without it a device makes one whole handshake after a start (CHANGES 1216).
 */
const isOfOneRun = (context: string, key: string): boolean =>
  /^sessions\.resumption(\.|$)/.test(context) || (context === 'sessions' && key === 'resumptionRecords');
/** The most that one item of the Keychain takes (`Secrets.largest`), and what adding a device may need of it at most. */
export const KEYS_MOST = 65_536;
const KEYS_ROOM = 4_096;

/**
 * What devices report is written together, once a minute at most: after a crash each of them is asked anyway. What may
 * not be lost, an adding or a removal, is written at once.
 */
const WRITE_MS = 60_000;

const FILE = 'matter.json';
/** The keys for devices that nobody here knows any more, once there are others. They go with the house. */
const LOST_SECRET = 'house.link.lost';
/** There from the first step of the forgetting until its last one: whoever finds it finishes that. */
const GOING = 'matter.going';
/** The space of the file in which it stands when each device was last heard. It is none of matter.js. */
const HEARD = 'heard';

/**
 * matter.js's own storage, held in memory: the keys go to the helper by name, the rest to one file in `house/`. What is
 * kept there goes only when the owner removes the last device (`forget`). What could not be read, or not be started with,
 * is not nothing: it stays as it is. An adding that is under way in an empty house is in memory alone, until `keep`.
 */
export class MatterStorage {
  readonly #o: { dir: string; secrets: SecretSide; clock: Clock };
  readonly #file: KeptFile;
  /** How the file was found at the start. `gone`: it can say no device, and the keys for them are not used again. */
  #found: Found = 'whole';
  /** There is something outside this memory that is ours, and it is what this memory holds. */
  #isKept = false;
  #isErased = false;
  /** Keys whose devices cannot be read. They are kept, and nothing is started with them. */
  #lost: Uint8Array | null = null;
  readonly #spaces = new Map<string, Space>();
  #written = { plain: '', secret: '' };
  #timer: { cancel(): void } | null = null;
  #writing: Promise<void> = Promise.resolve();
  /** When each device was last heard. It is written with the rest, and is no reason to write by itself. */
  readonly heard = new Map<string, number>();

  private constructor(o: { dir: string; secrets: SecretSide; clock: Clock }) {
    this.#o = o;
    this.#file = new KeptFile(o.dir, FILE);
  }
  get found(): Found {
    return this.#found;
  }
  get isKept(): boolean {
    return this.#isKept;
  }
  get hasLost(): boolean {
    return this.#lost !== null;
  }
  /** A forgetting that broke off was finished right now. */
  get isErased(): boolean {
    return this.#isErased;
  }

  static async open(
    o: { dir: string; secrets: SecretSide; clock: Clock },
    signal?: AbortSignal,
  ): Promise<MatterStorage> {
    const s = new MatterStorage(o);
    if (existsSync(join(o.dir, GOING))) {
      await MatterStorage.erase(o);
      s.#isErased = true;
      return s;
    }
    // A read can be abandoned. Once a write starts, shutdown waits for it to settle.
    const read = o.secrets.secretRead(FABRIC_SECRET);
    const secret = await (signal === undefined ? read : aborted(signal, read));
    signal?.throwIfAborted();
    // Without the keys nothing here is of use, so what a file still says is not believed.
    if (secret === null || secret.byteLength === 0) return s;
    const keys = Buffer.from(secret).toString('utf8');
    const { value, found } = s.#file.read(spacesIn);
    // A device would refuse to be added again with the key that it has, so what is added next gets another one.
    if (value === null) {
      s.#lost = withoutConversations(keys) ?? secret;
      // An older build kept in it what it had agreed on with each device. When that cannot be written now, it goes later.
      if (!Buffer.from(secret).equals(s.#lost))
        await o.secrets.secretStore(FABRIC_SECRET, s.#lost).catch(() => undefined);
      signal?.throwIfAborted();
      s.#found = found === 'whole' && s.#file.hasLost ? 'whole' : 'gone';
      if (s.#found === 'gone') s.#file.setAside();
      return s;
    }
    s.#found = found;
    s.#isKept = true;
    const [kept, secrets] = [spacesIn(keys), withoutRuns(spacesIn(keys))];
    const { [HEARD]: heard, ...plain } = value;
    for (const [id, at] of Object.entries(heard?.['nodes'] ?? {}))
      if (typeof at === 'number') s.heard.set(id, at);
    for (const spaces of [plain, secrets])
      for (const [name, contexts] of Object.entries(spaces)) Object.assign(s.space(name).data, contexts);
    s.#written = { plain: found === 'whole' ? textOf(plain) : '', secret: keys };
    const isAllPlain = Object.values(plain).every((contexts) => Object.keys(contexts).every(isPlain));
    if (found === 'copy') await s.flush();
    // An older build kept more of each device, there or in the file. What cannot be written now is written later.
    else if (!isAllPlain || !isDeepStrictEqual(kept, secrets)) await s.flush().catch(() => s.#later());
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

  /** Throws while there is no room for the keys of so many more devices. Asked before anything is said to them. */
  needRoom(devices: number): void {
    if (Buffer.byteLength(this.#secret()) > KEYS_MOST - KEYS_ROOM * devices) throw new HouseError('full');
  }
  #secret = (): string => textOf(this.#spacesOf((context) => !isPlain(context)));

  /** A device is ours from now on, so all of it is written. */
  async keep(): Promise<void> {
    if (this.#lost !== null) await this.#o.secrets.secretStore(LOST_SECRET, this.#lost);
    this.#lost = null;
    const wasKept = this.#isKept;
    this.#isKept = true;
    try {
      await this.flush();
    } catch (e) {
      this.#isKept = wasKept;
      throw e;
    }
  }

  /** Writes now what has changed. After an adding and a removal nothing may be lost. */
  flush(isLast = false): Promise<void> {
    this.#timer?.cancel();
    this.#timer = null;
    if (!this.#isKept) return Promise.resolve();
    this.#writing = this.#writing.catch(() => undefined).then(() => this.#write(isLast));
    return this.#writing;
  }

  async #write(isLast: boolean): Promise<void> {
    const secret = this.#secret();
    if (secret !== this.#written.secret) {
      // Refused here, so that what lies there stays as it is.
      if (Buffer.byteLength(secret) > KEYS_MOST) throw new HouseError('full');
      await this.#o.secrets.secretStore(FABRIC_SECRET, Buffer.from(secret));
      this.#written.secret = secret;
    }
    const plain = this.#spacesOf(isPlain);
    const text = textOf(plain);
    if (text === this.#written.plain && !isLast) return;
    const heard = { [HEARD]: { nodes: Object.fromEntries(this.heard) } };
    if (!this.#file.write(textOf({ ...plain, ...heard }))) throw new Error('the folder of the house is gone');
    this.#written.plain = text;
  }

  #spacesOf = (wanted: (context: string) => boolean): Spaces =>
    Object.fromEntries(
      [...this.#spaces].map(([name, { data }]) => [
        name,
        withoutRun(Object.fromEntries(Object.entries(data).filter(([context]) => wanted(context)))),
      ]),
    );

  /** Writes all of it, also when nothing is another but the time at which a device was heard. */
  async close(): Promise<void> {
    await this.flush(true);
  }

  /** Empties the memory alone. What is kept stays as it was written last. */
  async drop(): Promise<void> {
    this.#timer?.cancel();
    this.#timer = null;
    await this.#writing.catch(() => undefined);
    this.#spaces.clear();
    this.heard.clear();
    this.#written = { plain: '', secret: '' };
    this.#isKept = false;
  }

  /**
   * The owner has removed the last device: our keys and all that we knew go, also what cannot be read. It is asked for
   * again until it is done: until then the mark of it stays, and nothing of what is left is ever started with.
   */
  static async erase({ dir, secrets }: { dir: string; secrets: SecretSide }): Promise<void> {
    const mark = join(dir, GOING);
    if (ownFolder(dir)) syncOf(mark);
    for (const name of [FABRIC_SECRET, LOST_SECRET]) await secrets.secretStore(name, new Uint8Array());
    new KeptFile(dir, FILE).remove();
    rmSync(mark, { force: true });
  }
}
/** An empty file that is on the disk when this returns. */
function syncOf(path: string): void {
  const file = openSync(path, 'w', 0o600);
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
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

/** All but what holds for one run of the program. */
const withoutRun = (contexts: Contexts): Contexts =>
  Object.fromEntries(
    Object.entries(contexts).flatMap(([context, held]) => {
      const kept = Object.entries(held).filter(([key]) => !isOfOneRun(context, key));
      return kept.length === 0 && Object.keys(held).length > 0 ? [] : [[context, Object.fromEntries(kept)]];
    }),
  );
const textOf = (spaces: Spaces): string => toJson(spaces as SupportedStorageTypes);
const withoutRuns = (spaces: Spaces): Spaces =>
  Object.fromEntries(Object.entries(spaces).map(([name, contexts]) => [name, withoutRun(contexts)]));

/** The keys alone. Null: they cannot be read, and are kept as they are. */
function withoutConversations(keys: string): Buffer | null {
  try {
    return Buffer.from(textOf(withoutRuns(spacesIn(keys))));
  } catch {
    return null;
  }
}

function spacesIn(text: string): Spaces {
  const spaces = fromJson(text) as unknown;
  if (typeof spaces !== 'object' || spaces === null || Array.isArray(spaces))
    throw new TypeError('this is no storage');
  return spaces as Spaces;
}
