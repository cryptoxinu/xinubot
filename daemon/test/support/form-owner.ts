import assert from 'node:assert/strict';
import type { ErrandCard, JsonObject } from '@xinu/proto';
import { finds, says } from '../kept/talk.ts';
import { mandateApp } from './mandate-app.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import type { WholeDaemon } from './whole-daemon.ts';

/** What the owner says for a form, the bot that does as the tool tells it, and what the owner does on the sheet. */
export const asksFor = (address: string): string => `Fill in the form at ${address} for me.`;
export const VALUES = { 'Full name': 'Robin Lark', 'Why do you write?': 'I like birds.' };

export const lastIn = (seen: Seen | undefined, name: string): string =>
  [
    ...JSON.stringify(seen?.blocks ?? [])
      .replaceAll('\\', '')
      // Of an earlier form with the same request the tool names the time next, and of this one what it is about.
      .matchAll(new RegExp(`"${name}":"([^"]+)"(?!,"at":)`, 'g')),
  ].at(-1)?.[1] ?? assert.fail(`the tool has not said ${name}`);
export const goes =
  (op: string, more: (seen: Seen) => JsonObject = () => ({})) =>
  (seen: Seen): Turn =>
    finds('errand', op, { errandId: lastIn(seen, 'errandId'), ...more(seen) });
/** From the address to the last press, on the forms that `played-forms` plays. */
export const goesThrough = (address: string): ((seen: Seen) => Turn)[] => [
  () => finds('errand', 'open', { address, purpose: 'Send the form' }),
  ...[goes('ask'), goes('fill')],
  goes('submit', (seen) => ({ snapshotId: lastIn(seen, 'snapshotId'), ref: 'e3' })),
  () => says('That is how it stands.'),
];
/** The same for a script that is played in its order. */
export const turnsFor = (d: () => WholeDaemon, address: string): Turn[] => inOrder(d, goesThrough(address));
export const inOrder = (d: () => WholeDaemon, turns: readonly ((seen: Seen) => Turn)[]): Turn[] =>
  turns.map((turn) => ({
    get events() {
      return turn(d().script.seen.at(-1) ?? assert.fail('nobody has asked')).events;
    },
  }));

export function formCard(d: WholeDaemon, thread: string): { id: string; body: ErrandCard } {
  const [row] = d.rows(
    "SELECT id, body FROM cards WHERE kind = 'errand' AND thread_id = ? ORDER BY rowid DESC",
    thread,
  );
  assert.ok(row !== undefined, `the sheet of the form is not there: ${d.lines.slice(-8).join('')}`);
  return { id: String(row['id']), body: JSON.parse(String(row['body'])) as ErrandCard };
}
/** The owner answers both questions and ticks "Send it". Gives the id of the form. */
export async function fillsForm(
  d: WholeDaemon,
  thread: string,
  values: Readonly<Record<string, string>> = VALUES,
): Promise<string> {
  const { id, body } = formCard(d, thread);
  await d.phone.change('POST', `/cards/${id}/answer`, {
    answer: {
      ...{ kind: 'edit', rev: body.record?.rev ?? 0, submit: true },
      values: Object.entries(values).map(([label, text]) => ({
        field: body.gaps.find((g) => g.label === label)?.field ?? assert.fail(`${label} is not asked`),
        text,
      })),
    },
  });
  return body.errandId;
}
export async function signsForm(d: WholeDaemon, thread: string): Promise<void> {
  const app = mandateApp(d, d.phone);
  const { offer } = formCard(d, thread).body;
  await app.confirm(app.sign(offer ?? assert.fail('there is nothing to sign')));
}
export const formState = (d: WholeDaemon, id: string): string =>
  String(d.rows('SELECT state FROM errands WHERE id = ?', id)[0]?.['state']);
