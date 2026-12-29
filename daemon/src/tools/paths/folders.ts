import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import type { FolderInfo, Json } from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import { putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { foldersAt, isFolderClosed } from '../../policy/host-view.ts';
import { checkSigned } from '../../policy/keys.ts';
import { type Tx, openOf } from '../../store/index.ts';
import { isIn } from './guard.ts';
import { folded, isSensitive } from './sensitive.ts';
import { Whereabouts, leadsTo, numberOf } from './whereabouts.ts';

export interface Folder {
  hostChoice?: string;
  id: string;
  space: string;
  label: string;
  /** The real path, as the owner signed it. */
  path: string;
  access: 'read' | 'write';
  /** The service that copied it when it was signed. */
  copiedBy?: string;
  /** The owner signed that bots may edit here without asking, although that service copies it (R-155). */
  editsCopied?: boolean;
}

/** A folder that bears on what a run may touch. `folder` is null for one that is closed to it. */
export interface Layer {
  path: string;
  label: string;
  folder: Folder | null;
}

/** Folders of the owner that a program has been given, for as long as it runs. */
export interface FolderHold {
  /** Ends as soon as one of them is closed to it, or a part of one, or a part that it may write is for reading only. */
  signal: AbortSignal;
  release(): void;
}
interface Held {
  space: string;
  ids: readonly string[];
  /** Those that it may write in, too. */
  writes: readonly string[];
  /** How it was when it began. */
  shut: Shut;
  end: AbortController;
}

/**
 * The folders of the owner, the outer ones first: the last one that holds a path decides about it. Closed are those of
 * another space, and those for which no signature counts. So is one in an open folder that was taken back (`taken`),
 * until it is signed again: else the folder around it would give what the owner took away. The path guard and the
 * sandbox both follow this order, so a command can never read what a file tool refuses. `taken` also names where a
 * folder is now that the owner closed, or opened for reading only, under another name.
 */
export function layered(
  rows: readonly { folder: Folder; counts: boolean }[],
  space: string,
  taken: readonly Pick<Layer, 'path' | 'label'>[] = [],
): Layer[] {
  const layers = rows.map(({ folder, counts }) => ({
    ...{ path: folder.path, label: folder.label },
    folder: counts && folder.space === space ? folder : null,
  }));
  const open = new Set(layers.flatMap((l) => (l.folder === null ? [] : [l.path])));
  const known = new Set(layers.map((l) => l.path));
  const closed = taken.flatMap(({ path, label }) =>
    !known.has(path) && [...open].some((around) => isIn(path, around)) ? [{ path, label, folder: null }] : [],
  );
  return [...layers, ...closed]
    .filter((l) => l.folder !== null || !open.has(l.path))
    .sort((a, b) => a.path.length - b.path.length);
}

/**
 * The folders the owner chose (rules 2 and 4). A new one waits in `/policy/pending`, which the policy engine keeps; it
 * comes here through `confirm` once the owner has signed it, and there is no other way in.
 */
export interface Folders {
  refresh?(): Promise<void>;
  /** Those of one space, or of all, whose signature counts now and whose path still leads where it was signed. */
  list(space?: string): Folder[];
  /** Those that the owner opened to this space and that are not where they were, as on a disk that is not connected. */
  away(space: string): Folder[];
  /** What is open and what is closed to the runs of this space. */
  layers(space: string): Layer[];
  confirm(t: Tx, item: Json): void;
  /** Whether it is still open and only its path leads nowhere now, as when a disk was taken away. */
  isAway(folderId: string): boolean;
  /** Xinu Host is told after the commit, so that an old copy of the row opens nothing. Whoever holds it loses it. */
  revoke(t: Tx, folderId: string): void;
  /** The same for a tap of the owner, which may come twice. False when it was closed already. */
  takeBack(t: Tx, folderId: string): boolean;
  /**
   * Before a program gets these. Throws `not_found` when one of them is not open to the space. `writes`: those of them
   * that it may write in, which are all that are open for it unless it says less.
   */
  hold(space: string, folderIds: readonly string[], writes?: readonly string[]): FolderHold;
  /** A folder may be closed now that was open, by whatever way: each program that has it hears of it. */
  changed(): void;
  /** Tells the owner, once, of each folder whose path leads elsewhere now, and notes what each is known by. */
  tellMoved(t: Tx): void;
}

const MOVED = 'folder_moved';
const present = (f: Folder) => f.hostChoice !== undefined || leadsTo(f.path) === f.path;
const needsHost = (path: string) => /^\/users\/[^/]+\/(desktop|documents|downloads)(\/|$)/.test(folded(path));
const SPACE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_LABEL = 80;

export class StoredFolders implements Folders {
  readonly #read: <T>(fn: (r: Reader) => T) => T;
  readonly #clock: Clock;
  readonly #dataRoot: string;
  readonly #tell: () => void;
  readonly #where: Whereabouts;
  readonly #ask: (() => Promise<FolderInfo[]>) | undefined;
  #choices: FolderInfo[] = [];
  #offline = true;
  async choices(): Promise<FolderInfo[]> {
    try {
      this.#choices = (await this.#ask?.()) ?? [];
      this.#offline = false;
    } catch {
      this.#choices = [];
      this.#offline = true;
    } // The host may be off. No saved answer opens a folder.
    this.changed();
    return this.#choices;
  }
  async refresh(): Promise<void> {
    if (
      this.#read((r) =>
        r.prepare("SELECT 1 FROM folders WHERE opened_by='helper' AND revoked_at IS NULL LIMIT 1").get(),
      )
    )
      await this.choices();
  }
  readonly #held = new Set<Held>();

  /** `tell`: something was taken away, and Xinu Host has to hear of it when the transaction is over. */
  constructor(o: {
    ask?: () => Promise<FolderInfo[]>;
    read: <T>(fn: (r: Reader) => T) => T;
    clock: Clock;
    dataRoot: string;
    tell: () => void;
  }) {
    this.#ask = o.ask;
    this.#read = o.read;
    this.#clock = o.clock;
    this.#dataRoot = o.dataRoot;
    this.#tell = o.tell;
    this.#where = new Whereabouts(o.clock);
  }

  list(space?: string): Folder[] {
    return this.#read((r) => folderRows(r, this.#choices)).flatMap(({ folder: f, counts }) =>
      counts && (space === undefined || f.space === space) && present(f) ? [f] : [],
    );
  }

  away(space: string): Folder[] {
    return this.#read((r) => folderRows(r, this.#choices)).flatMap(({ folder: f, counts }) =>
      counts && f.space === space && !present(f) ? [f] : [],
    );
  }

  layers(space: string): Layer[] {
    const [signed, taken, latest] = this.#read(
      (r) => [folderRows(r, this.#choices), takenBack(r), latestOf(r)] as const,
    );
    const rows = signed.map(({ folder, counts, number }) => ({
      ...{ folder, number, isSigned: counts },
      counts: counts && present(folder),
    }));
    const roots = (): string[] => rows.flatMap((r) => (r.counts ? [r.folder.path] : []));
    // Where the owner has said twice what a folder is, the last word goes with it.
    const givesLess: Known[] = [
      ...taken,
      ...rows.flatMap(({ folder: f, number, isSigned }) =>
        isSigned && f.space === space && f.access === 'write'
          ? []
          : [{ id: f.id, path: f.path, label: f.label, number }],
      ),
    ].filter((k) => k.number === null || latest.get(k.number) === k.id);
    const now = givesLess.flatMap((k) => {
      const path = this.#nowAt(k, roots);
      return path === null ? [] : [{ path, label: k.label }];
    });
    const closed = new Map([...taken, ...now].map((c) => [c.path, c]));
    return layered(rows, space, [...closed.values()]);
  }

  /** Where a folder is that is not at its path any more. Null: it is still there, or nobody can say. */
  #nowAt({ path, number }: Known, roots: () => readonly string[]): string | null {
    // The owner has had it forgotten.
    if (path === '') return null;
    const at = leadsTo(path);
    if (number !== null)
      return at === path && numberOf(path) === number ? null : this.#where.find(number, path, roots);
    // Most disks of a Mac find it by its old name when only its capitals are others.
    return at !== null && at !== path && folded(at) === folded(path) ? at : null;
  }

  confirm(t: Tx, item: Json): void {
    const { folderId, space, label, path, access, authority, hostChoice } = item as Partial<Confirmed>;
    const wrong = (why: string): never => {
      throw new XinuError('invalid_argument', why);
    };
    if (typeof space !== 'string' || !SPACE.test(space)) return wrong('a folder belongs to a space');
    if (typeof label !== 'string' || label.trim() === '' || label.length > MAX_LABEL)
      return wrong(`a folder has a label of at most ${MAX_LABEL} characters`);
    if (folderId === undefined || path === undefined || access === undefined || authority === undefined)
      return wrong('the folder is not whole');
    if (
      !permits(this.#choices, { id: folderId, path, access, ...(hostChoice !== undefined && { hostChoice }) })
    )
      return wrong('Choose this folder and its access in Xinu Host.');
    const root = realpathSync.native(this.#dataRoot);
    if (!hostChoice && needsHost(path)) return wrong('Choose this folder in Xinu Host.');
    if (!hostChoice && leadsTo(path) !== path)
      return wrong('the path is no folder, or a link; give the folder itself');
    if (path === '/' || isSensitive(path) || isIn(folded(path), folded(root)))
      throw new XinuError('policy_blocked', 'this folder is never opened to a bot');
    const { deviceId, space: signed } = parseSignedBody(authority.body, ['folder']);
    if (signed !== space) return wrong('another space was signed');
    // One folder has one rule in a space, so the newer signature takes the place of the one before.
    for (const { id } of foldersAt(t, path, space)) this.revoke(t, id);
    t.prepare(
      `INSERT INTO folders (id, space, label, path, opened_by, access, device_id, body, key_id, signature, created_at,
         file_no,host_choice)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[folderId, space, t.clean(label, null), path, hostChoice ? 'helper' : 'daemon', access, deviceId],
      ...[
        authority.body,
        authority.keyId,
        authority.signature,
        this.#clock.now(),
        hostChoice ? null : numberOf(path),
        hostChoice ?? null,
      ],
    ]);
    // It can lie in one that somebody has, and give less than that one.
    openOf(t).afterCommit.push(() => this.changed());
  }

  isAway(folderId: string): boolean {
    if (
      this.#offline &&
      this.#read((r) =>
        r
          .prepare("SELECT 1 FROM folders WHERE id=? AND opened_by='helper' AND revoked_at IS NULL")
          .get([folderId]),
      )
    )
      return true;
    return this.#read((r) => folderRows(r, this.#choices)).some(
      ({ folder: f, counts }) => counts && f.id === folderId && !present(f),
    );
  }

  revoke(t: Tx, folderId: string): void {
    const done = t
      .prepare('UPDATE folders SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run([this.#clock.now(), folderId]);
    if (done.changes === 0) throw new XinuError('not_found', 'no such folder');
    this.#tell();
    openOf(t).afterCommit.push(() => this.changed());
  }

  takeBack(t: Tx, folderId: string): boolean {
    const row = t.prepare('SELECT revoked_at FROM folders WHERE id = ?').get([folderId]);
    if (row === undefined) throw new XinuError('not_found', 'no such folder');
    if (row['revoked_at'] !== null) return false;
    this.revoke(t, folderId);
    return true;
  }

  hold(space: string, folderIds: readonly string[], writes = folderIds): FolderHold {
    const end = new AbortController();
    if (folderIds.length === 0) return { signal: end.signal, release: () => undefined };
    const layers = this.layers(space);
    const held: Held = { ...{ space, ids: folderIds, writes, end }, shut: shutOf(layers) };
    if (!hasAll(layers, held)) throw new XinuError('not_found', 'a folder is not open any more');
    this.#held.add(held);
    return { signal: end.signal, release: () => void this.#held.delete(held) };
  }

  changed(): void {
    for (const held of [...this.#held]) {
      if (hasAll(this.layers(held.space), held)) continue;
      this.#held.delete(held);
      held.end.abort();
    }
  }

  /** Those that a device opened which was never the owner's. */
  close(t: Tx, devices: readonly string[]): string[] {
    const theirs = t
      .prepare(
        `SELECT id, label FROM folders WHERE revoked_at IS NULL
           AND device_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
      )
      .all([JSON.stringify(devices)]);
    for (const { id } of theirs) this.revoke(t, String(id));
    if (theirs.length === 0) return [];
    return [
      `Closed to every bot: the folders that it had opened (${theirs.map((f) => String(f['label'])).join(', ')}).`,
    ];
  }

  tellMoved(t: Tx): void {
    this.#noteNumbers(t);
    const open = t.prepare(
      `SELECT 1 AS n FROM cards WHERE kind = 'notice' AND state = 'open'
         AND json_extract(body, '$.code') = ? AND json_extract(body, '$.text') = ?`,
    );
    for (const { folder: f, counts } of folderRows(t, this.#choices)) {
      if (!counts || present(f)) continue;
      if (needsHost(f.path)) {
        const text = `Choose “${f.label}” in Xinu Host under Permissions, then share it with ${f.space} again.`;
        if (open.get([MOVED, text]) === undefined)
          putNotice(t, { code: MOVED, text, actions: ['open', 'ack'] });
        continue;
      }
      const text = `The folder "${f.label}" is not where it was. Bots cannot use it until you choose it again.`;
      if (open.get([MOVED, text]) === undefined) putNotice(t, { code: MOVED, text });
    }
  }

  /**
   * For those of an earlier version, and for one that another took the place of while it is in no open folder any more, as
   * after a restore: the number then says nothing here.
   */
  #noteNumbers(t: Tx): void {
    const roots = (): string[] =>
      folderRows(t, this.#choices).flatMap(({ folder, counts }) => (counts ? [folder.path] : []));
    const rows = t
      .prepare("SELECT id, path, file_no FROM folders WHERE opened_by = 'daemon' AND path <> '' ORDER BY id")
      .all();
    for (const row of rows) {
      const [path, was] = [String(row['path']), textOrNull(row['file_no'])];
      const number = leadsTo(path) === path ? numberOf(path) : null;
      if (number === null || number === was) continue;
      const old = was === null ? null : this.#where.find(was, path, roots);
      if (old !== null && roots().some((root) => isIn(old, root))) continue;
      t.prepare('UPDATE folders SET file_no = ? WHERE id = ?').run([number, String(row['id'])]);
    }
  }
}

interface Confirmed extends Omit<Folder, 'id' | 'copiedBy' | 'editsCopied'> {
  folderId: string;
  authority: { body: string; keyId: string; signature: string };
}

/** The paths where nothing is open, and those where nothing may be written. */
interface Shut {
  closed: ReadonlySet<string>;
  fixed: ReadonlySet<string>;
}
const shutOf = (layers: readonly Layer[]): Shut => ({
  closed: new Set(layers.flatMap((l) => (l.folder === null ? [l.path] : []))),
  fixed: new Set(layers.flatMap((l) => (l.folder?.access === 'write' ? [] : [l.path]))),
});
/** Each of its folders is open, and nothing in one of them gives less since. */
function hasAll(
  layers: readonly Layer[],
  { ids, writes, shut }: Pick<Held, 'ids' | 'writes' | 'shut'>,
): boolean {
  const open = layers.flatMap(({ folder }) => (folder !== null && ids.includes(folder.id) ? [folder] : []));
  const written = open.filter((f) => f.access === 'write' && writes.includes(f.id));
  const now = shutOf(layers);
  const isLess = (what: keyof Shut, of: readonly Folder[]): boolean =>
    [...now[what]].some((path) => !shut[what].has(path) && of.some((f) => isIn(path, f.path)));
  return new Set(ids).size === open.length && !isLess('closed', open) && !isLess('fixed', written);
}

/** A folder that somebody opened once: where it was then, and the number by which its disk knows it. */
interface Known extends Pick<Layer, 'path' | 'label'> {
  id: string;
  number: string | null;
}
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * Every place that was open once and was taken back, also one that only Xinu Host still knows of, as after an old copy of
 * the database was put back. `layered` leaves out what was signed again.
 */
const takenBack = (r: Reader): Known[] =>
  r
    .prepare(
      `SELECT id, path, label, file_no FROM folders WHERE revoked_at IS NOT NULL
       UNION ALL SELECT key, value ->> '$.path', NULL, NULL FROM host_closed
         WHERE kind = 'folder' AND value IS NOT NULL
       ORDER BY label`,
    )
    .all()
    .map((row) => {
      const path = String(row['path']);
      const label = String(row['label'] ?? basename(path));
      return { id: String(row['id']), path, label, number: textOrNull(row['file_no']) };
    });

/** For each number the row that speaks of it last. */
const latestOf = (r: Reader): Map<string, string> =>
  new Map(
    r
      .prepare(
        `SELECT file_no, id FROM folders WHERE file_no IS NOT NULL
         ORDER BY created_at, rowid`,
      )
      .all()
      .map((row) => [String(row['file_no']), String(row['id'])]),
  );

/** `counts`: the owner's signature vouches for the row at this moment. One that somebody wrote or changed opens nothing. */
function permits(
  choices: readonly FolderInfo[],
  f: Pick<Folder, 'id' | 'hostChoice' | 'path' | 'access'>,
): boolean {
  // Earlier signatures, including ones restored from backup, predate the Host picker.
  if (f.hostChoice === undefined) return !f.id.startsWith('fld_H');
  return (
    f.id.startsWith('fld_H' + f.hostChoice.slice(4, 19)) &&
    choices.some(
      (c) =>
        c.folderId === f.hostChoice && c.path === f.path && (f.access === 'read' || c.access === 'write'),
    )
  );
}
function folderRows(
  r: Reader,
  choices: readonly FolderInfo[],
): { folder: Folder; counts: boolean; number: string | null }[] {
  const rows = r.prepare('SELECT * FROM folders WHERE revoked_at IS NULL ORDER BY id').all();
  return rows.map((row) => {
    const f: Folder = {
      ...(typeof row['host_choice'] === 'string' && { hostChoice: row['host_choice'] }),
      ...{ id: String(row['id']), space: String(row['space']), label: String(row['label']) },
      ...{ path: String(row['path']), access: row['access'] as Folder['access'] },
    };
    const number = textOrNull(row['file_no']);
    try {
      const body = parseSignedBody(String(row['body']), ['folder']);
      const signed = { body: String(row['body']), keyId: String(row['key_id']) };
      checkSigned(r, { ...signed, signature: String(row['signature']) }, body);
      const same =
        body.folderId === f.id &&
        (row['opened_by'] === 'helper') === (f.hostChoice !== undefined) &&
        permits(choices, f) &&
        body.path === f.path &&
        body.access === f.access &&
        !isFolderClosed(r, f.id);
      const { copiedBy, editsCopied } = body;
      const said = {
        ...(copiedBy === undefined ? {} : { copiedBy }),
        ...(editsCopied === true && { editsCopied }),
      };
      return { folder: { ...f, ...said }, counts: same && body.space === f.space, number };
    } catch {
      return { folder: f, counts: false, number };
    }
  });
}
