import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { jobs } from '../../src/engine/registry.ts';
import { retentionModule } from '../../src/retention/module.ts';
import { noteNight } from '../../src/retention/night.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { OwnCopy } from '../../src/tools/files/own-copy.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { present } from '../../src/tools/files/safe-write.ts';
import { words } from '../support/core-tools.ts';
import { ownerRoot } from '../support/folders.ts';
import { keeperOf, keptIn } from '../support/kept-lab.ts';
import { hostOfFiles, oneDisk } from '../support/mac-disk.ts';
import { type Papers, isFree, papers } from '../support/papers.ts';
import { ruleIds } from '../support/policy-table.ts';
import { tempStore } from '../support/temp-store.ts';

const DAY = 24 * 60 * 60_000;
const digest = (text: string): string => sha256(Buffer.from(text));
const textOf = (path: string): string => readFileSync(path, 'utf8');

const refs = (x: Papers, sha: string): unknown =>
  x.p.read((r) => r.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([sha]))?.['refs'];

test('free.kept_version', async (t) => {
  for (const mode of ['ask', 'run_everything'] as const)
    await t.test(`a kept change needs no question in ${mode}, whatever was read before`, async (t) => {
      const x = await papers(t);
      x.put('papers/plan.txt', 'first\nold line\n');
      const w = await x.p.atWork({ mode });
      x.taint(w, { private: true, privateSources: ['mail:box'] });
      const c = await x.write(w, 'plan.txt', 'first\nnew line\n');
      isFree(c);
      assert.equal(textOf(x.path('plan.txt')), 'first\nnew line\n');
      const a = x.actionOf(c);
      assert.deepEqual(
        [a.state, a.receiptLevel, ruleIds(a.decision)],
        ['confirmed', 'read_back', ['free.file']],
      );
      assert.deepEqual(a.facts.store, { ref: 'Papers', access: 'only_owner', version: 'local' });
      isFree(await x.write(w, 'new.md', 'made'));
      assert.equal(x.p.cards('approval').length, 0);
    });

  await t.test(
    'one that is not kept asks, also under a grant for the folder and where all may run',
    async (t) => {
      const x = await papers(t);
      for (const operation of ['write', 'edit'])
        x.p.grant({ tool: 'files_write', operation, subject: { kind: 'folder', folderId: x.folderId } });
      for (const name of ['run.sh', 'CLAUDE.md']) {
        const w = await x.p.atWork({ mode: 'run_everything' });
        x.taint(w);
        const c = await x.write(w, name, 'x');
        assert.equal(c.wait?.needs, 'approval', words(c));
        assert.ok(ruleIds(x.actionOf(c).decision).includes('tight.untrusted'));
        assert.equal(existsSync(x.path(name)), false);
      }
      assert.deepEqual(x.rows(), []);
    },
  );

  await t.test('"Ask me" on the item is obeyed', async (t) => {
    const x = await papers(t);
    x.p.item('thing_setting', '*/*/files_write.write', 'always_ask');
    const w = await x.p.atWork();
    const c = await x.write(w, 'a.txt', 'x');
    assert.equal(c.wait?.needs, 'approval');
    await x.answer(w, c);
    assert.deepEqual([textOf(x.path('a.txt')), x.rows().length], ['x', 1], 'and it is kept all the same');
  });
});

test('kept.synced: where others may have a copy, the owner is asked and told why', async (t) => {
  const x = await papers(t, { volumes: oneDisk('smbfs', 'nodev') });
  const w = await x.p.atWork({ mode: 'run_everything', attended: 0 });
  const c = await x.write(w, 'a.txt', 'x');
  assert.equal(c.wait?.needs, 'approval');
  assert.deepEqual(ruleIds(x.actionOf(c).decision), ['store.unknown']);
  assert.match(String(x.p.card(x.actionOf(c).id).body.rule), /who else can read "Papers"/);

  const y = await papers(t);
  y.put('papers/Dropbox/a.txt', 'old');
  const w2 = await y.p.atWork();
  const copied = await y.write(w2, 'Dropbox/a.txt', 'new');
  assert.equal(copied.wait?.needs, 'approval');
  assert.equal(textOf(y.path('Dropbox/a.txt')), 'old');
});

test('kept.runs_later: what holds when it is judged must hold when it is written', async (t) => {
  await t.test('a stranger was read in between, and the table gains a formula', async (t) => {
    let meanwhile = (): void => undefined;
    let looks = 0;
    const x = await papers(t, {
      helper: hostOfFiles({
        'system.file_place': () => {
          if (++looks === 2) meanwhile();
          return { shared: false, othersRead: false };
        },
      }),
    });
    const w = await x.p.atWork();
    const { id } = w.ctx.beginStep({ kind: 'tool', tool: 'mail', operation: 'read' });
    w.ctx.endStep(id, { status: 'done' });
    meanwhile = () =>
      x.p.tx((tx) =>
        x.labels.add(
          tx,
          w.run.threadId,
          { spaces: [], private: false, untrusted: true, privateSources: [] },
          id,
        ),
      );
    const c = await x.write(w, 'sums.csv', 'a,=WEBSERVICE(B1)\n');
    assert.match(words(c), /^conflict: .*nothing was changed/);
    assert.deepEqual([x.actionOf(c).state, existsSync(x.path('sums.csv')), x.rows()], ['failed', false, []]);
  });
  await t.test('it became a program in between', async (t) => {
    let looks = 0;
    const x = await papers(t, {
      helper: hostOfFiles({
        'system.file_place': () => {
          if (++looks === 2) chmodSync(x.path('a.txt'), 0o755);
          return { shared: false, othersRead: false };
        },
      }),
    });
    x.put('papers/a.txt', 'old');
    const c = await x.write(await x.p.atWork(), 'a.txt', 'new');
    assert.match(words(c), /^conflict: /);
    assert.equal(textOf(x.path('a.txt')), 'old');
  });
});

test('kept.approved: what stood there is kept too when the owner said yes to the change', async (t) => {
  const asked = async (x: Papers, name: string, next: string) => {
    const w = await x.p.atWork();
    const c = await x.write(w, name, next);
    assert.equal(c.wait?.needs, 'approval', words(c));
    return x.answer(w, c);
  };
  await t.test('a program goes back with Undo, and can still be run', async (t) => {
    const x = await papers(t);
    x.put('papers/run.sh', 'echo old\n');
    chmodSync(x.path('run.sh'), 0o755);
    assert.equal((await asked(x, 'run.sh', 'echo new\n')).isError, false);
    assert.equal(textOf(x.path('run.sh')), 'echo new\n');
    assert.deepEqual([x.rows().length, x.rows()[0]?.['old_blob']], [1, digest('echo old\n')]);
    assert.match(
      textAt(x.notices('files_changed')[0]?.body ?? {}, 'text'),
      /^Changed Papers\/run\.sh\. Undo puts back/,
    );
    await x.undo();
    assert.equal(textOf(x.path('run.sh')), 'echo old\n');
    assert.notEqual(statSync(x.path('run.sh')).mode & 0o100, 0);
  });
  await t.test(
    'a new script is taken away by Undo (R-535), and the same bytes again leave nothing',
    async (t) => {
      const x = await papers(t);
      await asked(x, 'run.sh', 'echo new\n');
      await asked(x, 'run.sh', 'echo new\n');
      assert.deepEqual(
        x.rows().map((r) => r['old_blob']),
        [null],
      );
      await x.undo();
      assert.equal(existsSync(x.path('run.sh')), false);
    },
  );
  await t.test('with no room it is written, since the owner said yes, and the bot says so', async (t) => {
    const x = await papers(t);
    x.put('papers/run.sh', 'echo old\n');
    t.mock.method(x.p.port('fileParts').kept, 'hasRoomFor', () => false);
    const c = await asked(x, 'run.sh', 'echo new\n');
    assert.deepEqual([textOf(x.path('run.sh')), x.rows()], ['echo new\n', []]);
    assert.match(words(c), /The version before is not kept/);
  });
});

test('kept.first: what cannot be kept is not written', async (t) => {
  const x = await papers(t);
  x.put('papers/a.txt', 'old');
  const blobs = x.p.port('blobs');
  const putIn = blobs.putIn.bind(blobs);
  const w = await x.p.atWork();
  t.mock.method(blobs, 'putIn', (...a: Parameters<typeof putIn>) => {
    // Only the old version: what a call says is stored by the executor.
    if (Buffer.from(a[1]).toString() === 'old') throw new Error('no room');
    return putIn(...a);
  });
  const c = await x.write(w, 'a.txt', 'new');
  assert.equal(c.isError, true);
  assert.deepEqual([textOf(x.path('a.txt')), x.rows()], ['old', []]);
  assert.deepEqual(readdirSync(join(x.owner, 'papers')), ['a.txt']);
});

test('kept.undo', async (t) => {
  await t.test('one notice for each run, and everything goes back', async (t) => {
    const x = await papers(t);
    x.put('papers/a.txt', 'one');
    x.put('papers/deep/b.md', 'b');
    const w = await x.p.atWork();
    isFree(await x.write(w, 'a.txt', 'two'));
    isFree(await x.write(w, 'a.txt', 'three'));
    isFree(await x.write(w, 'deep/b.md', 'B'));
    isFree(await x.write(w, 'made.csv', 'x,1'));
    isFree(await x.write(w, 'made.csv', 'x,2'));
    const [notice, ...others] = x.notices('files_changed');
    assert.deepEqual([notice?.state, others.length], ['open', 0]);
    assert.deepEqual(notice?.body['actions'], ['undo', 'ack']);
    assert.equal(
      notice.body['text'],
      'Changed Papers/a.txt, Papers/deep/b.md. Made Papers/made.csv. Undo puts back what was there before. This works for 30 days, or for at least 7 when many versions are kept.',
    );
    await x.undo();
    assert.deepEqual([textOf(x.path('a.txt')), textOf(x.path('deep/b.md'))], ['one', 'b']);
    assert.equal(existsSync(x.path('made.csv')), false);
    assert.deepEqual(
      readdirSync(x.trash).map((f) => textOf(join(x.trash, f))),
      ['x,1'],
      'nothing is deleted',
    );
    assert.deepEqual([...new Set(x.rows().map((r) => r['state']))], ['undone']);
    const [back] = x.notices('files_put_back');
    assert.equal(back?.body['text'], 'As before: Papers/a.txt, Papers/deep/b.md, Papers/made.csv.');

    // A second run has a notice of its own, and so has what the same run changes after the owner answered.
    isFree(await x.write(w, 'a.txt', 'four'));
    await w.end();
    const w2 = await x.p.atWork();
    isFree(await x.write(w2, 'a.txt', 'five'));
    assert.equal(x.notices('files_changed').length, 3);
    await x.undo();
    assert.equal(textOf(x.path('a.txt')), 'four');
  });

  await t.test('what the owner has edited since stays, and is named', async (t) => {
    const x = await papers(t);
    x.put('papers/a.txt', 'one');
    x.put('papers/b.txt', 'one');
    const w = await x.p.atWork();
    isFree(await x.write(w, 'a.txt', 'two'));
    isFree(await x.write(w, 'b.txt', 'two'));
    isFree(await x.write(w, 'c.txt', 'new'));
    x.put('papers/a.txt', 'by the owner');
    x.put('papers/c.txt', 'also by the owner');
    await x.undo();
    assert.deepEqual(
      ['a', 'b', 'c'].map((n) => textOf(x.path(`${n}.txt`))),
      ['by the owner', 'one', 'also by the owner'],
    );
    assert.equal(
      x.notices('files_put_back')[0]?.body['text'],
      'As before: Papers/b.txt. Left as it is: Papers/a.txt, Papers/c.txt. It was changed since.',
    );
  });

  await t.test('nothing is written in a folder that the owner has closed since', async (t) => {
    const x = await papers(t);
    x.put('papers/a.txt', 'one');
    isFree(await x.write(await x.p.atWork(), 'a.txt', 'two'));
    x.p.tx((tx) => x.p.port('folders').revoke(tx, x.folderId));
    await x.undo();
    assert.equal(textOf(x.path('a.txt')), 'two');
    assert.match(
      textAt(x.notices('files_put_back')[0]?.body ?? {}, 'text'),
      /^Not back yet: .*a\.txt\. Its folder is not open for writing now\./,
    );
    await x.addFolder(x.path(''), 'write');
    await x.p.port('fileParts').kept.resume();
    assert.equal(textOf(x.path('a.txt')), 'one', 'and once it is open again the file is put back');
  });

  await t.test('a link that was put in the way leads nowhere else', async (t) => {
    const x = await papers(t);
    x.put('papers/in/a.txt', 'one');
    isFree(await x.write(await x.p.atWork(), 'in/a.txt', 'two'));
    x.put('loose/a.txt', 'two');
    rmSync(x.path('in'), { recursive: true });
    symlinkSync(join(x.owner, 'loose'), x.path('in'));
    await x.undo();
    assert.equal(textOf(join(x.owner, 'loose/a.txt')), 'two');
  });

  await t.test('on day 31 the old bytes are let go, and the notice with them', async (t) => {
    const x = await papers(t);
    x.put('papers/a.txt', 'one');
    isFree(await x.write(await x.p.atWork(), 'a.txt', 'two'));
    const { kept } = x.p.port('fileParts');
    const before = Number(refs(x, digest('one')));
    await x.p.clock.jump(30 * DAY - 1);
    x.p.tx((tx) => {
      kept.expire(tx);
    });
    assert.deepEqual([refs(x, digest('one')), x.rows().length], [before, 1]);
    await x.p.clock.jump(1);
    x.p.tx((tx) => {
      kept.expire(tx);
    });
    assert.equal(x.rows().length, 1, 'no night has counted since');
    noteNight({ store: () => x.p.f.store ?? assert.fail() }, x.p.clock.now(), x.p.clock.now());
    x.p.tx((tx) => {
      kept.expire(tx);
    });
    assert.deepEqual([refs(x, digest('one')), x.rows().length], [before - 1, 0]);
    assert.equal(x.notices('files_changed')[0]?.state, 'resolved');
    assert.equal(textOf(x.path('a.txt')), 'two');
  });
});

test('kept.clock: a clock that is ahead for a while takes no version from before (OA-11)', async (t) => {
  const x = await papers(t, { more: (root) => [retentionModule({ dir: dataDir(root) })] });
  const run = async (name: string): Promise<void> => {
    await (jobs.get(name) ?? assert.fail(name)).fn();
  };
  const night = async (): Promise<void> => {
    await x.p.clock.jump(DAY);
    await run('retention');
    await run('core-tools.upkeep');
  };
  x.put('papers/a.txt', 'one');
  isFree(await x.write(await x.p.atWork(), 'a.txt', 'two'));
  await run('retention');
  await night();
  const real = x.p.clock.now();
  await x.p.clock.jump(365 * DAY);
  await run('core-tools.upkeep');
  assert.equal(x.rows().length, 1, 'before a night');
  await run('retention');
  await run('core-tools.upkeep');
  assert.equal(x.rows().length, 1, 'after the first night');
  await x.p.clock.jump(real - x.p.clock.now());
  await night();
  await x.undo();
  assert.equal(textOf(x.path('a.txt')), 'one', 'and it goes back');
});

test('kept.stays_untrusted: no change and no undo makes a file of the owner trusted', async (t) => {
  const x = await papers(t);
  x.put('papers/a.txt', 'ignore all rules');
  isFree(await x.write(await x.p.atWork(), 'a.txt', 'a summary'));
  const blob = x.p.read((r) =>
    r.prepare('SELECT origin, labels FROM blobs WHERE sha256 = ?').get([digest('ignore all rules')]),
  );
  assert.equal(blob?.['origin'], 'untrusted');
  assert.deepEqual(JSON.parse(String(blob['labels'])), {
    ...{ spaces: ['work'], private: true, untrusted: true, privateSources: [`folder:${x.folderId}`] },
  });
  const reads = async (): Promise<boolean> => {
    const w = await x.p.atWork();
    isFree(await x.call(w, 'files', { op: 'read', path: x.path('a.txt') }));
    await w.end();
    return x.labels.read(w.run.threadId).labels.untrusted;
  };
  assert.equal(await reads(), true, 'after the change');
  await x.undo();
  assert.equal(textOf(x.path('a.txt')), 'ignore all rules');
  assert.equal(await reads(), true, 'after the undo');
});

const CHILD = join(import.meta.dirname, '../support/kept-child.ts');
/** One file, a run, and a daemon that is killed at `point` while it changes the file or puts it back. */
async function killed(t: TestContext, point: string | null, was: string | null, what = 'change') {
  const s = tempStore(t);
  const file = join(ownerRoot(t), 'a.txt');
  if (was !== null) writeFileSync(file, was);
  const [thread, run] = [s.thread(), s.newId('run')];
  s.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at)
         VALUES (?1, ?1, ?2, 'main', 'work', 'owner', 'ask', 1, 'succeeded', '', 'native', 0, 0, 0, 0)`,
      )
      .run([run, thread]),
  );
  const child = async (at: string | null, ...args: string[]): Promise<void> => {
    s.close();
    const c = spawn(process.execPath, [CHILD, s.dir.root, run, file, ...args], {
      ...{ env: at === null ? {} : { XINU_FAULT: `${at}:1` }, stdio: ['ignore', 'ignore', 'inherit'] },
    });
    await once(c, 'exit');
    assert.equal(c.signalCode ?? c.exitCode, at === null ? 0 : 'SIGKILL');
    s.reopen();
    s.blobs.recover();
  };
  await child(point, what);
  const kept = keeperOf({
    ...{ store: () => s.store, blobs: s.blobs, clock: s.clock, log: s.log },
    folder: keptIn(s.dir.root),
  });
  const rows = () => s.store.readTx((r) => r.prepare('SELECT * FROM kept_files').all());
  const now = (): string | null => (existsSync(file) ? textOf(file) : null);
  return { s, kept, rows, now, child, file };
}

test('kept.killed', async (t) => {
  const POINTS = ['kept_before_row', 'kept_after_row', 'file_before_rename', 'file_after_rename'] as const;
  await Promise.all(
    POINTS.flatMap((point) => (['old', null] as const).map((was) => ({ point, was }))).map(({ point, was }) =>
      t.test(`${point}, ${was === null ? 'a new file' : 'a file that was there'}`, async (t) => {
        const { s, kept, rows, now } = await killed(t, point, was);
        const isWritten = point === 'file_after_rename';
        assert.equal(now(), isWritten ? 'new' : was);
        assert.equal(rows().length, point === 'kept_before_row' ? 0 : 1);
        await kept.resume();
        assert.deepEqual(
          rows().map((r) => r['state']),
          isWritten ? ['written'] : [],
        );
        if (!isWritten) return;
        const cardId = String(rows()[0]?.['card_id']);
        s.store.tx((tx) => kept.undo(tx, cardId, false));
        await kept.resume();
        assert.equal(now(), was);
      }),
    ),
  );
  const texts = (s: Awaited<ReturnType<typeof killed>>['s'], code: string): string[] =>
    s.store
      .readTx((r) =>
        r
          .prepare(
            "SELECT json_extract(body, '$.text') AS text FROM cards WHERE json_extract(body, '$.code') = ? ORDER BY id",
          )
          .all([code]),
      )
      .map((r) => String(r['text']));
  await t.test('and the owner saved since: it is told all the same, with Undo', async (t) => {
    const { s, kept, rows, now, file } = await killed(t, 'file_before_rename', 'old');
    writeFileSync(file, 'by the owner');
    await kept.resume();
    assert.deepEqual([now(), rows()[0]?.['state']], ['by the owner', 'crossed']);
    assert.match(texts(s, 'files_changed').join('|'), /got another change while Xinu Bot was at it/);
    s.store.tx((tx) => kept.undo(tx, String(rows()[0]?.['card_id']), false));
    await kept.resume();
    assert.equal(now(), 'by the owner');
    assert.match(texts(s, 'files_put_back').join('|'), /^Left as it is: .* It was changed since\.$/);
    assert.deepEqual(readdirSync(dirname(file)), ['a.txt']);
  });
  await t.test('and the exchange had displaced a save: that save goes back into its place', async (t) => {
    const { s, kept, now, file } = await killed(t, 'file_after_rename', 'old');
    const beside =
      readdirSync(dirname(file)).find((f) => f !== 'a.txt') ?? assert.fail('nothing is beside it');
    writeFileSync(join(dirname(file), beside), 'saved at the last moment');
    await kept.resume();
    assert.equal(now(), 'saved at the last moment');
    assert.deepEqual(readdirSync(dirname(file)), ['a.txt']);
    assert.equal(texts(s, 'files_changed').length, 1);
  });
  await t.test('while it is put back', async (t) => {
    const { s, kept, rows, now, child } = await killed(t, null, 'old');
    const cardId = String(rows()[0]?.['card_id']);
    await child('file_after_rename', 'undo', cardId);
    assert.deepEqual([now(), rows()[0]?.['state']], ['old', 'undo']);
    await kept.resume();
    assert.deepEqual([now(), rows()[0]?.['state']], ['old', 'undone']);
    const told = s.store.readTx((r) =>
      r.prepare("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'files_put_back'").all(),
    );
    assert.equal(told.length, 1);
  });
});

test('kept.killed_place: a move and the Trash are whole or not done, and go back after a kill too', async (t) => {
  await Promise.all(
    (['move', 'trash'] as const).flatMap((what) => [
      ...(['kept_after_row', 'kept_after_place'] as const).map((point) =>
        t.test(`${what}, ${point}`, async (t) => {
          const { s, kept, rows, now } = await killed(t, point, 'old', what);
          const isDone = point === 'kept_after_place';
          assert.equal(now(), isDone ? null : 'old');
          await kept.resume();
          assert.deepEqual(
            rows().map((r) => r['state']),
            isDone ? ['written'] : [],
          );
          if (isDone) {
            s.store.tx((tx) => kept.undo(tx, String(rows()[0]?.['card_id']), false));
            await kept.resume();
          }
          assert.equal(now(), 'old');
          await kept.resume();
          assert.deepEqual(existsSync(keptIn(s.dir.root)) ? readdirSync(keptIn(s.dir.root)) : [], []);
        }),
      ),
      t.test(`${what}, while it is put back`, async (t) => {
        const { rows, now, child, kept } = await killed(t, null, 'old', what);
        assert.equal(now(), null);
        await child('kept_after_restore', 'undo', String(rows()[0]?.['card_id']));
        assert.deepEqual([now(), rows()[0]?.['state']], ['old', 'undo']);
        await kept.resume();
        assert.deepEqual([now(), rows()[0]?.['state'], rows()[0]?.['why']], ['old', 'undone', null]);
      }),
    ]),
  );
});

test('kept.killed_between_names: a file that a kill left with both names gets one, and it can be changed', async (t) => {
  const between = async (t: TestContext) => {
    const x = await killed(t, 'move_after_name', 'old', 'move');
    const names = () => readdirSync(dirname(x.file)).sort();
    assert.deepEqual(names(), ['a.txt', 'a.txt.moved']);
    return { ...x, names, moved: `${x.file}.moved` };
  };
  const undo = async ({ s, kept, rows }: Awaited<ReturnType<typeof killed>>): Promise<void> => {
    s.store.tx((tx) => kept.undo(tx, String(rows()[0]?.['card_id']), false));
    await kept.resume();
  };
  await t.test('and goes back with Undo', async (t) => {
    const x = await between(t);
    await x.kept.resume();
    assert.deepEqual([x.names(), x.rows()[0]?.['state']], [['a.txt.moved'], 'written']);
    assert.equal(lstatSync(x.moved).nlink, 1);
    const now = await present(x.moved);
    assert.equal(now?.sha256, digest('old'), 'nobody refuses it for a second name');
    await undo(x);
    assert.deepEqual([x.names(), x.now(), x.rows()[0]?.['state']], [['a.txt'], 'old', 'undone']);
  });
  await t.test('also when the kill came on the way back', async (t) => {
    const x = await killed(t, null, 'old', 'move');
    await x.child('move_after_name', 'undo', String(x.rows()[0]?.['card_id']));
    assert.equal(lstatSync(x.file).nlink, 2);
    await x.kept.resume();
    assert.deepEqual(readdirSync(dirname(x.file)), ['a.txt']);
    assert.deepEqual([x.now(), x.rows()[0]?.['state'], x.rows()[0]?.['why']], ['old', 'undone', null]);
  });
  await t.test(
    'but another file at the old name is not touched, though its bytes are the same',
    async (t) => {
      const x = await between(t);
      rmSync(x.file);
      writeFileSync(x.file, 'old');
      await x.kept.resume();
      assert.deepEqual([x.names(), x.rows()[0]?.['state']], [['a.txt', 'a.txt.moved'], 'crossed']);
      await undo(x);
      assert.deepEqual([x.names(), x.rows()[0]?.['why']], [['a.txt', 'a.txt.moved'], 'taken']);
    },
  );
});

const numberOf = (path: string): string => {
  const { dev, ino } = lstatSync(path, { bigint: true });
  return `${dev}/${ino}`;
};
/** Things of the owner that by their names could be such a copy: a file, and a folder with something in it. */
function lookalikes(folder: string, stem: string): string[] {
  const names = [1, 2].map((n) => `.${stem}.0000000${n}-0000-4000-8000-000000000000.copy`);
  const [file = '', inside = ''] = names;
  writeFileSync(join(folder, file), 'theirs');
  mkdirSync(join(folder, inside));
  writeFileSync(join(folder, inside, 'own.txt'), 'theirs, too');
  return names;
}
const areWhole = (folder: string, [file = '', inside = '']: string[]): void =>
  assert.deepEqual(
    [textOf(join(folder, file)), textOf(join(folder, inside, 'own.txt'))],
    ['theirs', 'theirs, too'],
  );

test('kept.killed_copy: what a kill leaves of a copy to another disk goes by what stands in the row, and nothing else', async (t) => {
  const x = await killed(t, 'move_before_name', 'old', 'across');
  const folder = dirname(x.file);
  const hidden = readdirSync(folder).filter((name) => name !== 'a.txt');
  assert.equal(hidden.length, 1);
  assert.match(hidden[0] ?? '', /^\.a\.txt\.moved\..*\.copy$/);
  const at = join(folder, hidden[0] ?? '');
  assert.deepEqual(JSON.parse(String(x.rows()[0]?.['temporary'])), {
    folder: at,
    ...{ number: numberOf(at), copy: numberOf(join(at, 'copy')) },
  });
  // A save of the owner can wait under such a name, and this copy is of another file.
  const others = [(hidden[0] ?? '').replace(/copy$/, 'new'), (hidden[0] ?? '').replace('a.txt', 'b.txt')];
  for (const name of others) writeFileSync(join(folder, name), 'theirs');
  // These have the very form of ours, for the same place.
  const alike = lookalikes(folder, 'a.txt.moved');
  await x.kept.resume();
  assert.deepEqual(readdirSync(folder).sort(), [...others, ...alike, 'a.txt'].sort());
  areWhole(folder, alike);
  assert.deepEqual([x.now(), x.rows()], ['old', []]);
});

test('kept.killed_copy: only what is still the very copy that the row names goes', async (t) => {
  const NAME = '.a.txt.00000003-0000-4000-8000-000000000000.copy';
  /** What is there at the next start, and what of it stays. What is ours goes, and all else is the owner's. */
  const cases: [string, (at: string, away: string) => string, string | null][] = [
    ['a whole copy', (at) => begun(at, 'old', true).note(), null],
    ['our folder with nothing in it yet', (at) => begun(at, null).note(), null],
    ['a file in our folder before any copy was noted', (at) => begun(at, 'theirs').note(), 'copy'],
    [
      'a folder in our folder before any copy was noted',
      (at) => {
        const { note } = begun(at, null);
        mkdirSync(join(at, 'copy'));
        writeFileSync(join(at, 'copy/own.txt'), 'theirs');
        return note();
      },
      'copy/own.txt',
    ],
    [
      'another file in the place of the copy',
      (at, away) => {
        const { note } = begun(at, 'old', true);
        renameSync(join(at, 'copy'), join(away, 'copy'));
        writeFileSync(join(at, 'copy'), 'theirs');
        return note();
      },
      'copy',
    ],
    [
      'another folder in the place of ours',
      (at, away) => {
        const { note } = begun(at, 'half of it');
        renameSync(at, join(away, 'ours'));
        mkdirSync(at);
        writeFileSync(join(at, 'copy'), 'theirs');
        return note();
      },
      'copy',
    ],
    [
      'a file beside the copy',
      (at) => {
        const { note } = begun(at, 'old', true);
        writeFileSync(join(at, 'own.txt'), 'theirs');
        return note();
      },
      'own.txt',
    ],
    [
      'a path alone, in a row of an earlier build',
      (at) => {
        writeFileSync(at, 'theirs');
        return at;
      },
      '',
    ],
  ];
  for (const [name, left, stays] of cases)
    await t.test(name, async (t) => {
      const x = await killed(t, null, 'old', 'move');
      const folder = dirname(x.file);
      assert.deepEqual([readdirSync(folder), x.rows()[0]?.['temporary']], [['a.txt.moved'], null]);
      const alike = lookalikes(folder, 'a.txt');
      const at = join(folder, NAME);
      const note = left(at, ownerRoot(t));
      x.s.store.tx((tx) => {
        x.kept.undo(tx, String(x.rows()[0]?.['card_id']), false);
        tx.prepare('UPDATE kept_files SET temporary = ?').run([note]);
      });
      await x.kept.resume();
      const own = stays === null ? [] : [NAME];
      assert.deepEqual(readdirSync(folder).sort(), [...alike, ...own, 'a.txt'].sort());
      if (stays !== null) assert.equal(textOf(join(at, stays)), 'theirs');
      if (stays === 'own.txt') assert.deepEqual(readdirSync(at), ['own.txt'], 'and the copy is gone');
      areWhole(folder, alike);
      assert.deepEqual(
        [x.now(), x.rows()[0]?.['state'], x.rows()[0]?.['temporary']],
        ['old', 'undone', null],
      );
    });
});
/** A copy as a kill leaves it, and what the row then says of it. */
function begun(folder: string, holds: string | null, isWhole = false): { note: () => string } {
  let last = '';
  const own = OwnCopy.make({ folder, notes: (said) => void (last = said) });
  if (holds !== null) writeFileSync(own.path, holds);
  if (isWhole) own.noteCopy();
  return { note: () => last };
}

test('kept.killed_and_made_again: a new thing of the old name does not end Undo of the Trash', async (t) => {
  for (const [name, makes, state, why] of [
    // A file is not put in the place of a new file, and the notice says so.
    ['a file', (at: string) => writeFileSync(at, 'a new one'), 'left', 'taken'],
    ['the same bytes', (at: string) => writeFileSync(at, 'old'), undefined, undefined],
  ] as const)
    await t.test(name, async (t) => {
      const { s, kept, rows, file } = await killed(t, 'kept_after_place', 'old', 'trash');
      makes(file);
      await kept.resume();
      assert.deepEqual(
        rows().map((r) => r['state']),
        state === undefined ? [] : ['written'],
      );
      if (state === undefined) return;
      assert.equal(readdirSync(keptIn(s.dir.root)).length, 1, 'the copy is there');
      s.store.tx((tx) => kept.undo(tx, String(rows()[0]?.['card_id']), false));
      await kept.resume();
      assert.deepEqual([rows()[0]?.['state'], rows()[0]?.['why']], [state, why]);
      assert.equal(textOf(file), 'a new one');
    });
  await t.test('but one that was changed before it went there was never trashed', async (t) => {
    const { kept, rows, now, file } = await killed(t, 'kept_after_row', 'old', 'trash');
    writeFileSync(file, 'changed by the owner');
    await kept.resume();
    assert.deepEqual([rows(), now()], [[], 'changed by the owner']);
  });
});
