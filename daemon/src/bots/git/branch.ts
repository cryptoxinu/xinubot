import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FRESH, OID, Objects, putFile } from './objects.ts';
import { filesUnder } from './trees.ts';

const BRANCH = 'refs/heads/main';
/** No reflog, so that nothing remembers an old commit, and no tidying up by itself. */
const CONFIG = `[core]
\trepositoryformatversion = 0
\tfilemode = false
\tbare = false
\tlogallrefupdates = false
\tsymlinks = false
[gc]
\tauto = 0
`;

/** What lies in `home/` and is no part of its history: the copy of the policy, and what a Mac leaves behind. */
const EXCLUDE = `/rules/\n.DS_Store\n${FRESH}*\n`;

/** The folder `.git`: objects, one branch and the index, and nothing that runs. */
export class Repository {
  readonly dir: string;
  readonly objects: Objects;

  constructor(dir: string) {
    this.dir = dir;
    this.objects = new Objects(join(dir, 'objects'));
  }

  /** Makes what is missing. HEAD comes last: with it git takes the folder for a repository. */
  make(): this {
    if (existsSync(join(this.dir, 'HEAD'))) return this;
    for (const folder of ['objects/pack', 'objects/info', 'refs/heads', 'refs/tags', 'info'])
      mkdirSync(join(this.dir, folder), { recursive: true, mode: 0o700 });
    putFile(join(this.dir, 'config'), CONFIG);
    putFile(join(this.dir, 'info', 'exclude'), EXCLUDE);
    putFile(join(this.dir, 'HEAD'), `ref: ${BRANCH}\n`);
    return this;
  }

  /** The commit of the branch. Null when there is none, or when something else than a commit stands there. */
  branch(): string | null {
    for (const [file, form] of [
      [BRANCH, /^([0-9a-f]{40})\s*$/],
      ['packed-refs', new RegExp(`^([0-9a-f]{40}) ${BRANCH}$`, 'm')],
    ] as const) {
      const path = join(this.dir, file);
      const oid = existsSync(path) ? form.exec(readFileSync(path, 'latin1'))?.[1] : undefined;
      if (oid !== undefined && OID.test(oid)) return oid;
    }
    return null;
  }

  /** Whether HEAD names another branch, or a remote was added by hand. */
  changedByHand(): { head: boolean; remote: boolean } {
    const read = (file: string): string => {
      const path = join(this.dir, file);
      return existsSync(path) ? readFileSync(path, 'utf8') : '';
    };
    return { head: read('HEAD').trim() !== `ref: ${BRANCH}`, remote: /^\s*\[remote/m.test(read('config')) };
  }

  /**
   * Moves the branch, and the index with it, so that `git status` shows what the owner changed and nothing else.
   * The index is made anew each time, so it may get lost.
   */
  moveTo(commit: string, tree: string): void {
    if (this.changedByHand().head) putFile(join(this.dir, 'HEAD'), `ref: ${BRANCH}\n`);
    putFile(join(this.dir, 'index'), indexOf(filesUnder(this.objects, tree)), false);
    putFile(join(this.dir, BRANCH), `${commit}\n`);
  }
}

/** Git's index, version 2. It names no sizes and times, so git compares the content of each file. */
function indexOf(files: ReadonlyMap<string, string>): Buffer {
  const rows = [...files].map(([path, oid]) => ({ name: Buffer.from(path), oid }));
  rows.sort((a, b) => a.name.compare(b.name));
  const head = Buffer.alloc(12);
  head.write('DIRC', 'latin1');
  head.writeUInt32BE(2, 4);
  head.writeUInt32BE(rows.length, 8);
  const parts = rows.map(({ name, oid }) => {
    // 62 bytes and the name, filled up with 1 to 8 zeros to a multiple of 8.
    const row = Buffer.alloc((Math.floor((62 + name.length) / 8) + 1) * 8);
    row.writeUInt32BE(0o100644, 24);
    row.write(oid, 40, 'hex');
    row.writeUInt16BE(Math.min(name.length, 0xfff), 60);
    name.copy(row, 62);
    return row;
  });
  const all = Buffer.concat([head, ...parts]);
  return Buffer.concat([all, createHash('sha1').update(all).digest()]);
}
