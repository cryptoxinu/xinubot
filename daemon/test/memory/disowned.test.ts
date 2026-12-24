import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { item, namedIn, row } from '../support/capture-lab.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { letIn, notMe, says, told } from '../support/strangers.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const PLACE = { subject: 'the umbrella', predicate: 'place' };
/** What the reading finds, by words that somebody says. */
const FINDS: Record<string, JsonObject> = {
  'umbrella is behind': item({ ...PLACE, value: 'behind the door' }),
  'umbrella is in the car': item({ ...PLACE, value: 'in the car', updates: row('behind the door') }),
  'umbrella is on the roof': item({ ...PLACE, value: 'on the roof', updates: row('in the car') }),
  'I am saving for a boat': item({ predicate: 'saving_for', value: 'a boat' }),
};
const textOf = (seen: Seen): string => seen.blocks.map((b) => b.text ?? '').join('\n');
const answers = (seen: Seen): Turn => {
  if (seen.model !== BACKGROUND) return says('Fine.');
  const said = /<owner_said>\n([\s\S]*)\n<\/owner_said>/.exec(textOf(seen))?.[1] ?? '';
  const found = Object.entries(FINDS).flatMap(([words, i]) => (said.includes(words) ? [i] : []));
  return says(JSON.stringify({ items: namedIn(textOf(seen), found) }));
};

/** A message in a chat of its own, answered and read. Gives what memory gave to it. */
async function say(d: WholeDaemon, by: ScriptedDevice, text: string): Promise<string> {
  const run = (await by.send(await d.thread(), text))['runId'] as string;
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
  const last = d.script.seen.findLast((s) => s.model === 'main');
  await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
  return (last?.blocks ?? []).map((b) => /<recall[ >][^]*?<\/recall>/.exec(b.text ?? '')?.[0] ?? '').join('');
}

test('disowned.memory: what a stranger said is known to nobody, and what it had changed is as the owner said it', async (t) => {
  const d = await wholeDaemon(t, answers, { background: true });
  assert.equal(await d.host.need('memory'), 'ready');
  const where = 'Where is the umbrella?';
  const saving = 'What am I saving for?';
  await say(d, d.phone, 'By the way, the umbrella is behind the door.');
  const mac = await letIn(d, d.phone);
  await say(d, mac, 'The umbrella is in the car now.');
  await say(d, mac, 'No, the umbrella is on the roof now.');
  await say(d, mac, 'I am saving for a boat.');
  await mac.change('POST', '/memory/facts', {
    ...{ space: 'personal', bot: 'primary', text: 'The key lies under the third stone.' },
  });
  assert.match(await say(d, d.phone, where), /"on the roof"/);
  assert.match(await say(d, d.phone, saving), /"a boat"/);
  assert.equal(d.rows("SELECT id FROM facts WHERE source_msg LIKE 'op:%'").length, 1);

  await notMe(d, mac);
  assert.deepEqual(
    told(d).filter((l) => l.startsWith('Forgotten') || l.startsWith('Known')),
    [
      'Forgotten: 4 things that memory had learnt from it.',
      'Known as before: one thing that it had changed.',
    ],
  );
  const after = await say(d, d.phone, where);
  assert.match(after, /"behind the door"/);
  assert.doesNotMatch(after, /roof|car/);
  assert.equal(await say(d, d.phone, saving), '');
  assert.doesNotMatch(await say(d, d.phone, 'Where does the key lie?'), /third stone/);
  await until(
    'the rest of the forgetting',
    () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'forget_done'").length === 1,
  );

  // The owner can say the same themselves, and then it is so.
  await say(d, d.phone, 'I am saving for a boat.');
  assert.match(await say(d, d.phone, saving), /"a boat"/);
});
