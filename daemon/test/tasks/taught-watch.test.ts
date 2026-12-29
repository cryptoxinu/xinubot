import assert from 'node:assert/strict';
import { test } from 'node:test';
import { automationApp } from '../support/automation-app.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { calls, says, proposal, teachDay } from '../support/teach-day.ts';

test('teaching a price watch reaches the page the owner named and tells the first drop', async (t) => {
  const web = await startFixtureWeb(t);
  web.set('example.com/robots.txt', { status: 404 });
  let price = '140 USD';
  web.set('example.com/grain', () => ({ type: 'text/plain', body: 'Price: ' + price }));
  const when = 'Whenever I ask for grain prices';
  const page = 'https://example.com/grain';
  const step = 'watch this price at ' + page;
  let make = false;
  const task = { name: 'grain-prices', inputs: {}, watch: { field: 'price', only: 'down' } };
  const automation = {
    name: 'Grain',
    slug: 'grain',
    task,
    trigger: { kind: 'cron', expr: '0 9 * * *', tz: 'owner' },
  };
  const d = await teachDay(t, {
    web,
    chat: () => {
      if (!make) return says('Done.');
      make = false;
      return calls('tool_call', { op: 'call', name: 'schedule', operation: 'create', args: { automation } });
    },
    writes: () =>
      proposal({
        title: 'Grain prices',
        when,
        sources: [{ label: page }],
        steps: [{ words: step, source: page }],
        result: { form: 'table', fields: ['price'] },
      }),
  });
  assert.equal(await d.host.need('task-routines'), 'ready', d.lines.slice(-8).join(''));
  const thread = await d.thread();
  assert.equal(await d.ask(thread, when + ', ' + step + '.'), 'succeeded');
  const taught = d.task('grain-prices');
  assert.ok(taught, d.said(thread).text);
  const app = automationApp(d.phone);
  assert.equal(taught.sources[0]?.page, page);
  make = true;
  assert.equal(
    await d.ask(thread, 'Watch this price every day at nine. Tell me when it drops.'),
    'needs_owner',
    JSON.stringify(d.chats().at(-1)?.blocks.at(-1)),
  );
  const run = await d.approve();
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded');
  assert.equal((await app.one('grain')).form, 'code');
  const fires = async (n: number) => {
    await app.run('grain');
    const complete = () =>
      d.rows(
        "SELECT state FROM occurrences WHERE automation = 'grain' AND state NOT IN ('due','running') ORDER BY rowid",
      );
    await until('the watch finished', () => complete().length === n);
    assert.equal(
      complete().at(-1)?.['state'],
      n === 1 ? 'nothing_to_do' : 'done',
      d.lines.slice(-8).join(''),
    );
  };
  const reports = () => JSON.stringify(d.rows("SELECT body FROM cards WHERE kind = 'text'"));
  const models = d.chats().length;
  await fires(1);
  assert.doesNotMatch(reports(), /went down|New:/);
  price = '95 USD';
  await d.waited(1000);
  await fires(2);
  assert.match(reports(), /price went down to 95 USD, before 140 USD/);
  assert.equal(d.chats().length, models);
  price = '87 USD\nPrice: 79 USD';
  await d.waited(1000);
  await fires(3);
  assert.match(reports(), /price could not be checked/);
  assert.doesNotMatch(reports(), /went down to (87|79)/);
});
