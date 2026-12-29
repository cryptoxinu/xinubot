import { randomBytes } from 'node:crypto';
import type {
  OwnerBody,
  OwnerSigned,
  VaultAsk,
  VaultChoice,
  VaultChooseParams,
  VaultChooseResult,
  VaultEnvelope,
  VaultField,
  VaultKeysParams,
  VaultKeysResult,
  VaultKnown,
  VaultLetInParams,
  VaultLetInResult,
  VaultPutBackParams,
  VaultSealItem,
  VaultSealMoreParams,
  VaultSealParams,
  VaultSealed,
  VaultSettleParams,
  VaultSettled,
  VaultSignedScope,
  VaultWrap,
} from '@xinu/proto';
import { keyIdOf, newKey } from '@xinu/proto/keys';
import { canonicalJson, verifySignature } from '@xinu/proto/signing';
import { VaultRefusal } from './fake-refusal.ts';
import { FakeReleases } from './fake-release.ts';
import { PairOfKeys, lock, sealFor, unlock } from './vault-keys.ts';

/** The key of a version for one recipient, and the same as one text. */
export function wrapOf(text: string, pub: string): VaultWrap {
  const [encapsulated = '', sealed = ''] = text.split('.');
  return { key: keyIdOf(pub), encapsulated, sealed };
}
export const textOf = (w: VaultWrap | undefined): string => `${w?.encapsulated ?? ''}.${w?.sealed ?? ''}`;
const wrap = (key: Buffer, pub: string): VaultWrap => wrapOf(sealFor(pub, key.toString('base64url')), pub);
/** The name of the vault that made it is bound in, as the header of the real one is. */
const sealedText = (installation: string, fields: VaultField[]): string =>
  JSON.stringify({ installation, fields });
function fieldsIn(e: VaultEnvelope, key: Buffer): VaultField[] {
  const held = JSON.parse(unlock(key, e.sealed)) as { installation: string; fields: VaultField[] };
  if (held.installation !== e.installation) throw new VaultRefusal('it is of another vault');
  return held.fields;
}
function withoutPaper(e: VaultEnvelope): VaultEnvelope {
  const its = { ...e };
  delete its.recovery;
  return its;
}
const RANK = { never: 0, ask: 1, always: 2 } as const;

const MOST_GUESSES = 20;

export { VaultRefusal } from './fake-refusal.ts';

const titled = (title: string | undefined): { title?: string } => (title === undefined ? {} : { title });

/** The vault of Xinu Host as `Seal.swift` has it, with keys that live in the test: nothing it gives holds a value. */
export class FakeVault {
  #host: PairOfKeys;
  installation: string;
  /** Comparisons with each item. The real one forgets them after an hour. */
  readonly #guesses = new Map<string, number>();
  /** The public half of the owner's key, once the vault is set up. */
  ownerPub: string | null = null;
  /** Checks who signed, as the real one does with its own keys. */
  verify: (s: OwnerSigned) => OwnerBody = (s) => JSON.parse(s.body) as OwnerBody;
  readonly chosen = new Map<string, { choice: VaultChoice; count: number; body?: string; isGone?: true }>();
  readonly #used = new Set<string>();
  readonly #undo = new Map<string, { key: Buffer; opened: Map<string, string> }>();
  seals = 0;
  forgets: string[] = [];

  /** With the key and the name of one that was there before, it opens what that one sealed. */
  constructor(before: { host?: PairOfKeys; installation?: string } = {}) {
    this.#host = before.host ?? new PairOfKeys();
    this.installation = before.installation ?? randomBytes(16).toString('base64url');
  }

  /** Xinu Host was started again: what it held in memory is gone. */
  restart(): void {
    this.releases.restart();
    this.#undo.clear();
    this.#guesses.clear();
  }

  /** The database is on another Mac now, whose Xinu Host has other keys and has never seen it. */
  newMac(): void {
    this.restart();
    this.#host = new PairOfKeys();
    this.installation = randomBytes(16).toString('base64url');
    this.ownerPub = null;
    this.chosen.clear();
  }

  /** For another key than the devices hold nobody could open it, so it stays open for this Mac until one is agreed. */
  seal({ space, items, ownerPub }: VaultSealParams): { items: VaultSealed[] } {
    this.seals += 1;
    const owner = ownerPub !== undefined && ownerPub === this.ownerPub ? ownerPub : null;
    return { items: items.map((g) => this.#seal(g, space, owner)) };
  }

  #seal(g: VaultSealItem, space: string, owner: string | null): VaultSealed {
    const opened = g.known.flatMap((k) =>
      k.hostWrap === undefined || !this.#opens(k.envelope, k.hostWrap)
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
      return { ...this.#write(g, next.k, fields, space, 'version', owner), ...ending };
    }
    const closed = g.known.find((k) => k.hostWrap === undefined);
    if (closed !== undefined)
      return { ...this.#write(g, closed, g.fields, space, 'pending', owner), ...ending };
    return { ...this.#write(g, null, g.fields, space, 'new', owner), ...ending };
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
    owner: string | null,
  ): VaultSealed {
    const key = randomBytes(32);
    const [item, version] = [of?.envelope.item ?? g.item, (of?.newest ?? 0) + 1];
    const envelope: VaultEnvelope = {
      ...{ v: 1, installation: this.installation, item, version, space, kind: g.kind },
      // A later version keeps the name of the first, as the row does.
      ...titled(of?.envelope.title ?? g.title),
      fields: fields.map(({ name, secret }) => ({ name, secret })),
      sealed: lock(key, sealedText(this.installation, fields)),
      ...(g.held === true ? { held: true } : {}),
      ...(owner === null ? {} : { owner: wrap(key, owner) }),
      ...(owner !== null || this.recoveryPub === null ? {} : { recovery: wrap(key, this.recoveryPub) }),
    };
    this.#hold(item, version, key);
    const isOpen = owner === null || g.held === true;
    return {
      ...{ item, version, how, envelope, ...this.#words(g, key) },
      ...(isOpen ? { hostWrap: wrap(key, this.#host.pub) } : {}),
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
    const key = Buffer.from(this.#host.open(textOf(by)), 'base64url');
    return { key, fields: fieldsIn(e, key) };
  }
  #opens(e: VaultEnvelope, by: VaultWrap): boolean {
    try {
      this.#open(e, by);
      return true;
    } catch {
      return false;
    }
  }
  /** What an envelope holds, as the Mac opens it with its wrap or the owner with their key. */
  read(e: VaultEnvelope, by: VaultWrap | PairOfKeys): Record<string, string> {
    let key: Buffer;
    if (by instanceof PairOfKeys) {
      if (e.owner === undefined) throw new Error('it is not sealed for the owner');
      key = Buffer.from(by.open(textOf(e.owner)), 'base64url');
    } else ({ key } = this.#open(e, by));
    const fields = fieldsIn(e, key);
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
    this.chosen.set(item, { choice: 'never', count: this.chosen.get(item)?.count ?? 0, isGone: true });
    for (const name of this.#undo.keys()) if (name.startsWith(`${item} `)) this.#undo.delete(name);
    return { ok: true };
  }

  /** The key that Xinu Host signs its word with. Its public half stands in the QR code. */
  readonly signs = newKey();
  /** What a bot may use, and what it was given. */
  readonly releases = new FakeReleases({
    chosen: (item) => {
      const { body, ...its } = this.chosen.get(item) ?? { choice: 'ask' as const };
      return { ...its, ...(body === undefined ? {} : { scope: JSON.parse(body) as VaultSignedScope }) };
    },
    byHost: (e, by) => this.#open(e, by).fields,
    byKey: (e, key) => fieldsIn(e, Buffer.from(key, 'base64url')),
    signs: this.signs,
  });
  /** The public half of the paper key, once one was made. */
  recoveryPub: string | null = null;
  /** The signing key of a device, as Xinu Host has it from the pairing. */
  signPubOf: (deviceId: string) => string | undefined = () => undefined;

  keys({ nonce, asks = [], item }: VaultKeysParams = {}): VaultKeysResult {
    const held = this.chosen.get(item ?? '') ?? { choice: 'ask' as const, count: 0 };
    const chosen = { choice: held.choice, count: held.count };
    const pubs = {
      hostPub: this.#host.pub,
      ...(this.ownerPub === null ? {} : { ownerPub: this.ownerPub }),
      ...(this.recoveryPub === null ? {} : { recoveryPub: this.recoveryPub }),
    };
    if (nonce === undefined) return { ...pubs, ...(item === undefined ? {} : { chosen }) };
    const devices = asks.flatMap(({ body, signature }) => {
      const { deviceId, vaultPub } = JSON.parse(body) as VaultAsk;
      const known = verifySignature(body, signature, this.signPubOf(deviceId) ?? '');
      return known ? [{ deviceId, vaultPub }] : [];
    });
    const body = canonicalJson({ v: 1, kind: 'vault_said', nonce, ...pubs, devices });
    return { ...pubs, said: { body, signature: this.signs.sign(body) } };
  }

  setUp(owner: OwnerSigned): VaultKeysResult {
    const body = this.verify(owner);
    if (body.kind !== 'vault_setup') throw new VaultRefusal('another kind', 'approval_mismatch');
    if (this.ownerPub !== null && this.ownerPub !== body.ownerPub)
      throw new VaultRefusal('it is set up already', 'conflict');
    this.ownerPub = body.ownerPub;
    return this.keys();
  }

  /** The new key takes the place of the old one, once: a repeat of the same finds it there. */
  rekey(owner: OwnerSigned): VaultKeysResult {
    const body = this.verify(owner);
    if (body.kind !== 'vault_rekey') throw new VaultRefusal('another kind', 'approval_mismatch');
    if (this.ownerPub !== body.ownerPub) this.#once(owner);
    this.ownerPub = body.ownerPub;
    return this.keys();
  }
  #once({ body }: OwnerSigned): void {
    if (this.#used.has(body)) throw new VaultRefusal('it was used before', 'conflict');
    this.#used.add(body);
  }

  /** The paper key, once it was typed at the Mac. */
  paper: PairOfKeys | null = null;
  letIn({ ask, wrap }: VaultLetInParams): VaultLetInResult {
    const { deviceId, vaultPub } = JSON.parse(ask.body) as VaultAsk;
    if (this.paper === null) throw new VaultRefusal('nobody has typed the paper key');
    if (!verifySignature(ask.body, ask.signature, this.signPubOf(deviceId) ?? ''))
      throw new VaultRefusal('another device', 'bad_signature');
    const key = PairOfKeys.of(this.paper.open(wrap));
    [this.paper, this.ownerPub] = [null, key.pub];
    return { ownerPub: key.pub, let: key.letIn(deviceId, vaultPub) };
  }

  /**
   * As `Choice.swift` has it: more needs the signature, less holds before the answer and gives a new key, and of two
   * with the same number the narrower one holds.
   */
  choose(p: VaultChooseParams): VaultChooseResult {
    const old = this.chosen.get(p.item) ?? { choice: 'ask' as const, count: 0 };
    if (old.isGone === true) throw new VaultRefusal('it was removed', 'not_found');
    const isRepeat = p.owner !== undefined && old.body === p.owner.body;
    if (!isRepeat && (p.owner === undefined ? p.count < old.count : p.count <= old.count))
      throw new VaultRefusal('a newer choice holds', 'conflict');
    const { count } = p;
    if (p.owner !== undefined) {
      const body = this.verify(p.owner);
      if (
        body.kind !== 'vault_choice' ||
        body.item !== p.item ||
        body.choice !== p.choice ||
        body.count !== count
      )
        throw new VaultRefusal('another choice was signed', 'approval_mismatch');
      if (old.body !== p.owner.body) this.#once(p.owner);
      if (p.choice === 'always') {
        const hostWrap = wrapOf(body.hostWrap ?? '', this.#host.pub);
        const { envelope } = p;
        if (envelope?.version !== body.version) throw new VaultRefusal('another item', 'approval_mismatch');
        this.#open(envelope, hostWrap);
        this.chosen.set(p.item, { choice: 'always', count, body: p.owner.body });
        return { hostWrap, items: [] };
      }
      this.chosen.set(p.item, { choice: p.choice, count, body: p.owner.body });
    } else {
      if (RANK[p.choice] > RANK[old.choice]) throw new VaultRefusal('the owner signs it', 'needs_approval');
      this.chosen.set(p.item, p.choice === 'always' ? { ...old, count } : { choice: p.choice, count });
    }
    if (p.choice === 'always' || this.ownerPub === null) return { items: [] };
    return this.settle({ items: p.open });
  }

  /** What came from another Mac opens with the paper key alone, while it is here. */
  #whole(e: VaultEnvelope, by: VaultWrap): { key: Buffer; fields: VaultField[] } | null {
    if (this.#opens(e, by)) return this.#open(e, by);
    if (e.recovery === undefined || this.paper === null) return null;
    const key = Buffer.from(this.paper.open(textOf(e.recovery)), 'base64url');
    return { key, fields: fieldsIn(e, key) };
  }

  settle({ items }: VaultSettleParams): { items: VaultSettled[] } {
    const { ownerPub } = this;
    if (ownerPub === null) throw new VaultRefusal('there is no key of the owner');
    return {
      items: items.map(({ envelope, hostWrap, said }) => {
        const { item, version } = envelope;
        const old = this.#whole(envelope, hostWrap);
        if (old === null) return { item, version };
        const key = randomBytes(32);
        const name = `${envelope.item} ${envelope.version}`;
        if (this.#undo.delete(name)) this.#hold(envelope.item, envelope.version, key);
        return {
          ...{ item, version },
          envelope: {
            ...withoutPaper(envelope),
            ...{ sealed: lock(key, sealedText(envelope.installation, old.fields)) },
            owner: wrap(key, ownerPub),
          },
          said: said.map((s) => lock(key, unlock(old.key, s))),
          // What nobody has read stays open here, unless another Mac has sealed it.
          ...(envelope.held === true && envelope.installation === this.installation
            ? { hostWrap: wrap(key, this.#host.pub) }
            : {}),
        };
      }),
    };
  }
}
