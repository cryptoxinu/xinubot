import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { WorkRows } from '../../src/desk/work-rows.ts';
import { markBook, markKept } from '../../src/systems/kept.ts';
import { NONE } from '../../src/tools/labels.ts';
import { changeFind, insertFind } from '../../src/finders/rows.ts';
import { cardOf } from '../../src/finders/shown.ts';
import { keepSystemAudience } from '../../src/engine/automation-visibility.ts';
import { digests } from '../../src/memory/tombstones.ts';
import { blobRef, homeRef, lineRef, pathRef } from '../../src/memory/purge/files.ts';
import { type RowPlace, rowPlaces } from '../../src/memory/purge/rows.ts';
import { shownTo, wordsShownTo } from '../../src/memory/purge/shown.ts';
import { hasRule } from '../../src/memory/purge/whose.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { DEVICE } from '../support/temp-store.ts';

/*
 * The card of a purge names to a device only what that device is told of elsewhere, and a kind of row of which nobody has
 * said for whom it is is named to none.
 */

const PHONE = 'dev_phone';
const TABLET = 'dev_tablet';
const id = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(26, '0')}`;
const ITEM = id('itm', 1);

const seenBy = (x: MemoryTest, device: string, refs: readonly string[]): string[] =>
  x.store.readTx((r) =>
    refs.filter(
      shownTo(r, { store: x.store, root: x.dir.root, deviceId: device, now: 0, digest: digests(r) }),
    ),
  );
const both = (x: MemoryTest, refs: readonly string[]): string[][] =>
  [PHONE, TABLET].map((device) => seenBy(x, device, refs));

/** A thing in the vault that was given in this talk. With '' it is for every device, and with null nobody knows. */
function keep(
  x: MemoryTest,
  o: { item: string; title: string; talk: string | null; source?: string; blob?: string },
): void {
  x.tx((t) => {
    t.prepare(
      `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state,
         origin, created_at, updated_at)
       VALUES (?, 'work', 'wifi', ?, '[]', '[]', '{}', '{}', 1, 'ask', 'in_force', 'owner', 5, 5)`,
    ).run([o.item, o.title]);
    t.prepare(
      `INSERT INTO vault_versions (item_id, version, envelope, fields, hint, plain, created_at, source_thread, blob)
       VALUES (?, 1, '{}', '[]', '{}', '{}', 5, ?, ?)`,
    ).run([o.item, o.talk, o.blob ?? null]);
    if (o.source === undefined) return;
    t.prepare(
      `INSERT INTO vault_takes (source, item_id, version, how, said, created_at) VALUES (?, ?, 1, 'new', '', 5)`,
    ).run([o.source, o.item]);
    t.prepare(
      `INSERT INTO vault_files (source, item_id, path, stand_in, created_at) VALUES (?, ?, 'a.md', 'x', 5)`,
    ).run([o.source, o.item]);
  });
}

test('purge.whose: somebody has said of every kind of row for whom it is', () => {
  // The places only take what they are given when a row goes.
  const places: RowPlace[] = rowPlaces({} as Parameters<typeof rowPlaces>[0]);
  assert.ok(places.length > 80, String(places.length));
  assert.deepEqual(
    places.flatMap((p) => (hasRule(`${p.ids}x`) ? [] : [`${p.table}: ${p.ids}`])),
    [],
    'a new table says in `whose.ts` who may be told of its rows',
  );
  // What the other places give: files, the drafts of a device, an account, a talk with an earlier assistant.
  const others = ['state:', 'blob:', 'file:', 'home:', 'path:', 'from:', 'chats:', 'och:', 'tgc:'];
  assert.deepEqual(
    others.filter((start) => !hasRule(`${start}x`)),
    [],
  );
});

test('purge.whose: a document and its versions are shown only where its talk is visible', async (t) => {
  const x = await memoryStart(t);
  const refs = [x.chat({ privateTo: PHONE }), x.chat()].flatMap((thread, n) => {
    const doc = id('doc', n);
    x.tx((tx) => {
      tx.prepare(
        `INSERT INTO documents (id, thread_id, run_id, bot, space, kind, title, style_digest, current, state, created_at)
         VALUES (?, ?, 'run', 'main', 'work', 'letter', 'A letter', 'd', 1, 'draft', 0)`,
      ).run([doc, thread]);
      tx.prepare(
        `INSERT INTO doc_versions (doc_id, n, made_by, format, finished, labels, tree, fields, findings, created_at)
         VALUES (?, 1, 'owner', 'pdf', 0, '{}', '[]', '[]', '[]', 0)`,
      ).run([doc]);
    });
    return [doc, `dvr:${doc}:1`];
  });
  assert.deepEqual(both(x, refs), [refs, refs.slice(2)]);
});

test('purge.whose: a kind that nobody knows is named to no device, whether a talk is private or not', async (t) => {
  const x = await memoryStart(t);
  const refs = ['zzz_1', 'zzz:1', 'nothing', '', 'constructor:x', id('msg', 1)];
  assert.deepEqual(both(x, refs), [[id('msg', 1)], [id('msg', 1)]]);
  x.chat({ privateTo: PHONE });
  assert.deepEqual(both(x, refs), [[id('msg', 1)], [id('msg', 1)]]);
});

test('purge.whose: a bot interview follows the privacy of its talk', async (t) => {
  const x = await memoryStart(t);
  const own = x.chat({ privateTo: PHONE });
  const shared = x.chat();
  x.tx((tx) => {
    const save = tx.prepare('INSERT INTO meta (key, value, created_at) VALUES (?, ?, 5)');
    save.run(['bot_interview:one', JSON.stringify({ thread: own })]);
    save.run(['bot_interview:two', JSON.stringify({ thread: shared })]);
  });
  assert.deepEqual(both(x, ['biv:one', 'biv:two']), [['biv:one', 'biv:two'], ['biv:two']]);
});

test('purge.whose: a private call, its live and kept text, note and promise are named only on its device', async (t) => {
  const x = await memoryStart(t);
  const thread = x.chat({ privateTo: PHONE });
  const call = id('act', 8);
  x.tx((tx) => {
    tx.prepare(
      "INSERT INTO call_talks (call_id, way, run_id, thread_id, created_at) VALUES (?, 'in', ?, ?, 5)",
    ).run([call, id('run', 9), thread]);
    tx.prepare(
      `INSERT INTO call_ins (call_id, service_id, bot, space, thread_id, run_id, state, epoch, most_micro, labels, created_at, updated_at)
       VALUES (?, 'incoming', 'primary', 'work', ?, ?, 'done', 1, 0, '{}', 5, 6)`,
    ).run([call, thread, id('run', 9)]);
    tx.prepare(
      "INSERT INTO call_promises (id, call_id, kind, what, state, created_at) VALUES ('one', ?, 'message', 'Hi', 'open', 5)",
    ).run([call]);
  });
  const refs = [`cli:${call}`, `clt:${call}`, `cln:${call}:1`, `clw:${call}:2`, 'clp:one'];
  assert.deepEqual(both(x, refs), [refs, []]);
});

async function vault(t: TestContext): Promise<{ x: MemoryTest; own: string; refs: string[] }> {
  const x = await memoryStart(t);
  const own = x.chat({ privateTo: PHONE });
  const blob = 'a'.repeat(64);
  keep(x, { item: ITEM, title: 'The cabin', talk: own, source: id('msg', 7), blob });
  const audit = x.tx((tx) => {
    x.port('auditLog').append(tx, { kind: 'vault', body: { item: ITEM, what: 'saved' } });
    return Number(tx.prepare('SELECT max(n) AS n FROM audit_log').get()?.['n']);
  });
  const file = x.store.readTx((r) => blobRef(digests(r), blob));
  return { x, own, refs: [ITEM, `vlv:${ITEM}:1`, `vlf:${id('msg', 7)}:${ITEM}`, `aud:${audit}`, file] };
}

test('purge.whose: what a private talk gave to the vault is named on its own device alone', async (t) => {
  const { x, refs } = await vault(t);
  assert.deepEqual(both(x, refs.slice(0, 4)), [refs.slice(0, 4), []]);
  assert.deepEqual(seenBy(x, TABLET, refs), []);
  const open = id('itm', 2);
  keep(x, { item: open, title: 'The boat', talk: '' });
  assert.deepEqual(both(x, [open, `vlv:${open}:1`]), [
    [open, `vlv:${open}:1`],
    [open, `vlv:${open}:1`],
  ]);
});

test('purge.whose: where a thing in the vault was used is named only where the thing is', async (t) => {
  const { x } = await vault(t);
  const boat = id('itm', 2);
  keep(x, { item: boat, title: 'The boat', talk: '' });
  const uses = [ITEM, boat].map((item, n) => {
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO vault_uses (id, item_id, version, bot, run_id, root_id, origin, place, under, phase, outcome,
             created_at, ended_at)
           VALUES (?, ?, 1, 'primary', 'run_x', 'run_x', 'owner', '{}', 'once', 'over', 'given', 5, 6)`,
        )
        .run([id('act', n), item]),
    );
    return `vlu:${id('act', n)}`;
  });
  assert.deepEqual(both(x, uses), [uses, uses.slice(1)]);
});

test('purge.whose: a purchase needs both the vault item and the talk that used it', async (t) => {
  const { x } = await vault(t);
  const shared = id('itm', 2);
  keep(x, { item: shared, title: 'Travel', talk: '' });
  const talk = x.chat();
  await x.tell(talk, 'A blue mug.');
  const refs = x.tx((tx) => {
    const run = tx.prepare('SELECT id FROM runs WHERE thread_id = ?').get([talk])?.['id'];
    assert.ok(typeof run === 'string');
    return [ITEM, shared].map((item, i) => {
      const action = id('act', i);
      tx.prepare(
        `INSERT INTO purchases (id, intent, cart_key, item_id, bot, run_id, root_id, shop, cart, total, currency,
          state, created_at, updated_at)
         VALUES (?, ?, 'cart', ?, 'primary', ?, ?, 'shop.example', '{}', 100, 'EUR', 'paid', 5, 6)`,
      ).run([action, action, item, run, run]);
      return `pay:${action}`;
    });
  });
  assert.deepEqual(both(x, refs), [refs, refs.slice(1)]);
  x.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([PHONE, talk]));
  assert.deepEqual(both(x, refs), [refs, []]);
});

test('purge.whose: the vault is asked too where no talk is private to another device', async (t) => {
  const { x, own, refs } = await vault(t);
  // Its talk is gone, so nobody knows for whom it was, and nothing else here is private.
  x.tx((tx) => tx.prepare('UPDATE vault_versions SET source_thread = NULL').run());
  x.tx((tx) => tx.prepare('UPDATE threads SET private_to = NULL WHERE id = ?').run([own]));
  assert.deepEqual(both(x, refs), [[], []]);
  assert.deepEqual(both(x, [`vlt:${id('msg', 7)}:${ITEM}`]), [[], []]);
});

test('purge.whose: a preview says the name of a thing in the vault only where the device sees that thing', async (t) => {
  const { x } = await vault(t);
  const said = (device: string, words: string): string =>
    x.store.readTx((r) => wordsShownTo(r, { deviceId: device })(words));
  keep(x, { item: id('itm', 2), title: 'The boat', talk: '' });
  const words = 'Use [vault: The cabin] and [vault: The boat], not [vault: removed].';
  assert.equal(said(PHONE, words), words);
  assert.equal(said(TABLET, words), 'Use [vault: private] and [vault: The boat], not [vault: removed].');
  // As a preview cuts it.
  assert.equal(said(TABLET, 'It is [vault: The ca…'), 'It is [vault: private]');
});

test('purge.whose: the card itself says it so', async (t) => {
  const { x } = await vault(t);
  const talk = x.chat();
  await x.tell(talk, 'The boathouse at quokkatown opens with [vault: The cabin].');
  const [message] = x.store
    .readTx((r) => r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY n").all())
    .map((m) => String(m['id']));
  const on = async (device: string): Promise<string> =>
    JSON.stringify(await x.port('purger').card([message ?? ''], device));
  assert.match(await on(PHONE), /\[vault: The cabin\]/);
  const tablet = await on(TABLET);
  assert.match(tablet, /quokkatown opens with \[vault: private\]/);
  assert.doesNotMatch(tablet, /The cabin/);
});

test('purge.whose: a travel offer and a site visit belong to the device of the private run', async (t) => {
  const x = await memoryStart(t);
  const talk = x.chat({ privateTo: DEVICE });
  await x.tell(talk, 'Find a train to Verona.');
  const offer = id('ofr', 1);
  const visit = x.tx((tx) => {
    const run = tx.prepare('SELECT id FROM runs WHERE thread_id = ?').get([talk]);
    assert.ok(run);
    const runId = String(run['id']);
    tx.prepare(
      `INSERT INTO task_offers (id, run_id, source, seen_at, kind, fields, code, fresh_until, created_at)
       VALUES (?, ?, 'train', 1, 'train', '{}', 'unknown', 2, 1)`,
    ).run([offer, runId]);
    const site = tx
      .prepare(
        `INSERT INTO site_pace (person, origin, run_id, last_at, day, count, created_at)
       VALUES ('owner', 'https://rondo.example', ?, 1, '2026-01-01', 1, 1) RETURNING rowid`,
      )
      .get([runId]);
    assert.ok(site);
    return `spc:${String(site['rowid'])}`;
  });
  const refs = [offer, visit];
  assert.deepEqual(seenBy(x, DEVICE, refs), refs);
  assert.deepEqual(seenBy(x, TABLET, refs), []);
});

test('purge.whose: projects and jobs in the bot’s Mac are shown only where their talk is visible', async (t) => {
  const x = await memoryStart(t);
  const work = new WorkRows(() => x.store);
  const refs = (n: number): string[] => [id('dpr', n), id('djb', n)];
  for (const [n, threadId] of [x.chat({ privateTo: PHONE }), x.chat()].entries()) {
    const common = {
      threadId,
      runId: id('run', n),
      bot: 'primary',
      space: 'work',
      labels: NONE,
      createdAt: 5,
    };
    const projectId = id('dpr', n);
    work.open({ ...common, id: projectId, name: 'clock', repository: null, hosts: [] });
    work.add({
      ...common,
      id: id('djb', n),
      projectId,
      kind: 'command',
      command: 'date',
      attempt: 1,
      canRetry: false,
      untilAt: 10,
      way: null,
    });
  }
  const all = [...refs(0), ...refs(1)];
  assert.deepEqual(both(x, all), [all, refs(1)]);
});

test('purge.whose: pictures that a private talk had or made are named on its own device alone', async (t) => {
  const x = await memoryStart(t);
  const own = x.chat({ privateTo: PHONE });
  const talk = x.chat();
  const labels = '{}';
  x.tx((tx) => {
    for (const [n, thread] of [own, null].entries()) {
      tx.prepare(
        `INSERT INTO picture_refs (id, space, thread_id, blob, page, name, labels, state, created_at)
         VALUES (?, 'work', ?, ?, 0, 'a.png', ?, 'words', 5)`,
      ).run([id('pic', n), thread, `blob${n}`, labels]);
      tx.prepare(
        `INSERT INTO blob_notes (blob, page, copy_version, text, hides, confidence, coverage, careful, judged_by, created_at)
         VALUES (?, 0, 1, 'words', '[]', 1, 1, 1, 'x', 5)`,
      ).run([`blob${n}`]);
      tx.prepare(
        `INSERT INTO made_pictures (id, space, thread_id, run_id, root_id, step_id, op, prompt, provider, model, state,
           labels, after_n, created_at)
         VALUES (?, 'work', ?, 'run_x', 'run_x', 'stp_x', 'make', 'a lake', 'p', 'm', 'made', ?, 0, 5)`,
      ).run([id('mpc', n), thread ?? talk, labels]);
    }
  });
  const refs = (n: number): string[] => [id('pic', n), `pnt:blob${n}:0:1`, id('mpc', n)];
  assert.deepEqual(both(x, [...refs(0), ...refs(1)]), [[...refs(0), ...refs(1)], refs(1)]);
  // Of a picture that no place has any more nobody can say whose it was.
  assert.deepEqual(both(x, ['pnt:blob9:0:1']), [[], []]);
});

test('purge.whose: a file of an automation of a private talk is named on its own device alone', async (t) => {
  const x = await memoryStart(t);
  x.chat({ privateTo: PHONE });
  const paths = ['bots/primary/automations/shop/a.md', 'bots/primary/notes/b.md'];
  x.tx((tx) => {
    const n = Number(tx.prepare('SELECT max(n) AS n FROM home_changes').get()?.['n']);
    for (const path of paths)
      tx.prepare('INSERT INTO home_paths (path, n, created_at) VALUES (?, ?, 5)').run([path, n]);
    tx.prepare(
      "INSERT INTO meta (key, value, created_at) VALUES ('automation_audience:primary/shop', ?, 5)",
    ).run([JSON.stringify([PHONE])]);
  });
  const [shop = [], notes = []] = x.store.readTx((r) =>
    paths.map((path) => [
      homeRef(digests(r), path),
      pathRef(digests(r), path),
      lineRef(digests(r), path, 'a'),
    ]),
  );
  assert.deepEqual(both(x, [...shop, ...notes]), [[...shop, ...notes], notes]);
  assert.deepEqual(both(x, ['aut:primary/shop', 'wat:primary/shop/one', 'aut:primary/tide']), [
    ['aut:primary/shop', 'wat:primary/shop/one', 'aut:primary/tide'],
    ['aut:primary/tide'],
  ]);
});

test('purge.whose: no other device purges the book of a private system by its labels, its states or its rows', async (t) => {
  const x = await memoryStart(t);
  const book = 'USD 10000';
  const talks = { mine: x.chat({ privateTo: PHONE }), shared: x.chat(), unknown: null };
  const refsOf = (slug: string): string[] => {
    const rowid = x.store.readTx((r) =>
      Number(r.prepare('SELECT rowid AS n FROM system_orders WHERE slug = ?').get([slug])?.['n']),
    );
    const step = `cur:aut:primary/sys-${slug}-read`;
    return [
      `cur:aut:primary/sys-${slug}-:book_labels:${book}`,
      ...[`${step}:state_labels`, `${step}:state`, `sor:${rowid}`],
    ];
  };
  for (const [slug, talk] of Object.entries(talks))
    x.tx((tx) => {
      const s = { bot: 'primary', slug };
      const kept = { labels: NONE, isTheirs: false };
      tx.prepare(
        `INSERT INTO system_orders (bot, slug, book, intent, digest, occurrence_id, instrument, side, quantity,
           limit_micro, state, created_at)
         VALUES ('primary', ?, ?, 'one', 'd', 'occ_1', 'ACME', 'buy', 1, 1, 'open', 0)`,
      ).run([slug, book]);
      markBook(tx, s, book, kept, 5);
      markKept(tx, s, 'read', kept, 5);
      // Of the last one nobody has written down for whom it was.
      if (talk === null) return;
      tx.prepare(
        `INSERT INTO systems (bot, slug, space, version, digest, state, authority, labels, thread_id, since, created_at)
         VALUES ('primary', ?, 'personal', 1, 'd', 'on', '{}', '{}', ?, 5, 5)`,
      ).run([slug, talk]);
      keepSystemAudience(tx, s, 5);
    });
  const [mine, shared, unknown] = ['mine', 'shared', 'unknown'].map(refsOf) as [string[], string[], string[]];
  const all = [...mine, ...shared, ...unknown];
  assert.deepEqual(both(x, all), [all, shared]);
  const p = x.port('purger');
  for (const ref of [...mine, ...unknown])
    await assert.rejects(p.gatherFor([ref], TABLET), { code: 'not_found' }, ref);
  const [labels = ''] = mine;
  assert.ok((await p.gatherFor([labels], PHONE)).match.refs.some((ref) => ref.startsWith('sor:')));
  // One that is gone stays with whom it was for.
  x.tx((tx) => tx.prepare("DELETE FROM systems WHERE slug = 'mine'").run());
  assert.deepEqual(both(x, mine), [mine, []]);
});

test('purge.whose: a find follows its card, and a row of Today has no private talk', async (t) => {
  const x = await memoryStart(t);
  const threadId = x.chat({ privateTo: PHONE });
  const [privateFind, row] = [id('fnd', 1), id('fnd', 2)] as const;
  x.tx((tx) => {
    const labels = { spaces: ['work'], private: true, untrusted: true, privateSources: [] };
    for (const key of [privateFind, row]) {
      const f = insertFind(
        tx,
        {
          kind: 'bill',
          space: 'work',
          key,
          alike: 'power.example',
          title: 'Power bill',
          why: 'Due tomorrow.',
          showsAt: 1,
          endsAt: 100,
          fields: {},
          from: [],
          labels,
        },
        { id: key, now: 1 },
      );
      if (key === row) continue;
      const cardId = tx.putCard({
        kind: 'find',
        threadId,
        createdBy: 'engine',
        labels,
        body: cardOf(f, { draft: false, remind: false, hold: false }),
      });
      changeFind(tx, key, { cardId });
    }
  });
  assert.deepEqual(both(x, [privateFind, row]), [[privateFind, row], [row]]);
});
