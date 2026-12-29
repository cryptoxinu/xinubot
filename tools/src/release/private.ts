import { createHash } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readFileSync, readdirSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Gh } from '../owner-setup/github.ts';
import { byVersion } from '../released/versions.ts';
import { IMAGE, PART_BYTES, PROOF } from '../../../daemon/src/update/fetch.ts';
import { readRelease } from '../../../daemon/src/update/release.ts';

const LIST = 'release.json';
const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;
const SHA = /^[0-9a-f]{40}$/;
const FILES = [
  IMAGE,
  PROOF,
  LIST,
  'Xinu-Bot.dmg',
  'Xinu-Bot.dmg.sigstore.json',
  'Xinu-Install.dmg',
  'dependencies.json',
].sort();

function parts(file: string, use: (bytes: Buffer, index: number) => void): string {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const bytes = Buffer.allocUnsafe(PART_BYTES);
    let index = 0;
    for (;;) {
      let n = 0;
      while (n < bytes.length) {
        const count = readSync(fd, bytes, n, bytes.length - n, null);
        if (count === 0) break;
        n += count;
      }
      if (n === 0) break;
      const part = bytes.subarray(0, n);
      hash.update(part);
      use(part, index++);
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

/** Exactly the files of the approved run. No draft name, release metadata or later re-signing substitutes for it. */
function checked(folder: string, version: string, commit: string): Map<string, string> {
  const files = join(folder, 'files');
  if (readdirSync(files).sort().join('\n') !== FILES.join('\n'))
    throw new Error('The draft has a different set of files');
  const hashes = new Map(FILES.map((name) => [name, parts(join(files, name), () => undefined)]));
  const sum = createHash('sha256');
  for (const [name, hash] of hashes) sum.update(`${hash}  ${name}\n`);
  if (sum.digest('hex') !== readFileSync(join(folder, 'receipt', 'approved'), 'utf8').trim())
    throw new Error('The draft differs from the approved build');
  const entry = readRelease(readFileSync(join(files, LIST), 'utf8'));
  if (entry.version !== version || entry.commit !== commit || hashes.get(IMAGE) !== entry.sha256)
    throw new Error('The approved build is for another version or commit');
  return hashes;
}

interface Index {
  current?: string;
  /** The blob id of each approved manifest, kept for withdrawal. */
  lists: Record<string, string>;
  withdrawn: string[];
}
interface Base {
  head: string;
  tree: string;
  index: Index;
}
interface FileEntry {
  path: string;
  sha: string | null;
  type: 'blob';
  mode: '100644';
}
const file = (path: string, sha: string | null): FileEntry => ({ path, sha, type: 'blob', mode: '100644' });

function indexOf(value: string): Index {
  const index = JSON.parse(value) as Index;
  const entries = Object.entries(index.lists);
  if (
    !entries.every(([v, id]) => VERSION.test(v) && SHA.test(id)) ||
    !Array.isArray(index.withdrawn) ||
    !index.withdrawn.every((v) => Object.hasOwn(index.lists, v)) ||
    (index.current === undefined
      ? entries.length !== 0 && index.withdrawn.length === 0
      : !Object.hasOwn(index.lists, index.current) || index.withdrawn.includes(index.current))
  )
    throw new Error('The private release list cannot be read');
  return index;
}

/** A separate, private repository, initialized once with an empty index. Only the desk writes, using its own login.
 * One fast-forward changes the manifest, its parts and the withdrawal record together. No workflow has this login. */
export class PrivateFeed {
  readonly #gh: Gh;
  readonly #repo: string;
  readonly #at: string;
  constructor(gh: Gh, repository: string) {
    this.#gh = gh;
    this.#repo = repository;
    this.#at = `repos/${repository}-updates`;
  }
  #api<T>(path: string, body?: object, method = 'POST'): T {
    const args = body === undefined ? [] : ['--method', method, '--input', '-'];
    return JSON.parse(
      this.#gh(['api', this.#at + path, ...args], body === undefined ? undefined : JSON.stringify(body)),
    ) as T;
  }
  #private(): void {
    const repo = this.#api<{ private: boolean; fork: boolean; full_name: string; visibility: string }>('');
    if (
      repo.private !== true ||
      repo.visibility !== 'private' ||
      repo.fork !== false ||
      repo.full_name.toLowerCase() !== `${this.#repo}-updates`.toLowerCase()
    )
      throw new Error('The update repository must be private and owned separately from any fork');
  }
  #read(path: string, ref: string): string {
    return this.#gh([
      'api',
      '-H',
      'Accept: application/vnd.github.raw+json',
      `${this.#at}/contents/${path}?ref=${ref}`,
    ]);
  }
  #base(): Base {
    this.#private();
    const { sha: head, commit } = this.#api<{ sha: string; commit: { tree: { sha: string } } }>(
      '/commits/main',
    );
    if (!SHA.test(head) || !SHA.test(commit.tree.sha)) throw new Error('Missing private release branch');
    const index = indexOf(this.#read('index.json', head));
    if (index.current !== undefined) {
      const entry = this.#api<{ sha: string }>(`/contents/${LIST}?ref=${head}`);
      if (entry.sha !== index.lists[index.current])
        throw new Error('The private manifest differs from the approved copy');
    }
    return { head, tree: commit.tree.sha, index };
  }
  read(): Index {
    return this.#base().index;
  }
  #write(path: string, body: object): string {
    const { sha } = this.#api<{ sha: string }>(path, body);
    if (!SHA.test(sha)) throw new Error('GitHub did not accept a release file');
    return sha;
  }
  #blob(bytes: Buffer): string {
    this.#private();
    return this.#write('/git/blobs', { encoding: 'base64', content: bytes.toString('base64') });
  }
  #commit(base: Base, index: Index, version: string | undefined, files: FileEntry[]): void {
    const list = version === undefined ? this.#blob(Buffer.from('null')) : index.lists[version];
    if (!list) throw new Error('No earlier version is available');
    const tree = this.#write('/git/trees', {
      base_tree: base.tree,
      tree: [
        ...files,
        file('index.json', this.#blob(Buffer.from(JSON.stringify({ ...index, current: version })))),
        file(LIST, list),
      ],
    });
    const sha = this.#write('/git/commits', {
      tree,
      parents: [base.head],
      message: version === undefined ? 'Withdraw the last offer' : `Offer ${version}`,
    });
    this.#private();
    this.#api('/git/refs/heads/main', { sha, force: false }, 'PATCH');
    const seen = this.#read(LIST, 'main');
    if (
      seen !== this.#read(LIST, sha) ||
      (version === undefined ? seen !== 'null' : readRelease(seen).version !== version) ||
      this.read().current !== version
    )
      throw new Error('The private offer could not be confirmed. Check pnpm release state.');
  }
  withdraw(version: string, previous: string | undefined): void {
    const base = this.#base();
    const { index } = base;
    if (
      index.current !== version ||
      (previous !== undefined &&
        (!Object.hasOwn(index.lists, previous) ||
          index.withdrawn.includes(previous) ||
          byVersion(previous, version) <= 0))
    )
      throw new Error('The releases have changed. Look again with pnpm release state');
    this.#commit(base, { ...index, withdrawn: [...index.withdrawn, version] }, previous, [
      // A host that saw this offer before withdrawal still asks for a fresh proof, even with a cached image.
      file(`mac-v${version}/${PROOF}`, null),
    ]);
  }
  deliver(version: string, commit: string, run: number): void {
    const base = this.#base();
    const { index } = base;
    if (
      !VERSION.test(version) ||
      !SHA.test(commit) ||
      Object.hasOwn(index.lists, version) ||
      (index.current !== undefined && byVersion(version, index.current) >= 0)
    )
      throw new Error('This version cannot replace the current offer');
    const folder = mkdtempSync(join(tmpdir(), 'xinu-private-'));
    try {
      const files = join(folder, 'files');
      this.#gh([
        'run',
        'download',
        String(run),
        '--repo',
        this.#repo,
        '--name',
        'approved',
        '--dir',
        join(folder, 'receipt'),
      ]);
      this.#gh(['release', 'download', `mac-v${version}`, '--repo', this.#repo, '--dir', files]);
      const hashes = checked(folder, version, commit);
      const entries: FileEntry[] = [];
      const prefix = `mac-v${version}/`;
      const image = parts(join(files, IMAGE), (bytes, i) =>
        entries.push(file(`${prefix}${IMAGE}.${i}`, this.#blob(bytes))),
      );
      const small = (name: string): string => {
        const bytes = readFileSync(join(files, name));
        if (createHash('sha256').update(bytes).digest('hex') !== hashes.get(name))
          throw new Error('The draft changed');
        return this.#blob(bytes);
      };
      if (image !== hashes.get(IMAGE)) throw new Error('The image changed');
      entries.push(file(prefix + PROOF, small(PROOF)));
      this.#commit(base, { ...index, lists: { ...index.lists, [version]: small(LIST) } }, version, entries);
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  }
}
