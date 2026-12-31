import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { Unfitting } from '../outcome.ts';
import type { Resolved } from '../paths/guard.ts';
import { pathError } from '../paths/open.ts';
import type { ActionFacts } from '../types.ts';
import { bytes, pathsOf } from './parts.ts';
import { startsItself } from './starts.ts';

/** What a call says of itself, whatever stands at its place. */
export interface Said {
  /** The path as the call names it. */
  path: string;
  /** What it would do, in the words of the call alone: also a path stands here as the call names it. */
  text: string;
  /** The same for the sheet of the owner, who reads where it leads. */
  sheet: string;
  isWritten: boolean;
  facts: Omit<ActionFacts, 'target' | 'payload'>;
}

/** By its spelling alone: whether a folder is a package would have to be looked up, and that tells what stands there. */
const startsByName = (path: string): boolean => startsItself(`/${path}`, () => '');

/**
 * What is stated of a guarded place. Whether something is there, and what, is told to nobody before the owner has ordered it
 * or signed for it (R-711): a model that reads their order gets the call and no more, and a call that does not fit is judged
 * by the same facts as one that does. The sheet of the owner alone shows where it leads and the change itself, or why there
 * will be none. That is signed as `cannot`, so a yes to such a sheet lets nothing happen, whatever has come there since.
 */
export async function ofGuarded(
  at: Resolved,
  said: Said,
  look: () => Promise<ActionFacts>,
): Promise<ActionFacts> {
  const target: JsonObject = { path: at.real, ...(at.named === undefined ? {} : { named: at.named }) };
  const forReader = {
    ...{ target: { path: said.path }, text: said.text },
    startsByItself: said.isWritten && startsByName(said.path),
  };
  const paths = pathsOf([at]);
  try {
    if (at.unreached !== undefined) throw at.unreached;
    const facts = await look();
    return { ...facts, target: { ...facts.target, ...target }, paths, forReader };
  } catch (e) {
    const why = pathError(e, said.path);
    if (!(why instanceof XinuError)) throw e;
    const payload = bytes(`As it stands this cannot be done: ${why.message}\n\n${said.sheet}`);
    const cannot = { ...target, cannot: true };
    throw new Unfitting({ ...said.facts, target: cannot, payload, paths, forReader }, why);
  }
}
