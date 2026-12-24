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

/** A commit with all before it, the newest first. */
export function* history(objects: Objects, from: string): Generator<Commit & { oid: string }> {
  for (let oid: string | null = from; oid !== null;) {
    const commit = readCommit(objects, oid);
    yield { oid, ...commit };
    oid = commit.parent;
  }
}
