import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { XinuError } from '../errors.ts';
import { addRef, dropRef } from '../store/blob-rows.ts';
import { type SqlDriver, type Tx, openOf } from '../store/index.ts';

/*
 * A file of an item (R-315, R-728). Its bytes lie among the other files, sealed with a key of their own, so a backup, a
 * restore and a sweep need to know nothing of them. The key stands in one field of the item, inside its envelope: who may
 * open the item may open the file, and with the item the file can never be opened again.
 */

/** What the field `file` holds, as JSON. `blob`: the digest of the sealed bytes. */
export interface FileKey {
  v: 1;
  blob: string;
  key: string;
  name: string;
  type: string;
  /** Of the file itself. */
  size: number;
}
/** A file that is sealed and not written yet. */
export interface SealedFile {
  /** The value of the field. */
  field: string;
  blob: string;
  /** Null: a device of the owner has sealed it and brought it here already. */
  bytes: Buffer | null;
}
export const SEALED_TYPE = 'application/vnd.xinu.sealed';

const CIPHER = 'aes-256-gcm';
const BOUND = Buffer.from('xinu.vault.file.1');
const [KEY, NONCE, TAG] = [32, 12, 16];

/** The nonce, the sealed bytes and the tag, one after the other. A device opens the same (`SealedFile.swift`). */
export function sealFile(data: Uint8Array, { name, type }: Pick<FileKey, 'name' | 'type'>): SealedFile {
  const [key, nonce] = [randomBytes(KEY), randomBytes(NONCE)];
  const cipher = createCipheriv(CIPHER, key, nonce).setAAD(BOUND);
  const bytes = Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  const blob = createHash('sha256').update(bytes).digest('hex');
  const its: FileKey = { v: 1, blob, key: key.toString('base64url'), name, type, size: data.byteLength };
  key.fill(0);
  return { field: JSON.stringify(its), blob, bytes };
}

/** The same for one that a device has sealed. */
export const sealedByDevice = (its: Omit<FileKey, 'v'>): SealedFile => ({
  ...{ field: JSON.stringify({ v: 1, ...its } satisfies FileKey), blob: its.blob, bytes: null },
});

/** Null: the value is of no file. */
export function fileKeyOf(value: string): FileKey | null {
  if (!value.startsWith('{')) return null;
  try {
    const its = JSON.parse(value) as Partial<FileKey>;
    const isWell =
      its.v === 1 &&
      /^[0-9a-f]{64}$/.test(its.blob ?? '') &&
      Buffer.from(its.key ?? '', 'base64url').length === KEY &&
      typeof its.name === 'string' &&
      typeof its.type === 'string' &&
      typeof its.size === 'number';
    return isWell ? (its as FileKey) : null;
  } catch {
    return null;
  }
}

export function openFile(its: FileKey, sealed: Uint8Array): Buffer {
  const bytes = Buffer.from(sealed);
  if (createHash('sha256').update(bytes).digest('hex') !== its.blob) throw broken();
  try {
    const end = bytes.length - TAG;
    const cipher = createDecipheriv(CIPHER, Buffer.from(its.key, 'base64url'), bytes.subarray(0, NONCE))
      .setAAD(BOUND)
      .setAuthTag(bytes.subarray(end));
    return Buffer.concat([cipher.update(bytes.subarray(NONCE, end)), cipher.final()]);
  } catch {
    throw broken();
  }
}
const broken = (): XinuError => new XinuError('invalid_file', 'This file in the vault is damaged.');

/** The sealed bytes of an item, whichever of its versions has them. Null: they are of none. */
export const itemOfFile = (r: Pick<SqlDriver, 'prepare'>, blob: string): string | null => {
  const row = r.prepare('SELECT item_id FROM vault_versions WHERE blob = ? LIMIT 1').get([blob]);
  return row === undefined ? null : String(row['item_id']);
};

/** The file of the version in force. A newer version that the helper built on it has its key, so it holds the file as well. */
export function fileInForce(t: Tx, item: string): string | null {
  const row = t
    .prepare(
      'SELECT v.blob FROM vault_items i JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version WHERE i.id = ?',
    )
    .get([item]);
  return typeof row?.['blob'] === 'string' ? row['blob'] : null;
}

/** How large the file of a version is, by its sealed bytes. */
export function fileSizeOf(r: Pick<SqlDriver, 'prepare'>, item: string, version: number): number {
  const row = r
    .prepare(
      'SELECT b.size FROM vault_versions v JOIN blobs b ON b.sha256 = v.blob WHERE v.item_id = ? AND v.version = ?',
    )
    .get([item, version]);
  return Math.max(0, Number(row?.['size'] ?? 0) - NONCE - TAG);
}

/** A version holds its file until it goes itself. */
export const holdFile = (t: Tx, blob: string): void => addRef(openOf(t).db, blob);

/** Versions go, and with each the reference to its file, which the sweep then takes. */
export function dropVersions(t: Tx, where: string, args: readonly (string | number)[]): void {
  const gone = t.prepare(`DELETE FROM vault_versions WHERE ${where} RETURNING blob`).all([...args]);
  for (const { blob } of gone) if (typeof blob === 'string') dropRef(openOf(t), blob);
}
