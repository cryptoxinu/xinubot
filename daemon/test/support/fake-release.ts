import { createHash } from 'node:crypto';
import type {
  ApprovalBody,
  CardLimit,
  HelperParams,
  HelperResults,
  Payment,
  VaultChoice,
  VaultEnvelope,
  VaultField,
  VaultPlace,
  VaultScope,
  VaultUseTarget,
  VaultWrap,
} from '@xinu/proto';
import type { SigningKey } from '@xinu/proto/keys';
import { actionDigest, canonicalJson, verifySignature } from '@xinu/proto/signing';
import { VaultRefusal } from './fake-refusal.ts';
import { PairOfKeys } from './vault-keys.ts';

/** What the vault of the test says of an item, and how it opens one. */
export interface Behind {
  chosen(item: string): { choice: VaultChoice; isGone?: true; scope?: VaultScope } | undefined;
  /** With the key of this Mac. */
  byHost(e: VaultEnvelope, wrap: VaultWrap): VaultField[];
  byKey(e: VaultEnvelope, key: string): VaultField[];
  signs: SigningKey;
}

/** Where it goes, in one word. Empty: Xinu Host gives nothing there. */
const placeOf = (p: VaultPlace): string =>
  p.kind === 'site' || p.kind === 'service'
    ? p.origin
    : p.kind === 'command'
      ? p.prefix.join(' ')
      : p.kind === 'document' || p.kind === 'reader'
        ? p.name
        : p.account === ''
          ? ''
          : p.handle;
/** Where the sign-in of a site begins is no part of what is compared. */
const bare = (p: VaultPlace) => (p.kind === 'site' ? { kind: p.kind, origin: p.origin } : { ...p });

/** The sum of one purchase alone: the daemon holds what goes in a month. */
const isWithin = ({ total, currency, once }: Payment, limit: CardLimit | undefined): boolean => {
  const most = Math.min(limit?.perPurchase ?? Infinity, limit?.perMonth ?? Infinity);
  return once !== true && (!Number.isFinite(most) || (limit?.currency === currency && total <= most));
};

const FIVE_MINUTES = 300_000;
/** The code that belongs to a seed. The real one follows RFC 6238, which its own tests check. */
export const codeOf = (seed: string): string =>
  String(createHash('sha256').update(seed).digest().readUInt32BE(0) % 1_000_000).padStart(6, '0');

/** What leaves the vault, as `Release.swift` and `Scrub.swift` have it. */
export class FakeReleases {
  readonly #behind: Behind;
  readonly #offers = new Map<string, { item: string; version: number; key: PairOfKeys; until: number }>();
  readonly #given = new Map<string, { title: string; value: string }[]>();
  readonly #seeds = new Map<string, { seed: string; run: string }>();
  readonly #used = new Set<string>();
  /** The approval key of the owner's phone. */
  approvePub: string | null = null;
  now: () => number = () => Date.now();
  /** Each request for a value, and what came of it: without any value. */
  readonly asked: { item: string; place: string; origin: string; under: 'once' | 'always'; how: string }[] =
    [];
  /** Each value that went out, for a test to look for. */
  readonly out: string[] = [];
  readonly ended: string[] = [];
  /** Works that were taken up again after a restart, for which nothing came out. */
  readonly heldAgain: string[] = [];
  /** It does not hear that a work is over. */
  isDeaf = false;

  constructor(behind: Behind) {
    this.#behind = behind;
  }

  /** Xinu Host was started again. */
  restart(): void {
    for (const held of [this.#offers, this.#given, this.#seeds]) held.clear();
  }

  offer({ item, version, digest }: HelperParams['vault.offer']): HelperResults['vault.offer'] {
    this.#mayLeave(item);
    let held = this.#offers.get(digest);
    if (held?.item !== item || held.version !== version || held.until <= this.now()) {
      held = { item, version, key: new PairOfKeys(), until: this.now() + FIVE_MINUTES };
      this.#offers.set(digest, held);
    }
    const { key, until } = held;
    const body = canonicalJson({ v: 1, kind: 'vault_offer', item, version, digest, pub: key.pub, until });
    return { offer: { body, signature: this.#behind.signs.sign(body) } };
  }

  release(p: HelperParams['vault.release']): HelperResults['vault.release'] {
    const use = p.content.target as unknown as VaultUseTarget;
    const place = placeOf(use.place);
    const note = { item: use.item, place, origin: p.origin };
    const under = p.authority === undefined ? ('always' as const) : ('once' as const);
    try {
      const fields = this.#release(p, use);
      if (p.hold === true) {
        this.heldAgain.push(p.run);
        return { fields: [] };
      }
      this.asked.push({ ...note, under, how: 'given' });
      this.out.push(...fields.filter((f) => f.name !== 'user').map((f) => f.value));
      return { fields };
    } catch (e) {
      this.asked.push({ ...note, under, how: e instanceof VaultRefusal ? e.code : 'broken' });
      throw e;
    }
  }
  #release(p: HelperParams['vault.release'], use: VaultUseTarget): { name: string; value: string }[] {
    const e = p.envelope;
    if (use.item !== e.item || use.version !== e.version)
      throw new VaultRefusal('the permission is for another item', 'approval_mismatch');
    const isPaid = p.content.tool === 'buy' && p.content.operation === 'checkout';
    if ((isPaid || p.content.tool === 'sign_in') !== (use.place.kind === 'site'))
      throw new VaultRefusal('this does not go there', 'policy_blocked');
    if ((e.kind === 'card') !== isPaid || isPaid !== (use.payment !== undefined))
      throw new VaultRefusal('this does not go there', 'policy_blocked');
    if (placeOf(use.place) === '' || e.held === true)
      throw new VaultRefusal('this does not go there', 'policy_blocked');
    if (use.fields.includes('seed') || (isPaid && use.fields.includes('pin')))
      throw new VaultRefusal('never given out', 'invalid_argument');
    if (use.fields.includes('file') && (use.fields.length > 1 || use.place.kind !== 'person'))
      throw new VaultRefusal('a file goes to a person alone', 'policy_blocked');
    if ((use.place.kind === 'reader') !== (p.content.operation === 'read'))
      throw new VaultRefusal('this does not go there', 'policy_blocked');
    this.#mayLeave(e.item);
    const all = p.authority === undefined ? this.#always(p, use) : this.#approved(p, use);
    const given = all.filter((f) => use.fields.includes(f.name));
    this.#gave(
      p.run,
      given.filter((f) => f.secret).map((f) => ({ title: e.title ?? e.kind, value: f.value })),
    );
    const seed = all.find((f) => f.name === 'seed');
    if (seed !== undefined && p.hold !== true)
      this.#seeds.set(actionDigest(p.content), { seed: seed.value, run: p.run });
    return given.map(({ name, value }) => ({ name, value }));
  }
  #approved(p: HelperParams['vault.release'], use: VaultUseTarget): VaultField[] {
    const { authority, wrap, envelope, content } = p;
    if (authority?.kind !== 'approval' || wrap === undefined)
      throw new VaultRefusal('the owner is asked for this use', 'needs_approval');
    if (!verifySignature(authority.body, authority.signature, this.approvePub ?? ''))
      throw new VaultRefusal('not the owner', 'bad_signature');
    const digest = actionDigest(content);
    if ((JSON.parse(authority.body) as ApprovalBody).digest !== digest)
      throw new VaultRefusal('another act was signed', 'approval_mismatch');
    if (this.#used.has(authority.body)) throw new VaultRefusal('it was used before', 'conflict');
    this.#used.add(authority.body);
    const offer = this.#offers.get(digest);
    this.#offers.delete(digest);
    if (offer?.item !== use.item || offer.until <= this.now())
      throw new VaultRefusal('this use has to be asked for anew', 'approval_expired');
    return this.#behind.byKey(envelope, offer.key.open(`${wrap.encapsulated}.${wrap.sealed}`));
  }
  #always({ envelope, hostWrap, origin, content, root }: HelperParams['vault.release'], use: VaultUseTarget) {
    const { choice, scope } = this.#behind.chosen(envelope.item) ?? { choice: 'ask' as const };
    const { payment } = use;
    const isPlace =
      payment !== undefined && scope?.limit?.shops !== undefined
        ? scope.limit.shops.includes(placeOf(use.place))
        : scope?.places.some((x) => canonicalJson(bare(x)) === canonicalJson(bare(use.place))) === true;
    const isBot = scope?.everyBot === true || [content.bot, root].every((b) => scope?.bots.includes(b));
    if (choice !== 'always' || origin !== 'owner' || hostWrap === undefined || !isPlace || !isBot)
      throw new VaultRefusal('the owner is asked for this use', 'needs_approval');
    if (payment !== undefined && !isWithin(payment, scope?.limit))
      throw new VaultRefusal('this is not within what the owner signed for this card', 'needs_approval');
    return this.#behind.byHost(envelope, hostWrap);
  }

  code({ digest, run }: HelperParams['vault.code']): HelperResults['vault.code'] {
    const held = this.#seeds.get(digest);
    if (held?.run !== run) throw new VaultRefusal('there is no code for this sign-in', 'not_found');
    const code = codeOf(held.seed);
    this.#gave(run, [{ title: 'code', value: code }]);
    this.out.push(code);
    return { code };
  }

  scrub({ run, texts }: HelperParams['vault.scrub']): HelperResults['vault.scrub'] {
    const given = this.#given.get(run);
    if (given === undefined) throw new VaultRefusal('nobody here knows this run', 'not_found');
    let found = 0;
    const clean = texts.map((text) =>
      given.reduce((s, { title, value }) => {
        const ways = [value, encodeURIComponent(value), Buffer.from(value).toString('base64')];
        return ways.reduce((left, way) => {
          const parts = left.split(way);
          found += parts.length - 1;
          return parts.join(`[vault: ${title}]`);
        }, s);
      }, text),
    );
    return { texts: clean, found };
  }
  end(run: string): { ok: true } {
    if (this.isDeaf) throw new VaultRefusal('nobody hears it', 'timeout');
    this.#given.delete(run);
    this.ended.push(run);
    return { ok: true };
  }

  #gave(run: string, values: { title: string; value: string }[]): void {
    this.#given.set(run, [...(this.#given.get(run) ?? []), ...values]);
  }
  #mayLeave(item: string): void {
    const { choice, isGone } = this.#behind.chosen(item) ?? { choice: 'ask' as const };
    if (isGone === true) throw new VaultRefusal('it was removed', 'not_found');
    if (choice === 'never') throw new VaultRefusal('the owner lets no bot use this', 'policy_blocked');
  }
}
