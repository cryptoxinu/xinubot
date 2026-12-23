import type { CardRecord } from '@xinu/proto';
import type { Client } from '../client.ts';
import { Failure, failed } from '../failure.ts';
import { type Output, inputText } from '../io.ts';

export function cardLine(c: CardRecord): string {
  const head = `${c.id}  ${c.kind}`;
  if (c.kind === 'question') {
    const { prompt, options = [], allowFreeText } = c.body;
    const list = options.map((o) => `\n  - ${o}`).join('');
    return `${head}: ${prompt}${list}${allowFreeText && list !== '' ? '\n  or your own words' : ''}`;
  }
  if (c.kind === 'notice') {
    const buttons = [...new Set([...c.body.actions, 'ack'])];
    return `${head}: ${c.body.text}\n  answers: ${buttons.join(', ')}`;
  }
  const action = c.kind === 'approval' ? `, action ${c.body.actionId}` : '';
  return `${head}${action}: answer it in the app`;
}

/**
 * Sends the words as they are, without a look at the card: the daemon knows whether they name an option or a button. So
 * the same words under the same `--op` are the same request, also when the card is long closed.
 */
export async function answer(client: Client, out: Output, cardId: string, op?: string): Promise<void> {
  const text = await inputText();
  const path = `/cards/${encodeURIComponent(cardId)}/answer`;
  const done = await client.change(path, { answer: { text } }, op).catch((e: unknown) => {
    throw e instanceof Failure && e.code === 'policy_blocked' ? failed('use the app for this card') : e;
  });
  out.put(done, 'answered');
}

export async function deny(client: Client, out: Output, actionId: string, op?: string): Promise<void> {
  const path = `/actions/${encodeURIComponent(actionId)}/decision`;
  out.put({ denied: actionId, ...(await client.change(path, { decision: 'deny' }, op)) }, 'denied');
}
