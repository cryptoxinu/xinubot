import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportedLine } from '@xinu/proto';
import { type ImportLab, hasArchive, importStart, purge, ticked } from '../support/import-lab.ts';
import { FILES, oldFolder, oldZip } from '../support/old-assistant.ts';

const lineOf = (known: readonly ImportedLine[], words: string): ImportedLine =>
  known.find((k) => k.text.includes(words)) ?? assert.fail(`no line says "${words}"`);
const values = (x: ImportLab): string[] =>
  x.d.rows('SELECT value FROM facts WHERE valid_to IS NULL ORDER BY value').map((r) => String(r['value']));
const offered = async (x: ImportLab, space = 'work'): Promise<string[]> => {
  const page = (await x.d.phone.call('GET', `/memory/search?space=${space}`)) as {
    imports?: { id: string; at: number }[];
  };
  return (page.imports ?? []).map((i) => i.id);
};

test('import.take_back: all that came of an import goes with it, and what the owner had stays', async (t) => {
  const x = await importStart(t);
  await x.knew('The user works at Heron Sails.');
  await x.knew('Pet: a grey cat');
  const nora = x.person({ name: 'Nora Blum', handles: ['nora@acorn.example'] });
  const [before, home] = [values(x), x.d.host.port('homeRepo')];
  // The program has some of its own.
  const routines = x.count('SELECT count(*) FROM automations');
  const archive = await x.upload(oldZip(FILES));
  const { id } = await x.bring({ archive });
  assert.deepEqual(await offered(x), [id]);
  assert.deepEqual(await offered(x, 'personal'), [], 'it is told in the other space');

  const list = await x.list(id);
  await x.accept(lineOf(list.known, 'Kestrel').proposalId, { confirmReplace: true });
  await x.accept(list.people[0]?.proposalId ?? '');
  await x.accept(list.bots.find((b) => b.slug === 'harbour')?.proposalId ?? '', { signed: true });
  await x.accept(list.tasks[0]?.proposalId ?? '', { signed: true });
  const routine = list.routines.find((r) => r.name === 'Morning list');
  await x.accept(routine?.proposalId ?? '', { signed: true });
  const { id: by } = await x.keepChats(id, ticked(await x.list(id)));
  assert.ok(!values(x).some((v) => v.includes('Heron')) && values(x).length > before.length);
  assert.equal(x.count('SELECT count(*) FROM automations'), routines + 1);
  assert.deepEqual(await offered(x), [id], 'the one that kept the conversations is told by itself');
  const paths = (): string[] => x.d.store.readTx((r) => [...(home.view(r)?.list('') ?? [])]);
  const made = paths().filter((p) => /harbour|notes\//.test(p));
  assert.ok(made.some((p) => p.includes('/skills/')) && made.some((p) => p.includes('/automations/')));
  assert.ok(made.some((p) => p.includes('/notes/')));

  await purge(x, id);
  assert.deepEqual(values(x), before);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
  assert.equal(x.count('SELECT count(*) FROM entities WHERE id = ? AND audience IS NOT NULL', nora), 0);
  assert.deepEqual(x.waiting(), []);
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  assert.equal(x.count('SELECT count(*) FROM imports WHERE id IN (?, ?) AND report <> ?', id, by, '{}'), 0);
  assert.deepEqual(await offered(x), []);
  const left = paths().filter((p) => made.includes(p));
  assert.deepEqual(
    left.filter((p) => /\/(?:skills|automations|notes)\//.test(p)),
    [],
  );
  assert.match((await home.read('bots/harbour/BOT.yaml')) ?? '', /archived: true/);
  assert.doesNotMatch((await home.read('bots/harbour/SOUL.md')) ?? '', /order in which things were asked/);
  assert.equal(x.count('SELECT count(*) FROM automations'), routines);
});

test('import.take_back: another import, and a line that the owner wrote into a note, stay', async (t) => {
  const x = await importStart(t);
  const other = await x.bring({ root: oldFolder(t, { 'notes/oar.md': 'The oar is ash.\n' }) });
  await x.keep(other.id, ticked(await x.list(other.id)));
  const { id } = await x.bring({ root: oldFolder(t, { 'notes/keel.md': 'The keel is oak.\n' }) });
  await x.keep(id, ticked(await x.list(id)));
  const home = x.d.host.port('homeRepo');
  const pathOf = (words: string): string =>
    x.d.store.readTx((r) => {
      const view = home.view(r);
      return [...(view?.list('') ?? [])].find((p) => view?.read(p)?.includes(words)) ?? assert.fail(words);
    });
  const [oar, keel] = [pathOf('The oar is ash.'), pathOf('The keel is oak.')];
  const text = `${((await home.read(keel)) ?? '').trimEnd()}\n\nI painted it myself.\n`;
  await home.commit({
    verb: 'edit',
    files: [{ path: keel, text }],
    actor: { kind: 'owner', deviceId: 'dev_1' },
    origin: 'owner',
  });

  await purge(x, id);
  assert.match((await home.read(oar)) ?? '', /The oar is ash/);
  const now = (await home.read(keel)) ?? '';
  assert.ok(now.includes('I painted it myself.') && !now.includes('oak'), now);
  assert.deepEqual(await offered(x), [other.id]);
});

test('import.take_back: what went into the wrong space can come into the right one', async (t) => {
  const x = await importStart(t);
  const files = {
    'MEMORY.md': '- Hobby: rowing\n- The garden gate sticks in winter.\n',
    'sessions/one.json': JSON.stringify([
      { role: 'user', content: 'When is the tide?', timestamp: '2026-05-02T07:00:00Z' },
      { role: 'assistant', content: 'At noon.', timestamp: '2026-05-02T07:00:01Z' },
    ]),
  };
  const root = oldFolder(t, files);
  const wrong = await x.bring({ root });
  await x.keepChats(wrong.id, ticked(await x.list(wrong.id)));
  const had = values(x);
  await purge(x, wrong.id);
  assert.deepEqual(values(x), []);

  const right = await x.bring({ root, space: 'personal' });
  const list = await x.list(right.id);
  await x.keepChats(right.id, ticked(list));
  assert.deepEqual(values(x), had);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE space = 'personal'"), 2);
  assert.deepEqual([await offered(x), await offered(x, 'personal')], [[], [right.id]]);
});

test('import.take_back: who removes the conversations alone keeps what stood in the notes', async (t) => {
  const x = await importStart(t);
  const { id } = await x.bring({ root: oldFolder(t) });
  const { id: by } = await x.keepChats(id, ticked(await x.list(id)));
  const had = values(x);
  assert.ok(had.length > 0);
  await purge(x, by);
  assert.deepEqual(values(x), had);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
  assert.deepEqual(await offered(x), [id], 'the rest can no more be taken back');
  await purge(x, id);
  assert.deepEqual(values(x), []);
});
