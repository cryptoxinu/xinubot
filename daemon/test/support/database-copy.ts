import { closeSync, copyFileSync, existsSync, openSync, readSync, rmSync } from 'node:fs';

/** The start of the write-ahead log, with the two numbers that are new each time SQLite begins it again. */
function logOf(database: string): string {
  if (!existsSync(`${database}-wal`)) return '';
  const file = openSync(`${database}-wal`, 'r');
  try {
    const head = Buffer.alloc(32);
    return head.subarray(0, readSync(file, head)).toString('hex');
  } finally {
    closeSync(file);
  }
}

/**
 * Copies the database of a daemon that runs, which lets nobody else open it. When the daemon moves its log into the
 * database between the two files and begins a new log, the copy has neither, so it is taken again.
 */
export function copyDatabase(from: string, to: string, copy: typeof copyFileSync = copyFileSync): void {
  for (let tries = 0; tries < 20; tries++) {
    const before = logOf(from);
    rmSync(`${to}-wal`, { force: true });
    copy(from, to);
    if (existsSync(`${from}-wal`)) copy(`${from}-wal`, `${to}-wal`);
    if (logOf(from) === before) return;
  }
  throw new Error('the database is never still for as long as a copy takes');
}
