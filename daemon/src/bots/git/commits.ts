import { type Objects, damaged } from './objects.ts';

export interface Commit {
  tree: string;
  parent: string | null;
  at: number;
  message: string;
}
const WHO = 'Xinu Bot <xinu-bot@localhost>';

export function writeCommit(objects: Objects, c: Commit): string {
  const by = `${WHO} ${Math.floor(c.at / 1000)} +0000`;
  const lines = [
    `tree ${c.tree}`,
    ...(c.parent === null ? [] : [`parent ${c.parent}`]),
    ...[`author ${by}`, `committer ${by}`, '', c.message],
  ];
  return objects.write('commit', Buffer.from(lines.join('\n')));
}

/** The first parent alone: we never make a merge, and one made by hand is no part of our history. */
export function readCommit(objects: Objects, oid: string): Commit {
  const text = objects.body(oid, 'commit').toString('utf8');
  const cut = text.indexOf('\n\n');
  const head = cut < 0 ? text : text.slice(0, cut);
  const tree = /^tree ([0-9a-f]{40})$/m.exec(head)?.[1];
  const seconds = /^committer .* (\d+) [+-]\d{4}$/m.exec(head)?.[1];
  if (tree === undefined || seconds === undefined) throw damaged(`the commit ${oid}`);
  return {
    ...{ tree, parent: /^parent ([0-9a-f]{40})$/m.exec(head)?.[1] ?? null },
    ...{ at: Number(seconds) * 1000, message: cut < 0 ? '' : text.slice(cut + 2) },
  };
}

/** Whether it was written here. One of ours that somebody amended has our words still, and their name. */
export const isWrittenHere = (objects: Objects, oid: string): boolean => {
  const [head = ''] = objects.body(oid, 'commit').toString('latin1').split('\n\n', 1);
  return head.includes(`\ncommitter ${WHO} `);
};

/** Every parent: a merge has two, and a stash three. */
export const parentsOf = (objects: Objects, oid: string): string[] => {
  const [head = ''] = objects.body(oid, 'commit').toString('latin1').split('\n\n', 1);
  return [...head.matchAll(/^parent ([0-9a-f]{40})$/gm)].map(([, parent = '']) => parent);
};

/** The commit that a name stands for, also through a tag. Null for a name of something else. */
export function commitAt(objects: Objects, oid: string): string | null {
  for (let at = oid; ;) {
    const { type, body } = objects.read(at);
    if (type === 'commit') return at;
    const to = type === 'tag' ? /^object ([0-9a-f]{40})$/m.exec(body.toString('latin1'))?.[1] : undefined;
    if (to === undefined) return null;
    at = to;
  }
}

/**
 * The same commit on another tree and other parents: who made it, when, and every word of it stay. A signature goes,
 * as it would be wrong.
 */
export function moveCommit(
  from: Objects,
  to: Objects,
  oid: string,
  c: { tree: string; parents: readonly string[]; message: (text: string) => string },
): string {
  const body = from.body(oid, 'commit');
  const cut = body.indexOf('\n\n');
  const [head, message] = cut < 0 ? [body, Buffer.alloc(0)] : [body.subarray(0, cut), body.subarray(cut + 2)];
  const rows = head
    .toString('latin1')
    .replace(/^(?:gpgsig(?:-sha256)?|mergetag) .*(?:\n .*)*\n?/gm, '')
    .split('\n')
    .filter((row) => row !== '' && !/^(?:tree|parent) /.test(row));
  const said = message.toString('utf8');
  const says = c.message(said);
  return to.write(
    'commit',
    Buffer.concat([
      Buffer.from(
        [`tree ${c.tree}`, ...c.parents.map((p) => `parent ${p}`), ...rows, '', ''].join('\n'),
        'latin1',
      ),
      says === said ? message : Buffer.from(says),
    ]),
  );
}

/** A commit with all before it, the newest first. */
export function* history(objects: Objects, from: string): Generator<Commit & { oid: string }> {
  for (let oid: string | null = from; oid !== null;) {
    const commit = readCommit(objects, oid);
    yield { oid, ...commit };
    oid = commit.parent;
  }
}
