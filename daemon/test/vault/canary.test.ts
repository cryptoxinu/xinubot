import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import type { JsonObject, SecretFormCard, VaultEnvelope, VaultKind, VaultWrap } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { ScriptedClients, until } from '../support/scripted-client.ts';
import { gitIn } from '../support/real-git.ts';
import { filesIn, finds, spellings, withTables } from '../support/spellings.ts';
import { NO_LABELS, fake, tempRoot } from '../support/temp-store.ts';
import { vaultLab } from '../support/vault-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const WAYS = [
  ...(['typed', 'pasted', 'spoken', 'quoted', 'save', 'card'] as const),
  // Beside the messages: a file under `home/`, and what is masked or stays on the device and makes no item.
  ...(['home', 'unsent', 'title', 'name'] as const),
] as const;
/** Of these nothing comes into the vault. */
const NOT_KEPT: readonly string[] = ['unsent', 'title', 'name'];
type Way = (typeof WAYS)[number];

interface Canary {
  way: Way;
  kind: string;
  text: string;
  /** What must be nowhere but in the vault. */
  values: string[];
}

/** Numbers that their schemes publish for tests, one for each way. */
const CARDS = [
  ...['4111 1111 1111 1111', '5555 5555 5555 4444', '3782 822463 10005', '6011 1111 1111 1117'],
  ...['3566 0020 2036 0505', '3056 9309 0259 04', '4012 8888 8888 1881', '5105 1051 0510 5100'],
  ...['3714 496353 98431', '3852 0000 0232 37'],
];
const IBANS = [
  ...['DE89 3704 0044 0532 0130 00', 'GB82 WEST 1234 5698 7654 32', 'FR14 2004 1010 0505 0001 3M02 606'],
  ...['NL91 ABNA 0417 1643 00', 'BE68 5390 0754 7034', 'ES91 2100 0418 4502 0005 1332'],
  ...['AT61 1904 3002 3457 3201', 'CH93 0076 2011 6238 5295 7', 'IE29 AIBK 9311 5212 3456 78'],
  'PT50 0002 0123 1234 5678 9015 4',
];
const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

/** One value of each kind for each way: made up, and from ranges that are kept for examples. */
function canaries(): Canary[] {
  return WAYS.flatMap((way, i) => {
    const has = (kind: string, text: string, ...values: string[]): Canary => ({ way, kind, text, values });
    const [card, iban, password] = [CARDS[i] ?? '', IBANS[i] ?? '', `Quill#Mast${i}77x`];
    const [wifi, code, member] = [`quillMast${i}7heron`, `40718829${i}1`, `QM5071882${i}3`];
    const licence = `QK7MX-3HTR${'ABCDEFGHJK'[i]}-9PLDN-V4CJY-8GBFZ`;
    const key = fake('sk-' + 'ant-api03-', 95, i + 1);
    const codes = [`7k3m-9${i}xq`, `p4vd-8${i}nw`, `x9tr-5${i}hb`];
    const said = `4${i}71882953`.replaceAll(/\d/g, (d) => `${DIGITS[Number(d)]} `).trim();
    return [
      has('login', `my netflix login is heron${i}@example.com / ${password} thanks`, password),
      has('card', `the travel card: ${card} exp 04/29`, card),
      has('identity', `my social security number is 987-65-432${i}`, `987-65-432${i}`),
      has('bank', `transfer to my account ${iban} please`, iban),
      has('wifi', `the wifi password at the cabin is ${wifi}`, wifi),
      has('code', `the alarm code is ${code}`, code),
      has('code', `the garage code is ${said}`, said, `4${i}71882953`),
      has('licence', `licence key for the photo app: ${licence}`, licence),
      has('key', `here is the key: ${key}`, key),
      has('recovery', `recovery codes: ${codes.join(', ')}`, ...codes),
      has('membership', `use my frequent flyer number ${member}`, member),
      ...(way === 'save'
        ? [has('note', 'the lantern hangs behind the third boathouse', 'behind the third boathouse')]
        : []),
    ];
  });
}

/** What the owner puts into the vault by hand, by each way: under the lock, on a bot's form, and with "Add". */
const TYPED = (['lock', 'form', 'add'] as const).flatMap((way, i) => {
  const things: { kind: VaultKind; field: string; value: string }[] = [
    { kind: 'login', field: 'password', value: `Tern!Mast${i}42z` },
    {
      kind: 'card',
      field: 'number',
      value: ['6011 0009 9013 9424', '4222 2222 2222 2', '5019 7170 1010 3742'][i] ?? '',
    },
    { kind: 'wifi', field: 'password', value: `ternMast${i}9egret` },
    { kind: 'code', field: 'code', value: `61729${i}35` },
    { kind: 'key', field: 'key', value: `tern-${i}-4410-kestrel-9${i}` },
    // Words that nothing but the owner's hand marks as a secret.
    {
      kind: 'note',
      field: 'text',
      value: `under the ${['fourth', 'fifth', 'sixth'][i] ?? ''} blue rowing boat`,
    },
  ];
  return things.map((x) => ({ ...x, way, values: [x.value] }));
});

const CONTROL = 'a plain word about herons';

test('canary: the search finds a value in every spelling, packed files included', () => {
  const [value] = ['Quill#Mast 77/ä'];
  for (const s of spellings(value))
    assert.ok(finds(value, new Map([['here', Buffer.from(`xx${s}yy`, 'latin1')]])).length > 0, s);
  for (const before of ['', 'a', 'ab'])
    assert.ok(
      finds(value, new Map([['b64', Buffer.from(`${before}${value}zz`).toString('base64')]])).length > 0,
    );
});

test('canary.everywhere: a value of each kind, given in each way, lies in the vault and nowhere else', async (t) => {
  const all: { way: string; kind: string; text: string; values: string[] }[] = canaries();
  const turns = Array.from({ length: all.length + TYPED.length + 10 }, () => ({
    events: [{ text: 'Noted.' }, { stop: 'end' as const }],
  }));
  const d = await wholeDaemon(t, turns);
  const { phone, store } = d;
  // A second app has a mirror as well.
  const offer = new ScriptedClients(t, { port: d.port, clock: systemClock }, 2).device('mac');
  const shown = offer.offer({ approve: true });
  await phone.enrol(shown);
  offer.daemonPub = phone.daemonPub;
  await offer.wait();
  for (const app of [phone, offer]) {
    await app.sync();
    await app.connect();
  }
  const { bytes } = await phone.raw('POST', '/blobs', new Uint8Array(Buffer.from('a picture')), {
    headers: { 'content-type': 'image/png' },
  });
  const { sha256: blob } = JSON.parse(Buffer.from(bytes).toString()) as { sha256: string };
  const texts: string[] = [];
  /** One thread for each way, so that a model sees all that came before it. */
  await Promise.all(
    WAYS.map(async (way) => {
      const threadId = await d.thread();
      await d.ask(threadId, CONTROL);
      for (const { kind, text } of all.filter((c) => c.way === way)) {
        let runId: unknown;
        if (way === 'save') {
          const blocks = [{ type: 'text', text, inputKind: 'typed' }];
          ({ runId } = await phone.change('POST', '/vault/save', { message: { threadId, blocks } }));
        } else if (way === 'card') {
          const body = { prompt: 'What is it?', allowFreeText: true };
          const card = store.tx((tx) =>
            tx.putCard({ threadId, createdBy: 'bot', labels: NO_LABELS, kind: 'question', body }),
          );
          await phone.answer(card, { text });
          continue;
        } else if (way === 'home') {
          const baseCommit = d.rows("SELECT value FROM meta WHERE key = 'home_commit'")[0]?.['value'];
          const path = `spaces/personal/notes/${kind}.md`;
          await phone.change('POST', '/home/file', {
            path,
            text: `${text}\n`,
            baseCommit: String(baseCommit),
          });
          continue;
        } else if (way === 'unsent') {
          const answer = await phone.putState(`unsent:${threadId}`, { text, ranges: [], attachments: [] }, 0);
          assert.equal(answer['localOnly'], true, kind);
          continue;
        } else if (way === 'title') {
          await phone.change('POST', '/threads', { bot: 'primary', space: 'personal', title: text });
          continue;
        } else if (way === 'name') {
          const name = `${text.replaceAll('/', ' ')}.png`;
          const picture = { type: 'attachment', blob, name, mediaType: 'image/png', size: 9 };
          const blocks = [
            { type: 'text', text: 'look', inputKind: 'typed' },
            { ...picture, inputKind: 'attached' },
          ];
          ({ runId } = await phone.send(threadId, 'look', { blocks }));
        } else {
          const block = { type: 'text', text, inputKind: way };
          ({ runId } = await phone.send(threadId, text, { blocks: [block] }));
        }
        assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-5).join(''));
      }
      await d.ask(threadId, CONTROL);
    }),
  );
  // What is typed into a masked field has no words of its own for the code to go by.
  const typing = await d.thread();
  await d.ask(typing, CONTROL);
  for (const { way, kind, field, value } of TYPED) {
    if (way === 'lock') {
      const words = { threadId: typing, before: `the ${kind} is `, secret: value, after: ' for now' };
      const { runId } = await phone.change('POST', '/secrets/vault', { words });
      assert.equal(await d.settled(runId as string), 'succeeded');
      continue;
    }
    const item: JsonObject = { kind, fields: [{ name: field, value }] };
    if (way === 'add') item['space'] = 'personal';
    else {
      const body: SecretFormCard = {
        itemKind: kind,
        fields: [{ name: field, secret: true }],
        why: 'To go on.',
      };
      item['cardId'] = store.tx((tx) =>
        tx.putCard({
          ...{ threadId: typing, createdBy: 'bot', labels: NO_LABELS, kind: 'secret_form' },
          body,
        }),
      );
    }
    await phone.change('POST', '/secrets/vault', { item });
  }
  await d.ask(typing, CONTROL);
  all.push(...TYPED.map((x) => ({ ...x, text: '' })));
  // A value alone, which only the message before it names.
  const twice = await d.thread();
  await d.ask(twice, 'the gate code is 55019944');
  await d.ask(twice, 'no sorry, 55019977');
  const second = { way: 'second', kind: 'code', text: '', values: ['55019977'] };

  // In the vault is every one of them.
  for (const v of d.rows('SELECT envelope, host_wrap FROM vault_versions')) {
    const fields = d.mac.vault.read(
      JSON.parse(String(v['envelope'])) as VaultEnvelope,
      JSON.parse(String(v['host_wrap'])) as VaultWrap,
    );
    texts.push(...Object.values(fields));
  }
  const bare = (s: string): string => s.replaceAll(/[\s-]/g, '').toLowerCase();
  const kept = texts.map(bare).join('\n');
  for (const { way, kind, values } of [...all.filter((c) => !NOT_KEPT.includes(c.way)), second]) {
    const spoken = values.length === 2 && kind === 'code' ? values.slice(1) : values;
    for (const v of spoken) assert.ok(kept.includes(bare(v)), `${kind}, ${way}`);
  }

  // The snapshot of a new app, and what the two apps hold.
  const head = store.head().seq;
  await until(() => phone.cursor >= head && offer.cursor >= head, 'the mirrors');
  const mirrors = [phone, offer].map((a) =>
    JSON.stringify([a.applied(), a.frames(), a.outbox(), a.state(), a.snapshots]),
  );
  const snapshot = JSON.stringify(await phone.snapshot());
  // A copy as a backup makes one, from the files as they lie there while the daemon runs.
  const copied = join(d.root, '..', 'copied.db');
  for (const end of ['', '-wal']) copyFileSync(join(d.root, `xinu.db${end}`), `${copied}${end}`);
  const backup = join(d.root, '..', 'backup.db');
  const copy = new DatabaseSync(copied);
  copy.prepare('VACUUM INTO ?').run(backup);
  copy.close();
  const wal = statSync(join(d.root, 'xinu.db-wal'));
  assert.ok(wal.size > 0, 'the write-ahead log is searched as it is');

  const { tables, isIndexed, inIndex } = withTables(d.root, ({ tables, indexed }) => ({
    ...{ tables, isIndexed: indexed(CONTROL).includes('messages_fts') },
    inIndex: new Map([...all, second].flatMap(({ values }) => values.map((v) => [v, indexed(v)]))),
  }));
  assert.ok(tables.size > 60 && tables.has('table owner_state') && tables.has('table messages_fts_content'));
  assert.ok(isIndexed, 'the index is asked in its own words');
  const places = new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ...tables,
    ['the objects of git', gitIn(join(d.root, 'home'), 'cat-file', '--batch-all-objects', '--batch')],
    ['a copy of the database', readFileSync(backup)],
    ['the log', d.lines.join('')],
    ['the calls to Xinu Host as they are noted', JSON.stringify(d.mac.calls)],
    ...d.server.calls().map((r, i): [string, string] => [`request ${i} to the model`, JSON.stringify(r)]),
    ...mirrors.map((m, i): [string, string] => [`the mirror of app ${i}`, m]),
    ['a snapshot', snapshot],
    ['the audit log', JSON.stringify(d.rows('SELECT * FROM audit_log'))],
  ]);
  // The search sees what is there: the plain words of the owner.
  const seen = finds(CONTROL, places).map((f) => f.split(': ')[0]);
  for (const name of [
    'a copy of the database',
    'request 3 to the model',
    'the mirror of app 0',
    'the mirror of app 1',
  ])
    assert.ok(seen.includes(name), `${name}: ${[...new Set(seen)].join(', ')}`);
  assert.ok(seen.includes('a snapshot'));
  assert.ok(seen.some((s) => s?.startsWith('xinu.db')));
  const hits = [...all, second].flatMap(({ way, kind, values }) =>
    values.flatMap((v) =>
      [...finds(v, places), ...(inIndex.get(v) ?? [])].map((where) => `${kind}, ${way}: ${where}`),
    ),
  );
  assert.deepEqual(hits, []);
});

test('canary.crash: an error after the seal that holds the message itself reaches neither the log nor the answer', async (t) => {
  const x = await vaultLab(t);
  const threadId = x.g.thread();
  const typed = canaries().filter((c) => c.way === 'typed');
  const answers: string[] = [];
  for (const { text } of typed) {
    x.g.audit.append = () => {
      throw new Error(`could not write ${text}`);
    };
    const e = await x.phone.send(threadId, text).then(
      () => assert.fail('it was accepted'),
      (e: unknown) => e as Error,
    );
    answers.push(`${e.message} ${String(e.stack)}`);
  }
  assert.match(answers[0] ?? '', /^500 /);
  assert.equal(x.g.rows('SELECT id FROM messages').length, 0);
  assert.equal(x.mac.vault.forgets.length, typed.length);
  const places = new Map<string, Buffer | string>([
    ...filesIn(x.g.dir.root),
    ['the log', x.log()],
    ['the answers', answers.join('\n')],
  ]);
  assert.ok(x.log().includes('"error"'));
  assert.deepEqual(
    typed.flatMap(({ kind, values }) =>
      values.flatMap((v) => finds(v, places).map((at) => `${kind}: ${at}`)),
    ),
    [],
  );
});

test('canary.memory: after the turn the started daemon holds no value in its memory', async (t) => {
  const dumps = mkdtempSync(join(tmpdir(), 'xinu-heap-'));
  t.after(() => rmSync(dumps, { recursive: true, force: true }));
  const d = await startDaemon(t, {
    data: tempRoot(t),
    runtime: ['--heapsnapshot-signal=SIGUSR2', `--diagnostic-dir=${dumps}`],
  });
  await d.logged('module.ready');
  const phone = new ScriptedClients(t, { port: d.port, clock: systemClock }).device('phone');
  const { qr } = await d.helper.call('daemon.pairing_begin', {});
  await phone.pair(qr);
  const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  const threadId = (thread as JsonObject)['id'] as string;
  const all = canaries().filter((c) => c.way === 'typed' || c.way === 'save');
  for (const { way, text } of all) {
    const blocks = [{ type: 'text', text, inputKind: 'typed' }];
    if (way === 'typed') await phone.send(threadId, text);
    else await phone.change('POST', '/vault/save', { message: { threadId, blocks } });
  }
  await phone.send(threadId, CONTROL);
  await phone.sync();
  const watcher = watch(dumps);
  t.after(() => watcher.close());
  const written = once(watcher, 'change');
  d.child.kill('SIGUSR2');
  await Promise.race([written, d.ended.then(() => assert.fail('the daemon ended'))]);
  const file = join(dumps, readdirSync(dumps)[0] ?? '');
  // The file is whole once it ends as it should, which the next answer of the daemon proves: it was written in one go.
  await phone.call('GET', '/health');
  await d.helper.call('daemon.shutdown', {});
  await d.ended;
  const heap = readFileSync(file);
  assert.equal(heap.subarray(-2).toString().trim().at(-1), '}');
  const places = new Map([['the heap', heap]]);
  assert.ok(finds('vault.saved', places).length > 0);
  const hits = all.flatMap(({ way, kind, values }) =>
    values.flatMap((v) => finds(v, places).map((where) => `${kind}, ${way}: ${where}`)),
  );
  assert.deepEqual(hits, []);
});
