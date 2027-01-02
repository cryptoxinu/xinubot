import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sameInternet } from '../../support/mail-daemon.ts';
import { pipelineDaemon } from '../../support/pipeline-daemon.ts';

const DANA = 'dana@firm.example';
const MAIL_POLL_MS = 60_000;

/** The daemon dies at this point while a mail is on its way into the pipeline, and the next one ends what it began. */
export async function killedAt(t: TestContext, point: string): Promise<void> {
  const x = await pipelineDaemon(t, {
    clockOff: -MAIL_POLL_MS,
    people: [{ name: 'Dana Reed', address: DANA, audience: 'investor' }],
  });
  const { d } = x;
  const line = 'Please send us the deck';
  x.reads = () => ({ next_step: 'send us the deck', asks_owner: line });
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder);
  const env = sameInternet(x.web, folder);
  await d.phone.snapshot();
  // Let one poll interval pass while the daemon is down. The child must find the mail on its first look,
  // leaving time for the two-minute catch-up after a crash at the start of the occurrence.
  await d.stop();
  d.later(MAIL_POLL_MS);
  const [watch] = d.rows("SELECT next_at FROM watches WHERE automation = 'investor-mail'");
  const next = watch?.['next_at'];
  assert.ok(typeof next === 'number' && next <= Date.now(), 'the mail watch is due at restart');
  x.mail({ from: `Dana Reed <${DANA}>`, subject: 'The deck', text: `${line}.` });
  const running = await d.asProcess({ ...env, XINU_FAULT: `${point}:1` });
  assert.equal((await running.ended).signal, 'SIGKILL');
  if (point === 'after_occ_start') {
    const started = d.rows(
      `SELECT id FROM occurrences WHERE automation = 'investor-mail'
       AND state = 'due' AND started_at IS NOT NULL AND run_id IS NULL`,
    );
    assert.equal(started.length, 1, 'the occurrence was claimed before its run began');
  }
  const again = await d.asProcess(env);
  const cards = (): number => {
    const told = d.phone.applied() as unknown as { payload: { card?: { id: string; kind: string } } }[];
    const all = told.flatMap(({ payload: { card } }) => (card?.kind === 'digest' ? [card.id] : []));
    return new Set(all).size;
  };
  // Allow 30 seconds beyond catch-up for delivery, leaving room for startup and shutdown in the test.
  const end = performance.now() + 150_000;
  while (cards() === 0 && performance.now() < end) await d.phone.sync();
  again.child.kill('SIGTERM');
  assert.equal((await again.ended).code, 0);
  assert.equal(cards(), 1, 'the phone received one digest');
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'digest'").length, 1);
  const rows = d.rows("SELECT id, data FROM records WHERE collection = 'pipeline'");
  assert.equal(rows.length, 1);
  assert.equal((JSON.parse(String(rows[0]?.['data'])) as JsonObject)['next_step'], 'send us the deck');
  assert.deepEqual(
    d.rows('SELECT state FROM extracted_items').map((r) => r['state']),
    ['done'],
  );
}
