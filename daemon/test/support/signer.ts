import { generateKeyPairSync, sign } from 'node:crypto';
import type { Json, SignedAuthority } from '@xinu/proto';
import type { SigningKey } from '@xinu/proto/keys';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Tx } from '../../src/store/index.ts';

let made = 0;

/** The approval key of a device, held by the test in place of a secure chip. */
export interface Signer {
  deviceId: string;
  keyId: string;
  pub: string;
  sign(body: unknown): { body: string; keyId: string; signature: string };
  authority(kind: SignedAuthority['kind'], body: unknown): SignedAuthority;
}

export function newSigner(deviceId: string): Signer {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x = '', y = '' } = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
  const keyId = `key-${++made}`;
  const signText = (body: unknown) => {
    const text = canonicalJson(body as Json);
    const signature = sign('sha256', Buffer.from(text), { key: privateKey, dsaEncoding: 'ieee-p1363' });
    return { body: text, keyId, signature: signature.toString('base64url') };
  };
  return {
    ...{ deviceId, keyId, pub: point.toString('base64url'), sign: signText },
    authority: (kind, body) => ({ kind, ...signText(body) }),
  };
}
/** The approval key of a device that has paired. */
export function signerOf(deviceId: string, key: SigningKey): Signer {
  const signText = (body: unknown) => {
    const text = canonicalJson(body as Json);
    return { body: text, keyId: key.keyId, signature: key.sign(text) };
  };
  return {
    ...{ deviceId, keyId: key.keyId, pub: key.publicKey, sign: signText },
    authority: (kind, body) => ({ kind, ...signText(body) }),
  };
}

/** The rows of an enrolled device and its key, as pairing leaves them (L02). */
export function enrol(
  t: Tx,
  s: Signer,
  o: {
    at: number;
    kind?: string;
    hostInstalled?: boolean;
    state?: string;
    owner?: Json;
    offer?: Json;
    replaces?: string;
  },
): void {
  t.prepare(
    `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
       last_seen_at, created_at) VALUES (?, 'A device', ?, ?, 'enrolled', 'p', 'k', '[]', '[]', ?, ?)
     ON CONFLICT (id) DO NOTHING`,
  ).run([s.deviceId, o.kind ?? 'mac', o.hostInstalled === true ? 1 : 0, o.at, o.at]);
  const state = o.state ?? 'active';
  t.prepare(
    `INSERT INTO approval_keys (key_id, device_id, pub, state, owner, offer, replaces, activated_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[s.keyId, s.deviceId, s.pub, state],
    ...[o.owner, o.offer].map((v) => (v === undefined ? null : JSON.stringify(v))),
    ...[o.replaces ?? null, state === 'active' ? o.at : null, o.at],
  ]);
}

let nonces = 0;
export const newNonce = (): string => `nonce-${String(++nonces).padStart(16, '0')}`;

/** A policy item in force, signed as a confirmed change is. */
export function signItem(
  s: Signer,
  o: { kind: string; key: string; value: Json; epoch: number; at: number; version?: number },
): string {
  const { kind, key, value, epoch, at, version = 0 } = o;
  const diff = `${kind} ${key}: not set -> ${canonicalJson(value)} (loosens)`;
  const signed = s.sign({
    ...{ v: 1, kind: 'policy', pendingId: `prp-${++nonces}`, diffDigest: sha256Hex(diff) },
    ...{ policyVersion: version, expiresAt: at + 60_000, epoch, deviceId: s.deviceId, nonce: newNonce() },
  });
  return JSON.stringify({ ...signed, diff });
}
/** A limit, signed as `/limits/raise` keeps it. */
export function signLimit(
  s: Signer,
  o: { key: string; ceilingMicro: number; epoch: number; at: number },
): string {
  const { key, ceilingMicro, epoch, at } = o;
  const [limit, runId] = key.startsWith('run:') ? ['run', key.slice('run:'.length)] : [key, undefined];
  return JSON.stringify(
    s.sign({
      ...{ v: 1, kind: 'limit', limit, ...(runId === undefined ? {} : { runId }), ceilingMicro },
      ...{ expiresAt: at + 60_000, epoch, deviceId: s.deviceId, nonce: newNonce() },
    }),
  );
}
/** Stores an item as in force, in place of the one of that key. */
export function putItem(
  t: Tx,
  o: { kind: string; key: string; value: Json; signature: string | null; at: number; by?: string },
): void {
  t.prepare('DELETE FROM policy_items WHERE kind = ? AND key = ?').run([o.kind, o.key]);
  t.prepare(
    `INSERT INTO policy_items (id, kind, key, value, state, confirmed_by, signature, seq, created_at)
     VALUES (?, ?, ?, ?, 'in_force', ?, ?, (SELECT ifnull(max(seq), 0) FROM events), ?)`,
  ).run([`${o.kind}:${o.key}`, o.kind, o.key, JSON.stringify(o.value), o.by ?? null, o.signature, o.at]);
}
