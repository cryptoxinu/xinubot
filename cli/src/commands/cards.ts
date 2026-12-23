import type { CardRecord } from '@xinu/proto';
import type { Client } from '../client.ts';
import { failed } from '../failure.ts';
import { type Output, inputText } from '../io.ts';
import { openCard } from './talk.ts';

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

/** The text of an option chooses it. For a notice it is the name of a button. */
export async function answer(client: Client, out: Output, cardId: string, op?: string): Promise<void> {
  const text = await inputText();
  const card = await openCard(client, cardId);
  if (card !== null && card.kind !== 'question' && card.kind !== 'notice')
    throw failed('use the app for this card');
  let said: Record<string, string> = { text };
  if (card?.kind === 'notice') said = { action: text.trim() };
  else if (card?.body.options?.includes(text) === true) said = { option: text };
  // A card that is not open is sent all the same: the refusal says who answered it, and when.
  const done = await client.change(`/cards/${encodeURIComponent(cardId)}/answer`, { answer: said }, op);
  out.put(done, 'answered');
}

export async function deny(client: Client, out: Output, actionId: string, op?: string): Promise<void> {
  const path = `/actions/${encodeURIComponent(actionId)}/decision`;
  out.put({ denied: actionId, ...(await client.change(path, { decision: 'deny' }, op)) }, 'denied');
}
