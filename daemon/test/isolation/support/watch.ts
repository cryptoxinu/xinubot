/**
 * Loaded before the daemon of an installation under test. The runtime is told which folders are this installation's own
 * and only notes what goes beyond them; each note goes to the standard output, which the daemon does not use.
 */
import { subscribe } from 'node:diagnostics_channel';
import fs, { writeSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

// A runtime that watches refuses to wait for the disk. What was written stays with the system when a process is killed.
fs.fsyncSync = () => undefined;
syncBuiltinESMExports();
const file = await open(import.meta.filename);
(Object.getPrototypeOf(file) as typeof file).sync = () => Promise.resolve();
await file.close();

subscribe('node:permission-model:fs', (message) => writeSync(1, `${JSON.stringify(message)}\n`));
