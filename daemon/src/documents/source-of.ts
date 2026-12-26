import { XinuError } from '../errors.ts';
import type { DocSource } from './reader.ts';

/** A file as a call names it: one on this Mac, or one of a cloud account. */
export interface Given {
  path?: string;
  account?: string;
  fileId?: string;
}

/** Which of the two it is. The schema lets both through, for a model follows one flat shape better. */
export function sourceOf({ path, account, fileId }: Given): DocSource {
  if (path !== undefined && account === undefined && fileId === undefined) return path;
  if (path === undefined && fileId !== undefined)
    return { fileId, ...(account === undefined ? {} : { account }) };
  throw new XinuError('invalid_argument', 'source is {path}, or {fileId, account} for a file online');
}
