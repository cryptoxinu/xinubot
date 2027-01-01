import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { tempRoot } from './temp-store.ts';

/**
 * A copy of a checkout as the recipes of the guide make it: its packages lie elsewhere, behind a link. Both are real paths.
 * `name`: of the folder that the link leads to.
 */
export function linkedCheckout(t: TestContext, name = 'node_modules'): { root: string; packages: string } {
  const made = dirname(tempRoot(t));
  const [root, packages] = [join(made, 'copy'), join(made, 'installed', name)];
  for (const folder of [root, packages]) mkdirSync(folder, { recursive: true });
  symlinkSync(packages, join(root, 'node_modules'));
  return { root: realpathSync.native(root), packages: realpathSync.native(packages) };
}
