/**
 * The dependency list that goes out with a release: every package of the lock file and whatever else is in the apps and the
 * kit, each with its licence, and what is no package of the lock file with its source and its digest too.
 *
 *   node evals/update/evidence-list.ts > dependencies.json
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, isMain } from '../../tools/src/lib.ts';
import type { ResolvedPackage } from '../../tools/src/licences.ts';
import { type Part, type Tree, ourTree } from './evidence-tree.ts';

type Listed = ResolvedPackage & Partial<Part>;
export function dependencyList(tree: Pick<Tree, 'packages' | 'parts'>): { packages: Listed[] } {
  // No lock file knows the licence of a Swift package, a program or a model: `docs/plan/dependencies.md` does.
  const licences = JSON.parse(readFileSync(join(ROOT, 'tools/part-licences.json'), 'utf8')) as Record<
    string,
    string
  >;
  const parts = new Map(tree.parts().map((p) => [`${p.name}@${p.version}`, p]));
  return {
    packages: [
      ...tree.packages(),
      ...[...parts.values()].map((p) => ({ ...p, shipped: true, licence: licences[p.name] ?? null })),
    ],
  };
}

if (isMain(import.meta.url)) console.log(JSON.stringify(dependencyList(ourTree), null, 1));
