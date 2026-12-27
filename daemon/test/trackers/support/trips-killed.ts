import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { sameInternet } from '../../support/mail-daemon.ts';
import { booking, tripsDaemon } from '../../support/trips-daemon.ts';

const MAIL_POLL_MS = 60_000;

/** The daemon dies at this point while a booking is on its way into the trips, and the next one ends what it began. */
export async function killedAt(t: TestContext, point: string): Promise<void> {
  const x = await tripsDaemon(t, { clockOff: -MAIL_POLL_MS, only: ['booking-mail'] });
  const { d } = x;
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder);
  const env = sameInternet(x.web, folder);
  const mail = booking(
    {
      ...{ kind: 'flight', provider: 'Blue Air', reference: 'QX7K2M', service: 'BA 212' },
      ...{ start: x.on(5, '21:30', 'America/New_York'), end: x.on(6, '09:20') },
      ...{ startPlace: 'New York (JFK)', endPlace: 'Lisbon (LIS)' },
    },
    'booking@mail.blueair.example',
  );
  await d.phone.snapshot();
  // The first look after restart must find the mail, leaving time for the two-minute catch-up.
  await d.stop();
  d.later(MAIL_POLL_MS);
  const [watch] = d.rows("SELECT next_at FROM watches WHERE automation = 'booking-mail'");
  const next = watch?.['next_at'];
  assert.ok(typeof next === 'number' && next <= Date.now(), 'the mail watch is due at restart');
  x.comes(mail);
  const running = await d.asProcess({ ...env, XINU_FAULT: `${point}:1` });
  assert.equal((await running.ended).signal, 'SIGKILL');
  if (point === 'after_occ_start') {
    const started = d.rows(
      `SELECT id FROM occurrences WHERE automation = 'booking-mail'
       AND state = 'due' AND started_at IS NOT NULL AND run_id IS NULL`,
    );
    assert.equal(started.length, 1, 'the booking was claimed before its run began');
  }
  const again = await d.asProcess(env);
  const cards = (): number => {
    const heard = d.phone.applied() as unknown as { payload: { card?: { id: string; kind: string } } }[];
    const ids = heard.flatMap(({ payload: { card } }) => (card?.kind === 'trip' ? [card.id] : []));
    return new Set(ids).size;
  };
  const end = performance.now() + 150_000;
  while (cards() === 0 && performance.now() < end) await d.phone.sync();
  again.child.kill('SIGTERM');
  assert.equal((await again.ended).code, 0);
  assert.equal(cards(), 1, 'the phone received one trip');
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'trip'").length, 1);
  const rows = d.rows("SELECT data ->> 'reference' AS code FROM records WHERE collection = 'trips'");
  assert.deepEqual(
    rows.map((r) => r['code']),
    ['QX7K2M'],
  );
  assert.deepEqual(
    d.rows('SELECT state FROM extracted_items').map((r) => r['state']),
    ['done'],
  );
}
