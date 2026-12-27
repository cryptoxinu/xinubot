import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeServer } from '../fakes/mcp-server.ts';
import { type Sheet, mcpStart } from '../support/mcp-start.ts';

/** What the sheet of a connector says of the guess by name, held against what the policy then does with each tool. */

const GUESS = 'New tools: only by their names was guessed which of them send';
const settingsOf = (sheet: Sheet | null): Record<string, unknown> =>
  Object.fromEntries<unknown>(
    (sheet?.items ?? [])
      .filter((i) => i.key.split(':').length === 3)
      .map((i) => [i.key.split(':')[2] ?? '', i.value['setting'] ?? 'by rules']),
  );

test('mcp.name_guess: a tool whose name sounds like sending begins as "Off", and the sheet calls it a guess', async (t) => {
  const x = await mcpStart(t);
  const names = [
    'sendmail',
    'createPost',
    'DMUser',
    'notify',
    'forward',
    'uploadFile',
    'run_workflow',
    'find_notes',
  ];
  const s = fakeServer(x.web, { tools: names.map((name) => ({ name })) });
  const { id } = await x.put({ url: s.url });
  assert.doesNotMatch((await x.sheet(id))?.diff ?? '', new RegExp(GUESS), 'no tool is known yet');
  await x.sign(id);
  const sheet = await x.sheet(id);
  assert.deepEqual(settingsOf(sheet), {
    ...{ sendmail: 'block', createPost: 'block', DMUser: 'block', notify: 'block', forward: 'block' },
    ...{ uploadFile: 'block', run_workflow: 'by rules', find_notes: 'by rules' },
  });
  const said = sheet?.diff.split('\n').filter((line) => line.includes(GUESS)) ?? [];
  assert.equal(said.length, 1);
  assert.match(said[0] ?? '', /begin as "Off".*can miss one, so read what each does before you sign/);

  // Signed as it is, the sentence is what happens: those are off in every mode, and what the guess missed is not.
  await x.sign(id);
  for (const mode of ['ask', 'run_everything'] as const) {
    for (const name of names.slice(0, 6)) {
      const w = await x.atWork({ thread: x.thread(), mode });
      assert.equal((await x.call(w, `mcp:tasks:${name}`)).isError, true, `${name}, ${mode}`);
      await w.end();
    }
    const w = await x.atWork({ thread: x.thread(), mode });
    const missed = x.actionOf(await x.call(w, 'mcp:tasks:run_workflow'));
    assert.equal(missed.state === 'proposed', mode === 'ask');
    await w.end();
  }
  assert.equal(s.calls.length, 1);
});

test('mcp.name_guess: nothing is said of a guess where every new tool is "Off", or the owner has looked before', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'sendmail' }] });
  const { id } = await x.put({ url: s.url });
  await x.sign(id);
  const all = await x.sheet(id);
  assert.deepEqual(settingsOf(all), { sendmail: 'block' });
  assert.doesNotMatch(all?.diff ?? '', new RegExp(GUESS));
});
