import type { JsonObject, OwnerSigned, VaultChoice, VaultEnvelopeAnswer } from '@xinu/proto';
import { parseSignedBody, verifySignature } from '@xinu/proto/signing';
import { type FakeVault, VaultRefusal, textOf } from './fake-vault.ts';
import type { ScriptedDevice } from './scripted-client.ts';
import { PairOfKeys, sealFor } from './vault-keys.ts';

/** What the owner does with the vault on a device that approves. */
export interface VaultOwner {
  /** The owner's key, which a real device has only sealed for itself. */
  owner: PairOfKeys;
  /** What the phone opens the owner's key with. */
  chip: PairOfKeys;
  /** The first signature after pairing: the owner's key, sealed for the phone. */
  setUp(change?: JsonObject): Promise<JsonObject>;
  /** The owner's choice, signed on the phone. */
  signChoice(item: string, choice: VaultChoice, change?: JsonObject): Promise<OwnerSigned>;
  /** The same, posted. Without a signature, for what lets a bot do less. */
  choose(item: string, choice: VaultChoice, change?: JsonObject | null): Promise<JsonObject>;
  /** An item as the phone opens it: with its own chip, from what the route answers. */
  open(item: string): Promise<Record<string, string>>;
}

/** The owner with this phone, whose approval key Xinu Host knows. */
export function vaultOwner(phone: ScriptedDevice, vault: FakeVault): VaultOwner {
  const [owner, chip] = [new PairOfKeys(), new PairOfKeys()];
  vault.verify = (s) => {
    if (!verifySignature(s.body, s.signature, phone.approve?.publicKey ?? ''))
      throw new VaultRefusal('not signed', 'bad_signature');
    return parseSignedBody(s.body, ['vault_setup', 'vault_choice']);
  };
  const envelopeFor = async (item: string): Promise<VaultEnvelopeAnswer> =>
    (await phone.call('GET', `/vault/items/${item}/envelope`)) as unknown as VaultEnvelopeAnswer;
  const x: VaultOwner = {
    ...{ owner, chip },
    setUp(change = {}) {
      const wrap = { deviceId: phone.id, vaultPub: chip.pub, wrap: sealFor(chip.pub, owner.secret) };
      const authority = phone.own({ kind: 'vault_setup', ownerPub: owner.pub, wraps: [wrap], ...change });
      return phone.change('POST', '/vault/setup', { authority: authority as unknown as JsonObject });
    },
    async signChoice(item, choice, change = {}) {
      const { envelope, ownerWrap, hostPub } = await envelopeFor(item);
      const key = PairOfKeys.of(chip.open(ownerWrap));
      const hostWrap = sealFor(hostPub ?? '', key.open(textOf(envelope.owner)));
      return phone.own({
        ...{ kind: 'vault_choice', item, version: envelope.version, choice },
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
    async open(item) {
      const { envelope, ownerWrap } = await envelopeFor(item);
      return vault.read(envelope, PairOfKeys.of(chip.open(ownerWrap)));
    },
  };
  return x;
}
