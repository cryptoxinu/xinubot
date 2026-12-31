import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type {
  JsonObject,
  MandateChangeAnswer,
  MandateDraft,
  MandateOffer,
  MandatesAnswer,
} from '@xinu/proto';
import type { RunContext } from '../../../src/engine/types.ts';
import { Visibility } from '../../../src/gateway/private.ts';
import { endLeft } from '../../../src/scheduler/left-behind.ts';
import type { Versions } from '../../../src/scheduler/versions.ts';
import type { OpenedStore } from '../../../src/store/index.ts';
import { DAY, mandateLab, reserve } from '../../support/mandate-lab.ts';
import type { Signer } from '../../support/signer.ts';

const DOLLAR = 1_000_000;
const NO_ONE = { code: 'not_found' };

/** A phone with a private talk and a shared one, and a Mac that sees the shared one alone. */
async function start(t: TestContext) {
  const lab = await mandateLab(t);
  const { p, devices } = lab;
  const mac = devices.enrol(p.phone, 'A Mac');
  devices.signIn(mac);
  const [open, own] = [p.thread(), p.thread()];
  p.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([p.phone.deviceId, own]));
  const store = (): OpenedStore => p.f.store ?? assert.fail('it has not begun');
  const ask = (w: { ctx: RunContext }, draft: Partial<MandateDraft>): { pendingId: string; cardId: string } =>
    p.tx((x) =>
      lab.m.propose(
        x,
        { bot: 'primary', space: 'work', ...draft },
        {
          ...{
            bot: 'primary',
            runId: w.ctx.run.id,
            threadId: w.ctx.run.threadId,
            source: 'It asked in a chat',
          },
          labels: p.labels.read(w.ctx.run.threadId).labels,
        },
      ),
    );
  const all = (by: Signer): Promise<MandatesAnswer> => p.route('GET /mandates', {}, p.context(by));
  const waits = async (id: string): Promise<MandateOffer> =>
    (await all(p.phone)).waiting.find((x) => x.pendingId === id) ?? assert.fail('it does not wait');
  return {
    ...{ lab, p, mac, open, own, ask, all, waits },
    /** One that the private talk has asked for and the phone has signed. */
    made: async (draft: Partial<MandateDraft> = {}): Promise<string> => {
      const w = await p.atWork({ thread: own });
      const { pendingId } = ask(w, { purpose: 'Finds the ring.', add: [lab.thread('th-1')], ...draft });
      const [done] = await lab.confirm(lab.sign(await waits(pendingId)));
      await w.end();
      return done?.mandateId ?? assert.fail('nothing was signed');
    },
    /** For whom the cards of this kind with these words stand, the oldest first. Null: for all. */
    cards: (kind: string, words = '', state = '%'): unknown[] =>
      p
        .read((r) =>
          r
            .prepare(
              `SELECT h.private_to FROM cards c JOIN threads h ON h.id = c.thread_id
               WHERE c.kind = ? AND instr(c.body, ?) > 0 AND c.state LIKE ? ORDER BY c.rowid`,
            )
            .all([kind, words, state]),
        )
        .map((c) => c['private_to']),
    heard: (by: Signer): string =>
      JSON.stringify(
        p.read((r) => {
          const seen = new Visibility(r, by.deviceId);
          return store()
            .readEvents({ after: 0, limit: 100_000 })
            .filter((e) => seen.event(e));
        }),
      ),
    upkeep: (): void => p.tx((x) => (lab.m as unknown as { upkeep(t: unknown): void }).upkeep(x)),
  };
}

test('mandate.private: what a private talk has asked for is seen, changed and ended on its device alone', async (t) => {
  const { lab, p, mac, own, ask, all, waits, heard } = await start(t);
  const w = await p.atWork({ thread: own });
  const { pendingId } = ask(w, { purpose: 'Finds the ring.', add: [lab.thread('th-1')] });
  const offer = await waits(pendingId);
  assert.deepEqual((await all(mac)).waiting, []);
  const by = p.context(mac);
  const edit = {
    clientOpId: 'mac-000000000001',
    draft: { pendingId, bot: 'primary', space: 'work', awayDays: 1 },
  };
  await assert.rejects(p.route('POST /mandates/pending', { body: edit }, by), NO_ONE);
  const signed = { clientOpId: 'mac-000000000002', selections: [lab.sign(offer, { by: mac })] };
  await assert.rejects(p.route('POST /mandates/confirm', { body: signed }, by), NO_ONE);

  const [done] = await lab.confirm(lab.sign(offer));
  const id = done?.mandateId ?? assert.fail('nothing was signed');
  assert.deepEqual(
    [(await all(p.phone)).mandates.map((m) => m.purpose), (await all(mac)).mandates],
    [['Finds the ring.'], []],
  );
  const end = { params: { id }, body: { clientOpId: 'mac-000000000003' } };
  await assert.rejects(p.route('POST /mandates/{id}/stop', end, by), NO_ONE);
  const less = { params: { id }, body: { clientOpId: 'mac-000000000004', baseRevision: 1, awayDays: 1 } };
  await assert.rejects(p.route('POST /mandates/{id}/shrink', less, by), NO_ONE);

  const grants = async (s: Signer): Promise<JsonObject[]> =>
    (await p.route<{ grants: JsonObject[] }>('GET /policy', {}, p.context(s))).grants;
  const [mine, theirs] = [await grants(p.phone), await grants(mac)];
  assert.ok(mine[0]?.['body'] !== undefined);
  assert.deepEqual(
    [theirs.length, theirs[0]?.['body']],
    [1, undefined],
    'it can end the term, and reads nothing',
  );
  assert.match(JSON.stringify(theirs[0]?.['words']), /only on another device/);
  assert.match(heard(p.phone), new RegExp(id));
  assert.doesNotMatch(heard(mac), new RegExp(`${id}|the ring`));
  assert.equal((await p.route<MandateChangeAnswer>('POST /mandates/{id}/stop', end)).state, 'stopped');
});

test('mandate.private: its end, what is due and more money are told of in a talk of its device', async (t) => {
  const { lab, p, made, cards, upkeep } = await start(t);
  const phone = p.phone.deviceId;
  const until = p.clock.now() + 9 * DAY;
  const id = await made({ notAfter: until, balance: { modelDayMicro: DOLLAR, modelMonthMicro: 5 * DOLLAR } });
  const shared = await lab.made({ purpose: 'Files the news.', notAfter: until });
  const before = cards('mandate').length;
  const w = await lab.bound(id);
  assert.equal(reserve(w.ctx, 2 * DOLLAR).ok, false);
  p.tx((x) => (lab.m as unknown as { offerMore(...a: unknown[]): void }).offerMore(x, id, 'mandate_day'));
  assert.deepEqual([...new Set(cards('mandate').slice(before))], [phone], 'twice as much is offered there');

  const more = cards('mandate').length;
  p.clock.set(3 * DAY);
  upkeep();
  const due = cards('mandate').slice(more);
  assert.equal(due.length, 2, 'each audience has a card of its own');
  assert.deepEqual(new Set(due), new Set([null, phone]));
  assert.deepEqual(
    [cards('mandate', 'the ring').every((x) => x === phone), cards('mandate', 'the news').includes(null)],
    [true, true],
  );
  p.clock.set(7 * DAY);
  upkeep();
  assert.deepEqual([lab.view(id).why, lab.view(shared).why], ['time', 'time']);
  assert.deepEqual(cards('notice', 'the ring'), [phone]);
  assert.deepEqual(cards('notice', 'the news'), [null]);
});

test('mandate.private: "From now on" in a private talk holds there, and what is shared holds in both', async (t) => {
  const { lab, p, mac, own, open, all } = await start(t);
  const w = await p.atWork({ thread: own });
  const always = async (at: typeof w, name: string): Promise<void> => {
    const { action } = await p.propose(at.ctx, lab.replyIn(name));
    p.decide(action?.id ?? assert.fail('it did not ask'), 'always');
  };
  await always(w, 'th-3');
  const talk = await p.atWork({ thread: open });
  const answers = async (name: string): Promise<string[]> => [
    await lab.answer(w, lab.replyIn(name, 'Another')),
    await lab.answer(talk, lab.replyIn(name, 'Another')),
  ];
  assert.deepEqual(await answers('th-3'), ['allow', 'ask']);
  assert.deepEqual((await all(mac)).mandates, []);
  await always(talk, 'th-4');
  assert.deepEqual(await answers('th-4'), ['allow', 'allow']);
  assert.deepEqual([(await all(mac)).mandates.length, (await all(p.phone)).mandates.length], [1, 2]);
});

test('mandate.private: a private talk that changes a shared one makes one of its own, and no shared talk finds or takes that', async (t) => {
  const { lab, p, mac, own, open, ask, all, waits, cards, made, upkeep, heard } = await start(t);
  const job = { tool: 'fixture_other', operation: 'do' };
  const subject = { kind: 'job', bot: 'primary', name: 'news' } as const;
  const id = await lab.made({
    purpose: 'Files the news.',
    add: [{ ...job, subject }],
    notAfter: p.clock.now() + 5 * DAY,
  });
  upkeep();
  assert.deepEqual(cards('mandate'), [null], 'it is due for a new signature');
  const other = await made({ purpose: 'Buys the ring.' });
  // One that has ended: a talk has one run at work, and which mandate fits does not hang on it.
  const choose = (threadId: string) =>
    p.tx((x) => {
      const run = p.newId('run');
      x.prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at)
         VALUES (?1, ?1, ?2, 'primary', 'work', 'owner', 'ask', 1, 'succeeded', '', 'native', 0, 0, 0, 0)`,
      ).run([run, threadId]);
      return lab.m.choose(x, { runId: run }, { bot: 'primary', space: 'work', job: 'news', threadId });
    });
  assert.deepEqual(choose(open), { mandateId: id });

  const w = await p.atWork({ thread: own });
  const change = async (purpose: string): Promise<string> => {
    const { pendingId } = ask(w, { mandateId: id, purpose });
    const [done] = await lab.confirm(lab.sign(await waits(pendingId)));
    return done?.mandateId ?? assert.fail('nothing was signed');
  };
  const ring = await change('Files the news of the ring.');
  assert.notEqual(ring, id);
  const purposes = async (by: Signer): Promise<string[]> =>
    (await all(by)).mandates.map((m) => m.purpose).toSorted();
  assert.deepEqual(await purposes(mac), ['Files the news.'], 'the shared one stays as it was signed');
  assert.deepEqual(await purposes(p.phone), [
    'Buys the ring.',
    'Files the news of the ring.',
    'Files the news.',
  ]);
  assert.doesNotMatch(heard(mac), /the ring/);
  assert.deepEqual(cards('mandate', '', 'open'), [null], 'the shared talk still offers the shared one');
  upkeep();
  assert.deepEqual(cards('mandate', '', 'open'), [null, p.phone.deviceId], 'each is due in its own talk');
  assert.deepEqual(choose(open), { mandateId: id }, 'a shared talk takes the shared one');
  assert.deepEqual(choose(own), { mandateId: ring }, 'and the private one its own');
  assert.equal(await change('Files the news of the ring and the box.'), ring, 'which it goes on with');

  const talk = await p.atWork({ thread: open });
  for (const mandateId of [ring, other])
    assert.throws(() => ask(talk, { mandateId, add: [lab.thread('th-9')] }), NO_ONE);
  const wish = { purpose: 'Buys flowers.', add: [lab.thread('th-7')] };
  const [there, here] = [ask(w, wish), ask(talk, wish)];
  assert.notEqual(there.cardId, here.cardId, 'the same wish has a sheet for each audience');
});

test('mandate.private: the end of what a removed device had left ends its mandates, and no shared one', async (t) => {
  const { lab, p, mac, made } = await start(t);
  const [id, shared] = [await made(), await lab.made({ purpose: 'Files the news.' })];
  const stands = (): unknown[] =>
    [id, shared].map((m) =>
      p.read((r) => r.prepare('SELECT state FROM mandates WHERE id = ?').get([m])?.['state']),
    );
  const end = (): void =>
    p.tx((x) => {
      const none = (): never => assert.fail('no automation is there');
      endLeft(
        x,
        { versions: { remove: none } as unknown as Versions, mandates: () => lab.m, cancel: none },
        mac.deviceId,
      );
    });
  end();
  assert.deepEqual(stands(), ['in_force', 'in_force'], 'its device is there');
  p.tx((x) => x.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([p.phone.deviceId]));
  end();
  assert.deepEqual(stands(), ['stopped', 'in_force']);
});
