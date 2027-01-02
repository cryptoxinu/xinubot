import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';

/** Loaded before a daemon that runs as a process of its own: for it the time is so much later, or earlier. */
const off = Number(process.env['XINU_TEST_OFF']);
const now = Date.now.bind(Date);
Date.now = () => now() + off;

/** A migration that no build has, by its file: the program takes it for one of its own and finds it outstanding. */
const own = process.env['XINU_TEST_MIGRATION'];
if (own !== undefined) {
  const { readdirSync, readFileSync } = fs;
  const list = (...of: Parameters<typeof readdirSync>): unknown => {
    const found = readdirSync(...of) as unknown[];
    return /\bstore\/migrations\/?$/.test(String(of[0])) ? [...found, basename(own)] : found;
  };
  const read = (...[path, ...how]: Parameters<typeof readFileSync>): unknown =>
    readFileSync(basename(String(path)) === basename(own) ? own : path, ...how);
  Object.assign(fs, { readdirSync: list, readFileSync: read });
  syncBuiltinESMExports();
}
