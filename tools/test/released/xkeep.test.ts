import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { brotliCompressSync, deflateSync } from 'node:zlib';
import { scanTree } from '../../src/leaks.ts';
import { oneSheet } from '../../../daemon/test/fixtures/workbooks/book.ts';
import { writeZip } from '../../../daemon/test/fixtures/workbooks/zip.ts';
import { wordsIn } from '../../src/released/words.ts';
import { openKeep, packFolder, readKeep } from '../../src/released/xkeep.ts';
import { scanSecretsInCommits, scanSecretsInTree } from '../../src/secrets.ts';
import { PRIVATE_ADDRESS, fakeKey, scratchDir, scratchRepo } from '../helpers.ts';
import { packed, waysToHold } from './kept.ts';

const NAME = 'releases/1.0.0/installation.xkeep';

test('released.xkeep: a folder comes back as it was, with who may read it', (t) => {
  const [from, to] = [scratchDir(t), join(scratchDir(t), 'to')];
  mkdirSync(join(from, 'empty'), { mode: 0o700 });
  mkdirSync(join(from, 'a/b'), { recursive: true });
  writeFileSync(join(from, 'a/b/key'), randomBytes(300), { mode: 0o600 });
  writeFileSync(join(from, 'none'), '');
  const one = packFolder(from);
  assert.ok(one.equals(packFolder(from)), 'the same folder gives the same bytes');
  mkdirSync(to);
  openKeep(one, to);
  assert.ok(readFileSync(join(to, 'a/b/key')).equals(readFileSync(join(from, 'a/b/key'))));
  assert.deepEqual(
    [statSync(join(to, 'a/b/key')).mode & 0o777, statSync(join(to, 'empty')).mode & 0o777],
    [0o600, 0o700],
  );
  assert.ok(packFolder(to).equals(one));

  symlinkSync('/etc', join(from, 'out'));
  assert.throws(() => packFolder(from), /out is no plain file/);
});

test('released.xkeep: one that is cut, longer or leads out is refused', (t) => {
  const good = packed(t, { a: 'one' });
  assert.throws(() => readKeep(good.subarray(0, -9)));
  assert.throws(() => readKeep(Buffer.from('PK')), /no kept installation/);
  const made = (path: string, size: number, content: string): Buffer => {
    const head = Buffer.from(JSON.stringify([{ path, mode: 0o600, size }]));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(head.length);
    const body = Buffer.concat([length, head, Buffer.from(content)]);
    return Buffer.concat([Buffer.from('XKEEP1\n'), brotliCompressSync(body)]);
  };
  assert.equal(readKeep(made('a', 3, 'one')).length, 1);
  for (const path of ['../a', '/a', 'a/../../b', 'a//b', '.'])
    assert.throws(() => readKeep(made(path, 3, 'one')), /leads out/, path);
  assert.throws(() => readKeep(made('a', 4, 'one')), /not whole/);
  assert.throws(() => readKeep(made('a', 2, 'one')), /more than it says/);
});

test('released.words: an id and the column behind it are two words, and a key behind one is still whole', () => {
  const [id, digest] = ['01M8QS0A1V5ZNES8PJ7VJ5WHSK', '79226e43159a6ba59d5c6f1db8031369f25d3934'];
  const row = (...columns: string[]): string[] => wordsIn(Buffer.from(`\0${columns.join('')}\0`)).texts;
  assert.deepEqual(row('run_', id, digest), [`run_${id}\n${digest}`]);
  assert.ok(row(id, fakeKey())[0]?.includes(fakeKey()));
  // What a lock of the vault is made for is a public key, and "key" beside anything else stays what it is.
  const name = randomBytes(32).toString('base64url');
  const lock = `{"key":"${name}","encapsulated":"x","sealed":"y"}`;
  assert.deepEqual(row(lock), [lock.replace('"key"', '"for"')]);
  assert.deepEqual(row(`{"key":"${name}"}`), [`{"key":"${name}"}`]);
});

test('released.words: an address for examples ends where the next column begins, and a real one stays whole', () => {
  const row = (...columns: string[]): string[] => wordsIn(Buffer.from(`\0${columns.join('')}\0`)).texts;
  assert.deepEqual(row('sam@acorn.example', 'connected'), ['sam@acorn.example\nconnected']);
  for (const real of ['examplecorp.com', 'mail.examples.net']) {
    const address = ['sam', real].join('@');
    assert.deepEqual(row(address), [address]);
  }
});

test('leaks.kept: a private word is found wherever it lies in a kept installation', (t) => {
  const repo = scratchRepo(t);
  repo.write(NAME, packed(t, { 'logs/a.log': 'all is well\n', 'home/bots/ada/a.md': 'Ada\n' }));
  assert.deepEqual(scanTree(repo.dir), []);
  repo.write(NAME, packed(t, waysToHold(PRIVATE_ADDRESS)));
  const found = scanTree(repo.dir);
  assert.deepEqual([...new Set(found.map((f) => f.rule))], ['email']);
  assert.deepEqual([...new Set(found.map((f) => f.file))].sort(), [
    `${NAME}!db/b.db`,
    `${NAME}!home/c.pack`,
    `${NAME}!logs/a.log`,
  ]);
  repo.write(NAME, packed(t, { a: 'one' }).subarray(0, -9));
  assert.deepEqual(
    scanTree(repo.dir).map((f) => f.rule),
    ['opaque-file'],
  );
});

test('leaks.kept: what is packed in another way is read, and what nobody can read is a finding', (t) => {
  const repo = scratchRepo(t);
  const found = (files: Record<string, string | Buffer>): string[] => {
    repo.write(NAME, packed(t, files));
    return scanTree(repo.dir).map((f) => `${f.rule} ${f.file.slice(NAME.length + 1)}`);
  };
  const book = (word: string): Buffer =>
    oneSheet([
      ['Region', 'Sum'],
      [word, 1200],
    ]);
  const blob = (content: Buffer): Buffer =>
    deflateSync(Buffer.concat([Buffer.from(`blob ${content.length}\0`), content]));
  assert.deepEqual(found({ 'data/blobs/a': book('North'), 'home/.git/objects/b': blob(book('North')) }), []);
  assert.deepEqual(found({ 'data/blobs/a': book(PRIVATE_ADDRESS) }), ['email data/blobs/a']);
  assert.deepEqual(found({ 'home/.git/objects/b': blob(book(PRIVATE_ADDRESS)) }), [
    'email home/.git/objects/b',
  ]);

  // A made-up picture is a head with words behind it. A real one holds what no check reads.
  for (const head of ['89504e470d0a1a0a', 'ffd8ffe0']) {
    const picture = (...behind: (string | Buffer)[]): Buffer =>
      Buffer.concat([Buffer.from(head, 'hex'), ...behind.map((b) => Buffer.from(b))]);
    assert.deepEqual(found({ 'data/blobs/p': picture('picture 1') }), []);
    assert.deepEqual(found({ 'data/blobs/p': picture(PRIVATE_ADDRESS) }), ['email data/blobs/p']);
    assert.deepEqual(found({ 'data/blobs/p': picture('picture 1', Buffer.from([0, 7])) }), [
      'opaque-file data/blobs/p',
    ]);
  }

  // A PDF as our writer leaves it: words, a line that is none, and packed streams.
  const pdf = (...streams: Buffer[]): Buffer =>
    Buffer.concat([
      ...[Buffer.from('%PDF-1.7\n%'), Buffer.from([0x81, 0x81, 0x81, 0x81])],
      ...streams.flatMap((stream) => [
        ...[Buffer.from('\n\n4 0 obj\n<< /Length 9 >>\nstream\n'), stream],
        Buffer.from('\nendstream\nendobj'),
      ]),
      Buffer.from('\n%%EOF'),
    ]);
  const draws = (what: string | Buffer): Buffer => pdf(deflateSync(what));
  assert.deepEqual(found({ 'data/blobs/d': draws('BT (one) Tj ET') }), []);
  assert.deepEqual(found({ 'data/blobs/d': draws(`BT (${PRIVATE_ADDRESS}) Tj ET`) }), ['email data/blobs/d']);
  for (const what of [draws(Buffer.from([0, 7, 200])), pdf(Buffer.from([0x81, 0x82, 0x83]))])
    assert.deepEqual(found({ 'data/blobs/d': what }), ['opaque-file data/blobs/d']);

  // With letters of its own it draws by codes, and says beside them what each stands for.
  const hex = (n: number): string => n.toString(16).padStart(4, '0');
  const drawnWith = (known: string, word: string): Buffer => {
    const codes = [...word].map((c) => hex([...known].indexOf(c) + 1)).join('');
    const list = [...known].map((c, i) => `<${hex(i + 1)}> <${hex(c.charCodeAt(0))}>`).join('\n');
    const range = '1 begincodespacerange\n<0000><ffff>\nendcodespacerange';
    return pdf(
      ...[deflateSync(Buffer.from([0, 1, 0, 0, 0, 7, 200])), deflateSync(`BT <${codes}> Tj ET`)],
      deflateSync(`begincmap\n${range}\n${known.length} beginbfchar\n${list}\nendbfchar\nendcmap`),
    );
  };
  assert.deepEqual(found({ 'data/blobs/d': drawnWith('eno', 'one') }), []);
  const known = [...new Set(PRIVATE_ADDRESS)].join('');
  assert.deepEqual(found({ 'data/blobs/d': drawnWith(known, PRIVATE_ADDRESS) }), ['email data/blobs/d']);
  assert.deepEqual(found({ 'data/blobs/d': drawnWith('no', 'one') }), ['opaque-file data/blobs/d']);
  const plainly = Buffer.from(PRIVATE_ADDRESS).toString('hex');
  assert.deepEqual(found({ 'data/blobs/d': draws(`BT <${plainly}> Tj ET`) }), ['email data/blobs/d']);
  const title = Buffer.from(`\ufeff${PRIVATE_ADDRESS}`, 'utf16le').swap16().toString('hex');
  const titled = Buffer.concat([draws('BT (one) Tj ET'), Buffer.from(`\n<< /Title <${title}> >>`)]);
  assert.deepEqual(found({ 'data/blobs/d': titled }), ['email data/blobs/d']);

  // Of any size, and also when a zip holds it, or is cut.
  const small = brotliCompressSync(Buffer.from(`Write to ${PRIVATE_ADDRESS}\n`.repeat(40)));
  for (const content of [randomBytes(8192), small, writeZip([['a', small]]), book('North').subarray(0, -9)])
    assert.deepEqual(found({ 'data/blobs/c': content }), ['opaque-file data/blobs/c']);
  // The head of a journal in which nothing stands yet, and one with something behind it.
  const journal = Buffer.alloc(512);
  journal.writeUInt32BE(0xc6f353e4, 12);
  journal.writeUInt32BE(512, 20);
  assert.deepEqual(found({ 'data/run/a-journal': journal }), []);
  journal[40] = 1;
  assert.deepEqual(found({ 'data/run/a-journal': journal }), ['opaque-file data/run/a-journal']);
  const sealed = Buffer.concat([
    Buffer.from('age-encryption.org/v1\n-> X25519 a\nb\n--- c\n'),
    randomBytes(8192),
  ]);
  assert.deepEqual(found({ 'disk/sets/one/db.age': sealed }), []);
  assert.deepEqual(
    found({ 'data/db.age': sealed, 'disk/sets/one/db': sealed, 'disk/d.age': randomBytes(99) }),
    [...['opaque-file data/db.age', 'opaque-file disk/d.age', 'opaque-file disk/sets/one/db']],
  );
});

test('secrets.kept: a key is found wherever it lies in a kept installation, in the files and in the history', (t) => {
  const repo = scratchRepo(t);
  repo.write(NAME, packed(t, waysToHold(`token: ${fakeKey()}`)));
  const files = (found: { file?: string }[]): (string | undefined)[] =>
    [...new Set(found.map((f) => f.file))].sort();
  const all = [`${NAME}!db/b.db`, `${NAME}!home/c.pack`, `${NAME}!logs/a.log`];
  assert.deepEqual(files(scanSecretsInTree(repo.dir)), all);
  repo.commit('feat: keep one');
  repo.write(NAME, packed(t, { a: 'one' }));
  repo.commit('feat: keep another');
  assert.deepEqual(scanSecretsInTree(repo.dir), []);
  assert.deepEqual(files(scanSecretsInCommits(repo.dir, ['HEAD'])), all);
});
