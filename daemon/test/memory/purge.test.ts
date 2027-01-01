import assert from 'node:assert/strict';
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ActionState, MessageBlock } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { earlierCopies } from '../../src/policy/duplicates.ts';
import type { Backups } from '../../src/backup/jobs.ts';
import { registerFacts } from '../../src/policy/registries.ts';
import { checkpointsWith } from '../../src/memory/purge/files.ts';
import type { PlaceItem, PurgePlace } from '../../src/ports.ts';
import { item } from '../support/capture-lab.ts';
import { columnsWith, traces } from '../support/canary.ts';
import { ASKS_CHECKPOINT, checkpoint, shortLegs } from '../support/checkpoints.ts';
import { allowed, atWork } from '../support/engine-start.ts';
import { FakeLedger } from '../support/fake-ledger.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { crashAt, reasonOf, settled } from '../support/race.ts';
import { calls, filler, says, textOf } from '../support/loop-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const HOUR = 60 * 60_000;
const SAID = 'Orla Quist rents the boathouse at quokkatown.';
const NOTE = 'bots/primary/notes/orla.md';
/** A file that is not searched for what a row says until the owner ticks it. */
const SOUL = 'bots/primary/SOUL.md';
const ASKS = 'Where does Orla Quist rent?';

interface Lab {
  x: MemoryTest;
  ledger: FakeLedger;
  thread: string;
  fact: string;
  message: string;
}
/** The owner said it, a row was kept from it, another chat was told of it, and a note holds it too. */
async function told(t: TestContext, olderSets?: () => ReturnType<Backups['olderSets']>): Promise<Lab> {
  const ledger = new FakeLedger();
  const x = await memoryStart(t, {
    extend(h) {
      ledger.extend(h);
      if (olderSets !== undefined) h.provide('backupService', { olderSets } as unknown as Backups);
    },
  });
  x.writer = (said) =>
    said.includes('quokkatown')
      ? [item({ subject: 'Orla Quist', predicate: 'rents', value: 'boathouse at quokkatown' })]
      : [];
  const thread = x.chat();
  await x.tell(thread, SAID, says('Noted.'));
  x.put({
    [NOTE]: '---\nspace: work\n---\nOrla rents the boathouse at quokkatown.\n\nIt has two boats.\n',
    [SOUL]: 'It is kind.\nIt knows the boathouse at quokkatown.\n',
  });
  await x.wait(1);
  const [row] = x.rows();
  assert.equal(row?.value, 'boathouse at quokkatown');
  const message = x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY n").get()?.['id']),
  );
  return { x, ledger, thread, fact: row.id, message };
}
/** The whole way of the owner's route: what is named and what was ticked goes. */
async function purge(x: MemoryTest, refs: string[]): Promise<string> {
  const p = x.port('purger');
  const g = await p.gather(refs);
  const id = x.tx((t) => p.begin(t, g, false));
  await p.written(id);
  await p.idle();
  return id;
}
const messageOf = (x: MemoryTest, words: string): string =>
  String(
    x.store.readTx((r) => r.prepare('SELECT id FROM messages WHERE instr(blocks, ?) > 0').get([words]))?.[
      'id'
    ],
  );
const everywhere = async (x: MemoryTest, ref: string): Promise<string[]> => [
  ref,
  ...(await x.port('purger').card([ref], '')).places.map((p) => p.ref),
];
const health = (x: MemoryTest): string =>
  String(
    x.store.readTx((r) =>
      r
        .prepare(
          `SELECT payload ->> 'state' AS s FROM events WHERE type = 'health.changed'
             AND payload ->> 'component' = 'purge' ORDER BY seq DESC`,
        )
        .get(),
    )?.['s'],
  );
const notice = (x: MemoryTest): string =>
  JSON.stringify(x.openCards('notice').find((c) => c.body['code'] === 'purge_done')?.body['text']);

test('purge.older_sets: the last card says how many older backups may hold it, and from which day they go (ME-11)', async (t) => {
  const day = Date.UTC(2026, 0, 20, 12);
  const cases: [() => ReturnType<Backups['olderSets']>, RegExp | null][] = [
    [
      () => ({ count: 3, deleteBy: day, waitsForNewSet: true }),
      /In all, 3 older backups wait to be deleted, for this purge or an earlier one, and may still hold it\. They go once a newer backup is made and checked, the first of them not before 20 January\./,
    ],
    [
      () => ({ count: 1, deleteBy: day, waitsForNewSet: false }),
      /1 older backup waits to be deleted, for this purge or an earlier one, and may still hold it\. It goes once a newer backup is made and checked, not before 20 January\./,
    ],
    [() => ({ count: 0, deleteBy: null, waitsForNewSet: false }), null],
    // What nobody can tell keeps no purge from its end.
    [
      () => {
        throw new Error('the index of the backups cannot be read');
      },
      null,
    ],
  ];
  for (const [i, [olderSets, says]] of cases.entries())
    await t.test(String(i), async (t) => {
      const { x, fact } = await told(t, olderSets);
      await purge(x, [fact]);
      if (says === null) assert.doesNotMatch(notice(x), /older backup/);
      else assert.match(notice(x), says);
    });
});

test('purge.card: other places are listed, and only those go that were ticked', async (t) => {
  const { x, fact, message } = await told(t);
  const card = await x.port('purger').card([fact], '');
  assert.deepEqual(
    card.items.filter((i) => i.goesWith === undefined).map((i) => i.ref),
    [fact],
  );
  assert.ok(
    card.items.some((i) => i.goesWith === true && i.kind === 'file'),
    'the note loses its line',
  );
  // The message once, and none of its copies in events, searches, tool answers and rounds.
  assert.deepEqual(card.places.map((p) => [p.place, p.kind]).sort(), [
    ['home/', 'file'],
    ['messages', 'message'],
  ]);
  assert.ok(card.places.every((p) => /quokkatown/i.test(p.preview)));
  assert.ok(card.clearOnly.includes('profiles/') && card.notSearched.includes('sent_copies'));
  assert.equal(x.count("SELECT count(*) FROM cards WHERE body LIKE '%quokkatown%'"), 0, 'no copy is kept');

  await purge(x, [fact, message]);
  assert.equal(x.count('SELECT count(*) FROM facts'), 0);
  assert.equal(x.count("SELECT count(*) FROM messages WHERE blocks LIKE '%quokkatown%'"), 0);
  assert.equal(x.file(NOTE), '---\nspace: work\n---\n\nIt has two boats.\n');
  assert.match(x.file(SOUL), /quokkatown/);
  assert.match(notice(x), /still stand in the places that you left/);
  assert.doesNotMatch(notice(x), /Purged from this Mac/, 'not while something is left');
});

test('purge.long_diff: with a proposal goes the file that holds its whole text, unless another one still needs it', async (t) => {
  const x = await memoryStart(t);
  const whole = `Orla Quist rents the boathouse at quokkatown.\n${'It has two boats.\n'.repeat(4_000)}`;
  const propose = (target: string): string =>
    x.propose({
      ...{ kind: 'home_edit', target, diff: whole, short: 'A long page', origin: 'agent' },
      ...{ source: {}, change: { target }, tainted: false },
    });
  const [one, two] = [propose('one.md'), propose('two.md')];
  const kept = (): number[] => [
    x.count('SELECT count(*) FROM blobs WHERE sha256 = ?', blob),
    x.count('SELECT count(*) FROM proposals WHERE diff_blob = ?', blob),
    readdirSync(x.dir.blobs).filter((name) => name === blob).length,
  ];
  const blob = x.store.readTx((r) =>
    String(r.prepare('SELECT diff_blob FROM proposals').get()?.['diff_blob']),
  );
  assert.deepEqual(kept(), [1, 2, 1]);
  await purge(x, [one]);
  assert.deepEqual(kept(), [1, 1, 1]);
  await purge(x, [two]);
  await x.port('blobs').sweep(0);
  assert.deepEqual(kept(), [0, 0, 0]);
});

test('purge.derivatives: a row, a round and a tool answer that came from a message go with it, whatever words they use', async (t) => {
  // A paraphrase that shares no word with its source.
  const { x, thread, message, fact } = await told(t);
  const rest = `kind, scope, space, subject, valid_from, origin, labels, sensitivity, known_by, unsure,
    source_msg, confidence, search_terms, created_at`;
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO facts (id, predicate, value, ${rest}) SELECT ?, 'summer', 'a hut by the lake', ${rest} FROM facts WHERE id = ?`,
      )
      .run([x.e.newId('fct'), fact]),
  );
  const first = x.sessions(thread).length;
  const card = await x.port('purger').card([message], '');
  assert.ok(card.items.some((i) => i.goesWith === true && i.preview === 'a hut by the lake'));
  await purge(x, [message]);
  assert.equal(x.count('SELECT count(*) FROM facts'), 0);
  assert.equal(x.count("SELECT count(*) FROM chunks WHERE kind = 'round'"), 0);
  // The chat goes on in a new session that is made from what is left.
  const request = await x.tell(thread, 'And how are you?');
  assert.ok(!/Orla Quist rents|hut by/.test(request));
  assert.equal(x.sessions(thread).length, first + 1);
  assert.equal(x.count("SELECT count(*) FROM sessions WHERE reason = 'purge'"), 1);
});

test('purge.long_work: the lines and the card of long work are named by what was asked, and go with it', async (t) => {
  const { x, thread, message } = await told(t);
  const runId = String(
    x.store.readTx((r) => r.prepare('SELECT run_id FROM messages WHERE id = ?').get([message]))?.['run_id'],
  );
  // One run read the order, and another one took it up again.
  const again = `run_${'2'.padStart(26, '0')}`;
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at, ended_at)
       SELECT ?, id, thread_id, bot, space, source, mode, attended, 'failed', model, lane, 0, 0, 1, created_at, created_at
       FROM runs WHERE id = ?`,
    ).run([again, runId]);
    for (const id of [runId, again])
      tx.append({
        ...{ type: 'run.leg', threadId: thread },
        payload: {
          ...{ runId: id, leg: 1, line: 'Nine letters are read.', task: SAID },
          ...{ spentMicro: 0, limitMicro: 5_000_000, startedAt: 0 },
        },
      });
    tx.putCard({
      ...{ kind: 'notice', threadId: thread, runId, createdBy: 'engine', labels: NO_LABELS },
      body: {
        ...{ code: 'long_work_waits', actions: ['go_on', 'stop_here'] },
        text: `“${SAID}” waits for you after 2 h.`,
      },
    });
  });
  await purge(x, [message]);
  assert.equal(x.count('SELECT count(*) FROM events WHERE instr(payload, ?) > 0', 'Nine letters'), 0);
  assert.equal(x.count('SELECT count(*) FROM events WHERE instr(payload, ?) > 0', 'waits for you'), 0);
  assert.equal(x.count('SELECT count(*) FROM cards WHERE instr(body, ?) > 0', 'waits for you'), 0);
});

test('purge.held: what a tool answer keeps beside itself goes with it, and what another chat has too stays there', async (t) => {
  let pictures: string[] = [];
  let saw = '';
  const camera = fakeTool('camera', {
    read: {
      does: () => ({
        origin: 'system',
        content: [
          { type: 'text', text: `${saw} ${filler(20_000, saw.slice(0, 4))}` },
          ...pictures.map((blob) => ({ type: 'image' as const, blob, mediaType: 'image/png' })),
        ],
      }),
    },
  });
  const x = await memoryStart(t, {
    tools: [camera],
    extend: () => registerFacts('camera', '*', []),
  });
  const about = { mediaType: 'image/png', origin: 'agent', labels: NO_LABELS } as const;
  const [mine, both] = ['mine', 'both'].map((bytes) =>
    x.tx((tx) => x.port('blobs').putIn(tx, Buffer.from(bytes), about).sha256),
  ) as [string, string];
  const look = calls({ name: 'camera', args: { op: 'read' } });
  const other = x.chat();
  [pictures, saw] = [[both], 'A field.'];
  await x.tell(other, 'What do you see?', look, says('A field.'));
  const thread = x.chat();
  [pictures, saw] = [[mine, both], SAID];
  await x.tell(thread, SAID, look, says('She is.'));
  const refs = (sha: string): number =>
    x.count('SELECT ifnull(sum(refs), -1) FROM blobs WHERE sha256 = ?', sha);
  assert.deepEqual([refs(mine), refs(both)], [1, 2]);
  const long = x.count('SELECT count(*) FROM blobs WHERE size > 20000 AND refs > 0');
  const message = x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner'").get([thread])?.['id']),
  );

  await purge(x, [message]);
  assert.deepEqual([refs(mine), refs(both)], [-1, 1]);
  assert.equal(x.count('SELECT count(*) FROM blobs WHERE size > 20000 AND refs > 0'), long - 1);
  assert.ok(!readdirSync(join(x.dir.root, 'blobs')).includes(mine));
});

test('purge.settled: the line about a medicine that is over goes with the medicine, and its undo with it', async (t) => {
  const x = await memoryStart(t);
  const dose = (more: object): ReturnType<typeof item> =>
    item({ predicate: 'medication/quokkatown', value: '5 mg', sensitive: true, ...more });
  x.writer = () => [dose({})];
  const chat = x.chat();
  await x.tell(chat, 'I take Quokkatown, 5 mg', says('Noted.'));
  await x.wait(1);
  const [row] = x.rows();
  x.writer = () => [
    dose({ stance: 'denied', value: '', span: 'I stopped the Quokkatown', updates: row?.id ?? '' }),
  ];
  await x.tell(chat, 'I stopped the Quokkatown', says('Good.'));
  await x.wait(1);
  assert.deepEqual(x.openCards('question'), []);
  const lines = (): string[] =>
    x.store.readTx((r) =>
      r
        .prepare("SELECT body FROM cards WHERE kind = 'notice' AND body LIKE '%uokkatown%'")
        .all()
        .map((c) => String(c['body'])),
    );
  assert.match(lines().join(), /Quokkatown is over/);
  await purge(x, [row?.id ?? '']);
  assert.deepEqual(lines(), []);
  assert.ok(!columnsWith(x).some((c) => c.startsWith('memory_audit') || c.startsWith('cards')));
});

test('purge.view: a screen goes with its card or its shown revision, with every revision, its state and its pictures', async (t) => {
  for (const way of ['crd_', 'vw_', 'vwr:'] as const) {
    const x = await memoryStart(t);
    const thread = x.chat();
    const id = `vw_${'0'.repeat(26)}`;
    const { card, sha } = x.tx((tx) => {
      const labels = { spaces: ['work'], private: false, untrusted: false, privateSources: [] };
      const { sha256 } = x.port('blobs').putIn(tx, Buffer.from('a picture'), {
        ...{ mediaType: 'image/png', origin: 'agent', labels },
      });
      const body = JSON.stringify({
        ...{ id, rev: 2, title: 'Boathouse at quokkatown' },
        blocks: [{ id: 'a', type: 'media', pictures: [{ blob: sha256, alt: 'x' }] }],
      });
      const at = tx.putCard({
        ...{ kind: 'view', threadId: thread, createdBy: 'bot', labels, fallback: 'Boathouse at quokkatown' },
        body: { viewId: id, rev: 2 },
      });
      tx.prepare(
        `INSERT INTO views (id, bot, space, thread_id, card_id, rev, title, body, labels, origin, created_at)
         VALUES (?, 'primary', 'work', ?, ?, 2, 'Boathouse at quokkatown', ?, ?, 'trusted', 1)`,
      ).run([id, thread, at, body, JSON.stringify(labels)]);
      for (const rev of [1, 2]) {
        x.port('blobs').addRef(tx, sha256);
        tx.prepare("INSERT INTO view_revs VALUES (?, ?, ?, 'bot', 'quokkatown', 1)").run([id, rev, body]);
      }
      tx.prepare('INSERT INTO view_state VALUES (?, \'{"a":"quokkatown"}\', 2, 1)').run([id]);
      // The owner keeps it, and its bot has learnt from it.
      tx.prepare("UPDATE views SET kept_at = 1, name = 'My quokkatown' WHERE id = ?").run([id]);
      tx.prepare(
        "INSERT INTO view_examples VALUES (?, 'primary', 'msg_1', 'the hut at quokkatown', 1, 1)",
      ).run([id]);
      return { card: at, sha: sha256 };
    });
    await purge(x, [way === 'crd_' ? card : way === 'vw_' ? id : `vwr:${id}:2`]);
    assert.deepEqual(
      columnsWith(x).filter((c) => /^(?:views|view_revs|view_state|view_examples|cards)\./.test(c)),
      [],
      way,
    );
    assert.equal(
      x.count('SELECT count(*) FROM view_revs') + x.count('SELECT count(*) FROM view_state'),
      0,
      way,
    );
    assert.equal(
      x.count('SELECT count(*) FROM views WHERE removed_at IS NULL OR kept_at IS NOT NULL'),
      0,
      way,
    );
    assert.equal(x.count('SELECT count(*) FROM blobs WHERE sha256 = ? AND refs > 0', sha), 0, way);
  }
});

test('purge.again: what a run looked up goes with its message, also when another run took the order up again', async (t) => {
  const { x, message } = await told(t);
  const log = "SELECT count(*) FROM recall_log WHERE query LIKE '%quokkatown%'";
  x.tx((tx) => {
    const again = 'run_00000000000000000000000001';
    const copy = (table: string, id: string, more: string, where: string): void => {
      const names = tx
        .prepare(`SELECT name FROM pragma_table_info('${table}')`)
        .all()
        .map((c) => String(c['name']));
      const from = names.map((n) => (n === 'id' ? `'${id}'` : n === more ? `'${again}'` : n));
      tx.prepare(
        `INSERT INTO ${table} (${names.join(', ')}) SELECT ${from.join(', ')} FROM ${table} WHERE ${where} LIMIT 1`,
      ).run();
    };
    // Its root stays the run that read the message.
    copy('runs', again, '', `id = (SELECT run_id FROM messages WHERE id = '${message}')`);
    copy('recall_log', 'rcl_00000000000000000000000001', 'run_id', "query LIKE '%quokkatown%'");
  });
  const before = x.count(log);
  assert.ok(before >= 2);
  await purge(x, [message]);
  const { n } = x.store.readTx((r) =>
    r
      .prepare(
        "SELECT count(*) AS n FROM recall_log WHERE run_id = 'run_00000000000000000000000001' AND query <> ''",
      )
      .get(),
  ) as { n: number };
  assert.equal(n, 0);
});

test('purge.kept: an earlier version of a file goes with the talk, its row or its notice, and nothing of another talk goes', async (t) => {
  for (const way of ['msg_', 'kpt:', 'crd_', 'back'] as const) {
    const x = await memoryStart(t);
    const [thread, other] = [x.chat(), x.chat()];
    for (const chat of [thread, other]) await x.tell(chat, 'Bring my plan up to date', says('Done.'));
    /** A change of a run, told of in a notice; the same bytes stood in the file of the other talk. */
    const keep = (chat: string) =>
      x.tx((tx) => {
        const labels = { spaces: ['work'], private: false, untrusted: false, privateSources: [] };
        const run = String(tx.prepare('SELECT id FROM runs WHERE thread_id = ?').get([chat])?.['id']);
        const notice = (code: string): string =>
          tx.putCard({
            ...{ kind: 'notice', threadId: chat, createdBy: 'engine', labels, runId: run },
            body: { code, text: `quokkatown-${chat}.md`, actions: ['ack'] },
          });
        const [card, back] = [notice('files_changed'), notice('files_put_back')];
        const shas = ['the same in both', `quokkatown in ${chat}`].map((text) => {
          const about = { mediaType: 'text/plain', origin: 'agent' as const, labels };
          const { sha256 } = x.port('blobs').putIn(tx, Buffer.from(text), about);
          x.port('blobs').addRef(tx, sha256);
          return sha256;
        });
        const ids = shas.map((sha) =>
          Number(
            tx
              .prepare(
                `INSERT INTO kept_files (run_id, folder_id, path, temporary, old_blob, new_digest, card_id, not_after,
                                         state, asked_at, back_card, created_at)
                 VALUES (?, 'fld_1', ?, ?, ?, 'x', ?, 8e15, 'undone', 1, ?, 1) RETURNING id`,
              )
              .get([run, `/quokkatown-${chat}.md`, `/.quokkatown-${chat}`, sha, card, back])?.['id'],
          ),
        );
        return { run, card, back, shas, ids };
      });
    const [mine, theirs] = [keep(thread), keep(other)];
    const message = x.store.readTx((r) =>
      String(r.prepare('SELECT id FROM messages WHERE run_id = ?').get([mine.run])?.['id']),
    );
    const ref = { msg_: message, 'kpt:': `kpt:${String(mine.ids[0])}`, crd_: mine.card, back: mine.back }[
      way
    ];
    await purge(x, [ref]);

    const left = x.store.readTx((r) => r.prepare('SELECT id FROM kept_files ORDER BY id').all());
    assert.deepEqual(
      left.map((r) => r['id']),
      theirs.ids,
      way,
    );
    const names = (chat: string): number =>
      x.count("SELECT count(*) FROM cards WHERE body LIKE '%' || ? || '.md%'", chat) +
      x.count("SELECT count(*) FROM events WHERE payload LIKE '%' || ? || '.md%'", chat);
    assert.equal(names(thread), 0, way);
    assert.ok(names(other) > 0, way);
    const refs = (sha = ''): number =>
      x.count('SELECT coalesce(sum(refs), 0) FROM blobs WHERE sha256 = ?', sha);
    assert.deepEqual([...mine.shas, theirs.shas[1]].map(refs), [1, 0, 1], way);
  }
});

test('purge.documents: a file and an edit go with the talk that they belong to, and nothing of another space or talk goes', async (t) => {
  const x = await memoryStart(t);
  const [first, second] = [x.chat(), x.chat()];
  const [alone, home] = [x.chat({ privateTo: 'ent_ben' }), x.chat({ space: 'personal' })];
  const labels = { spaces: ['work'], private: false, untrusted: false, privateSources: [] };
  const id = (kind: string, n: number): string => `${kind}_${String(n).padStart(26, '0')}`;
  const said = (thread: string): string[] =>
    x.store
      .readTx((r) => r.prepare('SELECT id FROM messages WHERE thread_id = ? ORDER BY n').all([thread]))
      .map((r) => String(r['id']));
  const about = { mediaType: 'application/pdf', origin: 'owner' as const, labels };
  const blob = x.tx((tx) => x.port('blobs').putIn(tx, Buffer.from('%PDF-1.7'), about).sha256);
  const file: MessageBlock = {
    ...{ type: 'attachment', blob, name: 'plan.pdf', mediaType: 'application/pdf', size: 8 },
    inputKind: 'attached',
  };
  // Every one of them gets the same file.
  for (const chat of [first, second, alone, home])
    await x.tell(chat, [{ type: 'text', text: 'Look at this', inputKind: 'typed' }, file], says('Done.'));
  x.tx((tx) => {
    const add = tx.prepare(
      `INSERT INTO doc_files (id, space, thread_id, kind, place, name, tag, labels, created_at)
       VALUES (?, ?, ?, 'pdf', 'blob:' || ?, 'plan.pdf', 'x', ?, 1)`,
    );
    for (const [n, space, thread] of [
      ...[[1, 'work', null] as const, [2, 'work', alone] as const, [3, 'personal', null] as const],
    ])
      add.run([id('dfl', n), space, thread, blob, JSON.stringify(labels)]);
    const edit = tx.prepare(
      `INSERT INTO doc_edits (id, thread_id, run_id, kind, path, after_tag, diff, labels, own_flag, is_altered,
         state, not_after, created_at)
       VALUES (?, ?, ?, 'copy', '/plan.pdf', 'x', '[]', ?, 0, 0, 'settled', 1, 1)`,
    );
    const run = (thread: string): string =>
      String(tx.prepare('SELECT id FROM runs WHERE thread_id = ?').get([thread])?.['id']);
    for (const [n, thread, of] of [
      ...[[1, first, run(first)] as const, [2, second, run(second)] as const],
      // Of runs that said nothing: one in a talk, and one in none.
      ...[[3, first, id('run', 3)] as const, [4, id('thr', 4), id('run', 4)] as const],
    ])
      edit.run([id('dce', n), thread, of, JSON.stringify(labels)]);
  });
  const left = (table: 'doc_files' | 'doc_edits'): number[] =>
    x.store
      .readTx((r) => r.prepare(`SELECT id FROM ${table} ORDER BY id`).all())
      .map((r) => Number(String(r['id']).slice(4)));

  await purge(x, said(home));
  assert.deepEqual(
    [left('doc_files'), left('doc_edits')],
    [
      [1, 2],
      [1, 2, 3, 4],
    ],
    'the other space',
  );
  const [question = '', ...answers] = said(first);
  await purge(x, [question]);
  assert.deepEqual(left('doc_files'), [1, 2], 'a second message of the space still has it');
  await purge(x, answers);
  assert.deepEqual(left('doc_edits'), [2, 4], 'the talk is empty, so the edit of a silent run went too');
  await purge(x, said(alone));
  assert.deepEqual(left('doc_files'), [1], 'the private talk had one of its own');
  await purge(x, said(second));
  assert.deepEqual(
    [left('doc_files'), left('doc_edits')],
    [[], []],
    'nothing is left that anything belongs to',
  );
});

test('purge.wording: nothing here says that all is gone', async (t) => {
  const { x, fact } = await told(t);
  await purge(x, [fact]);
  assert.match(notice(x), /Copies that were sent, and what providers keep, stay where they are/);
  const root = join(import.meta.dirname, '../../..');
  const files = globSync(
    ['daemon/src/**/*.{ts,md,yaml,sql}', 'apps/*/**/*.{swift,strings,xcstrings}', 'proto/schema/*.json'],
    { cwd: root },
  );
  assert.ok(files.length > 100);
  assert.deepEqual(
    files.filter((f) => /deleted everywhere/i.test(readFileSync(join(root, f), 'utf8'))),
    [],
  );
});

for (const state of ['dispatched', 'unconfirmed'] satisfies ActionState[])
  test(`purge.unconfirmed: of a send that is ${state} the words go, and what stops a second one stays`, async (t) => {
    const ledger = new FakeLedger();
    const x = await memoryStart(t, { extend: ledger.extend });
    x.service.canLook = false;
    const w = await atWork(x);
    const text = 'Meet me at quokkatown';
    const { id, targetKey = '', textDigest = '', runId } = await allowed(x, w, { text, intentId: 'msg:one' });
    x.tx((tx) => x.e.states.dispatch(tx, id, id, { run: w.ctx.run.generation }));
    if (state === 'unconfirmed') x.tx((tx) => x.e.states.unconfirm(tx, id, 'timeout', null));
    await w.end();
    assert.ok(runId.startsWith('run_'));

    const older = x.copy();
    const stillStops = (): void => {
      assert.deepEqual(columnsWith(x), []);
      assert.deepEqual(traces(x.dir.root), []);
      const again = {
        ...{ targetKey, textDigest, bare: null, intentId: 'msg:two' },
        ...{ actionId: null, send: null },
      };
      const copies = x.store.readTx((r) => earlierCopies(r, again, x.clock.now()));
      assert.deepEqual(
        copies.map((c) => [c.id, c.rule]),
        [[id, 'dup.unresolved']],
      );
      assert.match(notice(x), new RegExp(`Nobody knows whether 1 message went out: ${id}`));
    };
    const all = await everywhere(x, id);
    await purge(x, all);
    stillStops();

    const [line] = ledger.purges();
    assert.ok(line !== undefined);
    await older();
    assert.notDeepEqual(traces(x.dir.root), []);
    const done = await x.port('purger').reapply(line);
    assert.deepEqual(done.unresolved, [id]);
    stillStops();

    await older();
    await crashAt(
      'purge_after_places',
      () => x.port('purger').reapply(line),
      () => x.crash(),
    );
    stillStops();
  });

test('purge.ledger_seam: the line comes first, and without it nothing is taken away', async (t) => {
  const { x, ledger, fact } = await told(t);
  const p = x.port('purger');
  const g = await p.gather([fact]);
  ledger.broken = true;
  const id = x.tx((tx) => p.begin(tx, g, false));
  assert.equal(reasonOf(await settled(() => p.written(id))), 'tool_failed');
  assert.equal(x.rows().length, 1);
  assert.equal(x.count("SELECT count(*) FROM events WHERE type = 'purge.applied'"), 0);
  assert.equal(health(x), 'degraded');

  ledger.broken = false;
  let there = 0;
  ledger.before = () => void (there = x.rows().length);
  await x.wait(61_000);
  await p.idle();
  assert.deepEqual([there, x.rows().length, ledger.purges().length], [1, 0, 1]);
  const line = JSON.stringify(ledger.lines);
  assert.ok(line.includes(fact) && !/quokkatown/i.test(line), 'ids and digests, no words');
  const [event] = x.events('purge.applied');
  assert.deepEqual((event as { proof?: unknown }).proof, { keyId: 'k'.repeat(22), sig: `proof of ${id}` });
  assert.equal(health(x), 'ok');
});

test('purge.ledger_seam: an older copy gets the same treatment, by the whole line and by ids alone', async (t) => {
  const { x, ledger, fact } = await told(t);
  const older = x.copy();
  await purge(x, await everywhere(x, fact));
  assert.deepEqual(traces(x.dir.root), []);
  const [line] = ledger.purges();
  assert.ok(line !== undefined);

  await older();
  assert.equal(x.rows().length, 1);
  const p = x.port('purger');
  assert.equal((await p.reapply(line)).tombstoneId, line.tombstoneId);
  assert.deepEqual(columnsWith(x), []);
  assert.deepEqual(traces(x.dir.root), []);
  const now = (): unknown[] => [x.store.head().seq, x.count('SELECT count(*) FROM memory_audit')];
  const before = now();
  await p.reapply(line);
  assert.deepEqual(now(), before, 'a second time changes nothing');
  // One that this copy never had is no error.
  await p.reapply({
    ...line,
    tombstoneId: 'tmb_01JZ0000000000000000000000',
    refs: [`fct_${'0'.repeat(26)}`],
  });

  await older();
  const { remaining } = await x.port('purger').reapply({ refs: [fact] });
  assert.equal(x.rows().length, 0);
  assert.ok(
    remaining.some((ref) => ref.startsWith('home:')) && x.file(SOUL).includes('quokkatown'),
    'the file still holds it, and that is said',
  );
});

test('purge.never: the words of a "Never" go, and it refuses as before', async (t) => {
  const { x } = await told(t);
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO denials (id, tool, operation, subject, bot, reason, created_at)
         VALUES ('act_1', 'mail', 'send', ?, NULL, 'never', 0)`,
      )
      .run([canonicalJson({ handle: 'orla@quokkatown.example' })]),
  );
  await purge(x, ['den:act_1']);
  assert.equal(x.count("SELECT count(*) FROM denials WHERE id = 'act_1' AND reason = 'never'"), 1);
  assert.equal(x.count("SELECT count(*) FROM denials WHERE subject LIKE '%quokkatown%'"), 0);
  const whom = `act_1\n${canonicalJson({ handle: 'orla@quokkatown.example' })}`;
  assert.equal(x.count(`SELECT count(*) FROM denials WHERE subject ->> 'sha256' = '${sha256Hex(whom)}'`), 1);
});

const DERIVED = 'pic_01JZ0000000000000000000000';
/** A place of another lane: descriptions of pictures, each made from a message. */
function pictures(of: () => string) {
  const calls = { hidden: [] as [string[], boolean][], removed: [] as string[][], dropped: [] as string[] };
  const row: PlaceItem = { ref: DERIVED, kind: 'picture', at: 1, preview: 'a green door' };
  const place: PurgePlace = {
    ...{ name: 'pictures.text', ids: ['pic_'] },
    find: () => Promise.resolve([]),
    derived: (refs) =>
      Promise.resolve(
        refs.includes(of()) ? { items: [row], digests: ['pictures:work:abc'] } : { items: [], digests: [] },
      ),
    remove: (refs, _, digests) => {
      calls.removed.push([
        ...refs.filter((r) => r.startsWith('pic_')),
        ...digests.filter((d) => d.startsWith('pictures:')),
      ]);
      return Promise.resolve();
    },
    hide: (_, refs, __, undone) => void calls.hidden.push([refs.filter((r) => r.startsWith('pic_')), undone]),
    dropDeleted: (e) => Promise.resolve(void calls.dropped.push(e.id)),
  };
  return { place, calls };
}

test('place.hooks: another part says what goes with a thing, hides its own and drops what a service deleted', async (t) => {
  const { x, ledger, message, fact } = await told(t);
  const { place, calls } = pictures(() => message);
  x.port('purger').place(place);
  x.port('purger').place({
    ...{ name: 'logs.text', ids: ['mad_'], find: () => Promise.resolve([]), remove: () => Promise.resolve() },
  });
  const older = x.copy();

  const memory = x.port('memoryService');
  const one = await memory.forget([DERIVED], 'mine');
  const two = await memory.forget([DERIVED], 'again');
  await memory.unforget(one.tombstoneId);
  assert.deepEqual(
    calls.hidden,
    [
      [[DERIVED], false],
      [[DERIVED], false],
    ],
    'the other one still names it',
  );
  await memory.unforget(two.tombstoneId);
  assert.deepEqual(calls.hidden.at(-1), [[DERIVED], true]);
  assert.equal(reasonOf(await settled(() => memory.forget(['mad_1'], ''))), 'unsupported');

  ledger.before = (e) => {
    if (e.kind === 'purge')
      assert.deepEqual(
        [e.refs.includes(DERIVED), e.digests.includes('pictures:work:abc'), calls.removed],
        [true, true, []],
      );
  };
  const id = await purge(x, [message]);
  assert.deepEqual(calls.removed, [[DERIVED, 'pictures:work:abc']]);
  const { refs } = JSON.parse(
    x.store.readTx((r) =>
      String(r.prepare('SELECT match FROM tombstones WHERE id = ?').get([id])?.['match']),
    ),
  ) as { refs: string[] };
  assert.ok(refs.includes(DERIVED) && refs.includes(fact));

  await older();
  const p = x.port('purger');
  // In the older copy nothing leads to it any more; the line does.
  p.place(Object.fromEntries(Object.entries(place).filter(([k]) => k !== 'derived')) as never);
  const [forgot] = ledger.lines;
  assert.equal(forgot?.kind, 'forget');
  const hidden = calls.hidden.length;
  await p.reapply(forgot);
  await p.reapply({ ...forgot, kind: 'forget_undone' });
  assert.deepEqual(calls.hidden.slice(hidden), [
    [[DERIVED], false],
    [[DERIVED], true],
  ]);
  const [line] = ledger.purges();
  assert.ok(line !== undefined);
  await p.reapply(line);
  assert.deepEqual(calls.removed.at(-1), [DERIVED, 'pictures:work:abc']);
  await p.reapply({ v: 1, kind: 'service_delete', id: 'm-1', at: 1, account: 'acc_1', digests: ['x'] });
  assert.deepEqual(calls.dropped, ['m-1']);
});

test('vectors.forget: a forgotten row is in no scan, and a purged one has no vector in the file or its log', async (t) => {
  const { x, fact } = await told(t);
  const near = async (): Promise<string> => {
    await x.tell(x.chat(), ASKS);
    return x.recalled();
  };
  assert.match(await near(), /quokkatown/);
  x.woken();
  await x.wait(3_000);
  const v = x.store.readTx((r) => r.prepare('SELECT v FROM vectors WHERE item = ?').get([fact])?.['v']);
  assert.ok(v instanceof Uint8Array, 'it has a vector');
  const bytes = Buffer.from(v);
  const holds = (): string[] =>
    ['xinu.db', 'xinu.db-wal'].filter((f) => {
      try {
        return readFileSync(join(x.dir.root, f)).includes(bytes);
      } catch {
        return false;
      }
    });
  assert.notDeepEqual(holds(), []);
  await x
    .port('memoryService')
    .forget(await everywhere(x, fact).then((r) => r.filter((i) => /^(fct|chk|msg)_/.test(i))), '');
  assert.ok(!(await near()).includes('quokkatown'));
  await purge(x, [fact]);
  assert.equal(x.count('SELECT count(*) FROM vectors WHERE item = ?', fact), 0);
  assert.deepEqual(holds(), []);
});

test('forget.after_restore: what was forgotten after the copy was made is hidden in it too, and what was undone is not', async (t) => {
  const { x, ledger, fact } = await told(t);
  x.put({ [NOTE]: null });
  const older = x.copy();
  const memory = x.port('memoryService');
  const first = await memory.forget([fact], 'wrong');
  await memory.unforget(first.tombstoneId);
  const undone = [...ledger.lines];
  await memory.forget([fact], 'wrong after all');
  const all = [...ledger.lines];
  const recalls = async (): Promise<boolean> => {
    await x.tell(x.chat(), ASKS);
    return x.recalled().includes('rents');
  };

  await older();
  for (const e of undone) await x.port('purger').reapply(e);
  assert.equal(await recalls(), true);

  await older();
  await crashAt(
    'store_after_commit',
    () => x.port('purger').reapply(all.at(-1) as never),
    () => x.crash(),
  ).catch(() => undefined);
  for (const e of all) await x.port('purger').reapply(e);
  assert.equal(await recalls(), false);
  const audits = x.count('SELECT count(*) FROM memory_audit');
  for (const e of all.slice(-1)) await x.port('purger').reapply(e);
  assert.equal(x.count('SELECT count(*) FROM memory_audit'), audits);
});

test('purge.damaged: a step file that nobody can read any more stops no purge (OA-5)', async (t) => {
  const { x, message, thread } = await told(t);
  const steps = x.store
    .readTx((r) =>
      r
        .prepare(
          `SELECT s.result_blob AS sha FROM steps s JOIN runs r ON r.id = s.run_id
           WHERE r.thread_id = ? AND s.result_blob IS NOT NULL`,
        )
        .all([thread]),
    )
    .map((s) => join(x.dir.root, 'blobs', String(s['sha'])));
  assert.ok(steps.length > 0);
  for (const path of steps) truncateSync(path, statSync(path).size - 2);
  await purge(x, [message]);
  assert.deepEqual(steps.filter(existsSync), []);
  assert.ok(x.f.lines.some((line) => line.includes('purge.step_file')));
});

test('purge.links: a link in a workspace or in logs/ leads a purge to no file of the owner (OA-2)', async (t) => {
  const { x, message } = await told(t);
  const outside = join(x.dir.root, 'house', 'documents');
  mkdirSync(join(outside, 'deep'), { recursive: true });
  const files = [join(outside, 'lease.txt'), join(outside, 'deep', 'lease.txt')];
  for (const path of files) writeFileSync(path, SAID);
  mkdirSync(join(x.dir.root, 'workspaces', 'run_1'));
  const own = join(x.dir.root, 'workspaces', 'run_1', 'copy.txt');
  writeFileSync(own, SAID);
  for (const folder of ['workspaces/run_1', 'logs']) symlinkSync(outside, join(x.dir.root, folder, 'link'));
  const found = (await x.port('purger').card([message], '')).places.map((p) => p.ref);
  await purge(x, [message, ...found]);
  assert.equal(existsSync(own), false);
  assert.deepEqual(
    files.map((path) => readFileSync(path, 'utf8')),
    [SAID, SAID],
  );
});

test('purge.own_message: of two facts with the same value, the purge of a message takes the one that was said in it', async (t) => {
  for (const gone of ['painters', 'plumber']) {
    const ledger = new FakeLedger();
    const x = await memoryStart(t, { extend: ledger.extend });
    const thread = x.chat();
    await x.tell(thread, 'The painters come tomorrow');
    await x.tell(thread, 'The plumber comes tomorrow');
    // The chat has been still, and both are read together.
    x.writer = (said) =>
      ['The painters come tomorrow', 'The plumber comes tomorrow']
        .filter((span) => said.includes(span))
        .map((span) =>
          item({
            ...{ subject: span.split(' ')[1] ?? '', predicate: 'come', value: 'tomorrow', span },
          }),
        );
    await x.wait(16 * 60_000);
    assert.deepEqual(
      x.rows().map((r) => r.subject),
      ['painters', 'plumber'],
    );
    await purge(x, [messageOf(x, gone)]);
    const left = ['painters', 'plumber'].filter((w) => w !== gone);
    assert.deepEqual(
      x.rows().map((r) => r.subject),
      left,
      gone,
    );
    const found = ['painters', 'plumber'].filter(
      (w) => x.count('SELECT count(*) FROM recall_fts WHERE recall_fts MATCH ?', w) > 0,
    );
    assert.deepEqual(found, left, gone);
  }
});

test('purge.while_read: what is purged while a model reads it leaves no row, no word in the index and no news', async (t) => {
  const ledger = new FakeLedger();
  const x = await memoryStart(t, { extend: ledger.extend });
  await x.tell(x.chat(), 'The skiff is called Pipit');
  const news = (): number => x.count("SELECT count(*) FROM events WHERE type = 'memory.kept'");
  const before = news();
  let isGone = false;
  x.writer = async () => {
    await purge(x, [messageOf(x, 'Pipit')]);
    isGone = true;
    return [item({ subject: 'skiff', predicate: 'called', value: 'Pipit' })];
  };
  await x.wait(16 * 60_000);
  for (let i = 0; i < 200 && !isGone; i++) await x.wait(1);
  await x.wait(1);
  assert.ok(isGone);
  assert.deepEqual(x.rows(), []);
  assert.equal(x.count('SELECT count(*) FROM recall_fts WHERE recall_fts MATCH ?', 'Pipit'), 0);
  assert.equal(news(), before);
});

test('purge.checkpoint: what a model noted between two legs goes with what it had read, in whatever words, and no more', async (t) => {
  for (const by of [0, -HOUR])
    await t.test(`the clock goes by ${by} ms after it was said`, async (t) => {
      const PAGES = 5;
      const desk = fakeTool('desk', { read: { does: ({ n }) => words(`page ${JSON.stringify(n)}`) } });
      let isAtWork = false;
      const x = await memoryStart(t, {
        tools: [desk],
        // Not a word of what was said, which the owner could look for.
        answer: (s) =>
          textOf(s).includes(ASKS_CHECKPOINT)
            ? says(checkpoint(`The woman by the lake is on page ${desk.ran.length}.`))
            : isAtWork && desk.ran.length < PAGES
              ? calls({ name: 'desk', args: { op: 'read', n: desk.ran.length } })
              : undefined,
        extend(h) {
          registerFacts('desk', '*', []);
          shortLegs(h, 4);
        },
      });
      const [thread, other] = [x.chat(), x.chat()];
      // The prices of the models hold from the start of the test, so the clock is never put back behind it.
      x.clock.set(3 * HOUR);
      await x.tell(thread, SAID, says('Noted.'));
      x.clock.set(by);
      isAtWork = true;
      await x.tell(thread, 'Read all five.', says('All are read.'));
      desk.ran.length = 0;
      await x.tell(other, 'Read them here too.', says('All are read.'));
      const lake = (where: string, of = thread): number =>
        x.count(`SELECT count(*) FROM ${where} AND thread_id = ?`, 'by the lake', of);
      const [NOTES, EVENTS] = ['messages WHERE instr(blocks, ?) > 0', 'events WHERE instr(payload, ?) > 0'];
      assert.ok(lake(NOTES) >= 2 && lake(EVENTS) >= 4, 'the notes, and the lines about them');
      const [here, there] = [lake(NOTES), lake(NOTES, other)];
      const order = messageOf(x, 'Read all five.');
      const rounds = (): number => x.count('SELECT count(*) FROM chunks WHERE path = ?', order);
      const before = rounds();
      assert.ok(before > 0);

      const card = await x.port('purger').card([messageOf(x, SAID)], '');
      const along = card.items.filter((i) => i.title === 'What was noted in long work');
      assert.deepEqual([along.length, along.every((i) => i.goesWith === true)], [here, true]);
      await purge(x, [messageOf(x, SAID)]);
      assert.deepEqual([lake(NOTES), lake(EVENTS)], [0, 0]);
      assert.equal(lake(NOTES, other), there, 'another chat has never read it');
      // The rest of that run stays, and the apps go on leaving out what is left of the notes.
      assert.equal(messageOf(x, 'Read all five.'), order);
      assert.equal(rounds(), before);
      const left = `SELECT count(*) FROM messages WHERE thread_id = ? AND role = 'system'
        AND json_extract(blocks, '$[#-1].checkpoint') = 1`;
      assert.equal(x.count(left, thread), here);
      isAtWork = false;
      assert.doesNotMatch(await x.tell(thread, 'And how are you?'), /by the lake/);
    });
});

test('purge.checkpoint: it goes as well when the clock was put back before it was written, and those of earlier runs stay', async (t) => {
  const PAGES = 5;
  const HOURS = 3 * 60 * 60_000;
  let isAtWork = false;
  /** Set back while a run is at work: it has read the item by now, and writes its notes down three hours earlier. */
  let back = 0;
  const desk = fakeTool('desk', {
    read: {
      does({ n }) {
        x.clock.set(-back);
        back = 0;
        return words(`page ${JSON.stringify(n)}`);
      },
    },
  });
  const x: MemoryTest = await memoryStart(t, {
    tools: [desk],
    answer: (s) =>
      textOf(s).includes(ASKS_CHECKPOINT)
        ? says(checkpoint(`The woman by the lake is on page ${desk.ran.length}.`))
        : isAtWork && desk.ran.length < PAGES
          ? calls({ name: 'desk', args: { op: 'read', n: desk.ran.length } })
          : undefined,
    extend(h) {
      registerFacts('desk', '*', []);
      shortLegs(h, 4);
    },
  });
  x.writer = (said) =>
    said.includes('quokkatown')
      ? [item({ subject: 'Orla Quist', predicate: 'rents', value: 'boathouse at quokkatown' })]
      : [];
  const notes = (thread: string): string[] =>
    x.store.readTx((r) =>
      r
        .prepare(
          `SELECT id FROM messages WHERE thread_id = ? AND instr(blocks, 'by the lake') > 0 ORDER BY n`,
        )
        .all([thread])
        .map((m) => String(m['id'])),
    );
  /** Long work in that chat, and the notes that it made. */
  const work = async (thread: string, order: string): Promise<string[]> => {
    const before = notes(thread);
    desk.ran.length = 0;
    isAtWork = true;
    await x.tell(thread, order, says('All are read.'));
    isAtWork = false;
    const made = notes(thread).filter((id) => !before.includes(id));
    assert.ok(made.length > 0, 'there are notes');
    return made;
  };
  // No price is older than the daemon.
  x.clock.set(HOURS);
  const [thread, other] = [x.chat(), x.chat()];
  const [early, earlyThere] = [await work(thread, 'Read all five.'), await work(other, 'Read all five.')];
  await x.tell(thread, SAID, says('Noted.'));
  await x.wait(1);
  const [row] = x.rows();
  assert.equal(row?.value, 'boathouse at quokkatown');
  const withThese = (ref: string): string[] => x.store.readTx((r) => checkpointsWith(r, [ref]));

  // Nobody said it in that chat: this run is told of it, and the clock goes back while it is at work.
  back = HOURS;
  const lateThere = await work(other, `${ASKS} Read all five.`);
  const told = withThese(row.id);
  const [step] = x.store.readTx((r) =>
    r
      .prepare('SELECT id FROM steps WHERE run_id = (SELECT run_id FROM messages WHERE id = ?) ORDER BY n')
      .all([lateThere[0] ?? ''])
      .map((s) => String(s['id'])),
  );
  const did = withThese(step ?? '');

  // The clock is still behind, so by the time these notes are older than the message.
  const late = await work(thread, 'Read them again.');
  const said = withThese(messageOf(x, SAID));
  assert.deepEqual({ told, did, said }, { told: lateThere, did: lateThere, said: late });
  await purge(x, [row.id, messageOf(x, SAID)]);
  assert.deepEqual([notes(thread), notes(other)], [early, earlyThere]);
});
