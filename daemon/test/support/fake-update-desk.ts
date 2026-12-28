import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OwnerBody, OwnerSigned, ReleaseEntry } from '@xinu/proto';
import { parseSignedBody, verifySignature } from '@xinu/proto/signing';
import { isNewer, isVersion } from '../../src/update/versions.ts';

const CODES = {
  ...{ not_signed: 'bad_signature', wrong_digest: 'bad_signature', not_newer: 'conflict' },
  ...{ macos_old: 'unsupported', no_previous: 'not_found', signature_late: 'bad_signature' },
  ...{ no_login_item: 'unsupported', no_quiet: 'conflict' },
} as const;
export type DeskReason = keyof typeof CODES;
export class DeskRefusal extends Error {
  readonly reason: DeskReason;
  readonly code: (typeof CODES)[DeskReason];
  constructor(reason: DeskReason) {
    super(reason);
    this.reason = reason;
    this.code = CODES[reason];
  }
}

export interface DeskParts {
  /** The key of an enrolled device for approvals; null when it is not in force. */
  key: (keyId: string) => { pub: string; deviceId: string } | null;
  version: () => string;
  /** The version of the build that is kept. */
  previous: () => string | null;
  bundleId: string;
  macos: string;
  staging: string;
  now: () => number;
  /** Whether macOS starts Xinu Host at login, and so after a change of builds. */
  startsAtLogin: () => boolean;
}

/** How long a word counts for the build that it names, while that is on its way. */
const ORDER_MS = 24 * 60 * 60_000;

/**
 * The part of Xinu Host that checks the word of the owner for an update, as `UpdateDesk.swift` does it. The cases of
 * `update-parity.json` hold for both.
 */
export class FakeUpdateDesk {
  readonly #p: DeskParts;
  #epoch: number | null = null;
  /** The next higher epoch counts: the owner has signed for the data of before. */
  #returns = false;
  readonly #used = new Set<string>();
  #ordered: { release: ReleaseEntry; until: number; keyId: string; night: number } | null = null;
  #isReady = false;

  constructor(p: DeskParts) {
    this.#p = p;
  }
  /** What Xinu Host keeps on the disk goes along. What it verified does not: that is gone with its process. */
  copyFrom(d: FakeUpdateDesk): void {
    this.#epoch = d.#epoch;
    this.#returns = d.#returns;
    for (const n of d.#used) this.#used.add(n);
  }

  /** The daemon has named its epoch. The first one counts, and after a signed way back one higher one does. */
  noteEpoch(named: number): void {
    this.#epoch ??= named;
    if (!this.#returns || named <= this.#epoch) return;
    this.#epoch = named;
    this.#returns = false;
  }

  /** `night`: the end of the one that it was given for. */
  order(authority: OwnerSigned, r: ReleaseEntry, night = Infinity): void {
    this.#ordered = null;
    this.#isReady = false;
    this.#atLogin();
    const body = this.#owner(authority, 'release');
    const { macos, bundleId, now } = this.#p;
    if (body.version !== r.version || body.commit !== r.commit || body.digest !== r.sha256)
      throw new DeskRefusal('not_signed');
    if (r.bundleId !== bundleId) throw new DeskRefusal('not_signed');
    if (!isNewer(r.version, this.#p.version())) throw new DeskRefusal('not_newer');
    if (!isVersion(r.minMacos) || isNewer(r.minMacos, macos)) throw new DeskRefusal('macos_old');
    this.#ordered = { release: r, until: now() + ORDER_MS, keyId: authority.keyId, night };
  }
  forget(): void {
    this.#ordered = null;
  }
  /** The digest that the word of the owner counts for. */
  get ordered(): string | null {
    const o = this.#ordered;
    const counts = o !== null && this.#p.now() < o.until && this.#p.key(o.keyId) !== null;
    return counts ? o.release.sha256 : null;
  }
  /** The version that lies ready now. */
  verify(digest: string): string {
    this.#isReady = false;
    const { sha256, version } = this.#order(digest);
    const file = join(this.#p.staging, sha256);
    const found = existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
    if (found !== sha256) throw new DeskRefusal('wrong_digest');
    this.#isReady = true;
    return version;
  }
  /** The version that goes to its place now. */
  install(digest: string): string {
    const isReady = this.#isReady;
    try {
      const { version } = this.#order(digest);
      if (!isReady) throw new DeskRefusal('not_signed');
      this.#atLogin();
      if (this.#p.now() >= (this.#ordered?.night ?? Infinity)) throw new DeskRefusal('no_quiet');
      return version;
    } finally {
      this.#ordered = null;
    }
  }
  #order(digest: string): ReleaseEntry {
    const o = this.#ordered;
    if (o === null || o.release.sha256 !== digest || this.#p.key(o.keyId) === null)
      throw new DeskRefusal('not_signed');
    if (this.#p.now() < o.until) return o.release;
    this.#ordered = null;
    throw new DeskRefusal('signature_late');
  }
  #atLogin(): void {
    if (!this.#p.startsAtLogin()) throw new DeskRefusal('no_login_item');
  }
  /** The version that comes back; null when it runs already and only the data is left to go the same way. */
  back(authority: OwnerSigned): string | null {
    const { version, dataFrom } = this.#owner(authority, 'rollback');
    const isHere = version === this.#p.version();
    if (!isHere && version !== this.#p.previous()) throw new DeskRefusal('no_previous');
    if (!isHere) this.#atLogin();
    if (dataFrom !== undefined) this.#returns = true;
    return isHere ? null : version;
  }

  #owner<K extends 'release' | 'rollback'>(s: OwnerSigned, kind: K): Extract<OwnerBody, { kind: K }> {
    const key = this.#p.key(s.keyId);
    if (key === null || !verifySignature(s.body, s.signature, key.pub)) throw new DeskRefusal('not_signed');
    let body: Extract<OwnerBody, { kind: K }>;
    try {
      body = parseSignedBody(s.body, [kind]);
    } catch {
      throw new DeskRefusal('not_signed');
    }
    const { nonce, epoch, expiresAt, deviceId }: OwnerBody = body;
    const name = `${s.keyId} ${nonce}`;
    if (deviceId !== key.deviceId || epoch !== this.#epoch || this.#used.has(name))
      throw new DeskRefusal('not_signed');
    if (expiresAt <= this.#p.now()) throw new DeskRefusal('signature_late');
    this.#used.add(name);
    return body;
  }
}
