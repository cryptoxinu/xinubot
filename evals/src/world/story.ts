import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import type { Inbox, JsonObject } from '../../../proto/gen/ts/index.ts';
import type { World } from './world.ts';

export const calls = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

export const NOTE = 'Lunch is at noon.';
/** A run that puts a note on the board: it asks, the owner signs, and it goes on with the result. */
export const posting = (text = NOTE): Turn[] => [calls('fixture_post', { op: 'send', text }), says('Done.')];
/** A run that writes a mail and waits until the owner has sent it. */
export const mailing = (text = NOTE): Turn[] => [
  calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text }),
  says('It went out.'),
];

/** Three look-ups that find nothing, each after its own wait. Only then the inbox says that it may have taken effect. */
export async function looksInVain(w: World, run: string): Promise<void> {
  for (const [n, after] of [0, 5000, 25_000].entries()) {
    await w.later(after);
    await w.sees(`look-up ${n + 1}`, () => w.outside.looks > n);
  }
  await w.sees('the notice in the inbox', async () => {
    const { cards } = (await w.phone.call('GET', '/inbox')) as unknown as Inbox;
    return cards.some((c) => c.kind === 'notice' && c.runId === run && c.body.code === 'outcome_unknown');
  });
}
