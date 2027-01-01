import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { dirname } from 'node:path';
import { toolPath } from './fetch-tools.ts';
import { ROOT } from './lib.ts';

// The parts of `apps/ios/surfaces.yml` need profiles of their own, and the owner switches them on. So only this one word
// takes them in, and a slip of the hand leaves the app as it is without them.
// That of `apps/ios/pairing.yml` is in none but those that say YES, until its trial on a real phone was passed. The same
// holds for `transfer.yml` of both apps and trial E12 (L52b).
const surfaces = process.env['XINU_SURFACES'] === 'YES' ? 'YES' : 'NO';
const env = {
  ...process.env,
  XINU_SURFACES: surfaces,
  XINU_HOUSE_PAIRING: process.env['XINU_HOUSE_PAIRING'] ?? 'NO',
  XINU_WATCH: process.env['XINU_WATCH'] ?? 'NO',
  XINU_TRANSFER: process.env['XINU_TRANSFER'] ?? 'NO',
};
const xcodegen = toolPath('xcodegen');
for (const spec of globSync('apps/*/project.yml', { cwd: ROOT }).sort()) {
  execFileSync(xcodegen, ['generate', '--quiet', '--spec', spec, '--project', dirname(spec)], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });
  console.log(`generated the project of ${dirname(spec)}`);
}
console.log(`the parts of the phone app outside itself: ${surfaces}`);
