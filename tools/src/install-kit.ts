import { chmodSync, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fetchTool, pinnedTools, toolPath } from './fetch-tools.ts';
import { ROOT, isMain } from './lib.ts';

/**
 * Lays the folder that an administrator installs a release from, on a Mac with neither this repository nor Homebrew:
 *
 *   node tools/src/install-kit.ts <folder>
 *
 * It holds the scripts where they lie here, `gh`, which checks where an image was built, and the page for the owner. The
 * names of the builder come into it when the release is signed, as `apps/mac/Config/Identity.local.xcconfig`. The release
 * then packs it as a signed and notarised image, so that macOS can say who made it before any of it runs.
 */
export function layKit(folder: string, gh: { program: string; licence: string }): void {
  const files: [place: string, from: string][] = [
    ['scripts/install-mac.sh', join(ROOT, 'scripts/install-mac.sh')],
    ['scripts/verify-release.sh', join(ROOT, 'scripts/verify-release.sh')],
    ['scripts/home-setup.sh', join(ROOT, 'scripts/home-setup.sh')],
    ['set-up-once.md', join(ROOT, 'docs/operations/set-up-once.md')],
    ['bin/gh', gh.program],
    ['licences/gh.txt', gh.licence],
  ];
  for (const [place, from] of files) {
    mkdirSync(dirname(join(folder, place)), { recursive: true });
    copyFileSync(from, join(folder, place));
    if (/^(?:bin|scripts)\//.test(place)) chmodSync(join(folder, place), 0o755);
  }
}

if (isMain(import.meta.url)) {
  const [folder] = process.argv.slice(2);
  if (folder === undefined) throw new Error('usage: install-kit.ts <folder>');
  const pins = { platform: 'install-kit' };
  for (const tool of pinnedTools().filter((t) => t.platform === pins.platform)) await fetchTool(tool);
  const program = toolPath('gh', pins);
  layKit(folder, { program, licence: join(dirname(program), '..', 'LICENSE') });
}
