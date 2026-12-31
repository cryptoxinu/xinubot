import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { Unfitting } from '../outcome.ts';
import type { Resolved } from '../paths/guard.ts';
import { pathError } from '../paths/open.ts';
import type { ActionFacts } from '../types.ts';
import { bytes } from './parts.ts';

/** What a call says of itself, whatever stands at its place. `text`: what it would do, in the words of the call alone. */
export interface Said {
  /** The path as the call names it. */
  path: string;
  text: string;
  facts: Omit<ActionFacts, 'target' | 'payload'>;
}

/**
 * What is stated of a guarded place. Whether something is there, and what, is told to nobody before the owner has ordered it
 * or signed for it (R-711): a model that reads their order gets the call and no more, and a call that does not fit is judged
 * by the same facts as one that does. The sheet of the owner alone shows the change itself, or why there will be none.
 */
export async function ofGuarded(
  at: Resolved,
  said: Said,
  look: () => Promise<ActionFacts>,
): Promise<ActionFacts> {
  const target: JsonObject = { path: at.real, ...(at.named === undefined ? {} : { named: at.named }) };
  const forReader = { target, text: said.text };
  try {
    if (at.unreached !== undefined) throw at.unreached;
    const facts = await look();
    return { ...facts, target: { ...facts.target, ...target }, forReader };
  } catch (e) {
    const why = pathError(e, said.path);
    if (!(why instanceof XinuError)) throw e;
    const payload = bytes(`As it stands this cannot be done: ${why.message}\n\n${said.text}`);
    throw new Unfitting({ ...said.facts, target, payload, forReader }, why);
  }
}
