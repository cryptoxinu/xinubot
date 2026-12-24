import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';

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
