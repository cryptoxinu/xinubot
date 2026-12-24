import { realpathSync, statSync } from 'node:fs';
import type { Json } from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import { putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { checkSigned } from '../../policy/keys.ts';
import type { Tx } from '../../store/index.ts';
import { isIn } from './guard.ts';
import { folded, isSensitive } from './sensitive.ts';

export interface Folder {
  id: string;
  space: string;
  label: string;
  /** The real path, as the owner signed it. */
  path: string;
  access: 'read' | 'write';
}

/**
 * The folders the owner chose (rules 2 and 4). A new one waits in `/policy/pending`, which the policy engine keeps; it
 * comes here through `confirm` once the owner has signed it, and there is no other way in.
 */
export interface Folders {
  /** Those of one space, or of all, whose signature counts now and whose path still leads where it was signed. */
  list(space?: string): Folder[];
  confirm(t: Tx, item: Json): void;
  revoke(t: Tx, folderId: string): void;
  /** Tells the owner, once, of each folder whose path leads elsewhere now. */
  tellMoved(t: Tx): void;
}

const MOVED = 'folder_moved';
const SPACE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_LABEL = 80;

export class StoredFolders implements Folders {
  readonly #read: <T>(fn: (r: Reader) => T) => T;
  readonly #clock: Clock;
  readonly #dataRoot: string;

  constructor(o: { read: <T>(fn: (r: Reader) => T) => T; clock: Clock; dataRoot: string }) {
    this.#read = o.read;
    this.#clock = o.clock;
    this.#dataRoot = o.dataRoot;
  }

  list(space?: string): Folder[] {
    return this.#read(signedFolders).filter(
      (f) => (space === undefined || f.space === space) && leadsTo(f.path) === f.path,
    );
  }

  confirm(t: Tx, item: Json): void {
    const { folderId, space, label, path, access, authority } = item as Partial<Confirmed>;
    const wrong = (why: string): never => {
      throw new XinuError('invalid_argument', why);
    };
    if (typeof space !== 'string' || !SPACE.test(space)) return wrong('a folder belongs to a space');
    if (typeof label !== 'string' || label.trim() === '' || label.length > MAX_LABEL)
      return wrong(`a folder has a label of at most ${MAX_LABEL} characters`);
    if (folderId === undefined || path === undefined || access === undefined || authority === undefined)
      return wrong('the folder is not whole');
    const root = realpathSync.native(this.#dataRoot);
    if (leadsTo(path) !== path) return wrong('the path is no folder, or a link; give the folder itself');
    if (path === '/' || isSensitive(path) || isIn(folded(path), folded(root)))
      throw new XinuError('policy_blocked', 'this folder is never opened to a bot');
    const { deviceId } = parseSignedBody(authority.body, ['folder']);
    t.prepare(
      `INSERT INTO folders (id, space, label, path, opened_by, access, device_id, body, key_id, signature, created_at)
       VALUES (?, ?, ?, ?, 'daemon', ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[folderId, space, t.clean(label), path, access, deviceId],
      ...[authority.body, authority.keyId, authority.signature, this.#clock.now()],
    ]);
  }

  revoke(t: Tx, folderId: string): void {
    const done = t
      .prepare('UPDATE folders SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run([this.#clock.now(), folderId]);
    if (done.changes === 0) throw new XinuError('not_found', 'no such folder');
  }

  tellMoved(t: Tx): void {
    const open = t.prepare(
      `SELECT 1 AS n FROM cards WHERE kind = 'notice' AND state = 'open'
         AND json_extract(body, '$.code') = ? AND json_extract(body, '$.text') = ?`,
    );
    for (const f of signedFolders(t)) {
      if (leadsTo(f.path) === f.path) continue;
      const text = `The folder "${f.label}" is not where it was. Bots cannot use it until you choose it again.`;
      if (open.get([MOVED, text]) === undefined) putNotice(t, { code: MOVED, text });
    }
  }
}

interface Confirmed extends Omit<Folder, 'id'> {
  folderId: string;
  authority: { body: string; keyId: string; signature: string };
}

/** Where the folder is now; null when there is none. */
function leadsTo(path: string): string | null {
  try {
    return statSync(path).isDirectory() ? realpathSync.native(path) : null;
  } catch {
    return null;
  }
}

/** The rows that the owner's signature vouches for at this moment. One that somebody wrote or changed is no folder. */
function signedFolders(r: Reader): Folder[] {
  const rows = r
    .prepare("SELECT * FROM folders WHERE revoked_at IS NULL AND opened_by = 'daemon' ORDER BY id")
    .all();
  return rows.flatMap((row) => {
    const f = {
      ...{ id: String(row['id']), space: String(row['space']), label: String(row['label']) },
      ...{ path: String(row['path']), access: row['access'] as Folder['access'] },
    };
    try {
      const body = parseSignedBody(String(row['body']), ['folder']);
      const signed = { body: String(row['body']), keyId: String(row['key_id']) };
      checkSigned(r, { ...signed, signature: String(row['signature']) }, body);
      return body.folderId === f.id && body.path === f.path && body.access === f.access ? [f] : [];
    } catch {
      return [];
    }
  });
}
