import type { BotShareAnswer, NewBotAnswer, SharedBot, SharedBotPreviewAnswer } from '@xinu/proto';
import type { Client } from '../client.ts';
import { type Output, inputText, plain } from '../io.ts';

const list = (title: string, lines: readonly string[]): string[] =>
  lines.length === 0 ? [] : ['', title, ...lines.map((l) => `  ${l}`)];
const inset = (text: string): string =>
  text
    .trimEnd()
    .split('\n')
    .map((l) => `  ${l}`)
    .join('\n');

/** All that it holds, word by word. */
const wordsOf = (b: SharedBot): string =>
  [
    b.role === '' ? b.name : `${b.name}: ${b.role}`,
    ...['', 'What it is told:', inset(b.instructions)],
    ...list('To begin with:', b.starters),
    ...b.skills.flatMap((s) => ['', `Skill ${s.name}:`, inset(s.text)]),
    ...b.routines.flatMap((r) => ['', `Routine ${r.name}, ${r.when}:`, inset(r.prompt)]),
    ...list('It may ask to use:', b.tools),
    ...(b.model === undefined ? [] : ['', `It was made with ${b.model}. That is not set for you.`]),
  ].join('\n');

/** A link that holds the whole bot, or for one that is too large the text of its file. */
export async function share(client: Client, out: Output, slug: string): Promise<void> {
  const s = await client.get<BotShareAnswer>(`/bots/${encodeURIComponent(slug)}/share`);
  if (out.json) return out.put(s, '');
  // The link alone goes to stdout, so that it can go on to another program. What to know of it is for whoever looks on.
  console.error(plainly([wordsOf(s.bot), ...list('This stays here:', s.leftOut)]));
  if (s.link === undefined) console.error(`\nIt is too large for a link. Save this as ${s.fileName}:\n`);
  out.line(s.link ?? s.file.trimEnd());
}
const plainly = (lines: readonly string[]): string => plain(lines.join('\n'));

const textOr = (link: string | undefined): Promise<string> =>
  link === undefined ? inputText() : Promise.resolve(link);
const look = (client: Client, text: string): Promise<SharedBotPreviewAnswer> =>
  client.change<SharedBotPreviewAnswer>('/shared-bots/preview', { text });
const shown = ({ bot, warnings }: SharedBotPreviewAnswer): string =>
  [wordsOf(bot), ...list('Know this:', warnings)].join('\n');

/** Shows what a link or a file holds, and changes nothing. */
export async function importPreview(client: Client, out: Output, link?: string): Promise<void> {
  const seen = await look(client, await textOr(link));
  out.put(seen, shown(seen));
}

/** Asks for the bot of a link or a file. It is there once the owner has signed it in the app. */
export async function importBot(
  client: Client,
  out: Output,
  link: string | undefined,
  { name, space = 'personal' }: { name?: string; space?: string },
  op?: string,
): Promise<void> {
  const text = await textOr(link);
  const seen = await look(client, text);
  out.say(`${shown(seen)}\n`);
  const body = { text, spaces: [space], ...(name === undefined ? {} : { name }) };
  const added = await client.change<NewBotAnswer>('/shared-bots', body, op);
  out.put(added, `It waits for you. Open the app, read it and sign, and ${added.slug} is there.`);
}
