import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { handleFrom } from '../../src/memory/people.ts';
import { type CalendarTest, calendarStart } from '../support/calendar-start.ts';
import { codeIs } from '../support/temp-store.ts';

const op = (n: number) => ({ clientOpId: `op-entities-${n}` });

async function entitiesStart(t: TestContext) {
  const x = await calendarStart(t);
  const make = (name: string, handles: string[], space = 'work'): string =>
    x.tx((tx) => {
      const [first = '', ...more] = handles;
      const people = x.port('people');
      const made = people.ensure(tx, { space }, handleFrom(first), name, 'owner');
      const id = made?.entityId ?? assert.fail('this is the owner');
      for (const h of more) people.give(tx, id, handleFrom(h));
      return id;
    });
  const list = async (query: JsonObject = {}): Promise<JsonObject> =>
    x.route('GET /entities', { query: { space: 'work', ...query } });
  const names = async (q?: string): Promise<unknown[]> =>
    ((await list(q === undefined ? {} : { q }))['people'] as JsonObject[]).map((p) => p['name']);
  return { x, make, list, names };
}
const post = (x: CalendarTest, what: 'merge' | 'split' | 'voice', id: string, body: JsonObject) =>
  x.route(`POST /entities/{id}/${what}`, { params: { id }, body: { ...op(1), ...body } });

test('entities.list: the people of one space by name, and beside them the firms and places', async (t) => {
  const { x, make, list, names } = await entitiesStart(t);
  make('Nora Lind', ['nora@post.example', '+447700900123']);
  make('Anna Lee', ['anna@post.example']);
  make('Otto Kern', ['otto@post.example'], 'personal');
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
         VALUES ('ent_0000000000000000000000F1RM', 'work', 'org', 'Lind and Sons', '[]', 0, 'owner', '{}', 1)`,
      )
      .run([]),
  );
  assert.deepEqual(await names(), ['Anna Lee', 'Nora Lind']);
  const { people, others } = await list({ q: 'lind' });
  assert.deepEqual((people as JsonObject[])[0]?.['handles'], [
    { kind: 'email', value: 'nora@post.example', from: 'owner' },
    { kind: 'phone', value: '+447700900123', from: 'owner' },
  ]);
  assert.deepEqual(others, [
    { entityId: 'ent_0000000000000000000000F1RM', kind: 'org', name: 'Lind and Sons', nameFrom: 'owner' },
  ]);
  assert.deepEqual(await names('otto'), []);
});

test('entities.merge: the owner joins two, and parts them again', async (t) => {
  const { x, make, names } = await entitiesStart(t);
  const [a, b] = [make('Anna Lee', ['anna@post.example']), make('A. Lee', ['+447700900123'])];
  const one = await post(x, 'merge', a, { from: b });
  assert.equal((one['handles'] as unknown[]).length, 2);
  assert.deepEqual(await names(), ['Anna Lee']);
  const two = await post(x, 'split', a, { handles: ['+447700900123'] });
  assert.deepEqual([two['entityId'], two['name']], [b, 'A. Lee']);
  assert.deepEqual(await names(), ['A. Lee', 'Anna Lee']);
  await assert.rejects(post(x, 'merge', a, { from: a }), codeIs('invalid_argument'));
  const all = x.read((r) => r.prepare('SELECT * FROM entities ORDER BY id').all());
  await assert.rejects(post(x, 'split', a, { handles: ['anna@post.example'] }), codeIs('invalid_argument'));
  assert.deepEqual(
    x.read((r) => r.prepare('SELECT * FROM entities ORDER BY id').all()),
    all,
  );
});

test('entities.former: only the former name offered on the record seen can be taken', async (t) => {
  const { x, make } = await entitiesStart(t);
  const id = make('Nora Lind', ['lind@post.example']);
  const handles = ['other@post.example'];
  const from = make('Nora Falk', handles);
  make('Nora Falk', ['falk@post.example']);
  const merged = await post(x, 'merge', id, { from });
  const seen = [{ entityId: id, state: merged['state'] as string }];
  const parts = await x.route('GET /entities/{id}/parts', {
    params: { id },
    query: { handles: JSON.stringify(handles) },
  });
  const picked = parts['picked'] as JsonObject;
  assert.deepEqual([picked['name'], picked['formerName']], [handles[0], 'Nora Falk']);
  const useFormerName = 'Nora Falk';
  await assert.rejects(post(x, 'split', id, { handles, useFormerName }), codeIs('invalid_argument'));
  await assert.rejects(post(x, 'split', id, { handles, seen, useFormerName: 'Someone' }), codeIs('conflict'));
  const saved = await post(x, 'split', id, { handles, seen, useFormerName });
  assert.deepEqual([saved['entityId'], saved['name'], saved['nameFrom']], [from, useFormerName, 'owner']);
});

test('entities.merge: somebody of the other space is not there, and nothing of them is told', async (t) => {
  const { x, make } = await entitiesStart(t);
  const a = make('Anna Lee', ['anna@post.example']);
  const far = make('Otto Kern', ['otto@post.example'], 'personal');
  for (const [into, from] of [
    [a, far],
    [far, a],
    [a, 'ent_00000000000000000000000000'],
  ] as const)
    await assert.rejects(post(x, 'merge', into, { from }), (e: Error) => {
      assert.ok(codeIs('not_found')(e));
      return !e.message.includes('Otto');
    });
});

test('entities.parts: they are asked for with a list of texts, and for somebody who is there', async (t) => {
  const { x, make } = await entitiesStart(t);
  const a = make('Anna Lee', ['anna@post.example', '+447700900123']);
  const parts = (id: string, handles: string) =>
    x.route('GET /entities/{id}/parts', { params: { id }, query: { handles } });
  for (const wrong of ['', 'anna@post.example', '{}', '[1]', '[]', '["nobody@post.example"]'])
    await assert.rejects(parts(a, wrong), codeIs('invalid_argument'), wrong);
  await assert.rejects(parts(a, '["anna@post.example","+447700900123"]'), codeIs('invalid_argument'));
  await assert.rejects(parts('ent_00000000000000000000000000', '["+447700900123"]'), codeIs('not_found'));
  const { picked, rest } = await parts(a, '["+447700900123"]');
  assert.deepEqual(picked, {
    ...{ name: '+447700900123', audience: null, audienceConfirmed: false, voicePin: null },
    handles: [{ kind: 'phone', value: '+447700900123', from: 'owner' }],
  });
  assert.equal((rest as JsonObject)['entityId'], a);
});

test('entities.merge: of somebody of the other space nothing is told, whatever was seen', async (t) => {
  const { x, make, list } = await entitiesStart(t);
  const a = make('Anna Lee', ['anna@post.example']);
  const far = make('Otto Kern', ['otto@post.example'], 'personal');
  const [anna] = (await list())['people'] as JsonObject[];
  const seen = [
    { entityId: a, state: anna?.['state'] ?? '' },
    { entityId: far, state: 'guessed' },
  ];
  await assert.rejects(post(x, 'merge', a, { from: far, seen }), (e: Error) => {
    assert.ok(codeIs('conflict')(e));
    const text = JSON.stringify((e as Error & { details?: unknown }).details);
    return text.includes('Anna') && !text.includes('Otto');
  });
});

test('entities.addresses: each says where it comes from, and one that has left the address book says that', async (t) => {
  const { x, list } = await entitiesStart(t);
  const people = x.port('people');
  const BOOK = { space: 'work', account: 'acc_book' };
  const card = (...emails: string[]) =>
    x.tx((tx) => people.ofCard(tx, BOOK, { id: 'c1', name: 'Kim Vale', emails, phones: [] }));
  const told = async () => {
    const [kim] = (await list({ q: 'kim' }))['people'] as JsonObject[];
    return (kim?.['handles'] as JsonObject[])
      .sort((a, b) => (a['value'] as string).localeCompare(b['value'] as string))
      .map((h) => [h['value'], h['from'], h['old']]);
  };
  const met = x.tx((tx) => people.ensure(tx, BOOK, handleFrom('a@post.example'), 'Kim', 'untrusted'));
  const id = met?.entityId ?? assert.fail('this is the owner');
  assert.deepEqual(await told(), [['a@post.example', 'message', undefined]]);
  card('a@post.example', 'b@post.example');
  x.tx((tx) => people.give(tx, id, handleFrom('c@post.example')));
  assert.deepEqual(await told(), [
    ['a@post.example', 'address_book', undefined],
    ['b@post.example', 'address_book', undefined],
    ['c@post.example', 'owner', undefined],
  ]);
  card('a@post.example');
  assert.deepEqual((await told())[1], ['b@post.example', 'address_book', true]);
  // What the owner says of it holds, whatever a card says.
  x.tx((tx) => people.give(tx, id, handleFrom('b@post.example')));
  assert.deepEqual((await told())[1], ['b@post.example', 'owner', undefined]);
});

test('entities.bare: whoever has no address any more is named, and is parted by their id', async (t) => {
  const { x, make, list, names } = await entitiesStart(t);
  const [a, b, c] = [
    make('Anna Lee', ['anna@post.example']),
    make('Ben Holt', ['ben@post.example']),
    make('Cleo Moss', ['cleo@post.example']),
  ];
  const one = await post(x, 'merge', a, { from: b });
  assert.ok(!('withoutAddress' in one));
  x.tx((tx) => x.port('people').give(tx, c, handleFrom('ben@post.example')));
  const [anna] = (await list({ q: 'anna' }))['people'] as JsonObject[];
  assert.deepEqual(anna?.['withoutAddress'], [{ entityId: b, name: 'Ben Holt' }]);
  const parts = await x.route('GET /entities/{id}/parts', {
    ...{ params: { id: a }, query: { handles: JSON.stringify([b]) } },
  });
  assert.deepEqual((parts['picked'] as JsonObject)['handles'], []);
  assert.equal((parts['picked'] as JsonObject)['entityId'], b);
  // Somebody else is none of them, and all of them are not a part.
  for (const handles of [[c], [b, b], ['anna@post.example', b]])
    await assert.rejects(post(x, 'split', a, { handles }), codeIs('invalid_argument'), handles.join());
  assert.equal((await post(x, 'split', a, { handles: [b] }))['entityId'], b);
  assert.deepEqual(await names(), ['Anna Lee', 'Ben Holt', 'Cleo Moss']);
});

const ORIGINS = {
  ...{ owner: 'owner', imported: 'address_book', agent: 'bot', untrusted: 'message', system: undefined },
};

test('entities.names: each name says where it comes from, and one of whom nothing is written down says nothing', async (t) => {
  const { x, make, list } = await entitiesStart(t);
  for (const origin of Object.keys(ORIGINS)) {
    const id = make(`From ${origin}`, [`${origin}@post.example`]);
    x.tx((tx) => tx.prepare('UPDATE entities SET origin = ? WHERE id = ?').run([origin, id]));
  }
  const people = (await list())['people'] as JsonObject[];
  assert.deepEqual(
    Object.fromEntries(people.map((p) => [p['name'], p['nameFrom']])),
    Object.fromEntries(Object.entries(ORIGINS).map(([origin, from]) => [`From ${origin}`, from])),
  );
  assert.ok(people.every((p) => !('joined' in p)));
});

test('entities.names: the name that is said to stand is the one after the merge, whatever the two sources', async (t) => {
  const { x, make, list } = await entitiesStart(t);
  const reasons = new Set<unknown>();
  let n = 0;
  for (const isAddress of [false, true])
    for (const mine of Object.keys(ORIGINS))
      for (const theirs of Object.keys(ORIGINS)) {
        n += 1;
        const a = make(isAddress ? `a${n}@post.example` : `First ${n}`, [`a${n}@post.example`]);
        const b = make(`Second ${n}`, [`b${n}@post.example`]);
        x.tx((tx) => {
          tx.prepare('UPDATE entities SET origin = ? WHERE id = ?').run([mine, a]);
          tx.prepare('UPDATE entities SET origin = ? WHERE id = ?').run([theirs, b]);
        });
        const [other] = (await list({ q: b, into: a }))['people'] as JsonObject[];
        const said = other?.['joined'] as JsonObject;
        const one = await post(x, 'merge', a, { from: b });
        assert.equal(said['name'], one['name'], `${mine} and ${theirs}: ${JSON.stringify(said)}`);
        const same = mine === theirs ? 'first' : 'source';
        const areGiven = mine === 'owner' && theirs === 'owner';
        assert.equal(said['because'], isAddress ? 'address' : areGiven ? 'both_given' : same);
        reasons.add(said['because']);
      }
  assert.equal(reasons.size, 4);
});

test('entities.names: beside somebody of another space no name is said to stand', async (t) => {
  const { make, list } = await entitiesStart(t);
  make('Anna Lee', ['anna@post.example']);
  const far = make('Otto Kern', ['otto@post.example'], 'personal');
  const answer = await list({ into: far });
  assert.equal((answer['people'] as JsonObject[])[0]?.['joined'], undefined);
  assert.ok(!JSON.stringify(answer).includes('Otto'));
});

test('entities.others: a firm or a place is nobody to join, to part or to have a voice', async (t) => {
  const { x, make } = await entitiesStart(t);
  const a = make('Anna Lee', ['anna@post.example']);
  for (const kind of ['org', 'place']) {
    const id = make(`A ${kind}`, [`one@${kind}.example`, `two@${kind}.example`]);
    x.tx((tx) => tx.prepare('UPDATE entities SET kind = ? WHERE id = ?').run([kind, id]));
    await assert.rejects(post(x, 'merge', a, { from: id }), codeIs('not_found'));
    await assert.rejects(post(x, 'merge', id, { from: a }), codeIs('not_found'));
    await assert.rejects(post(x, 'split', id, { handles: [`two@${kind}.example`] }), codeIs('not_found'));
    await assert.rejects(post(x, 'voice', id, { voice: null }), codeIs('not_found'));
  }
});

test('entities.voice: only a voice that there is, and without the voices none', async (t) => {
  const { x, make } = await entitiesStart(t);
  const a = make('Anna Lee', ['anna@post.example']);
  await assert.rejects(post(x, 'voice', a, { voice: 'work-team' }), codeIs('invalid_argument'));
  assert.equal((await post(x, 'voice', a, { voice: null }))['voicePin'], null);
});
