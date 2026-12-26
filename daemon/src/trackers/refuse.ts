import { XinuError } from '../errors.ts';

/** What was given is no tracker, or no value of one. `field`: which part of it. */
export const refuse = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};
