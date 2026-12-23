import { versionLine } from './build-info.ts';

if (process.argv.includes('--version')) {
  console.log(versionLine('xinud'));
} else {
  console.error('xinud: nothing to run yet. Try --version.');
  process.exitCode = 2;
}
