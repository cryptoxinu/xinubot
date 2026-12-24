/**
 * For a process that a test starts with a pipe as its stdin: ends it when the test is gone, however that ended. A test run
 * that is killed runs none of its teardown.
 */
export function endWithParent(): void {
  process.stdin.on('end', () => process.exit(4)).on('error', () => process.exit(4));
  process.stdin.resume();
}
