import type { VaultKind, VaultPlace, VaultUseShown, VaultWord, VaultWrap } from '@xinu/proto';
import { parseVaultOffer } from '@xinu/proto/signing';
import type { Reader } from '../../engine/rows.ts';
import type { Action } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Helper } from '../../helper/client.ts';
import type { Clock } from '../../ports.ts';

interface Held {
  shown: VaultUseShown;
  until: number;
  wrap: VaultWrap | null;
}

/** What is used, as the card shows it. */
export type Offered = Pick<VaultUseShown, 'item' | 'version' | 'title' | 'hint' | 'fields' | 'place'> & {
  kind?: VaultKind;
  keptFor?: VaultPlace[];
};

/**
 * What a card of a use shows, and the key of the item that the owner's device sends with their approval. It is in memory
 * alone: after a new start Xinu Host has forgotten its half as well, or the owner is asked anew.
 */
export class Offers {
  readonly #held = new Map<string, Held>();
  readonly #clock: () => Clock;
  readonly #helper: () => Helper | null;

  constructor(o: { clock: () => Clock; helper: () => Helper | null }) {
    [this.#clock, this.#helper] = [o.clock, o.helper];
  }

  /** Before the card is drawn. Without an offer nobody could allow the use, so then nobody is asked. */
  async make(a: Pick<Action, 'id' | 'digest'>, u: Offered): Promise<void> {
    const helper = this.#helper();
    if (helper === null) throw new XinuError('vault_unavailable', 'the vault on this Mac does not answer');
    const { offer } = await helper.call('vault.offer', {
      item: u.item,
      version: u.version,
      digest: a.digest,
    });
    this.#tidy();
    this.#held.set(a.id, { shown: shownOf(u, offer), until: parseVaultOffer(offer.body).until, wrap: null });
  }

  /** For the card, and for the same card drawn again. */
  shown(r: Reader, actionId: string): VaultUseShown | null {
    const held = this.#held.get(actionId);
    if (held !== undefined) return held.shown;
    const body = r
      .prepare("SELECT body FROM cards WHERE action_id = ? AND kind = 'approval' ORDER BY rowid DESC LIMIT 1")
      .get([actionId])?.['body'];
    if (typeof body !== 'string') return null;
    return (JSON.parse(body) as { vault?: VaultUseShown }).vault ?? null;
  }

  /** With the approval, before anything of it is written: without the key the release could only fail. */
  take(actionId: string, wrap: VaultWrap | undefined): void {
    if (wrap === undefined)
      throw new XinuError(
        'needs_approval',
        'This app cannot open your vault for one use yet. Update it, or answer on another device.',
      );
    const held = this.#held.get(actionId);
    if (held === undefined || held.until <= this.#clock().now())
      throw new XinuError('approval_expired', 'This question is too old. Ask your bot once more.');
    held.wrap = wrap;
  }
  /** Once. */
  wrapOf(actionId: string): VaultWrap | null {
    const wrap = this.#held.get(actionId)?.wrap ?? null;
    this.#held.delete(actionId);
    return wrap;
  }

  #tidy(): void {
    const now = this.#clock().now();
    for (const [id, { until }] of this.#held) if (until <= now) this.#held.delete(id);
  }
}

const shownOf = (u: Offered, offer: VaultWord): VaultUseShown => ({
  ...{ item: u.item, version: u.version, kind: u.kind ?? 'login', title: u.title, hint: u.hint },
  ...{ fields: u.fields, place: u.place, offer },
  ...(u.keptFor === undefined || u.keptFor.length === 0 ? {} : { keptFor: u.keptFor }),
});
