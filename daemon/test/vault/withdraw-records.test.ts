import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { idMaker } from '../../src/ids.ts';
import { openOf } from '../../src/store/index.ts';
import { endLink } from '../../src/sheet-links/purge.ts';
import { type JobInput, jobOf } from '../../src/scheduler/registries.ts';
import { FOLLOW } from '../../src/sheet-links/starts.ts';
import { HEAD, sheetLab, told as hears } from '../sheet-links/support.ts';
import { ownerRoot } from '../support/folders.ts';
import { openFolder } from '../support/open-folder.ts';
import { until } from '../support/model-lab.ts';
import { finds } from '../support/spellings.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { type Row, type TrackerDay, trackerDay } from '../trackers/support/day.ts';
import { PIPELINE } from '../trackers/support/lab.ts';
import { calls, everywhere, items, says } from './catch-lab.ts';

/*
 * R-545 for the rows of trackers, the sheets that they follow, and the people whom a space knows: a value that is noticed
 * late goes out of all of them.
 */

const VALUE = 'Heron#Lamp';
const GONE = /\[vault: [^\]]+\]/;
const PASSWORD = `my netflix password is ${VALUE}`;
const WITH_PAGE = PIPELINE.replace('  - { name: notes', '  - { name: page, type: url }\n  - { name: notes');
const edits = (d: TrackerDay, op: JsonObject): Promise<JsonObject> =>
  d.phone.change('POST', '/trackers/personal/pipeline/records', { op: { type: 'upsert', ...op } });
const textOf = (v: unknown): string =>
  typeof v === 'string' ? v : assert.fail(`no text: ${JSON.stringify(v)}`);
const only = async (d: TrackerDay): Promise<Row> => {
  const { rows } = await d.page('pipeline');
  assert.equal(rows.length, 1);
  return rows[0] ?? assert.fail();
};
const taken = async (d: TrackerDay): Promise<void> => {
  await d.ask(await d.thread(), PASSWORD);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
};

test('a row, its history and what an Undo brought back lose it, and Undo goes on to work (R-545)', async (t) => {
  const d = await trackerDay(t, [says('Kept.')]);
  d.tracker('pipeline', WITH_PAGE);
  const { id } = await edits(d, {
    values: { firm: 'Birch', next_step: `Ask for ${VALUE}`, page: `https://club.example/${VALUE}` },
  });
  const undo = (rev: number): Promise<JsonObject> =>
    d.phone.change('POST', `/records/${textOf(id)}/undo`, { rev });
  await edits(d, { recordId: id ?? '', rev: 1, values: { next_step: 'Call them' } });
  await undo(2);
  await edits(d, { recordId: id ?? '', rev: 3, values: { next_step: 'Wait' } });
  assert.ok(finds(VALUE, await everywhere(d)).length > 0);

  await taken(d);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const row = await only(d);
  // An address with a stand-in in it is none.
  assert.deepEqual([row.rev, row.data], [4, { firm: 'Birch', next_step: 'Wait' }]);
  const history = JSON.stringify(await d.phone.call('GET', `/records/${textOf(id)}/history`));
  assert.match(history, GONE);
  assert.match(history, /\(deleted\)/);
  await undo(4);
  assert.match(textOf((await only(d)).data['next_step']), /^Ask for \[vault: [^\]]+\]$/);
});

test('what a bot wrote in a row loses it, with the digest of the words that it is from (R-545)', async (t) => {
  const d = await trackerDay(t, [
    calls('tracker', {
      ...{ op: 'upsert', collection: 'pipeline', key: { firm: 'Birch' } },
      values: { next_step: `Say ${VALUE}`, stage: 'lead' },
    }),
    says('It is in.'),
    says('Kept.'),
  ]);
  d.tracker('pipeline');
  await d.ask(await d.thread(), `Birch, a lead: the club knows me as ${VALUE}`);
  const digests = (): string[] =>
    d
      .rows('SELECT evidence FROM record_history')
      .flatMap((x) => JSON.parse(String(x['evidence'])) as { digest: string }[])
      .map((e) => e.digest);
  assert.ok(
    digests().some((x) => x !== ''),
    JSON.stringify(d.told()),
  );
  await taken(d);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  assert.match(textOf((await only(d)).data['next_step']), /^Say \[vault: [^\]]+\]$/);
  assert.ok(digests().every((x) => x === ''));
});

for (const isFollowed of [true, false])
  test(`a sheet that ${isFollowed ? 'is followed' : 'a list came from'} does not bring it back (R-545)`, async (t) => {
    const folder = join(ownerRoot(t), 'lists');
    mkdirSync(folder);
    const file = join(folder, 'pipeline.csv');
    let written = Date.now() - 3_600_000;
    const writes = (birch: string): void => {
      writeFileSync(file, ['Company,Stage,Next step', 'Alder,lead,Call', `Birch,${birch}`, ''].join('\n'));
      written += 60_000;
      utimesSync(file, new Date(written), new Date(written));
    };
    writes(`lead,Say ${VALUE}`);
    const d = await trackerDay(t, [
      calls('tracker', { op: 'fill', collection: 'pipeline', source: file }),
      says('They are in.'),
      ...(isFollowed
        ? [
            calls('tracker', { op: 'link', collection: 'pipeline', said: 'Keep it in step' }),
            says('It follows.'),
          ]
        : []),
      says('Kept.'),
    ]);
    d.tracker('pipeline');
    await openFolder(d, folder);
    assert.equal(await d.host.need('sheet-links'), 'ready');
    const starts = (): number =>
      d.rows("SELECT 1 FROM automations WHERE provenance = 'system' AND enabled = 1").length;
    const thread = await d.thread();
    await d.ask(thread, 'Put my list into the pipeline.');
    if (isFollowed) await d.ask(thread, 'Keep it in step with the sheet.');
    const look = async (): Promise<void> => {
      const { signal } = new AbortController();
      await jobOf(FOLLOW).run({} as unknown as JobInput, { link: 'personal/pipeline' }, signal);
    };
    await look();
    const kept = (): string =>
      JSON.stringify(
        ['records', 'record_history', 'sheet_links', 'sheet_base'].map((x) => d.rows(`SELECT * FROM ${x}`)),
      );
    assert.match(kept(), /Heron#Lamp/);
    assert.equal(d.rows('SELECT * FROM sheet_base').length, isFollowed ? 2 : 0);

    assert.equal(starts(), isFollowed ? 1 : 0);
    await taken(d);
    assert.doesNotMatch(kept(), /Heron/);
    // Nobody has to look at the sheet for it: with the word out of the rows the owner is told, and nothing starts a step.
    await until('the end of the link', () => starts() === 0);
    assert.equal(d.notices('sheet_held').length, isFollowed ? 1 : 0);
    // A bot is not needed to go on, and nothing is read before the owner says so.
    writes(`meeting,Say ${VALUE}`);
    await look();
    assert.doesNotMatch(kept(), /Heron/);
    const nextStep = async (): Promise<unknown> => {
      const { rows } = await d.page('pipeline');
      assert.equal(rows.length, 2);
      return rows.find((r) => r.data['firm'] === 'Birch')?.data['next_step'];
    };
    assert.match(textOf(await nextStep()), /^Say \[vault: [^\]]+\]$/);
    assert.equal(d.rows('SELECT state FROM sheet_links')[0]?.['state'], 'ended');
    const held = d.notices('sheet_held');
    assert.equal(held.length, isFollowed ? 1 : 0);
    const list = (): { id: string; text: string; actions: string[] } =>
      d.notices('tracker_filled')[0] ?? assert.fail('the card of the list is not there');
    if (isFollowed) {
      assert.match(held[0]?.text ?? '', /is in your vault now/);
      assert.deepEqual(held[0]?.actions, ['follow', 'ack']);
      assert.match(
        list().text,
        /does not follow its sheet any more: something in the sheet is in your vault now/,
      );
    }
    assert.ok(list().actions.includes('follow'));

    // The sheet is another one by now and has it still: it is held, and says where.
    await d.taps(list().id, 'follow');
    assert.equal(starts(), 1);
    assert.doesNotMatch(list().text, /does not follow/);
    assert.ok(!list().actions.includes('follow'));
    await look();
    assert.doesNotMatch(kept(), /Heron/);
    const [again] = d.notices('sheet_held');
    assert.match(again?.text ?? '', /Line 3 of the sheet may still have .* under next step/);
    assert.deepEqual(again?.actions, ['use_now', 'unfollow']);

    // Once it is out of the sheet, the tracker goes on in step by itself.
    writes('meeting,Call them');
    await look();
    assert.equal(await nextStep(), 'Call them');
    assert.equal(d.rows('SELECT state FROM sheet_links')[0]?.['state'], 'on');
    assert.deepEqual(d.notices('sheet_held'), []);
    writes('meeting,Visit them');
    await look();
    assert.equal(await nextStep(), 'Visit them');
  });

test('the notice that a sheet has ended lets it go on too, and the same version is not read in (R-545)', async (t) => {
  const x = await sheetLab(t);
  await x.followed([HEAD, ['Alder', 'Ann', 'lead', 'Call'], ['Birch', 'Bob', 'lead', 'Wait']]);
  x.tx((tx) => endLink(tx, { space: 'work', collection: 'pipeline' }));
  await hears(x);
  assert.equal(x.own.made.size, 0);
  const [told] = x.notices('sheet_held');
  assert.deepEqual(told?.actions, ['follow', 'ack']);
  await x.taps(told?.id ?? '', 'follow');
  assert.deepEqual([x.link()?.state, x.link()?.why], ['held', null]);
  assert.match(x.notices('sheet_follows')[0]?.text ?? '', /again once you have saved the sheet without/);
  await x.look();
  await x.look();
  assert.equal(x.link()?.state, 'held');
  assert.deepEqual(x.notices('sheet_held'), []);
  await x.steps([HEAD, ['Alder', 'Ann', 'lead', 'Call'], ['Birch', 'Bob', 'lead', 'Visit']]);
  assert.deepEqual([x.link()?.state, x.now()['Birch']?.['next_step']], ['on', 'Visit']);
});

test('people, whom the owner wrote to, and the addresses of a task lose it, and another space keeps it (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Hello.'), says('Kept.')], { spaces: ['personal', 'work'] });
  await d.ask(await d.thread(), 'hello');
  const newId = idMaker(systemClock);
  const other = { kind: 'text_chat', value: 'orla' };
  d.store.tx((x) => {
    // As the store writes them: these tables have doors of their own, for whom nothing is sent here.
    const { db } = openOf(x);
    for (const space of ['personal', 'work']) {
      const account = newId('acc');
      db.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, ?, 'telegram', 'Chats', 'needs_sign_in', 0, 1, 1, 1, '{}', 1)`,
      ).run([account, space]);
      for (const handle of [VALUE.toLowerCase(), 'orla'])
        db.prepare(
          `INSERT INTO contacts_sent (account_id, binding, handle, first_confirmed_at, last_confirmed_at, count, created_at)
           VALUES (?, 1, ?, 1, 1, 1, 1)`,
        ).run([account, handle]);
      // Somebody whose address is the word, and somebody else.
      for (const address of [VALUE.toLowerCase(), 'orla@post.example'])
        db.prepare(
          `INSERT INTO contact_times (space, address, kind, account_id, ref, at, created_at)
           VALUES (?, ?, 'mail', ?, 'a-mail', 1, 1)`,
        ).run([space, address, account]);
      db.prepare(
        `INSERT INTO entities (id, space, kind, name, handles, card_names, audience_confirmed, origin, labels, created_at)
         VALUES (?, ?, 'person', ?, ?, ?, 0, 'owner', '{}', 1)`,
      ).run([
        ...[newId('ent'), space, `Orla ${VALUE}`],
        JSON.stringify([{ kind: 'text_chat', value: VALUE }, other]),
        JSON.stringify({ [account]: `Orla ${VALUE}`, acc_other: 'Orla' }),
      ]);
    }
    // The counts of a task stay until it has ended.
    db.prepare("UPDATE runs SET state = 'needs_owner'").run([]);
    db.prepare(
      `INSERT INTO outward_text (root_id, step_id, origin, how, characters, learned_from, created_at)
       SELECT id, 'stp_x', ?, 'learned', 40, ?, 1 FROM runs`,
    ).run([`https://club.example/${VALUE}`, `page ${VALUE}`]);
  });
  await d.ask(await d.thread(), PASSWORD);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));

  const [mine, theirs] = ['personal', 'work'].map((space) => ({
    person: d.rows('SELECT name, handles, card_names FROM entities WHERE space = ?', space)[0],
    sent: d
      .rows(
        'SELECT c.handle FROM contacts_sent c JOIN accounts a ON a.id = c.account_id WHERE a.space = ? ORDER BY 1',
        space,
      )
      .map((x) => x['handle']),
    came: d
      .rows('SELECT address FROM contact_times WHERE space = ? ORDER BY 1', space)
      .map((x) => x['address']),
  }));
  assert.match(String(mine?.person?.['name']), /^Orla \[vault: [^\]]+\]$/);
  assert.deepEqual(JSON.parse(String(mine?.person?.['handles'])), [other]);
  // Nor does it stay in how an address book called them.
  assert.doesNotMatch(String(mine?.person?.['card_names']), /Heron/);
  assert.match(String(mine?.person?.['card_names']), /"acc_other":"Orla"/);
  assert.match(String(theirs?.person?.['card_names']), /Heron/);
  assert.deepEqual([mine?.sent, mine?.came], [['orla'], ['orla@post.example']]);
  assert.match(JSON.stringify(theirs?.person), /Orla Heron#Lamp/);
  assert.deepEqual(theirs?.sent, ['heron#lamp', 'orla']);
  assert.deepEqual(theirs?.came, ['heron#lamp', 'orla@post.example']);
  const counts = d.rows('SELECT origin, learned_from, characters FROM outward_text');
  assert.equal(counts[0]?.['characters'], 40);
  assert.match(JSON.stringify(counts), GONE);
  assert.doesNotMatch(JSON.stringify(counts), /Heron/);
});
