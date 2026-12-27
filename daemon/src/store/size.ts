import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** What everything below a folder takes on the disk. What is not there, or went meanwhile, takes nothing. */
export async function sizeOf(folder: string): Promise<number> {
  const all = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  const sizes = all
    .filter((f) => f.isFile())
    .map((f) =>
      stat(join(f.parentPath, f.name)).then(
        (s) => s.blocks * 512,
        () => 0,
      ),
    );
  return (await Promise.all(sizes)).reduce((a, b) => a + b, 0);
}
