import type { DeviceChanged, LinkPlace, OwnerSigned } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { AdmissionFeed } from './link.ts';
import { type CheckedOffer, refusedAtHost } from './offers.ts';
import type { EnrolAsked } from './ports.ts';

/** Xinu Host gives up sooner. */
const REACH_MS = 15_000;
/** The Mac reads the answer that lets it in, checks it, and may have to ask once more. */
const LAST_WORDS_MS = 5_000;
/** Less than this and Xinu Host is not asked: what it stores and has to take back counts as revoked there for good. */
const STORE_MS = 5_000;
/** As many as the list of Xinu Host holds. */
const MAX_OPEN = 8;
export const UNREACHABLE =
  'Xinu Host could not reach the new device. Bring it onto the same network as the Mac with Xinu Host and show a new code there, or choose “Automatic” at Xinu Host.';

/** Xinu Host has looked at the offer itself and takes it from nobody. Another network would not help. */
const REFUSALS: readonly string[] = ['bad_signature', 'approval_mismatch', 'device_revoked', 'stale_epoch'];

const almostOver = (): XinuError =>
  new XinuError('approval_expired', 'the offer has almost run out. Show a new one');
const replaced = (): XinuError =>
  new XinuError('conflict', 'this offer no longer counts. Take the code that the new device shows now');

interface Open {
  offerId: string;
  signKeyId: string;
  key: string;
  /** Where the new device finds this Mac, once it was reached. */
  place: LinkPlace | null;
  expiresAt: number;
  /** The device stands here with this offer. Until then its answer is the one to an offer from before. */
  isIn: boolean;
  isAnswered: boolean;
  timer: { cancel(): void };
}

/**
 * New Macs that show a code and scan none, so they do not know where the host is: the host dials them (R-519). A key is
 * here only out of an offer that an approving device has signed, and until the device has its answer, until the offer
 * runs out, or until anything fails.
 */
export class Offered {
  readonly #h: () => Host;
  readonly #feed: () => AdmissionFeed;
  readonly #list: (keys: string[]) => Promise<void>;
  readonly #fault: () => string | null;
  /** By device. */
  readonly #open = new Map<string, Open>();

  /** `list`: these keys reach the pairing routes from now on. Resolves when the way in for them is open. */
  constructor(o: {
    host: () => Host;
    feed: () => AdmissionFeed;
    list: (keys: string[]) => Promise<void>;
    linkFault: () => string | null;
  }) {
    this.#h = o.host;
    this.#feed = o.feed;
    this.#list = o.list;
    this.#fault = o.linkFault;
  }

  /** A device that ends takes its way with it. */
  open(): () => void {
    return this.#h().store.onCommit((events) => {
      for (const e of events) {
        if (e.type !== 'device.changed') continue;
        const { change, device } = e.payload as unknown as DeviceChanged;
        if (change === 'revoked') this.end(device.id);
      }
    });
  }

  /**
   * The caller has checked the owner's signature over the offer, and Xinu Host does so before it dials. Nothing is enrolled
   * yet. Throws when nobody answers there. The newest code of a device counts, and ends what an older one still waits for.
   */
  async reach(c: CheckedOffer, owner: OwnerSigned): Promise<void> {
    const { deviceId, signKeyId, approveKeyId: keyId, offer } = c;
    const key = offer.link?.id;
    if (key === undefined) return;
    const fault = this.#fault();
    if (fault !== null) throw new XinuError('conflict', fault, { reason: 'link_off' });
    const { clock, log } = this.#h();
    if (offer.expiresAt - clock.now() < STORE_MS + LAST_WORDS_MS) throw almostOver();
    for (const [id, o] of [...this.#open])
      if (o.key === key || o.signKeyId === signKeyId || id === deviceId) this.#drop(id);
    if (this.#open.size >= MAX_OPEN)
      throw new XinuError('conflict', 'too many new devices are being added at once');
    const entry: Open = {
      ...{ offerId: offer.offerId, signKeyId, key, place: null, expiresAt: offer.expiresAt },
      ...{ isIn: false, isAnswered: false },
      timer: clock.setTimer(Math.max(offer.expiresAt - clock.now(), 0), () => this.end(deviceId)),
    };
    this.#open.set(deviceId, entry);
    const late = (): Error => new XinuError('timeout', 'Xinu Host did not answer');
    const asked = { deviceId, ...(keyId === undefined ? {} : { keyId }), owner, offer };
    let failure = new XinuError('unreachable', UNREACHABLE);
    try {
      entry.place = await withDeadline(clock, REACH_MS, this.#dial(asked, entry), late);
    } catch (e) {
      log.error('link.dial', e, { deviceId });
      if (e instanceof XinuError && REFUSALS.includes(e.code)) failure = refusedAtHost();
      // It was reached, and yet Xinu Host has no way that it could be told.
      else if (e instanceof XinuError && e.code === 'conflict')
        failure = new XinuError('conflict', e.message, { reason: 'link_off' });
    }
    const isOpen = this.#open.get(deviceId) === entry;
    if (entry.place !== null && isOpen) return;
    if (isOpen) this.end(deviceId);
    else if (offer.expiresAt > clock.now()) throw replaced();
    throw failure;
  }

  async #dial(asked: EnrolAsked, entry: Open): Promise<LinkPlace | null> {
    const host = this.#h().optional('linkHost');
    if (host === null) return null;
    await this.#tell();
    // Xinu Host dials nobody who is not on the list that it has.
    await this.#feed().settled();
    // That can have taken longer than whoever asked for the dial has waited.
    if (this.#open.get(asked.deviceId) !== entry) return null;
    return (await host.dial(asked)).link ?? null;
  }

  /**
   * Asked right before Xinu Host stores the device: how long that may take, so that the answer still finds its way. Null:
   * as long as ever. Throws when the way is gone meanwhile, or nearly so.
   */
  leftFor({ deviceId, offer, knowsTheWay }: CheckedOffer): number | null {
    if (offer.link === undefined || knowsTheWay) return null;
    if (this.#open.get(deviceId)?.offerId !== offer.offerId) throw replaced();
    const left = offer.expiresAt - this.#h().clock.now() - LAST_WORDS_MS;
    if (left < STORE_MS) throw almostOver();
    return left;
  }

  /** In the transaction that enrols the device. One that fails ends the way with `undo`. */
  letIn({ deviceId, offer }: CheckedOffer): void {
    const o = this.#open.get(deviceId);
    if (o?.offerId === offer.offerId) o.isIn = true;
  }

  /** What was asked for with this offer came to nothing. The way of a newer one stays. */
  undo({ deviceId, offer }: CheckedOffer): void {
    if (this.#open.get(deviceId)?.offerId === offer.offerId) this.end(deviceId);
  }

  /** Whether an offer of a device that is known already has not come to its end. */
  isWaiting(deviceId: string): boolean {
    return this.#open.get(deviceId)?.isIn === false;
  }

  /** What the answer that lets the device in says of the way here. Its own way for that answer ends soon after. */
  answered(deviceId: string): LinkPlace | undefined {
    const o = this.#open.get(deviceId);
    if (o?.isIn !== true || o.place === null) return undefined;
    if (!o.isAnswered) {
      o.isAnswered = true;
      o.timer.cancel();
      const { clock } = this.#h();
      const left = Math.min(LAST_WORDS_MS, Math.max(o.expiresAt - clock.now(), 0));
      o.timer = clock.setTimer(left, () => this.end(deviceId));
    }
    return o.place;
  }

  /**
   * Called for each request of a known device. Once it is in it has found its own way here. One that is let in once more is
   * known all the while, and calls by its old way until then.
   */
  called(deviceId: string): void {
    if (this.#open.get(deviceId)?.isIn === true) this.end(deviceId);
  }

  /** It calls by itself now, it was refused, or its time is over. */
  end(deviceId: string): void {
    if (this.#drop(deviceId)) void this.#tell().catch(() => undefined);
  }

  #drop(deviceId: string): boolean {
    this.#open.get(deviceId)?.timer.cancel();
    return this.#open.delete(deviceId);
  }

  #tell(): Promise<void> {
    return this.#list([...this.#open.values()].map((o) => o.key));
  }

  close(): void {
    for (const id of [...this.#open.keys()]) this.#drop(id);
    void this.#tell().catch(() => undefined);
  }
}
