import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { dirname } from 'node:path';
import { toolPath } from './fetch-tools.ts';
import { ROOT } from './lib.ts';

// The parts of `apps/ios/surfaces.yml` are in every build but those that say NO, as they need profiles of their own.
// That of `apps/ios/pairing.yml` is in none but those that say YES, until its trial on a real phone was passed.
const env = {
  ...process.env,
  XINU_SURFACES: process.env['XINU_SURFACES'] ?? 'YES',
  XINU_HOUSE_PAIRING: process.env['XINU_HOUSE_PAIRING'] ?? 'NO',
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
