import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { sourceRef } from '../../src/connections/registry.ts';
import { type Question, asking, questionsOf } from '../../src/find/account-source.ts';
import { cloudSources } from '../../src/find/cloud-source.ts';
import { mailSources } from '../../src/find/mail-source.ts';
import { searchAll } from '../../src/find/sources.ts';
import type { Asked, Asker, FileSource, SourceHit } from '../../src/find/types.ts';
import type { Store } from '../../src/store/index.ts';
import type { ConnectionsTest } from '../support/connections-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { DRIVE, filesLab } from '../support/files-lab.ts';
import type { MailProvider } from '../support/fake-mail/index.ts';
import { asked, asker, hit } from '../support/find-lab.ts';
import { mailStart } from '../support/mail-start.ts';
import { inTime } from '../support/mcp-start.ts';
import { codeIs } from '../support/temp-store.ts';

const APRIL = Date.UTC(2026, 3, 14, 9);
const spring: Partial<Asked> = {
  days: { from: '2026-03-01', to: '2026-05-31' },
  ...{ from: Date.UTC(2026, 2, 1), until: Date.UTC(2026, 5, 1) - 1 },
};
const pdf = (words: string): { type: string; data: Buffer } => ({
  ...{ type: 'application/pdf', data: Buffer.from(`%PDF ${words}`) },
});
const on = { isOn: () => Promise.resolve(true), room: () => undefined };
const storeOf = (x: ConnectionsTest) => (): Store => x.f.store as Store;
const inWork: Asker = { ...asker, space: 'work' };
const to = { limit: 20, signal: new AbortController().signal };
const only = (all: FileSource[]): FileSource => {
  assert.equal(all.length, 1);
  return all[0] ?? assert.fail();
};
const names = (hits: readonly SourceHit[]): string[] => hits.map((h) => h.name);
async function bytesOf(x: ConnectionsTest, blob: string): Promise<string> {
  const parts: Uint8Array[] = [];
  for await (const part of x.port('blobs').open(blob)) parts.push(part);
  return Buffer.concat(parts).toString();
}

test('find.accounts.questions: all the words first, then without the days, and single words only when nothing came', async () => {
  const q = asked(['lease', 'harbour', 'may'], { ...spring, said: ['Lease', 'Harbour', 'May'] });
  const tried = async (
    fits: (one: Question) => SourceHit[],
  ): Promise<{ words: string[]; hits: string[] }> => {
    const words: string[] = [];
    const { hits } = await asking(q, (one) => {
      words.push(`${one.words.join(' ')}${one.isNarrow ? ', narrow' : ''}`);
      return Promise.resolve({ hits: fits(one), truncated: false });
    });
    return { words, hits: names(hits) };
  };
  assert.deepEqual(await tried(() => [hit('a')]), { words: ['Lease Harbour May, narrow'], hits: ['a'] });
  assert.deepEqual(await tried((one) => (one.isNarrow ? [] : [hit('b')])), {
    ...{ words: ['Lease Harbour May, narrow', 'Lease Harbour May'], hits: ['b'] },
  });
  assert.deepEqual(await tried((one) => (one.isWhole ? [] : [hit('c'), hit(one.words[0] ?? '')])), {
    words: ['Lease Harbour May, narrow', 'Lease Harbour May', 'Harbour, narrow', 'Lease, narrow'],
    hits: ['c', 'Harbour', 'Lease'],
  });
  assert.equal(questionsOf(asked(['lease'])).length, 1, 'nothing is wider than one word');
});

for (const provider of ['google', 'microsoft'] as const satisfies MailProvider[])
  test(`find.sources.contract, mail: the file with its mail, and neither a text nor a file is read: ${provider}`, async (t: TestContext) => {
    const x = await mailStart(t);
    const id = await x.link(provider, sam);
    const box = x.box(sam);
    const lease = pdf('the signed one');
    box.put({
      ...{ id: 'm-1', subject: 'Your flat', text: 'Here is the lease. canary-text', at: APRIL },
      files: [
        { name: 'Lease Harbour Street.pdf', ...lease },
        { name: 'scan0001.pdf', ...pdf('scan') },
        { name: 'logo.png', type: 'image/png', data: Buffer.alloc(900) },
        { name: 'invite.ics', type: 'text/calendar', data: Buffer.from('BEGIN') },
      ],
    });
    box.sent({
      id: 'm-2',
      subject: 'The lease',
      at: APRIL + 1000,
      files: [{ name: 'Lease.docx', ...lease }],
    });
    box.put({ subject: 'The lease', text: 'No file here.', at: APRIL });
    const promised = { subject: 'Papers', text: 'As promised.', at: APRIL };
    box.put({ ...promised, files: [{ name: 'Tenancy flat.pdf', ...lease }] });
    box.put({
      subject: 'Lease of old',
      at: Date.UTC(2020, 1, 1),
      files: [{ name: 'Lease 2020.pdf', ...lease }],
    });
    box.put({ subject: 'Lease', folder: 'bin', at: APRIL, files: [{ name: 'Lease away.pdf', ...lease }] });
    const parts = {
      store: storeOf(x),
      blobs: () => x.port('blobs'),
      mail: () => x.mailPort.connector,
      ...on,
    };
    assert.deepEqual(mailSources(parts, asker), [], 'the account is one of the other space');
    const source = only(mailSources(parts, inWork));
    assert.deepEqual([source.id, source.account], [`mail:${id}`, id]);
    assert.match(source.label, /^Your mail, .*sam/i);

    x.mails.asked.length = 0;
    const got = await inTime(x, source.search(asked(['lease'], spring), to));
    assert.deepEqual([got.coverage, got.truncated], ['content', false]);
    assert.deepEqual(names(got.hits).toSorted(), [
      ...['Lease Harbour Street.pdf', 'Lease.docx', 'scan0001.pdf'],
    ]);
    const [one, scan, own] = ['Lease Harbour Street.pdf', 'scan0001.pdf', 'Lease.docx'].map((n) =>
      got.hits.find((h) => h.name === n),
    );
    assert.deepEqual(
      [one?.kind, one?.size, one?.dates, one?.matched, one?.who],
      ['pdf', lease.data.length, { received: APRIL }, ['name'], 'Dana Reed <dana@firm.example>'],
    );
    assert.equal(one?.folder, 'from Dana Reed, “Your flat”');
    assert.deepEqual(one.labels?.privateSources, [sourceRef(id, 'm-1')]);
    assert.deepEqual([scan?.matched, scan?.holdsAll], [['content'], true], 'its mail holds the word');
    assert.deepEqual([own?.dates, own?.folder], [{ sent: APRIL + 1000 }, 'sent to Dana Reed, “The lease”']);
    for (const a of x.mails.asked) {
      assert.doesNotMatch(a.path, /attachments\/./, 'a file was read');
      if (a.query.get('format') === 'full') assert.doesNotMatch(a.query.get('fields') ?? 'data', /\bdata\b/);
      assert.doesNotMatch(a.query.get('$select') ?? '', /\bbody\b/, 'a text was read');
    }

    const byFile = await inTime(x, source.search(asked(['tenancy', 'flat']), to));
    assert.deepEqual(names(byFile.hits), ['Tenancy flat.pdf'], 'its mail does not name it');

    // Nothing of those days, so the days are let go.
    const never = { ...spring, days: { from: '2019-02-01', to: '2019-02-02' } };
    assert.deepEqual(names((await inTime(x, source.search(asked(['lease'], never), to))).hits), [
      ...['Lease.docx', 'Lease Harbour Street.pdf', 'Lease 2020.pdf', 'scan0001.pdf'],
    ]);
    const wide = await inTime(x, source.search(asked(['lease', 'zebra']), to));
    const byName = wide.hits.find((h) => h.name === 'Lease 2020.pdf');
    assert.deepEqual([byName?.matched, byName?.holdsAll], [['name'], false], 'no more than it holds');

    const { ref } = one;
    assert.deepEqual(await inTime(x, source.check(ref, to.signal)), { size: lease.data.length });
    const { blob, labels } = await inTime(
      x,
      source.fetch(ref, { maxBytes: 1e6, signal: to.signal, expected: { size: lease.data.length } }),
    );
    assert.equal(await bytesOf(x, blob), lease.data.toString());
    assert.deepEqual(labels, one.labels);
    const other = ref.replace(/^[^/]+/, 'another-thread');
    assert.equal(await inTime(x, source.check(other, to.signal)), 'gone');
    box.remove('m-1');
    assert.equal(await inTime(x, source.check(ref, to.signal)), 'gone');
    assert.deepEqual(x.mails.writes(), []);
  });

test('find.sources.contract, cloud: facts and no content, the version that a tap is bound to, and a page of a document', async (t) => {
  const x = await filesLab(t);
  const own = 'application/vnd.google-apps.';
  const by = { name: 'Alex Moss', email: 'alex@home.example' };
  const spring2026 = { changed: '2026-04-14T09:00:00Z' };
  const lease = x.google.add({ id: 'lease', name: 'Lease Harbour.pdf', text: 'rent', ...spring2026 });
  x.google.add({
    id: 'doc',
    name: 'Agreement',
    type: `${own}document`,
    text: 'the lease',
    by,
    ...spring2026,
  });
  x.google.add({ id: 'sheet', name: 'Lease costs', type: `${own}spreadsheet`, ...spring2026 });
  x.google.add({ id: 'old', name: 'Lease 2020.pdf', changed: '2020-04-14T09:00:00Z' });
  const a = await x.joined('google');
  const parts = { store: storeOf(x), cloud: () => x.cloud, ...on };
  assert.deepEqual(cloudSources(parts, inWork), []);
  const source = only(cloudSources(parts, asker));
  assert.deepEqual([source.id, source.account], [`cloud:${a.id}`, a.id]);
  x.since(DRIVE);
  const got = await source.search(asked(['lease'], spring), to);
  assert.equal(x.since(DRIVE).length, 1, 'one question');
  assert.deepEqual(names(got.hits).toSorted(), ['Agreement', 'Lease Harbour.pdf', 'Lease costs']);
  const of = (name: string): SourceHit => got.hits.find((h) => h.name === name) ?? assert.fail(name);
  const [file, doc, sheet] = [of('Lease Harbour.pdf'), of('Agreement'), of('Lease costs')];
  assert.deepEqual([file.kind, doc.kind, sheet.kind], ['pdf', 'document', 'sheet']);
  assert.deepEqual([file.matched, doc.matched, doc.holdsAll], [['name'], ['content'], true]);
  assert.equal(file.dates.changed, APRIL);
  assert.match(doc.sharedBy ?? '', /Alex Moss/);

  // By the name of a person alone, and with a word that no file holds.
  assert.deepEqual((await source.search(asked([], { who: 'Nobody' }), to)).hits, []);
  assert.deepEqual(names((await source.search(asked(['agreement', 'zebra']), to)).hits), ['Agreement']);

  const fetch = ({ ref, size, version }: SourceHit) => {
    const expected = { size, ...(version === undefined ? {} : { version }) };
    return source.fetch(ref, { maxBytes: 50e6, signal: to.signal, expected });
  };
  const { blob, labels, name } = await fetch(file);
  assert.deepEqual([await bytesOf(x, blob), name], ['the bytes of lease', 'Lease Harbour.pdf']);
  assert.deepEqual(labels.privateSources, [sourceRef(a.id, 'lease')]);
  const page = await fetch(doc);
  assert.deepEqual([await bytesOf(x, page.blob), page.name], ['the bytes of doc', 'Agreement.pdf']);
  await assert.rejects(fetch(sheet), codeIs('unsupported'));
  assert.deepEqual(source.onlineOf?.(sheet.ref), { account: a.id, fileId: 'sheet' });
  x.google.mostPrinted = 3;
  await assert.rejects(fetch(doc), /too large/);
  assert.deepEqual(x.quarantined(), []);

  const before = await source.check(file.ref, to.signal);
  assert.deepEqual(before, {
    ...{ version: file.version, size: file.size, name: 'Lease Harbour.pdf', changedAt: APRIL },
  });
  x.google.change(lease);
  const after = await source.check(file.ref, to.signal);
  assert.ok(typeof after === 'object' && after.version !== file.version);
  // The one that was chosen is gone, and the bytes of the other are not even asked for.
  x.since(DRIVE);
  await assert.rejects(fetch(file), codeIs('conflict'));
  assert.deepEqual(
    x.since(DRIVE).filter((path) => path.includes('alt=media')),
    [],
  );
  x.google.remove(lease);
  assert.equal(await source.check(file.ref, to.signal), 'gone');
});

test('find.accounts.native_version: a document of Google is known by its version, also when its time stays as it was', async (t) => {
  const x = await filesLab(t);
  const type = 'application/vnd.google-apps.document';
  const doc = x.google.add({ id: 'doc', name: 'Lease', type, changed: '2026-04-14T09:00:00Z' });
  await x.joined('google');
  const source = only(cloudSources({ store: storeOf(x), cloud: () => x.cloud, ...on }, asker));
  const { hits } = await source.search(asked(['lease']), to);
  const before = await source.check('doc', to.signal);
  assert.ok(typeof before === 'object');
  assert.equal(before.version, hits[0]?.version, 'the search and the look name it alike');
  x.google.change(doc, 'other words');
  const after = await source.check('doc', to.signal);
  assert.ok(typeof after === 'object');
  assert.equal(after.changedAt, before.changedAt, 'only its version tells them apart');
  assert.notEqual(after.version, before.version);
  x.since(DRIVE);
  await assert.rejects(
    source.fetch('doc', { maxBytes: 50e6, signal: to.signal, expected: before }),
    codeIs('conflict'),
  );
  assert.equal(x.since(DRIVE).length, 1, 'no page of it was asked for');
});

test('find.accounts.off: a part that is off, and an account that is paused or wants a sign-in, are each said', async (t) => {
  const x = await filesLab(t);
  x.google.add({ id: 'lease', name: 'Lease.pdf' });
  const a = await x.joined('google');
  const parts = { store: storeOf(x), cloud: () => x.cloud, ...on };
  const look = async (more: Partial<typeof parts> = {}): Promise<string | undefined> => {
    const all = cloudSources({ ...parts, ...more }, asker);
    const { looked } = await searchAll(
      { clock: x.clock, failed: () => undefined },
      all,
      asked(['lease']),
      to.signal,
    );
    return looked[0]?.state;
  };
  assert.equal(await look(), 'searched');
  const off = { isOn: () => Promise.resolve(false) };
  assert.equal(await look(off), 'not_covered');
  const [source] = cloudSources({ ...parts, ...off }, asker);
  assert.equal(await source?.check('lease', to.signal), 'not_allowed');
  await assert.rejects(
    async () => source?.fetch('lease', { maxBytes: 1, signal: to.signal, expected: { size: 1 } }),
    codeIs('policy_blocked'),
  );
  x.google.instead = () => ({ status: 401, type: 'application/json', body: '{}' });
  assert.equal(await look(), 'needs_sign_in');
  assert.equal(
    await cloudSources(parts, asker)[0]
      ?.check('lease', to.signal)
      .catch((e: { code: string }) => e.code),
    'needs_sign_in',
  );
  assert.notEqual(a.id, '');
});
