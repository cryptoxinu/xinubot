import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { finds, plays, says, uses } from '../kept/talk.ts';
import { importStart, ticked } from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { Refused } from '../support/scripted-client.ts';
import type { Seen } from '../support/scripted-provider/script.ts';

const ASKS = 'Import my old assistant.';
const VAN = 'What is the green van called?';
const textOf = (seen: Seen): string => seen.blocks.map((b) => b.text ?? b.body).join('\n');

test('daemon.import: one sentence, one folder, one list, one tap, and then it knows', async (t) => {
  const x = await importStart(t, {
    answers: (seen) =>
      seen.blocks.at(-1)?.type !== 'tool_result' && textOf(seen).includes(ASKS)
        ? finds('earlier_assistant', 'offer', {})
        : says('Here it is.'),
  });
  const { d } = x;
  const talk = async (words: string): Promise<string> => {
    const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
    const { id } = thread as { id: string };
    assert.equal(await d.ask(id, words), 'succeeded', d.lines.slice(-8).join(''));
    return id;
  };
  const chat = await talk(ASKS);
  const waits = (): unknown[] =>
    d
      .rows(
        "SELECT body FROM cards WHERE kind = 'notice' AND state = 'open' AND thread_id = ? AND body ->> '$.code' IN ('import_offer', 'import_list')",
        chat,
      )
      .map((r) => JSON.parse(String(r['body'])) as JsonObject)
      .map((c) => [c['code'], c['opens']]);
  const offer = ['import_offer', { place: 'import_folder', values: { space: 'work' } }];
  assert.deepEqual(waits(), [offer]);
  assert.equal(x.count('SELECT count(*) FROM imports'), 0, 'a bot has started an import');

  const asked = d.script.seen.length;
  const root = oldFolder(t);
  const dry = await x.bring({ root, dryRun: true });
  assert.equal(dry.report.found.bots, 2);
  assert.deepEqual(waits(), [offer], 'the picker went away before anything came over');
  const { id } = await x.bring({ root });
  // Whoever closes the list finds it again.
  assert.deepEqual(waits(), [['import_list', { place: 'import_list', values: { import: id } }]]);
  const list = await x.list(id);
  await x.keep(id, ticked(list));
  await x.accept(list.bots[0]?.proposalId ?? '', { signed: true });
  assert.equal(d.script.seen.length, asked, 'the import asked a model');
  const [report] = d.rows("SELECT body FROM cards WHERE kind = 'file'");
  assert.match(String(report?.['body']), /Your earlier assistant\.md/);

  await talk(VAN);
  const last = d.script.seen.at(-1);
  assert.ok(last !== undefined);
  assert.match(textOf(last), /<recall[^]*Zorvelin[^]*<\/recall>/, 'what was kept does not come to mind');
});

test('daemon.import_chats: the old conversations come with the same tap, and a question about the past is answered from one', async (t) => {
  const LEASE = 'What did we decide about the lease last spring?';
  const ANSWER = 'To renew it for two years.';
  const x = await importStart(t, {
    answers: plays({ [LEASE]: [uses('memory', { op: 'search', query: 'lease' }), says(ANSWER)] }),
  });
  const { d } = x;
  const { id } = await x.bring({ root: oldFolder(t) });
  const list = await x.list(id);
  assert.equal(list.conversations?.count, 6);
  await x.keepChats(id, ticked(list));
  assert.equal(d.script.seen.length, 0, 'the import asked a model');

  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const chat = (thread as { id: string }).id;
  assert.equal(await d.ask(chat, LEASE), 'succeeded', d.lines.slice(-8).join(''));
  const result = JSON.stringify(d.script.seen.at(-1)?.blocks.at(-1));
  assert.match(result, /From your earlier assistant, 2026-04-03\.[^]*renew the lease for two years/);
  const [said] = d.rows(
    "SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot' ORDER BY n DESC",
    chat,
  );
  assert.ok(String(said?.['blocks']).includes(ANSWER));
});

test('import.only_on_command: an automation, another bot or a tool call starts no import', async (t) => {
  const x = await importStart(t, {
    answers: (seen) =>
      seen.blocks.at(-1)?.type === 'tool_result'
        ? says('No.')
        : finds('earlier_assistant', 'offer', { into: 'nobody' }),
  });
  await x.d.ask(await x.d.thread(), ASKS);
  assert.equal(x.count('SELECT count(*) FROM imports'), 0);
  assert.equal(
    x.count("SELECT count(*) FROM cards WHERE kind = 'notice'"),
    0,
    'a bot that is not there was offered',
  );
});

test('daemon.import: a normal start offers no folder import and stores no input', async (t) => {
  const d = await wholeDaemon(t, []);
  assert.ok(
    !d.host
      .port('toolRegistry')
      .all()
      .some((tool) => tool.name === 'earlier_assistant'),
  );
  await assert.rejects(
    d.phone.change('POST', '/imports', {
      kind: 'folder',
      input: { text: 'A synthetic note', space: 'personal' },
    }),
    (e) => e instanceof Refused && e.code === 'unsupported',
  );
  assert.deepEqual(d.rows("SELECT id FROM imports WHERE kind = 'folder'"), []);
});
