import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import { isCut } from './cuts.ts';
import { plantAsked } from './planted.ts';

let folder: string | null = null;
let built: Promise<string> | null = null;
// Of the file and not of the case that builds first, so it stands here.
after(() => {
  if (folder !== null) rmSync(folder, { recursive: true, force: true });
});

/** The program of the world, bundled as what ships is, once for each file of tests. Gives its path. */
export function worldProgram(): Promise<string> {
  // A fault is put into the source as it is loaded, so then the source itself runs.
  if (isCut(plantAsked())) return Promise.resolve(join(import.meta.dirname, 'daemon-entry.ts'));
  built ??= (async () => {
    // Beside the bundle lie the files that it reads, so it has a folder of its own.
    const outDir = (folder = mkdtempSync(join(tmpdir(), 'xinu-world-')));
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
