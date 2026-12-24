import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';

let built: Promise<string> | null = null;

/** The program of the world, bundled as what ships is, once for each file of tests. Gives its path. */
export function worldProgram(): Promise<string> {
  built ??= (async () => {
    // Beside the bundle lie the files that it reads, so it has a folder of its own.
    const outDir = mkdtempSync(join(tmpdir(), 'xinu-world-'));
    after(() => rmSync(outDir, { recursive: true, force: true }));
    const programs = [
      { entry: 'evals/src/world/daemon-entry.ts', out: 'world.mjs' },
      { entry: 'daemon/src/tools/shell/keeper.ts', out: 'keeper.mjs' },
      { entry: 'daemon/src/web/fetch/page-reader.ts', out: 'page-reader.mjs' },
    ];
    await buildBundles({ kind: 'development', outDir, programs });
    return join(outDir, 'world.mjs');
  })();
  return built;
}
