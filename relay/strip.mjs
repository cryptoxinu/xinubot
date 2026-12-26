// node strip.mjs <from> <to>: writes each TypeScript file of a folder as the JavaScript that is in it.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import process from 'node:process';

const [from, to] = process.argv.slice(2);
mkdirSync(to, { recursive: true });
for (const name of readdirSync(from)) {
  const text = stripTypeScriptTypes(readFileSync(join(from, name), 'utf8'));
  writeFileSync(join(to, name.replace(/\.ts$/, '.js')), text.replace(/(from '\.\/\w+)\.ts'/g, "$1.js'"));
}
