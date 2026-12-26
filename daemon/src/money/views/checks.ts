import { XinuError } from '../../errors.ts';

/** A check that the file fails. Nothing of it is written then. */
export const fails = (check: string, message: string): never => {
  throw new XinuError('invalid_argument', `nothing was written: ${message}`, { reason: 'check', check });
};
export const badCell = (what: string, line: number): never =>
  fails('cell', `${what} in line ${line} of the file cannot be read in one way`);
