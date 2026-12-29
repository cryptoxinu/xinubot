import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MandateDraft, MandatesAnswer } from '@xinu/proto';
import { Visibility } from '../../../src/gateway/private.ts';
import { shownTo } from '../../../src/memory/purge/shown.ts';
import type { OpenedStore } from '../../../src/store/index.ts';
import { DAY, mandateLab } from '../../support/mandate-lab.ts';
import type { Signer } from '../../support/signer.ts';

const RING = 'Finds the ring.';
const NEWS = 'Files the news.';

/** A phone with a private talk and a shared one, and a Mac that sees the shared one alone. */
async function start(t: TestContext) {
  const lab = await mandateLab(t);
  const { p, devices } = lab;
  const mac = devices.enrol(p.phone, 'A Mac');
  devices.signIn(mac);
  const [open, own] = [p.thread(), p.thread()];
  const hides = (): void =>
    p.tx(
      (x) => void x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([p.phone.deviceId, own]),
    );
  const ofPhone = (id: string): void =>
    p.tx(
      (x) => void x.prepare('UPDATE mandates SET private_to = ? WHERE id = ?').run([p.phone.deviceId, id]),
    );
  const all = (by: Signer): Promise<MandatesAnswer> => p.route('GET /mandates', {}, p.context(by));
  const policy = (by: Signer): Promise<Record<'grants' | 'denials', JsonObject[]>> =>
    p.route('GET /policy', {}, p.context(by));
  return {
    ...{ lab, p, mac, open, own, hides, ofPhone, policy },
    all,
    /** What a run at work asks for, and the phone signs. */
    asked: async (w: Awaited<ReturnType<typeof p.atWork>>, draft: Partial<MandateDraft>): Promise<string> => {
      const { id: runId, threadId } = w.ctx.run;
      const { pendingId } = p.tx((x) =>
        lab.m.propose(
          x,
          { bot: 'primary', space: 'work', add: [lab.thread('th-1')], ...draft },
          {
            ...{ bot: 'primary', runId, threadId, source: 'It asked in a chat' },
            labels: p.labels.read(threadId).labels,
          },
        ),
      );
      const offer = (await all(p.phone)).waiting.find((x) => x.pendingId === pendingId);
      const [done] = await lab.confirm(lab.sign(offer ?? assert.fail('it does not wait')));
      return done?.mandateId ?? assert.fail('nothing was signed');
    },
    /** As an older version had it, which kept for nobody whose a mandate is. */
    forgets: (): void => p.tx((x) => void x.prepare('UPDATE mandates SET private_to = NULL').run([])),
    /** Of each card of this kind with these words: for whom it is. Null: for all. */
    cards: (words: string, state = '%'): unknown[] =>
      p
        .read((r) =>
          r
            .prepare(
              `SELECT h.private_to AS whose FROM cards c JOIN threads h ON h.id = c.thread_id
               WHERE c.kind = 'mandate' AND instr(c.body, ?) > 0 AND c.state LIKE ? ORDER BY c.rowid`,
            )
            .all([words, state]),
        )
        .map((c) => c['whose']),
    /** As the first start after the update has it, and each later look at the clock. */
    first: (): void =>
      p.tx((x) => {
        x.prepare(
          `INSERT INTO meta (key, value, created_at) VALUES ('mandates_first_look', 'whose', 0)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        ).run([]);
        (lab.m as unknown as { upkeep(t: unknown): void }).upkeep(x);
      }),
    upkeep: (): void => p.tx((x) => (lab.m as unknown as { upkeep(t: unknown): void }).upkeep(x)),
  };
}

for (const isMineFirst of [true, false])
  test(`apart.renewal: a card from before the update offers private work on its own device alone (${isMineFirst ? 'the private' : 'the shared'} one is due first)`, async (t) => {
    const { lab, p, mac, own, hides, asked, forgets, all, cards, first, upkeep } = await start(t);
    hides();
    const at = (days: number): number => p.clock.now() + days * DAY;
    const w = await p.atWork({ thread: own });
    const balance = { modelDayMicro: 1_000_000, modelMonthMicro: 5_000_000 };
    const mine = await asked(w, { purpose: RING, balance, notAfter: at(isMineFirst ? 5 : 9) });
    await w.end();
    const shared = await lab.made({ purpose: NEWS, notAfter: at(isMineFirst ? 9 : 5) });
    forgets();
    upkeep();
    p.tx((x) => (lab.m as unknown as { offerMore(...a: unknown[]): void }).offerMore(x, mine, 'mandate_day'));
    p.clock.set(3 * DAY);
    upkeep();
    assert.ok(cards(RING, 'open').length > 0 && cards(RING, 'open').every((x) => x === null), 'as it was');

    first();
    assert.deepEqual(cards(RING, 'open'), [p.phone.deviceId]);
    assert.deepEqual(cards(NEWS, 'open'), [null]);
    assert.ok(!cards(RING).includes(null), 'nor is it read on one that is closed');
    const waiting = async (by: Signer): Promise<unknown[]> =>
      (await all(by)).waiting.map((x) => x.sheet.purpose).toSorted();
    assert.deepEqual([await waiting(p.phone), await waiting(mac)], [[NEWS, RING], [NEWS]]);

    const count = cards('', 'open').length;
    upkeep();
    assert.equal(cards('', 'open').length, count, 'and that was all');
    assert.deepEqual([lab.view(mine).state, lab.view(shared).state], ['in_force', 'in_force']);
  });

test('apart.first_look: a mandate of before is for whom its work is, also where the run was in a shared talk', async (t) => {
  const { lab, p, mac, open, own, hides, asked, forgets, all, first } = await start(t);
  hides();
  const above = await p.atWork({ thread: own });
  const w = await p.atWork({ thread: open });
  p.tx(
    (x) =>
      void x
        .prepare('UPDATE runs SET parent_id = ?, root_id = ? WHERE id = ?')
        .run([...[above.ctx.run.id, above.ctx.run.id, w.ctx.run.id]]),
  );
  await asked(w, { purpose: RING });
  await lab.made({ purpose: NEWS });
  // The column came with 0147, which went by the talk of the run alone.
  forgets();
  first();
  const purposes = async (by: Signer): Promise<string[]> =>
    (await all(by)).mandates.map((m) => m.purpose).toSorted();
  assert.deepEqual([await purposes(p.phone), await purposes(mac)], [[NEWS, RING], [NEWS]]);
});

test('apart.first_terms: "From now on" that was said in a private talk ends for all others, and is offered there again', async (t) => {
  const { lab, p, mac, open, own, hides, all, cards, first } = await start(t);
  const [there, talk] = [await p.atWork({ thread: own }), await p.atWork({ thread: open })];
  for (const [w, name] of [
    [there, 'th-3'],
    [talk, 'th-4'],
  ] as const) {
    const { action } = await p.propose(w.ctx, lab.replyIn(name));
    p.decide(action?.id ?? assert.fail('it did not ask'), 'always');
  }
  const answers = async (name: string): Promise<string[]> => [
    await lab.answer(there, lab.replyIn(name, 'Another')),
    await lab.answer(talk, lab.replyIn(name, 'Another')),
  ];
  assert.deepEqual(
    [await answers('th-3'), await answers('th-4')],
    [
      ['allow', 'allow'],
      ['allow', 'allow'],
    ],
  );
  assert.equal((await all(mac)).mandates.length, 1, 'one sheet for both talks, as an older version made it');

  hides();
  first();
  assert.deepEqual(
    [await answers('th-3'), await answers('th-4')],
    [
      ['ask', 'ask'],
      ['allow', 'allow'],
    ],
  );
  assert.doesNotMatch(JSON.stringify((await all(mac)).mandates), /th-3/);
  assert.deepEqual([cards('th-3', 'open'), (await all(mac)).waiting], [[p.phone.deviceId], []]);
  const [offer] = (await all(p.phone)).waiting;
  await lab.confirm(lab.sign(offer ?? assert.fail('it is not offered')));
  assert.deepEqual(await answers('th-3'), ['allow', 'ask'], 'signed again it holds in its own talk');
  first();
  assert.deepEqual(await answers('th-3'), ['allow', 'ask'], 'and a second look finds nothing');
});

test('apart.list: another device is told that something is allowed there, and no more, and can end all of it', async (t) => {
  const { lab, p, mac, open, own, hides, ofPhone, policy } = await start(t);
  hides();
  const id = await lab.made({ purpose: RING, add: [lab.thread('th-1'), lab.thread('th-2')] });
  const shared = await lab.made({ purpose: NEWS });
  const { seq: before } = p.read((r) => r.prepare('SELECT max(seq) AS seq FROM events').get([])) as {
    seq: number;
  };
  ofPhone(id);
  const refusals = [];
  for (const [thread, name] of [
    [own, 'th-8'],
    [open, 'th-9'],
  ] as const) {
    const w = await p.atWork({ thread });
    const { action } = await p.propose(w.ctx, lab.replyIn(name));
    p.decide(action?.id ?? assert.fail('it did not ask'), 'never');
    refusals.push(action?.id);
  }
  const [mine, theirs] = [await policy(p.phone), await policy(mac)];
  assert.equal(mine.grants.length, 3);
  assert.deepEqual(
    [mine.denials.map((d) => d['id']), theirs.denials.map((d) => d['id'])],
    [refusals, refusals.slice(1)],
  );
  const hidden = theirs.grants.filter((g) => g['words'] !== undefined);
  assert.equal(theirs.grants.length, 2, 'one line for it, however much it allows');
  assert.deepEqual(hidden, [
    {
      ...{ id: hidden[0]?.['id'], state: 'in_force', counts: true },
      words: 'A permission for work of a talk that is only on another device.',
    },
  ]);

  const grantId = hidden[0]?.['id'];
  assert.ok(typeof grantId === 'string');
  await p.route(
    'POST /grants/{id}/revoke',
    {
      ...{ params: { id: grantId }, body: { clientOpId: 'mac-000000000001' } },
    },
    p.context(mac),
  );
  assert.deepEqual([lab.view(shared).state, (await policy(mac)).grants.length], ['in_force', 1]);
  assert.equal(
    p.read((r) => r.prepare('SELECT state FROM mandates WHERE id = ?').get([id]))?.['state'],
    'stopped',
  );
  assert.equal((await policy(p.phone)).grants.length, 1, 'both terms ended');
  const heard = (by: Signer): string =>
    JSON.stringify(
      p.read((r) => {
        const seen = new Visibility(r, by.deviceId);
        const store: OpenedStore = p.f.store ?? assert.fail('it has not begun');
        return store.readEvents({ after: before, limit: 100_000 }).filter((e) => seen.event(e));
      }),
    );
  assert.match(heard(p.phone), new RegExp(grantId));
  assert.doesNotMatch(heard(mac), new RegExp(`${grantId}|${id}`));
});

test('apart.purge: the search before a purge names no permission of another device’s talk', async (t) => {
  const { lab, p, mac, hides, ofPhone } = await start(t);
  hides();
  const [mine, shared] = [await lab.made({ purpose: RING }), await lab.made({ purpose: NEWS })];
  ofPhone(mine);
  const of = (id: string): string[] =>
    p.read((r) => [
      id,
      ...r
        .prepare('SELECT id FROM grants WHERE mandate_id = ?')
        .all([id])
        .map((g) => String(g['id'])),
      ...r
        .prepare('SELECT id FROM mandate_drafts WHERE mandate_id = ?')
        .all([id])
        .map((d) => `mdr:${String(d['id'])}`),
    ]);
  const known = [...of(mine), ...of(shared)];
  assert.equal(known.length, 6);
  // Even the device that sees both talks hears nothing of an unknown kind.
  const refs = [...known, 'xyz_1'];
  const store = null as never;
  const seenBy = ({ deviceId }: Signer): string[] =>
    p.read((r) =>
      refs.filter(shownTo(r, { store, root: '', deviceId, now: 0, digest: () => '', kept: new Set() })),
    );
  assert.deepEqual([seenBy(mac), seenBy(p.phone)], [of(shared), known]);
});
