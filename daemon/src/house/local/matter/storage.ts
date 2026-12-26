import { MemoryStorageDriver, type SupportedStorageTypes, fromJson, toJson } from '@matter/general';
import type { Clock } from '../../../ports.ts';
import { type Found, KeptFile } from '../kept.ts';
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

/**
 * What devices report is written together, once a minute at most: after a crash each of them is asked anyway. What may
 * not be lost, an adding or a removal, is written at once.
 */
const WRITE_MS = 60_000;

const FILE = 'matter.json';
/** The keys for devices that nobody here knows any more, once there are others. They go with the house. */
const LOST_SECRET = 'house.link.lost';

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
  /** Keys whose devices cannot be read. They are kept, and nothing is started with them. */
  #lost: Uint8Array | null = null;
  readonly #spaces = new Map<string, Space>();
  #written = { plain: '', secret: '' };
  #timer: { cancel(): void } | null = null;
  #writing: Promise<void> = Promise.resolve();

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

  static async open(o: { dir: string; secrets: SecretSide; clock: Clock }): Promise<MatterStorage> {
    const s = new MatterStorage(o);
    const secret = await o.secrets.secretRead(FABRIC_SECRET);
    // Without the keys nothing here is of use, so what a file still says is not believed.
    if (secret === null || secret.byteLength === 0) return s;
    const keys = Buffer.from(secret).toString('utf8');
    const { value, found } = s.#file.read((text) => ({ text, spaces: spacesIn(text) }));
    // A device would refuse to be added again with the key that it has, so what is added next gets another one.
    if (value === null) {
      s.#lost = secret;
      s.#found = found === 'whole' && s.#file.hasLost ? 'whole' : 'gone';
      if (s.#found === 'gone') s.#file.setAside();
      return s;
    }
    s.#found = found;
    s.#isKept = true;
    for (const spaces of [value.spaces, spacesIn(keys)])
      for (const [name, contexts] of Object.entries(spaces)) Object.assign(s.space(name).data, contexts);
    s.#written = { plain: found === 'whole' ? value.text : '', secret: keys };
    if (found === 'copy') await s.flush();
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

  /** A device is ours from now on, so all of it is written. */
  async keep(): Promise<void> {
    if (this.#lost !== null) await this.#o.secrets.secretStore(LOST_SECRET, this.#lost);
    this.#lost = null;
    this.#isKept = true;
    await this.flush();
  }

  /** Writes now what has changed. After an adding and a removal nothing may be lost. */
  flush(): Promise<void> {
    this.#timer?.cancel();
    this.#timer = null;
    if (!this.#isKept) return Promise.resolve();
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
    if (this.#file.write(plain)) this.#written.plain = plain;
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

  /** Empties the memory alone. What is kept stays as it was written last. */
  async drop(): Promise<void> {
    this.#timer?.cancel();
    this.#timer = null;
    await this.#writing.catch(() => undefined);
    this.#spaces.clear();
    this.#written = { plain: '', secret: '' };
    this.#isKept = false;
  }

  /** The owner has removed the last device: our keys and all that we knew go. */
  async forget(): Promise<void> {
    await this.drop();
    this.#lost = null;
    const hadLost = this.#file.hasLost;
    this.#file.remove();
    await this.#o.secrets.secretStore(FABRIC_SECRET, new Uint8Array());
    if (hadLost) await this.#o.secrets.secretStore(LOST_SECRET, new Uint8Array());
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

function spacesIn(text: string): Spaces {
  const spaces = fromJson(text) as unknown;
  if (typeof spaces !== 'object' || spaces === null || Array.isArray(spaces))
    throw new TypeError('this is no storage');
  return spaces as Spaces;
}
