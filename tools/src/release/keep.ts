import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readManifests } from '../../../daemon/src/access/manifest.ts';
import { git } from '../git.ts';
import { checkFiles } from '../released/check.ts';
import { filesOfRelease, INSTALLATION, KEPT, MADE_FROM, SHIPPED } from '../released/folder.ts';
import type { UnderWay } from './facts.ts';
import { NEXT, NOTES, type Note, waiting, wasTold } from './notes.ts';
import { branchOf } from './steps.ts';
import { inTree } from './tree.ts';

/** What a repair tells when none of its commits brought a note. */
const REPAIR: Note = { for: 'owner', text: 'This version repairs faults. Nothing else is new.' };

/** The notes that wait, the newest first. A branch that brings nothing is not told, and nothing is told twice. */
function joined(root: string, kind: UnderWay['kind']): Note[] {
  const at = (file: string): number => Number(git(root, ['log', '-1', '--format=%ct', '--', file]).trim());
  const isTold = wasTold(root);
  const notes = waiting(root)
    .map(({ file, note }) => ({ note, at: at(file) }))
    .sort((a, b) => b.at - a.at)
    .flatMap(({ note }) =>
      note === null || note.for === 'none' || isTold(note)
        ? []
        : [{ for: note.for, ...(note.safety === true ? { safety: note.safety } : {}), text: note.text }],
    );
  return notes.length === 0 && kind === 'repair' ? [REPAIR] : notes;
}

/** What full access turns on in this release stands as it is from now on, and its number is used once (`check:manifest`). */
function ships(root: string): void {
  const before = JSON.parse(readFileSync(join(root, SHIPPED), 'utf8')) as { id: number; digest: string }[];
  const known = new Set(before.map((s) => s.digest));
  const more = [...readManifests(dirname(join(root, SHIPPED)))].flatMap(([digest, { id }]) =>
    known.has(digest) ? [] : [{ id, digest }],
  );
  if (more.length > 0)
    writeFileSync(join(root, SHIPPED), `${JSON.stringify([...before, ...more], null, 2)}\n`);
}

/**
 * One commit on the branch of the release: what GitHub made in `made`, and the notes, which leave `releases/next`. It is
 * pushed only while the branch is still where it was read.
 */
export function keep(repo: string, now: UnderWay, made: string): void {
  const { version, kind, head } = now;
  const names = readdirSync(made).sort();
  if (names.join() !== [...KEPT, MADE_FROM].sort().join())
    throw new Error(`GitHub made ${names.join(', ')}, and that is not what a release leaves behind`);
  inTree(repo, head, (root) => {
    const folder = join(root, 'releases', version);
    if (existsSync(folder)) throw new Error(`releases/${version} is there already, and it is made once`);
    // The digests came with the files, so they prove nothing. All but the installation is worked out from the commit.
    const files = filesOfRelease(root, head, readFileSync(join(made, INSTALLATION)));
    for (const [name, bytes] of files)
      if (!bytes.equals(readFileSync(join(made, name))))
        throw new Error(
          `${name} from GitHub is not what ${head.slice(0, 12)} gives, so nothing was taken. If this folder is behind main, update it first`,
        );
    const notes = joined(root, kind);
    mkdirSync(folder, { recursive: true });
    for (const [name, bytes] of files) writeFileSync(join(folder, name), bytes);
    writeFileSync(join(folder, NOTES), `${JSON.stringify(notes, null, 1)}\n`);
    for (const { file } of waiting(root)) rmSync(join(root, file));
    ships(root);
    const [fault] = checkFiles(root);
    if (fault !== undefined) throw new Error(`${fault.file}: ${fault.rule}`);
    const next = existsSync(join(root, NEXT)) ? [NEXT] : [];
    git(root, ['add', '--all', '--', `releases/${version}`, SHIPPED, ...next]);
    git(root, ['commit', '--quiet', '-m', `chore: what release ${version} leaves behind`]);
    const ref = `refs/heads/${branchOf(now)}`;
    git(root, ['push', '--quiet', `--force-with-lease=${ref}:${head}`, 'origin', `HEAD:${ref}`]);
  });
}
