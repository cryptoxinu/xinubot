/** Runs in the place of a newer daemon of a try-out, and writes down with which words it was started. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const words = process.argv.slice(2);
writeFileSync(join(words[words.indexOf('--data') + 1] ?? '', 'words.json'), JSON.stringify(words));
