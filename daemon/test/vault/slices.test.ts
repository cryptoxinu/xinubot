import assert from 'node:assert/strict';
import { type TestContext, describe, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { idMaker } from '../../src/ids.ts';
import { until } from '../support/model-lab.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { vaultLab } from '../support/vault-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { catches, everywhere, items, older, requests, says, textsOf } from './catch-lab.ts';

/*
 * A value that also stands in a long history (L80b, rule 27e): its message is clean at once, and the rest follows behind
 * it in small slices, over a kill in the middle as well.
 */

const VALUE = 'Copper#Kettle9';
const [MESSAGES, EVERY] = [1_300, 10];
const left = (d: WholeDaemon): number =>
  Number(d.rows("SELECT count(*) AS n FROM meta WHERE key GLOB 'vault_withdrawal:*'")[0]?.['n']);
const done = (d: WholeDaemon): Promise<void> => until('the history is clean', () => left(d) === 0, 60_000);

interface Lab {
  d: WholeDaemon;
  thread: string;
  /** Another conversation, in which the value was said and answered while the daemon ran. */
  before: string;
  /** Older messages of the owner that say it. */
  old: string[];
}
async function lab(t: TestContext, turns: Parameters<typeof wholeDaemon>[1]): Promise<Lab> {
  const first = says(`They call the boat ${VALUE} at the pier.`);
  const d = await wholeDaemon(t, typeof turns === 'function' ? turns : [first, ...turns]);
  const [before, thread] = [await d.thread(), await d.thread()];
  assert.equal(await d.ask(before, 'what do they call the boat?'), 'succeeded');
  const newId = idMaker(systemClock);
  const old: string[] = [];
  older(
    d,
    Array.from({ length: MESSAGES }, (_, i) => {
      const id = newId('msg');
      const by = i % 20 < 10 ? ('owner' as const) : ('bot' as const);
      const isIt = i % EVERY === 0;
      if (isIt && by === 'owner') old.push(id);
      const text = `the ferry of ${i} was late${isIt ? `, and they call it ${VALUE} there` : ''}`;
      return { id, threadId: i % 3 === 0 ? thread : before, by, text };
    }),
  );
  return { d, thread, before, old };
}
const blocksOf = (d: WholeDaemon, id: string): string =>
  String(d.rows('SELECT blocks FROM messages WHERE id = ?', id)[0]?.['blocks']);

test('vault.slices: the message is stored before its history is clean, and then nothing is left of the value', async (t) => {
  const { d, thread, before, old } = await lab(t, [says('Kept.'), says('Nothing today.')]);
  let slices = 0;
  watchFaults((point) => {
    if (point === 'withdrawal.slice') slices++;
  });
  t.after(() => watchFaults(null));

  const { messageId, runId } = (await d.phone.send(thread, `my netflix password is ${VALUE}`)) as {
    messageId: string;
    runId: string;
  };
  assert.ok(left(d) > 0, 'the app has waited for the whole history');
  assert.match(blocksOf(d, messageId), /my netflix password is \[vault: Netflix[^\]]*\]/);
  assert.equal(await d.settled(runId), 'succeeded');
  await done(d);

  assert.ok(slices >= 5, `it was done in ${slices} slices`);
  assert.doesNotMatch(requests(d, 1), /Kettle9/, 'the model was asked with it');
  assert.equal(items(d).length, 1);
  assert.equal(
    old.filter((id) => /they call it \[vault: [^\]]+\] there/.test(blocksOf(d, id))).length,
    old.length,
  );
  assert.match(textsOf(d, before, 'bot').join('\n'), /They call the boat \[vault: [^\]]+\] at the pier\./);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  // It is told once, with all that changed.
  assert.equal(d.rows("SELECT id FROM tombstones WHERE kind = 'vault_value'").length, 1);
  assert.equal(d.rows("SELECT seq FROM events WHERE type = 'purge.applied'").length, 1);

  // Each of the older messages has an Undo of its own.
  const [first = '', second = ''] = old;
  const item = String(items(d)[0]?.['id']);
  await d.phone.change('POST', `/vault/items/${item}/put-back`, { messageId: first });
  assert.match(blocksOf(d, first), new RegExp(`they call it ${VALUE} there`));
  assert.doesNotMatch(blocksOf(d, second), /Kettle9/);
});

test('vault.slices: what the model catches in a long history goes the same way, with the answers that repeat it', async (t) => {
  const plain = 'marigoldfield';
  const { d, thread } = await lab(t, [
    says(`You always say ${plain}.`),
    catches(plain),
    says('It is in the vault.'),
  ]);
  assert.equal(await d.ask(thread, 'the porter has the key'), 'succeeded');
  assert.equal(await d.ask(thread, `i always say ${plain} when they call me back`), 'succeeded');
  await done(d);
  assert.match(textsOf(d, thread, 'owner').at(-1) ?? '', /i always say \[vault: [^\]]+\] when they/);
  assert.equal(items(d).length, 1);
  assert.equal(d.rows("SELECT id FROM tombstones WHERE kind = 'vault_value'").length, 1);
});

test('vault.slices: "that is no secret" while the history is cleaned ends it, and no word is lost', async (t) => {
  const { d, thread, old } = await lab(t, [says('Kept.'), says('Fine.')]);
  const { messageId, runId } = (await d.phone.send(thread, `my netflix password is ${VALUE}`)) as {
    messageId: string;
    runId: string;
  };
  assert.ok(left(d) > 0);
  const item = String(items(d)[0]?.['id']);
  await d.phone.change('POST', `/vault/items/${item}/put-back`, { messageId });
  await done(d);
  await d.settled(runId);
  assert.match(blocksOf(d, messageId), new RegExp(`my netflix password is ${VALUE}`));
  for (const id of old)
    assert.match(blocksOf(d, id), /they call it (?:Copper#Kettle9|\[vault: [^\]]+\]) there/);
});

test('vault.slices: what is not to be kept while the history is cleaned is left nowhere', async (t) => {
  const { d, thread, before, old } = await lab(t, [says('Kept.'), says('Fine.')]);
  const { messageId, runId } = (await d.phone.send(thread, `my netflix password is ${VALUE}`)) as {
    messageId: string;
    runId: string;
  };
  assert.ok(left(d) > 0);
  const item = String(items(d)[0]?.['id']);
  await d.phone.change('POST', `/vault/items/${item}/forget`, {});
  assert.ok(left(d) > 0, 'there was nothing left to do');
  await done(d);
  await d.settled(runId);
  for (const id of [messageId, ...old]) {
    assert.match(blocksOf(d, id), /\[vault: removed\]/);
    assert.doesNotMatch(blocksOf(d, id), new RegExp(`Netflix|${item}`));
  }
  assert.match(textsOf(d, before, 'bot').join('\n'), /They call the boat \[vault: removed\] at the pier\./);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  assert.deepEqual(d.rows('SELECT source FROM vault_takes WHERE item_id = ?', item), []);
});

test('vault.slices: the vault is set up while older messages wait, and the owner still opens what stood in them', async (t) => {
  const x = await vaultLab(t);
  const [thread, newId] = [x.g.thread(), idMaker(systemClock)];
  const all = Array.from({ length: MESSAGES }, (_, i) => ({
    ...{ id: newId('msg'), threadId: thread, by: i % 2 === 0 ? ('owner' as const) : ('bot' as const) },
    text: i < 20 ? `the door said ${VALUE} and Velvet#Anchor3 on day ${i}` : `the ferry of ${i} was late`,
  }));
  older(x.g.host, all);
  const waits = (): number =>
    Number(
      x.g.rows(
        "SELECT count(*) AS n FROM meta WHERE key GLOB 'vault_withdrawal:*:*' AND value LIKE '%said%'",
      )[0]?.['n'],
    );
  // The clock stands still, so the first one stays in its first pause, and all of the second one waits behind it.
  await x.say(thread, 'my spotify password is Velvet#Anchor3');
  await x.say(thread, `my netflix password is ${VALUE}`);
  assert.equal(waits(), 10);
  await x.setUp();
  assert.deepEqual(
    x.g.rows('SELECT DISTINCT host_wrap FROM vault_versions'),
    [{ host_wrap: null }],
    'the Mac still opens something',
  );
  const isLeft = (): boolean =>
    x.g.rows("SELECT key FROM meta WHERE key GLOB 'vault_withdrawal:*'").length > 0;
  for (let n = 0; n < 5_000 && isLeft(); n++) {
    await x.g.clock.advance(10);
    await new Promise<void>((resolve) => systemClock.setTimer(1, resolve));
  }
  assert.equal(isLeft(), false, x.log());

  const [first] = all;
  assert.ok(first !== undefined);
  assert.match(
    x.text(first.id),
    /^the door said \[vault: Netflix[^\]]*\] and \[vault: Spotify[^\]]*\] on day 0$/,
  );
  const netflix = x.items().find((i) => i.title === 'Netflix');
  await x.g.clock.advance(11 * 60_000);
  await x.putBackLate(String(netflix?.id), { messageId: first.id });
  assert.match(x.text(first.id), /^the door said Copper#Kettle9 and \[vault: Spotify[^\]]*\] on day 0$/);
});

describe('a history that is cleaned while the process is killed', () => {
  for (const point of ['withdrawal.slice:1', 'withdrawal.slice:4', 'withdrawal.last_slice:1'])
    void test(`vault.slices.kill: at ${point} the message is clean, and the next start does the rest`, async (t) => {
      const answers = (): ReturnType<typeof says> => says('Kept.');
      const { d, thread, old } = await lab(t, (seen) =>
        JSON.stringify(seen).includes('what do they call the boat') &&
        !JSON.stringify(seen).includes('netflix')
          ? says(`They call the boat ${VALUE} at the pier.`)
          : answers(),
      );
      const asked = d.server.calls().length;
      const killed = await d.asProcess({ XINU_FAULT: point });
      await killed.logged('models.catalogue');
      // The daemon can end before its answer to the phone is read.
      await d.phone.send(thread, `my netflix password is ${VALUE}`).catch(() => undefined);
      assert.equal((await killed.ended).signal, 'SIGKILL', killed.lines().slice(-5).join('\n'));

      const [message] = d.rows("SELECT blocks FROM messages WHERE role = 'owner' ORDER BY n DESC LIMIT 1");
      assert.match(String(message?.['blocks']), /my netflix password is \[vault: Netflix[^\]]*\]/);
      assert.ok(left(d) > 0, 'nobody knows any more that there is something to do');
      const [job] = d.rows("SELECT key FROM meta WHERE key GLOB 'vault_withdrawal:*'");
      const own = String(job?.['key']).slice('vault_withdrawal:'.length);

      const again = await d.asProcess();
      // The memory purges facts of its own at a start, and tells the phone of these too.
      const isTold = (): boolean =>
        d.phone
          .applied()
          .some(
            (e) => e.type === 'purge.applied' && (e.payload as { tombstoneId?: string }).tombstoneId === own,
          );
      for (let n = 0; n < 300 && !isTold(); n++) {
        await d.phone.sync();
        await new Promise<void>((resolve) => systemClock.setTimer(100, resolve));
      }
      assert.ok(isTold(), again.lines().slice(-5).join('\n'));
      await again.helper.call('daemon.shutdown', {});
      await again.ended;

      const jobs = d.rows("SELECT key, value FROM meta WHERE key GLOB 'vault_withdrawal:*'");
      const told = d.phone.applied().filter((e) => e.type === 'purge.applied');
      const log = again.lines().filter((line) => /vault|error|purge/.test(line));
      assert.deepEqual(jobs, [], JSON.stringify({ told, log: log.slice(-20) }, null, 1));
      const stood = old.filter((id) => /they call it \[vault: [^\]]+\] there/.test(blocksOf(d, id)));
      assert.equal(stood.length, old.length);
      assert.doesNotMatch(requests(d, asked), /Kettle9/, 'the model was asked with it');
      assert.equal(items(d).length, 1);
      assert.equal(d.rows("SELECT id FROM tombstones WHERE kind = 'vault_value'").length, 1);
      const places = new Map<string, Buffer | string>([
        ...filesIn(d.root),
        ...withTables(d.root, ({ tables }) => tables),
        ['the log', [...killed.lines(), ...again.lines()].join('\n')],
      ]);
      assert.deepEqual(finds(VALUE, places), []);
    });
});
