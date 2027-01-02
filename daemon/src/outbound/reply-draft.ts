import { randomUUID } from 'node:crypto';
import type { MessageBlock } from '@xinu/proto';
import { openThread } from '../gateway/open-thread.ts';
import type { Host } from '../host.ts';
import { type Tx, openOf } from '../store/index.ts';
import { openedFor } from '../voices/reply-to.ts';
import type { ThreadRef } from '../voices/types.ts';

export interface ReplyAsked {
  bot: string;
  space: string;
  /** The conversation, as a read of it named it. */
  item: ThreadRef;
  deviceId: string;
  /** The chat in which this was tapped. What only one device sees of it is answered where only that one sees it. */
  from: string;
}
export interface ReplyDrafts {
  start(t: Tx, i: ReplyAsked): { threadId: string; runId: string };
}

/**
 * The owner's tap in words, which they read in the chat too. Which conversation it is stands nowhere in it: an id of a mail
 * can be a stranger's text, and this is told as the owner's own. `draft_message.conversation` reads it.
 */
const ASKS = 'Draft a reply to the conversation that this chat was opened for. I look at it before it goes.';

/**
 * "Draft a reply" on an item of a digest (rule 38): a talk of its own that knows one conversation. The bot and the draft read
 * that one through its `ThreadSource`, so the labels name nothing else that the digest had.
 */
export function startReplyDraft(
  t: Tx,
  h: Host,
  { bot, space, item, deviceId, from }: ReplyAsked,
): { threadId: string; runId: string } {
  const only = t.prepare('SELECT private_to FROM threads WHERE id = ?').get([from])?.['private_to'];
  const { thread } = openThread(t, h, {
    ...{ bot, space, title: 'A reply' },
    ...(typeof only === 'string' ? { privateTo: only } : {}),
  });
  openedFor(t, thread.id, item, h.clock.now());
  const blocks: MessageBlock[] = [{ type: 'text', text: ASKS, inputKind: 'typed' }];
  const { runId } = t.acceptOwnerMessage({ deviceId, clientOpId: randomUUID(), threadId: thread.id, blocks });
  openOf(t).afterCommit.push(() => h.port('engine').notify(thread.id));
  return { threadId: thread.id, runId };
}
