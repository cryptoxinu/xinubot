import { versionLine } from '@xinu/daemon/build-info';

if (process.argv.includes('--version')) {
  console.log(versionLine('xinu'));
} else {
  console.error('xinu: nothing to run yet. Try --version.');
  process.exitCode = 2;
}
