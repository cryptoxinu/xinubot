import { basename } from 'node:path';

/**
 * What a thing is, in words that the owner reads. The kind of a place is a word of ours, and stands on no card.
 */
const KINDS: Readonly<Record<string, string>> = {
  fact: 'Something a bot knows',
  note: 'Part of a note',
  search: 'A search in memory',
  log: 'A line of the log',
  proposal: 'A suggestion',
  message: 'A message',
  card: 'A card',
  file: 'A saved file',
  vault: 'Something in your vault',
  view: 'A screen that a bot made',
  event: 'Something that came in',
  title: 'The name of a chat',
  answer: 'The answer to a tap',
  draft: 'A draft',
  document: 'A document that a bot wrote',
  action: 'Something a bot did',
  lease: 'Something a bot is working on',
  task: 'A task',
  record: 'A row of a tracker',
  run: 'What a task was given to work with',
  permission: 'A permission',
  setting: 'A setting',
  person: 'Somebody you know',
  page: 'A page about somebody or something',
  import: 'Something you brought in',
  account: 'An account',
  health: 'Your numbers from Apple Health',
  device: 'A device of yours',
  copy: 'A copy of a page',
  house: 'Something of the house',
  unsent: 'Words you have not sent yet',
};
export const nameOf = (kind: string): string => KINDS[kind] ?? 'Something else';

/** A line of a file, or the file itself, by the name that the owner sees in its folder. */
export const lineIn = (path: string): string => `A line in ${basename(path)}`;
export const fileNamed = (path: string): string => `The file ${basename(path)}`;

/** An expression for the name of a draft, from the body of its card: who it is for. */
export const draftTo = (body: string): string =>
  `(SELECT CASE WHEN count(*) = 0 THEN 'A draft' ELSE 'Draft to '
      || max(iif(p.key = 0, coalesce(nullif(p.value ->> 'name', ''), p.value ->> 'handle'), NULL))
      || iif(count(*) > 1, ' and ' || (count(*) - 1) || ' more', '') END
    FROM json_each(${body}, '$.recipients') p)`;
