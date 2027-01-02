import type {
  JsonObject,
  OwnerSigned,
  VaultChoice,
  VaultEnvelopeAnswer,
  VaultItem,
  VaultKeysAnswer,
  VaultLock,
  VaultLocksAnswer,
  VaultNewLock,
  VaultSaid,
  VaultWordsAnswer,
} from '@xinu/proto';
import {
  canonicalJson,
  parseSignedBody,
  parseVaultSaid,
  sha256Hex,
  verifySignature,
} from '@xinu/proto/signing';
import { locksText } from '../../src/vault/rekey.ts';
import { type FakeVault, VaultRefusal, textOf, wrapOf } from './fake-vault.ts';
import type { ScriptedDevice } from './scripted-client.ts';
import { PairOfKeys, sealFor, unlock } from './vault-keys.ts';

/** A key that the owner makes in the place of the one in force, and what is needed to post it. */
export interface NewKey {
  owner: PairOfKeys;
  locks: VaultNewLock[];
  /** What the phone signs, once the locks are there. */
  body: JsonObject & { kind: 'vault_rekey' };
}

/** What the owner does with the vault on a device that approves. */
export interface VaultOwner {
  /** The owner's key, which a real device has only sealed for itself. */
  owner: PairOfKeys;
  /** What the phone opens the owner's key with. */
  chip: PairOfKeys;
  /**
   * The first signature after pairing: the owner's key, sealed for the phone and for the paper key. Xinu Host gets a paper
   * key first if it has none.
   */
  setUp(change?: JsonObject): Promise<JsonObject>;
  /** Gives the key of a vault that is there to a Mac that has none, as a device that opens it does: for itself alone. */
  giveKey(): Promise<JsonObject>;
  /** The Mac has another paper key from now on, which no device has let in: with the former one goes its way in. */
  newPaper(): Promise<PairOfKeys>;
  /** The owner's choice, signed on the phone. */
  signChoice(item: string, choice: VaultChoice, change?: JsonObject): Promise<OwnerSigned>;
  /** The same, posted. Without a signature, for what lets a bot do less. */
  choose(item: string, choice: VaultChoice, change?: JsonObject | null): Promise<JsonObject>;
  /** What Xinu Host says of the public halves, checked with the key from the QR code. */
  keys(): Promise<VaultKeysAnswer & { heard: VaultSaid }>;
  /** The owner's key as this phone holds it now. */
  held(): Promise<PairOfKeys>;
  /** The phone asks to be let in with its vault key, or with this one. */
  ask(by?: PairOfKeys): Promise<JsonObject>;
  /** The phone lets the paper key in that Xinu Host names. */
  letPaperIn(): Promise<JsonObject>;
  /** "Change the vault's key" up to the signature: a new key, and a new lock for each version, which wait. */
  prepareRekey(change?: JsonObject): Promise<NewKey>;
  /** The same to its end. */
  rekey(change?: JsonObject): Promise<PairOfKeys>;
  /** An item as the phone opens it: with its own chip, from what the route answers. */
  open(item: string): Promise<Record<string, string>>;
  /** "Put back" after the 10 minutes: the phone opens what the owner had written, and hands it in. */
  putBackLate(item: string, source: Record<string, string>): Promise<JsonObject>;
}

/** The owner with this phone, whose approval key Xinu Host knows. */
export function vaultOwner(
  phone: ScriptedDevice,
  vault: FakeVault,
  /** Of a phone that was paired before. */
  { owner, chip }: Pick<VaultOwner, 'owner' | 'chip'> = { owner: new PairOfKeys(), chip: new PairOfKeys() },
): VaultOwner {
  vault.verify = (s) => {
    if (!verifySignature(s.body, s.signature, phone.approve?.publicKey ?? ''))
      throw new VaultRefusal('not signed', 'bad_signature');
    return parseSignedBody(s.body, ['vault_setup', 'vault_choice', 'vault_rekey']);
  };
  const envelopeFor = async (item: string): Promise<VaultEnvelopeAnswer> =>
    (await phone.call('GET', `/vault/items/${item}/envelope`)) as unknown as VaultEnvelopeAnswer;
  vault.releases.approvePub = phone.approve?.publicKey ?? null;
  vault.signPubOf = (id) => (id === phone.id ? phone.sign.publicKey : undefined);
  const own = (): ReturnType<PairOfKeys['letIn']> => owner.letIn(phone.id, chip.pub);
  const postSetup = (change: JsonObject): Promise<JsonObject> => {
    const authority = phone.own({ kind: 'vault_setup', ownerPub: owner.pub, wraps: [own()], ...change });
    return phone.change('POST', '/vault/setup', { authority: authority as unknown as JsonObject });
  };
  const x: VaultOwner = {
    ...{ owner, chip },
    setUp(change = {}) {
      vault.recoveryPub ??= new PairOfKeys().pub;
      return postSetup({ wraps: [own(), owner.letIn('recovery', vault.recoveryPub)], ...change });
    },
    giveKey: () => postSetup({}),
    async newPaper() {
      const paper = new PairOfKeys();
      vault.recoveryPub = paper.pub;
      await x.keys();
      return paper;
    },
    async signChoice(item, choice, change = {}) {
      const { envelope, ownerWrap, hostPub } = await envelopeFor(item);
      const { item: now } = (await phone.call('GET', `/vault/items/${item}`)) as unknown as {
        item?: VaultItem;
      };
      const key = PairOfKeys.of(chip.open(ownerWrap));
      const hostWrap = sealFor(hostPub ?? '', key.open(textOf(envelope.owner)));
      return phone.own({
        ...{ kind: 'vault_choice', item, version: envelope.version, count: (now?.count ?? 0) + 1, choice },
        ...{ places: [], everyBot: true, bots: [] },
        ...(choice === 'always' ? { hostWrap } : {}),
        ...change,
      });
    },
    async choose(item, choice, change = {}) {
      const body: JsonObject =
        change === null
          ? { choice }
          : { authority: (await x.signChoice(item, choice, change)) as unknown as JsonObject };
      return phone.change('POST', `/vault/items/${item}/choice`, body);
    },
    async keys() {
      const nonce = phone.nonce();
      const at = `/vault/keys?nonce=${encodeURIComponent(nonce)}`;
      const answer = (await phone.call('GET', at)) as unknown as VaultKeysAnswer;
      const { body, signature } = answer.said;
      const heard = parseVaultSaid(body);
      if (!verifySignature(body, signature, vault.signs.publicKey) || heard.nonce !== nonce)
        throw new Error('this is not the word of Xinu Host');
      return { ...answer, heard };
    },
    async held() {
      const { ownerWrap = '' } = await x.keys();
      return PairOfKeys.of(chip.open(ownerWrap));
    },
    ask: (by = chip) => phone.change('POST', '/vault/ask', { ask: askOf(phone, by) }),
    async letPaperIn() {
      const { recoveryPub = '' } = (await x.keys()).heard;
      const held = await x.held();
      const { deviceId: forDevice, ...wrap } = held.letIn('recovery', recoveryPub);
      const signed = phone.own({ kind: 'vault_device', ownerPub: held.pub, forDevice, ...wrap });
      return phone.change('POST', '/vault/device', { authority: signed as unknown as JsonObject });
    },
    async prepareRekey(change = {}) {
      const former = await x.held();
      const next = new PairOfKeys();
      const locks = (await allLocks(phone)).map(({ item, version, owner: old }): VaultNewLock => {
        const lock = wrapOf(sealFor(next.pub, former.open(textOf(old))), next.pub);
        return { item, version, from: old.sealed, owner: lock };
      });
      await phone.change('POST', '/vault/locks', { locks: locks as unknown as JsonObject[] });
      const body = {
        kind: 'vault_rekey' as const,
        ...{ former: former.pub, ownerPub: next.pub, items: locks.length },
        ...{ digest: sha256Hex(locksText(locks)), wraps: [next.letIn(phone.id, chip.pub)], ...change },
      };
      return { owner: next, locks, body };
    },
    async rekey(change) {
      const next = await x.prepareRekey(change);
      await phone.change('POST', '/vault/rekey', {
        authority: phone.own(next.body) as unknown as JsonObject,
      });
      return next.owner;
    },
    async open(item) {
      const { envelope, ownerWrap } = await envelopeFor(item);
      return vault.read(envelope, PairOfKeys.of(chip.open(ownerWrap)));
    },
    async putBackLate(item, source) {
      const query = new URLSearchParams(source).toString();
      const { open, said } = (await phone.call(
        'GET',
        `/vault/items/${item}/words?${query}`,
      )) as unknown as VaultWordsAnswer;
      const key = PairOfKeys.of(chip.open(open.ownerWrap)).open(textOf(open.envelope.owner));
      const words = JSON.parse(unlock(Buffer.from(key, 'base64url'), said)) as string[];
      return phone.change('POST', `/vault/items/${item}/put-back`, { ...source, words });
    },
  };
  return x;
}

/** The question of a device that wants to open the vault with this key. */
export function askOf(d: ScriptedDevice, { pub }: PairOfKeys): { body: string; signature: string } {
  const body = canonicalJson({ v: 1, kind: 'vault_ask', deviceId: d.id, vaultPub: pub, epoch: d.epoch });
  return { body, signature: d.sign.sign(body) };
}

/** Every lock of the vault, page by page. */
export async function allLocks(device: ScriptedDevice): Promise<VaultLock[]> {
  const out: VaultLock[] = [];
  let after: string | undefined;
  do {
    const query: string = after === undefined ? '' : `?after=${encodeURIComponent(after)}`;
    const page = (await device.call('GET', `/vault/locks${query}`)) as unknown as VaultLocksAnswer;
    out.push(...page.locks);
    after = page.next;
  } while (after !== undefined);
  return out;
}
