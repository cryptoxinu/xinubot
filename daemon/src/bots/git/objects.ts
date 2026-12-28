import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { XinuError, diskError } from '../../errors.ts';
import { Packs } from './packs.ts';

export type ObjectType = 'blob' | 'tree' | 'commit' | 'tag';
export interface GitObject {
  type: ObjectType;
  body: Buffer;
}

/** No file of ours is near this. It bounds what a damaged or a hostile object can unpack to. */
export const MAX_OBJECT_BYTES = 16 * 1024 * 1024;
export const OID = /^[0-9a-f]{40}$/;

const framed = (type: ObjectType, body: Buffer): Buffer =>
  Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
export const oidOf = (type: ObjectType, body: Buffer): string =>
  createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest('hex');

export const damaged = (what: string): XinuError => new XinuError('tool_failed', `${what} is damaged`);

export function flushFolder(path: string): void {
  const folder = openSync(path, 'r');
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}

/** How the name of a file begins that is not yet in its place. */
export const FRESH = '.xinu-';

/** Writes a whole file beside its place and answers its name there. */
export function freshFile(path: string, data: string | Uint8Array, lasting = true): string {
  const fresh = join(dirname(path), `${FRESH}${randomUUID()}`);
  try {
    const file = openSync(fresh, 'wx', 0o600);
    try {
      const bytes = typeof data === 'string' ? Buffer.from(data) : data;
      for (let at = 0; at < bytes.length;) at += writeSync(file, bytes, at);
      if (lasting) fsyncSync(file);
    } finally {
      closeSync(file);
    }
    return fresh;
  } catch (e) {
    rmSync(fresh, { force: true });
    throw diskError(e);
  }
}

/** Puts a whole file in its place, or leaves the old one. `lasting`: it is on the disk for good when this returns. */
export function putFile(path: string, data: string | Uint8Array, lasting = true): void {
  const fresh = freshFile(path, data, lasting);
  try {
    renameSync(fresh, path);
    if (lasting) flushFolder(dirname(path));
  } catch (e) {
    rmSync(fresh, { force: true });
    throw diskError(e);
  }
}

/**
 * The objects of one repository, in git's own format, so that the owner can read `home/` with git. We write each as a
 * file of its own; packs, which git makes when the owner tidies up, are read as well.
 */
export class Objects {
  readonly #dir: string;
  readonly #packs: Packs;

  constructor(dir: string) {
    this.#dir = dir;
    this.#packs = new Packs(join(dir, 'pack'));
  }

  #path(oid: string): string {
    return join(this.#dir, oid.slice(0, 2), oid.slice(2));
  }

  /**
   * On the disk for good when it returns, and read back good. The same content is written once, unless what stands there
   * is damaged: then these bytes, which are known to be right, take its place.
   */
  write(type: ObjectType, body: Buffer): string {
    const oid = oidOf(type, body);
    const path = this.#path(oid);
    if (this.#isGood(oid)) return oid;
    if (!existsSync(dirname(path))) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      flushFolder(this.#dir);
    }
    putFile(path, deflateSync(framed(type, body)));
    if (!this.#isGood(oid)) throw damaged(`the object ${oid}`);
    return oid;
  }

  /** Whether it lies here as a file of its own that says what its name says. */
  #isGood(oid: string): boolean {
    try {
      const found = this.#loose(oid);
      return found !== null && oidOf(found.type, found.body) === oid;
    } catch {
      return false;
    }
  }

  has(oid: string): boolean {
    return OID.test(oid) && (existsSync(this.#path(oid)) || this.#packs.has(oid));
  }

  /** Checked against its name, so that a changed object is an error and never a text. */
  read(oid: string): GitObject {
    if (!OID.test(oid)) throw damaged('a name of an object');
    const found = this.#loose(oid) ?? this.#packs.read(oid);
    if (found === null) throw damaged(`the object ${oid}, which is missing,`);
    if (oidOf(found.type, found.body) !== oid) throw damaged(`the object ${oid}`);
    return found;
  }

  body(oid: string, type: ObjectType): Buffer {
    const found = this.read(oid);
    if (found.type !== type) throw damaged(`the object ${oid}`);
    return found.body;
  }

  /** The names of those that lie here each as a file of its own. */
  *loose(): Generator<string> {
    for (const folder of readdirSync(this.#dir).filter((n) => /^[0-9a-f]{2}$/.test(n)))
      for (const name of readdirSync(join(this.#dir, folder)))
        if (OID.test(folder + name)) yield folder + name;
  }

  #loose(oid: string): GitObject | null {
    const path = this.#path(oid);
    if (!existsSync(path)) return null;
    let all: Buffer;
    try {
      all = inflateSync(readFileSync(path), { maxOutputLength: MAX_OBJECT_BYTES });
    } catch {
      throw damaged(`the object ${oid}`);
    }
    const end = all.indexOf(0);
    const type = /^(blob|tree|commit|tag) \d+$/.exec(all.toString('latin1', 0, Math.max(end, 0)))?.[1];
    if (type === undefined) throw damaged(`the object ${oid}`);
    return { type: type as ObjectType, body: all.subarray(end + 1) };
  }
}
