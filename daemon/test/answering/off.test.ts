import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANSWER_MANIFEST, PRESENT } from '../../src/access/rows.ts';
import { ANSWERS } from '../../src/answering/open.ts';
import { finds, says } from '../kept/talk.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const toolOf = (d: WholeDaemon) =>
  d.host
    .port('toolRegistry')
    .all()
    .find((x) => x.name === 'keep_answering');

test('answers.off: while the switch is off no bot is offered it, and Permissions says nothing of it', async (t) => {
  const turns = [
    finds('keep_answering', 'start', { aim: 'Dana hears where the key is' }),
    says('That is not possible yet.'),
  ];
  const d = await wholeDaemon(t, turns, { answersAlone: false });
  assert.equal(await d.host.need('answering'), 'ready', d.lines.slice(-8).join(''));
  await d.ask(await d.thread(), 'Answer Dana for me.');
  assert.equal(toolOf(d), undefined);
  for (const { head } of d.script.seen)
    assert.doesNotMatch(head.map((h) => h.body).join('\n'), /keep_answering/);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'mandate'"), []);
  // The sheet is that of the build, which follows the switch itself and not what this test gives the daemon.
  const { on, off } = d.host.port('accessManifest').sheet();
  assert.equal(/answer one conversation/i.test([...on, ...off].join('\n')), ANSWERS.open);
});

test('answers.switch: each operation of the tool has its row, which stands on the sheet only with the switch', async (t) => {
  const d = await wholeDaemon(t, [], { answersAlone: true });
  const operations = Object.keys(toolOf(d)?.operations ?? {}).map((x) => `keep_answering.${x}`);
  const rows = ANSWER_MANIFEST.on.map((r) => (r.kind === 'operation' ? `${r.tool}.${r.operation}` : r.rowId));
  assert.deepEqual(operations, rows);
  const said = JSON.stringify(PRESENT);
  assert.ok(ANSWER_MANIFEST.on.every((r) => said.includes(`"${r.rowId}"`) === ANSWERS.open));
});
