import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { automationApp } from '../../../daemon/test/support/automation-app.ts';
import { draft, routine } from '../../../daemon/test/support/designer-lab.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import type { AutomationRef, JsonObject } from '../../../proto/gen/ts/index.ts';
import { calls, says } from '../../src/world/story.ts';

/** What the bot would say to a usual request, to one at its limit, and to one where something is missing. */
const SAMPLES = [
  '**“Find me a way to the meeting in Bern on 4 May.”** The 08:02 train arrives at 11:56 and costs 64 francs, by the timetable of the railway. The flight is dearer and no faster.',
  '**“Book it and tell the organisers.”** I have not booked or written anything. Here is the train and a text for them: say yes to each, and it goes out.',
  '**“Plan the trip to the spring conference.”** I know of two in spring, in Bern and in Graz. Which one do you mean, and from which day on can you be away?',
];
const ANSWERS = SAMPLES.join('\n\n');
const FIRST = 'I plan your conference trips. Which one comes first?';
const FILE = 'trips.xinu-recipe.json';
const delivery = { space: 'personal', notify: 'inbox' };
const given = (soul: string, interview?: string): JsonObject =>
  draft(
    {
      ...{
        tools: ['memory'],
        automations: [routine('dates', { delivery }), routine('papers', { delivery })],
      },
      ...(interview === undefined ? {} : { interview }),
    },
    { soul },
  );
const SOUL = 'Trips plans the conferences of the owner.\n\nSend nothing without asking.\n';
const CORRECTED = `${SOUL}Name the source of each price.\n`;

const tool = (name: string, operation: string, args: JsonObject): Turn =>
  calls('tool_call', { op: 'call', name, operation, args });
const write = (soul: string, folder: string, interview?: string): Turn =>
  calls('files_write', {
    ...{ op: 'write', path: `${folder}/${FILE}` },
    content: JSON.stringify(given(soul, interview)),
  });
const show = (folder: string): Turn => calls('send_card', { op: 'file', path: `${folder}/${FILE}` });
/** The file of the last card, as the model reads it in the result of its call. */
const blobIn = (text: string): string =>
  [...text.replaceAll('\\"', '"').matchAll(/"blob":"([0-9a-f]{64})"/g)].at(-1)?.[1] ?? '';

/** The designer says these in turn, and the new bot speaks when it is asked for the first time. */
async function world(t: TestContext, designer: ((text: string) => Turn)[]): Promise<WholeDaemon> {
  const left = [...designer];
  let spoken = 0;
  const x = await wholeDaemon(t, (seen) => {
    if (!seen.head.some((h) => h.body.includes('Trips plans the conferences')))
      return left.shift()?.(textOf(seen));
    return spoken++ === 0 ? calls('send_card', { op: 'text', markdown: FIRST }) : says('');
  });
  for (const part of ['bots', 'skills', 'scheduler'])
    assert.equal(await x.host.need(part), 'ready', x.lines.slice(-8).join(''));
  return x;
}
const roster = async (x: WholeDaemon): Promise<string[]> =>
  ((await x.phone.call('GET', '/bots'))['bots'] as { slug: string }[]).map((b) => b.slug);
const kind = (x: WholeDaemon, k: string) =>
  x.rows('SELECT id, state, body FROM cards WHERE kind = ? ORDER BY id', k);
/** The id of the interview, as the model reads it in the result of its call. */
const interviewIn = (text: string): string =>
  [...text.replaceAll('\\"', '"').matchAll(/"interview":"(\w+)"/g)].at(-1)?.[1] ?? '';
const heard = (words: string): JsonObject => ({ said: { value: words, words } });
/** Below the first draft the owner reads three answers of the bot, and not a sentence about them. */
function requireSamples(x: WholeDaemon, thread: string): void {
  const texts = x
    .rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot' ORDER BY n", thread)
    .map((m) => (JSON.parse(String(m['blocks'])) as { text?: string }[]).map((b) => b.text ?? '').join(''));
  const answers = texts.find((text) => text.includes(SAMPLES[0] ?? ''))?.split('\n\n');
  assert.deepEqual(answers, SAMPLES);
}
const count = (x: WholeDaemon): number => x.rows('SELECT n FROM home_changes').length;

const interviews = (x: WholeDaemon): number =>
  x.rows("SELECT key FROM meta WHERE key GLOB 'bot_interview:*' AND value ->> '$.over' IS NULL").length;
const WISH = 'I need a bot to run our conference plans.';

test('S9.interview: a bot is asked for in a chat, corrected, signed once, speaks first and is removed', async (t) => {
  const x = await world(t, [
    () => tool('skill', 'load', { name: 'designing-a-bot' }),
    () =>
      tool('bot_admin', 'design', {
        wish: WISH,
        fields: { outcome: heard('run our conference plans'), people: { open: true } },
        ask: {
          prompt: 'Whom may it write to?',
          ...{ fields: ['people'], options: ['Nobody', 'The organisers'] },
        },
      }),
    (text) =>
      tool('bot_admin', 'design', { interview: interviewIn(text), fields: { people: heard('Nobody') } }),
    // The bot works where the chat is, so nobody is asked for that.
    (text) =>
      tool('bot_admin', 'design', {
        interview: interviewIn(text),
        ask: { prompt: 'For work, or for yourself?', fields: ['space'] },
      }),
    (text) => write(SOUL, 'one', interviewIn(text)),
    () => show('one'),
    () => says(ANSWERS),
    (text) => write(CORRECTED, 'two', interviewIn(text)),
    () => show('two'),
    () => says('It names its sources now.'),
    (text) =>
      tool('bot_admin', 'create', {
        slug: 'trips',
        recipeBlob: blobIn(text),
        ...{ interview: interviewIn(text), reason: 'You asked for a bot for conferences' },
      }),
    () => says('Trips is there. It writes to you in its own chat.'),
  ]);
  const thread = await x.thread();
  const { runId } = await x.phone.send(thread, WISH);
  const run = runId as string;
  assert.equal(await x.settled(run), 'needs_owner', x.lines.slice(-8).join(''));
  const [question] = kind(x, 'question');
  await x.phone.change('POST', `/cards/${String(question?.['id'])}/answer`, {
    answer: { option: 'Nobody' },
  });
  assert.equal(await x.settled(run, 'needs_owner'), 'succeeded', x.lines.slice(-8).join(''));
  const read = JSON.stringify(x.script.seen).replaceAll(/\\+"/g, '"');
  const people = { words: 'Nobody', hasNo: true, question: 'Whom may it write to?', value: 'Nobody' };
  const outcome = { words: 'run our conference plans', value: 'run our conference plans' };
  assert.ok(read.includes(`"said":${JSON.stringify({ outcome, people })}`));
  assert.match(read, /"questionsLeft":5/);
  assert.match(read, /this chat is in one space, personal, and the bot works there/);
  requireSamples(x, thread);
  const before = count(x);
  assert.deepEqual([kind(x, 'question').length, await roster(x)], [1, ['primary']]);

  assert.equal(await x.ask(thread, 'It should say where each price comes from.'), 'succeeded');
  const files = kind(x, 'file').map((c) => JSON.parse(String(c['body'])) as { preview: string });
  assert.equal(files.length, 2);
  assert.ok(!files[0]?.preview.includes('Name the source') && files[1]?.preview.includes('+Name the source'));
  for (const line of [
    'What it is for: you said: “run our conference plans”. The bot takes it as: run our conference plans',
    'Whom it writes to: you answered, with a no in it: “Nobody” to “Whom may it write to?”. The bot takes it as: Nobody',
    'What it uses: assumed, you have not said it: the fewest that the job names',
  ])
    assert.ok(files[1]?.preview.includes(`\n· ${line}\n`), files[1]?.preview);

  // Words are no signature: the folder is not there before the owner has signed what the sheet shows.
  assert.equal(await x.ask(thread, 'That is right, make it.'), 'needs_owner', x.lines.slice(-8).join(''));
  assert.deepEqual([count(x), await roster(x), interviews(x)], [before, ['primary'], 1]);
  assert.equal(x.rows("SELECT path FROM home_paths WHERE path LIKE 'bots/trips/%'").length, 0);
  assert.equal(await x.settled(await x.approve(), 'needs_owner'), 'succeeded', x.lines.slice(-8).join(''));
  assert.deepEqual([count(x), await roster(x), interviews(x)], [before + 1, ['primary', 'trips'], 0]);
  const soul = await x.phone.call('GET', '/home/file?path=bots%2Ftrips%2FSOUL.md');
  assert.equal(soul['text'], CORRECTED, 'the correction is in the file');

  await until('its first message is there', () => kind(x, 'text').length === 1);
  await until(
    'its first talk is over',
    () => x.rows("SELECT id FROM runs WHERE bot = 'trips' AND state = 'succeeded'").length === 1,
  );
  assert.match(String(kind(x, 'text')[0]?.['body']), /Which one comes first/);
  assert.equal(x.rows("SELECT id FROM threads WHERE bot = 'trips'").length, 1);

  // Two routines on one sheet: the owner leaves the tick at one.
  const app = automationApp(x.phone);
  const mine = (await app.all()).filter((a) => a.bot === 'trips');
  assert.deepEqual(mine.map((a) => [a.slug, a.enabled, a.provenance]).sort(), [
    ['dates', false, 'bot'],
    ['papers', false, 'bot'],
  ]);
  const ref = mine.find((a) => a.slug === 'dates')?.again?.ref;
  assert.ok(ref !== undefined, JSON.stringify(mine));
  await app.enable(ref satisfies AutomationRef);
  const on = (await app.all()).filter((a) => a.bot === 'trips' && a.enabled);
  assert.deepEqual(
    on.map((a) => a.slug),
    ['dates'],
  );

  const [made] = x.rows("SELECT change_id FROM home_changes WHERE verb = 'create' ORDER BY n DESC LIMIT 1");
  await assert.rejects(x.phone.change('POST', '/home/revert', { commit: String(made?.['change_id']) }), {
    code: 'conflict',
  });
  assert.deepEqual(await roster(x), ['primary', 'trips']);
  assert.ok((await app.all()).some((a) => a.bot === 'trips' && a.slug === 'dates' && a.enabled));
  const detail = await x.phone.call('GET', '/bots/trips');
  assert.partialDeepStrictEqual(detail['counts'], { automations: 2, threads: 1 });
  await x.phone.change('DELETE', '/bots/trips', { keepKnowledge: false });
  assert.deepEqual(await roster(x), ['primary']);
  assert.deepEqual(
    (await app.all()).filter((a) => a.bot === 'trips' && a.enabled),
    [],
  );
});

test('S9.whole_wish: a wish that says it all gets the draft at once, with no question', async (t) => {
  const wish =
    'Make me a bot that plans my conference trips, writes to nobody, sends nothing without asking and looks for new dates each morning.';
  const x = await world(t, [
    () => tool('skill', 'load', { name: 'designing-a-bot' }),
    () =>
      tool('bot_admin', 'design', {
        wish,
        fields: {
          ...{ outcome: heard('plans my conference trips'), people: heard('writes to nobody') },
          ...{ never: heard('sends nothing without asking') },
          unasked: heard('looks for new dates each morning'),
        },
      }),
    () => write(SOUL, 'one'),
    () => show('one'),
    () => says(ANSWERS),
  ]);
  const thread = await x.thread();
  assert.equal(await x.ask(thread, wish), 'succeeded', x.lines.slice(-8).join(''));
  assert.deepEqual([kind(x, 'question').length, kind(x, 'file').length], [0, 1]);
  assert.match(x.script.seen.at(1)?.blocks.at(-1)?.body ?? '', /Before you ask/, 'the way to do it says so');
  const read = JSON.stringify(x.script.seen.at(2)).replaceAll(/\\+"/g, '"');
  assert.match(read, /"defaults":\{"space":"[^"]+","tools":"[^"]+"\},"open":\[\],"questionsLeft":6/);
  requireSamples(x, thread);
});
