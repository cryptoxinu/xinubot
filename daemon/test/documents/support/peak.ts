import { readFileSync } from 'node:fs';
import { carryOut } from '../../../src/documents/work.ts';

/** Fills a form as the first of the two processes does, and tells how many bytes it held at most. */
const [path = '', field = ''] = process.argv.slice(2);
const old = readFileSync(path);
const work = { is: 'write', change: { op: 'fill', fields: { [field]: 'x' } } } as const;
const { answer } = await carryOut(
  { files: { input: { name: 'a.pdf', tag: '0'.repeat(64) } }, today: '2026-12-24', work },
  () => old,
);
process.stdout.write(JSON.stringify({ peak: process.resourceUsage().maxRSS * 1024, notes: answer['notes'] }));
