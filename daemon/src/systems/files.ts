import { isUtf8 } from 'node:buffer';
import { sha256Hex } from '@xinu/proto/signing';
import { StepFailed } from './failed.ts';
import { pngFault } from './png.ts';

/** A file of a result, by what it is and not by what its name says. */
export interface MadeFile {
  name: string;
  sha256: string;
  mediaType: 'text/plain' | 'text/csv' | 'application/json' | 'image/png';
  bytes: Buffer;
}
export const MOST_MADE = 3;
/** Of all of them together. */
export const MADE_BYTES = 20 * 1024 * 1024;
export const MADE_NAME = /^[A-Za-z0-9][\w. -]{0,79}\.(?:txt|md|csv|json|png)$/;

const bad = (name: string, why: string): never => {
  throw new StepFailed(`the file ${name} ${why}`, 'bad_file');
};
/** A cell that a program for tables would reckon out, or fetch something by. */
const FORMULA = /(?:^|[,;\t\n\r])[ "]*(?:[=@]|[+-](?![\d.]))/;

/** Text, a table of values or a picture. Anything else shows the owner nothing that code could answer for (rule 16). */
export function madeFile(name: string, bytes: Buffer): MadeFile {
  const of = { name, sha256: sha256Hex(bytes), bytes };
  if (name.endsWith('.png')) {
    const fault = pngFault(bytes);
    return fault === null ? { ...of, mediaType: 'image/png' } : bad(name, fault);
  }
  if (!isUtf8(bytes) || bytes.includes(0)) return bad(name, 'is no text');
  if (name.endsWith('.csv'))
    return FORMULA.test(bytes.toString('utf8'))
      ? bad(name, 'has a cell that is a formula. Write the value itself')
      : { ...of, mediaType: 'text/csv' };
  if (!name.endsWith('.json')) return { ...of, mediaType: 'text/plain' };
  try {
    JSON.parse(bytes.toString('utf8'));
  } catch {
    return bad(name, 'is no JSON');
  }
  return { ...of, mediaType: 'application/json' };
}
