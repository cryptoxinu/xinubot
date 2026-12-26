import { wrong } from './limits.ts';

/** The digits of a new number, once a workbook and a sheet online keep every one of them. */
export function digitsOf(n: string, ref: string): string {
  if (!/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(n) || !Number.isFinite(Number(n)))
    throw wrong(`the new value of ${ref} is no number`);
  if (
    n
      .replace(/[eE].*$/, '')
      .replaceAll(/[-.]/g, '')
      .replace(/^0+/, '').length > 15
  )
    throw wrong(`the new number of ${ref} has more than the 15 digits that a workbook keeps`);
  return n;
}
