import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type {
  VaultEnvelope,
  VaultField,
  VaultKnown,
  VaultPutBackParams,
  VaultSealItem,
  VaultSealMoreParams,
  VaultSealParams,
  VaultSealed,
  VaultSettleParams,
  VaultSettled,
  VaultWrap,
} from '@xinu/proto';

function lock(key: Buffer, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}
function unlock(key: Buffer, text: string): string {
  const all = Buffer.from(text, 'base64url');
  const d = createDecipheriv('aes-256-gcm', key, all.subarray(0, 12));
  d.setAuthTag(all.subarray(-16));
  return Buffer.concat([d.update(all.subarray(12, -16)), d.final()]).toString('utf8');
}
const wrap = (key: Buffer, to: Buffer, name: string): VaultWrap => ({
  ...{ key: name, encapsulated: 'none' },
  sealed: lock(to, key.toString('base64url')),
});

const MOST_GUESSES = 20;

/** Thrown for an answer that names a code. */
export class VaultRefusal extends Error {
  readonly code = 'needs_device';
}

/** The vault of Xinu Host as `Seal.swift` has it, with keys that live in the test: nothing it gives holds a value. */
export class FakeVault {
  readonly #host: Buffer;
  installation: string;
  /** Comparisons with each item. The real one forgets them after an hour. */
  readonly #guesses = new Map<string, number>();
  /** Set once the vault is set up. */
  owner: Buffer | null = null;
  readonly #undo = new Map<string, { key: Buffer; opened: Map<string, string> }>();
  seals = 0;
  forgets: string[] = [];

  /** With the key and the name of one that was there before, it opens what that one sealed. */
  constructor(before: { host?: Buffer; installation?: string } = {}) {
    this.#host = before.host ?? randomBytes(32);
    this.installation = before.installation ?? randomBytes(16).toString('base64url');
  }

  /** Xinu Host was started again: what it held in memory is gone. */
  restart(): void {
    this.#undo.clear();
    this.#guesses.clear();
  }

  seal({ space, items }: VaultSealParams): { items: VaultSealed[] } {
    this.seals += 1;
    return { items: items.map((g) => this.#seal(g, space)) };
  }

  #seal(g: VaultSealItem, space: string): VaultSealed {
    const opened = g.known.flatMap((k) =>
      k.hostWrap === undefined || k.envelope.installation !== this.installation
        ? []
        : [{ k, ...this.#open(k.envelope, k.hostWrap) }],
    );
    const has = (fields: VaultField[], one: VaultField): boolean =>
      fields.some((f) => f.name === one.name && f.value === one.value);
    const main = g.fields.find((f) => f.secret) ?? g.fields[0]!;
    const ends = g.fields.find((f) => f.ending === true && f.value.length >= 8);
    const ending = ends === undefined ? {} : { ending: ends.value.slice(-4) };
    const equal = opened.find((o) => this.#mayGuess(o.k.envelope.item) && has(o.fields, main));
    if (equal !== undefined && g.fields.every((f) => has(equal.fields, f))) {
      const { item, version } = equal.k.envelope;
      this.#hold(item, version, equal.key);
      return { item, version, how: 'same', ...ending, ...this.#words(g, equal.key) };
    }
    const next = equal ?? opened.find((o) => o.k.named);
    if (next !== undefined) {
      const fields = [
        ...next.fields.map((f) => g.fields.find((x) => x.name === f.name) ?? f),
        ...g.fields.filter((f) => !next.fields.some((x) => x.name === f.name)),
      ];
      return { ...this.#write(g, next.k, fields, space, 'version'), ...ending };
    }
    const closed = g.known.find((k) => k.hostWrap === undefined);
    if (closed !== undefined) return { ...this.#write(g, closed, g.fields, space, 'pending'), ...ending };
    return { ...this.#write(g, null, g.fields, space, 'new'), ...ending };
  }

  #mayGuess(item: string): boolean {
    const n = this.#guesses.get(item) ?? 0;
    if (n < MOST_GUESSES) this.#guesses.set(item, n + 1);
    return n < MOST_GUESSES;
  }

  #write(
    g: VaultSealItem,
    of: VaultKnown | null,
    fields: VaultField[],
    space: string,
    how: VaultSealed['how'],
  ): VaultSealed {
    const key = randomBytes(32);
    const [item, version] = [of?.envelope.item ?? g.item, (of?.newest ?? 0) + 1];
    const envelope: VaultEnvelope = {
      ...{ v: 1, installation: this.installation, item, version, space, kind: g.kind },
      fields: fields.map(({ name, secret }) => ({ name, secret })),
      sealed: lock(key, JSON.stringify(fields)),
      ...(g.held === true ? { held: true } : {}),
      ...(this.owner === null ? {} : { owner: wrap(key, this.owner, 'owner') }),
    };
    this.#hold(item, version, key);
    return {
      ...{ item, version, how, envelope, ...this.#words(g, key) },
      ...(this.owner === null || g.held === true ? { hostWrap: wrap(key, this.#host, 'host') } : {}),
    };
  }

  /** The owner's words for the value, here and in each other message that says it. */
  #words({ said, elsewhere = [] }: VaultSealItem, key: Buffer): Pick<VaultSealed, 'said' | 'elsewhere'> {
    const [own, ...others] = [said, ...elsewhere].map((words) => lock(key, JSON.stringify(words)));
    return { said: own!, ...(others.length === 0 ? {} : { elsewhere: others }) };
  }

  sealMore({ item, version, elsewhere }: VaultSealMoreParams): { elsewhere: string[] } {
    const held = this.#undo.get(`${item} ${version}`);
    if (held === undefined) throw new VaultRefusal('it is too late');
    return { elsewhere: elsewhere.map((words) => lock(held.key, JSON.stringify(words))) };
  }

  #hold(item: string, version: number, key: Buffer): void {
    const name = `${item} ${version}`;
    if (!this.#undo.has(name)) this.#undo.set(name, { key, opened: new Map() });
  }
  #open(e: VaultEnvelope, by: VaultWrap): { key: Buffer; fields: VaultField[] } {
    const key = Buffer.from(unlock(this.#host, by.sealed), 'base64url');
    return { key, fields: JSON.parse(unlock(key, e.sealed)) as VaultField[] };
  }
  /** What an envelope holds, as the device of the owner or, with its wrap, the Mac opens it. */
  read(e: VaultEnvelope, hostWrap?: VaultWrap): Record<string, string> {
    let key: Buffer;
    if (hostWrap !== undefined) ({ key } = this.#open(e, hostWrap));
    else {
      if (this.owner === null || e.owner === undefined) throw new Error('nobody here opens this');
      key = Buffer.from(unlock(this.owner, e.owner.sealed), 'base64url');
    }
    const fields = JSON.parse(unlock(key, e.sealed)) as VaultField[];
    return Object.fromEntries(fields.map((f) => [f.name, f.value]));
  }

  putBack({ op, envelope, said, hostWrap }: VaultPutBackParams): { said: string[] } {
    // What nobody has read is the owner's at any time.
    if (envelope.held === true && hostWrap !== undefined) {
      if (envelope.installation !== this.installation) throw new VaultRefusal('another Mac has sealed it');
      return { said: JSON.parse(unlock(this.#open(envelope, hostWrap).key, said)) as string[] };
    }
    const held = this.#undo.get(`${envelope.item} ${envelope.version}`);
    const by = held?.opened.get(said);
    if (held === undefined || (by !== undefined && by !== op)) throw new VaultRefusal('it is too late');
    held.opened.set(said, op);
    return { said: JSON.parse(unlock(held.key, said)) as string[] };
  }

  forget(item: string): { ok: boolean } {
    this.forgets.push(item);
    for (const name of this.#undo.keys()) if (name.startsWith(`${item} `)) this.#undo.delete(name);
    return { ok: true };
  }

  settle({ items }: VaultSettleParams): { items: VaultSettled[] } {
    const { owner } = this;
    if (owner === null) throw new VaultRefusal('there is no key of the owner');
    return {
      items: items.map(({ envelope, hostWrap, said }) => {
        const { item, version } = envelope;
        if (envelope.installation !== this.installation) return { item, version };
        const old = this.#open(envelope, hostWrap);
        const key = randomBytes(32);
        const name = `${envelope.item} ${envelope.version}`;
        if (this.#undo.delete(name)) this.#hold(envelope.item, envelope.version, key);
        return {
          ...{ item, version },
          envelope: {
            ...envelope,
            ...{ sealed: lock(key, JSON.stringify(old.fields)), owner: wrap(key, owner, 'owner') },
          },
          said: said.map((s) => lock(key, unlock(old.key, s))),
        };
      }),
    };
  }
}
