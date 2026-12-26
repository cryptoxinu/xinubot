import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** An invented export of a broker or a bank. */
export const exported = (name: string): string =>
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'money-files', name), 'utf8');
