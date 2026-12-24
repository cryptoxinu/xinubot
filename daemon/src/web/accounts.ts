import { Registry } from '../registry.ts';
import type { Store } from '../store/index.ts';
import type { AccountAnswer } from './types.ts';

const readers = new Registry<string, string>('tool that reads an account');
/** In `wire`: which tool searches an account of this kind (`accounts.kind`), as rung 1 names it. */
export const registerAccountTool = (kind: string, tool: string): void => readers.add(kind, tool);

const refused = (reason: string): AccountAnswer => ({ state: 'refused', reason });

/** Rung 1: a question about an account goes to the tool that reads it, or nowhere (rule 3). */
export function accountAnswer(store: Store, space: string, id: string): AccountAnswer {
  const row = store.readTx((r) =>
    r.prepare('SELECT kind, state, paused FROM accounts WHERE id = ? AND space = ?').get([id, space]),
  );
  // Whether another space has it is not told.
  if (row === undefined) return refused('there is no such account in this space');
  if (row['paused'] === 1) return refused('the owner has paused this account');
  if (row['state'] !== 'ok') return refused('this account waits for the owner to sign in');
  const tool = readers.get(String(row['kind']));
  return tool === undefined ? refused('no tool reads this kind of account') : { state: 'use_tool', tool };
}
