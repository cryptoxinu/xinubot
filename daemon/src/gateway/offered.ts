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
/** As many as the list of Xinu Host holds. */
const MAX_OPEN = 8;
export const UNREACHABLE =
  'Xinu Host could not reach the new device. Bring it onto the same network as the Mac with Xinu Host and show a new code there, or choose “Automatic” at Xinu Host.';

/** Xinu Host has looked at the offer itself and takes it from nobody. Another network would not help. */
const REFUSALS: readonly string[] = ['bad_signature', 'approval_mismatch', 'device_revoked', 'stale_epoch'];

interface Open {
  key: string;
  /** Where the new device finds this Mac, once it was reached. */
  place: LinkPlace | null;
  expiresAt: number;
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
  readonly #keyOf: (deviceId: string) => string | null;
  /** By device. */
  readonly #open = new Map<string, Open>();

  /** `list`: these keys reach the pairing routes from now on. Resolves when the way in for them is open. */
  constructor(o: {
    host: () => Host;
    feed: () => AdmissionFeed;
    list: (keys: string[]) => Promise<void>;
    linkFault: () => string | null;
    keyOf: (deviceId: string) => string | null;
  }) {
    this.#h = o.host;
    this.#feed = o.feed;
    this.#list = o.list;
    this.#fault = o.linkFault;
    this.#keyOf = o.keyOf;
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
   * yet. Throws when nobody answers there.
   */
  async reach({ deviceId, approveKeyId: keyId, offer }: CheckedOffer, owner: OwnerSigned): Promise<void> {
    const key = offer.link?.id;
    if (key === undefined) return;
    const fault = this.#fault();
    if (fault !== null) throw new XinuError('conflict', fault, { reason: 'link_off' });
    for (const [id, o] of [...this.#open]) if (o.key === key || id === deviceId) this.#drop(id);
    if (this.#open.size >= MAX_OPEN)
      throw new XinuError('conflict', 'too many new devices are being added at once');
    const { clock, log } = this.#h();
    const entry: Open = {
      ...{ key, place: null, expiresAt: offer.expiresAt, isAnswered: false },
      timer: clock.setTimer(Math.max(offer.expiresAt - clock.now(), 0), () => this.end(deviceId)),
    };
    this.#open.set(deviceId, entry);
    const late = (): Error => new XinuError('timeout', 'Xinu Host did not answer');
    const asked = { deviceId, ...(keyId === undefined ? {} : { keyId }), owner, offer };
    let refused = false;
    try {
      entry.place = await withDeadline(clock, REACH_MS, this.#dial(asked), late);
    } catch (e) {
      log.error('link.dial', e, { deviceId });
      refused = e instanceof XinuError && REFUSALS.includes(e.code);
    }
    if (entry.place !== null && this.#open.get(deviceId) === entry) return;
    if (this.#open.get(deviceId) === entry) this.end(deviceId);
    throw refused ? refusedAtHost() : new XinuError('unreachable', UNREACHABLE);
  }

  async #dial(asked: EnrolAsked): Promise<LinkPlace | null> {
    const host = this.#h().optional('linkHost');
    if (host === null) return null;
    await this.#tell();
    // Xinu Host dials nobody who is not on the list that it has.
    await this.#feed().settled();
    return (await host.dial(asked)).link ?? null;
  }

  /** What the answer that lets the device in says of the way here. Its own way for that answer ends soon after. */
  answered(deviceId: string): LinkPlace | undefined {
    const o = this.#letIn(deviceId);
    if (o === undefined || o.place === null) return undefined;
    if (!o.isAnswered) {
      o.isAnswered = true;
      o.timer.cancel();
      const { clock } = this.#h();
      const left = Math.min(LAST_WORDS_MS, Math.max(o.expiresAt - clock.now(), 0));
      o.timer = clock.setTimer(left, () => this.end(deviceId));
    }
    return o.place;
  }

  /** Called for each request of a known device. By the key that was dialled it has found its own way here. */
  called(deviceId: string): void {
    if (this.#letIn(deviceId) !== undefined) this.end(deviceId);
  }

  /**
   * Its open offer, once the device stands here with the key of it. One that is let in once more, with a new link key, is
   * known all the while, and calls by its old one until then.
   */
  #letIn(deviceId: string): Open | undefined {
    const o = this.#open.get(deviceId);
    return o !== undefined && this.#keyOf(deviceId) === o.key ? o : undefined;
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
