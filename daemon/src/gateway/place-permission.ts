import type { OwnerPlaceView } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { epochOf, readMeta, writeMeta } from './meta.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';

const KEY = 'owner_place';
type Kept = {
  /** One more with each change, so that a question knows whether the permission is still the one it was asked under. */
  revision: number;
  /** The phones that signed, each with the time and the epoch of its signature. */
  phones: Record<string, { at: number; epoch: number }>;
};

/**
 * Which phones may say roughly where they are, for one question (R-589). Only a signature of the phone itself turns it on.
 * It counts for the epoch it was signed in: a backup may be older than the day on which the owner took it back.
 */
export class PlacePermission {
  readonly #clock: Clock;
  readonly #audit: () => AuditSink;

  constructor(o: { clock: Clock; audit: () => AuditSink }) {
    this.#clock = o.clock;
    this.#audit = o.audit;
  }

  phones(r: Reader): string[] {
    const epoch = epochOf(r);
    return Object.entries(this.#kept(r).phones).flatMap(([id, s]) => (s.epoch === epoch ? [id] : []));
  }
  revision(r: Reader): number {
    return this.#kept(r).revision;
  }
  view(r: Reader): OwnerPlaceView {
    return { phones: this.phones(r) };
  }

  allow(t: Tx, phone: string): void {
    this.#write(t, { ...this.#kept(t).phones, [phone]: { at: this.#clock.now(), epoch: epochOf(t) } });
    this.#audit().append(t, { kind: 'access', body: { ownerPlace: 'on', device: phone, by: phone } });
  }

  /** Of one phone, or of all. */
  takeBack(t: Tx, by: string, phone?: string): void {
    const all = this.#kept(t).phones;
    const gone = Object.keys(all).filter((id) => phone === undefined || id === phone);
    if (gone.length === 0) return;
    this.#write(t, Object.fromEntries(Object.entries(all).filter(([id]) => !gone.includes(id))));
    for (const device of gone)
      this.#audit().append(t, { kind: 'access', body: { ownerPlace: 'off', device, by } });
  }

  #kept(r: Reader): Kept {
    return readMeta<Kept>(r, KEY, { revision: 0, phones: {} });
  }
  #write(t: Tx, phones: Kept['phones']): void {
    writeMeta(t, KEY, { revision: this.revision(t) + 1, phones }, this.#clock.now());
  }
}
