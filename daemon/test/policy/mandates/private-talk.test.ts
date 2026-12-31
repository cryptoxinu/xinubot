import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MandateOffer, MandatesAnswer } from '@xinu/proto';
import { Visibility } from '../../../src/gateway/private.ts';
import type { StoredMandates } from '../../../src/policy/mandates/index.ts';
import type { OpenedStore } from '../../../src/store/index.ts';
import { DAY, mandateLab } from '../../support/mandate-lab.ts';
import type { Signer } from '../../support/signer.ts';

const SECRET = 'Answers Sam about the surprise.';

/** A mandate that the owner signed on the phone, in a talk that the phone alone sees and that they put away since. */
async function start(t: TestContext) {
  const lab = await mandateLab(t);
  const { p, devices } = lab;
  const mac = devices.enrol(p.phone, 'A Mac');
  devices.signIn(mac);
  const own = p.thread();
  p.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([p.phone.deviceId, own]));
  const seenBy = (by: Signer): Promise<MandatesAnswer> => p.route('GET /mandates', {}, p.context(by));

  const w = await p.atWork({ thread: own });
  const { pendingId } = p.tx((x) =>
    lab.m.propose(
      x,
      {
        ...{ bot: 'primary', space: 'work', purpose: SECRET, add: [lab.thread('th-9')] },
        notAfter: p.clock.now() + 9 * DAY,
      },
      {
        ...{ bot: 'primary', runId: w.ctx.run.id, threadId: own, source: 'It asked in a chat' },
        labels: p.labels.read(own).labels,
      },
    ),
  );
  assert.deepEqual((await seenBy(mac)).waiting, []);
  const offer: MandateOffer | undefined = (await seenBy(p.phone)).waiting.find(
    (x) => x.pendingId === pendingId,
  );
  const [done] = await lab.confirm(lab.sign(offer ?? assert.fail('it waits on the phone')));
  const id = done?.mandateId ?? assert.fail('nothing was signed');
  await w.end();
  p.tx((x) => x.prepare('UPDATE threads SET archived_at = 1 WHERE id = ?').run([own]));

  const store = (): OpenedStore => p.f.store ?? assert.fail('it has not begun');
  return {
    ...{ lab, p, mac, id, seenBy },
    /** The talks that one device alone sees and that are not put away. */
    talks: () =>
      p.read((r) =>
        r
          .prepare(
            'SELECT id, title, private_to FROM threads WHERE private_to IS NOT NULL AND archived_at IS NULL',
          )
          .all([]),
      ),
    /** The cards with these words that stand in a talk which is not put away: the kind, for whom, and the state. */
    told: (words: string): unknown[][] =>
      p
        .read((r) =>
          r
            .prepare(
              `SELECT c.kind, h.private_to, c.state FROM cards c JOIN threads h ON h.id = c.thread_id
               WHERE h.archived_at IS NULL AND instr(c.body, ?) > 0 ORDER BY c.rowid`,
            )
            .all([words]),
        )
        .map((c) => [c['kind'], c['private_to'], c['state']]),
    heard: (by: Signer): string =>
      JSON.stringify(
        p.read((r) => {
          const seen = new Visibility(r, by.deviceId);
          return store()
            .readEvents({ after: 0, limit: 100_000 })
            .filter((e) => seen.event(e));
        }),
      ),
    upkeep: (): void => p.tx((x) => (lab.m as StoredMandates).upkeep(x)),
  };
}

test('mandate.private_talk: with its talk put away, what is due and its end are told in a new one of the same device', async (t) => {
  const { lab, p, mac, id, seenBy, talks, told, heard, upkeep } = await start(t);
  const phone = p.phone.deviceId;
  const shared = await lab.made({ purpose: 'Open to all.', notAfter: p.clock.now() + 9 * DAY });
  assert.deepEqual(talks(), []);
  p.clock.set(3 * DAY);
  upkeep();
  assert.deepEqual(told(SECRET), [['mandate', phone, 'open']], 'it is offered again on the phone');
  const [talk, ...more] = talks();
  assert.deepEqual([talk?.['title'], talk?.['private_to'], more], ['Notices', phone, []]);
  assert.deepEqual(
    (await seenBy(mac)).waiting.map((x) => x.sheet.mandateId),
    [shared],
  );

  p.clock.set(7 * DAY);
  upkeep();
  assert.deepEqual([lab.view(id).why, lab.view(shared).why], ['time', 'time']);
  // The sheet of before was drawn over a revision that has passed, so it lapses, and one is offered over that of now.
  const steps = (whose: string | null): unknown[][] => [
    ['mandate', whose, 'superseded'],
    ['notice', whose, 'open'],
    ['mandate', whose, 'open'],
  ];
  assert.deepEqual(told(SECRET), steps(phone));
  assert.deepEqual(told('Open to all.'), steps(null), 'of the other one every device hears the same');
  assert.deepEqual(
    (await seenBy(p.phone)).waiting.map((x) => x.sheet.mandateId).toSorted(),
    [id, shared].toSorted(),
    'each waits once',
  );
  assert.deepEqual(talks(), [talk], 'one talk is enough for all of it');
  assert.ok(heard(p.phone).includes(SECRET));
  assert.equal(heard(mac).includes(SECRET), false);
});

test('mandate.private_talk: more money is offered there too, once', async (t) => {
  const { lab, p, id, talks, told } = await start(t);
  const offer = (): void => p.tx((x) => (lab.m as StoredMandates).offerMore(x, id, 'mandate_day'));
  offer();
  offer();
  assert.deepEqual(told(SECRET), [['mandate', p.phone.deviceId, 'open']]);
  assert.equal(talks().length, 1);
});

test('mandate.private_talk: for a device that was removed no talk opens, and no other device is told', async (t) => {
  const { lab, p, mac, id, talks, told, heard, upkeep } = await start(t);
  p.tx((x) => x.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([p.phone.deviceId]));
  p.clock.set(10 * DAY);
  upkeep();
  assert.equal(lab.view(id).why, 'time');
  assert.deepEqual([talks(), told(SECRET)], [[], []]);
  assert.equal(heard(mac).includes(SECRET), false);
});
