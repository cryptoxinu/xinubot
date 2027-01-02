import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Json, JsonObject } from '../../../proto/gen/ts/index.ts';
import type { Seen, Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import {
  type Decides,
  type TeachDay,
  decidesBy,
  proposal,
  says,
  teachDay,
} from '../../../daemon/test/support/teach-day.ts';
import { putItem } from '../../../daemon/test/support/vault-row.ts';

// The task of journey S26, as its owner teaches it by voice.

export const FIRST =
  'When I give you a place and dates, search the trip the way I do. Award seats at Larkwing with my points, I sign in there myself. Cars at Rondo, Kestrel and Wayline with my company codes.';
export const SECOND = 'Fares on Farefinch too. Then one pick.';
export const SKIPS = 'Always skip basic economy.';
/** The receipt of the drawing, word for word. */
export const WHOLE =
  'Learnt as **Trip search**: award seats at Larkwing, fares on Farefinch, cars at Rondo, Kestrel and Wayline with your codes, then one pick. Give me a place and dates.';

const WHEN = 'When I give you a place and dates';
const place = (label: string, name: string): JsonObject => ({ label, name, site: null });
const need = (name: string, type: string): JsonObject => ({
  ...{ name, type, required: true, choices: [], assume: null },
});
const LEARNT = proposal({
  ...{ title: 'Trip search', when: WHEN },
  inputs: [need('place', 'place'), need('dates', 'days')],
  sources: [
    place('Award seats at Larkwing', 'Larkwing'),
    place('Cars at Rondo', 'Rondo'),
    ...['Kestrel', 'Wayline'].map((x) => place(x, x)),
  ],
});
const MORE = proposal({
  ...{ title: 'Trip search', when: WHEN },
  sources: [place('Fares on Farefinch', 'Farefinch')],
  result: { form: 'comparison', fields: [] },
});

/** What the model that answers makes of the sentences that code leaves to it. */
const decides: Decides = (words) => {
  if (words.startsWith('When I give you')) return { as: 'task' };
  if (words.startsWith('Fares on Farefinch')) return { as: 'task', task: 'trip-search' };
  return words.startsWith('Always skip') ? { as: 'task_rule', task: 'trip-search' } : null;
};

/** `works`: what the bot does with a message that teaches nothing. */
export const tripDay = async (
  t: TestContext,
  works: (seen: Seen) => Turn = () => says('All right.'),
): Promise<TeachDay> => {
  const d = await teachDay(t, {
    writes: (said) => (said.includes('Farefinch') ? MORE : LEARNT),
    chat: decidesBy(decides, works),
  });
  // Their company codes are in the vault already.
  for (const x of ['Rondo', 'Kestrel', 'Wayline'])
    putItem(d, { kind: 'membership', title: `${x} company code` });
  return d;
};

/** Says it aloud and gives what the bot answered. */
export async function tell(d: TeachDay, thread: string, text: string): Promise<ReturnType<TeachDay['said']>> {
  const blocks = [{ type: 'text', text, inputKind: 'spoken' }] as unknown as Json;
  const { runId } = await d.phone.send(thread, '', { blocks });
  assert.equal(await d.settled(runId as string), 'succeeded', `${text}\n${d.lines.slice(-8).join('')}`);
  return d.said(thread);
}

/** Every file of the task, by its path. */
export const filesOf = (d: TeachDay): Map<string, string | null> => {
  const all = d.store.readTx(
    (r) => d.host.port('homeRepo').view(r)?.list('bots/primary/skills/trip-search') ?? [],
  );
  return new Map(all.map((path) => [path, d.file(path)]));
};

/** Nothing had to be typed, filled in or allowed, and nothing broke. */
export function neededNothing(d: TeachDay): void {
  assert.deepEqual(d.rows("SELECT kind, body FROM cards WHERE kind <> 'notice'"), []);
  brokeNothing(d);
}

export function brokeNothing(d: TeachDay): void {
  assert.deepEqual(
    d.lines.filter((l) => l.includes('"level":"error"') && !l.includes('claude-plan')),
    [],
  );
}
