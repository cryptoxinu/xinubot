import type { TextTarget, TextWorkDestination } from '@xinu/proto';
import type { TextConnector } from './connector.ts';
import { isNew, isReachable, membersDigest, normal, people } from './members.ts';
import { chatFor } from './voices.ts';

interface Read {
  message: string;
  group: boolean;
  textReceivers?: string[][];
}

/** Each name must resolve to one live chat. A group is named by its own id,
 * never inferred from the people in a list of individual recipients. */
export async function oneOffPlaces(
  texts: TextConnector,
  target: TextTarget,
  answer: Read,
  read: (to: TextTarget) => Promise<Read | null>,
): Promise<TextWorkDestination[]> {
  const account = texts.row(target.account);
  const { chat, participants } = target;
  const common = { account: account.id, binding: account.binding };
  const all = [{ ...common, chat, participants, group: answer.group }];
  const receivers = answer.textReceivers;
  if (receivers === undefined) return all;
  if (receivers.length < 2 || receivers.length > 100) return [];
  const primary = answer.group ? chat : participants[0];
  if (!primary) return [];
  const groups = texts.groupNames(account.id);
  let matched = false;
  for (const handles of receivers) {
    if (handles.some((h) => h === primary || (!answer.group && normal(h) === primary))) {
      if (matched) return [];
      matched = true;
      continue;
    }
    let next: TextTarget | undefined;
    for (const handle of handles) {
      const group = groups.find((g) => g.handle === handle);
      if (!group && !isReachable(normal(handle))) continue;
      const live = group
        ? await texts.chat(account, group.handle)
        : await chatFor(texts, account.id, [handle]);
      if (!live || isNew(live.chat)) continue;
      if (next && next.chat !== live.chat) return [];
      next = {
        channel: 'text',
        account: account.id,
        chat: live.chat,
        participants: people(live.members),
        membersDigest: membersDigest(live.members),
        attachments: [],
      };
    }
    if (!next || all.some((d) => d.chat === next.chat)) return [];
    const checked = await read(next);
    if (!checked || checked.message !== answer.message || checked.group !== next.participants.length > 1)
      return [];
    all.push({ ...common, chat: next.chat, participants: next.participants, group: checked.group });
  }
  return matched ? all : [];
}
