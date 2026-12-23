import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Until lane L35a fills in a check of the Mac chat app, it passes only while that app does not exist. */
export function stubMayPass(root: string): boolean {
  return !existsSync(join(root, 'apps', 'mac-client', 'project.yml'));
}

export function runStub(name: string, root: string): void {
  if (stubMayPass(root)) {
    console.log(`${name}: nothing to check yet`);
  } else {
    console.error(`${name}: the Mac chat app exists, but this check is still empty (lane L35a fills it in)`);
    process.exitCode = 1;
  }
}
