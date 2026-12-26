import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sameInternet } from '../support/mail-daemon.ts';
import { pipelineDaemon } from '../support/pipeline-daemon.ts';

const DANA = 'dana@firm.example';

// Nearly all of it is waiting for the real clock of a daemon of its own, so they wait side by side.
describe('a daemon that is killed while the pipeline fills itself', { concurrency: 2 }, () => {
  for (const point of ['tracker_after_row', 'after_occ_start'])
    void test(`pipeline.killed: killed at ${point}, a mail is in the row once and on one card`, async (t) => {
      const x = await pipelineDaemon(t, {
        people: [{ name: 'Dana Reed', address: DANA, audience: 'investor' }],
      });
      const { d } = x;
      const line = 'Please send us the deck';
      x.reads = () => ({ next_step: 'send us the deck', asks_owner: line });
      const folder = join(dirname(d.root), 'authority');
      mkdirSync(folder);
      const env = sameInternet(x.web, folder);
      await d.phone.snapshot();
      const running = await d.asProcess({ ...env, XINU_FAULT: `${point}:1` });
      x.mail({ from: `Dana Reed <${DANA}>`, at: Date.now(), subject: 'The deck', text: `${line}.` });
      assert.equal((await running.ended).signal, 'SIGKILL');
      const again = await d.asProcess(env);
      const cards = (): number => {
        const told = d.phone.applied() as unknown as { payload: { card?: { id: string; kind: string } } }[];
        const all = told.flatMap(({ payload: { card } }) => (card?.kind === 'digest' ? [card.id] : []));
        return new Set(all).size;
      };
      // What fired before the start is made up for two minutes later.
      const end = Date.now() + 180_000;
      while (cards() === 0 && Date.now() < end) await d.phone.sync();
      again.child.kill('SIGTERM');
      assert.equal((await again.ended).code, 0);
      assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'digest'").length, 1);
      const rows = d.rows("SELECT id, data FROM records WHERE collection = 'pipeline'");
      assert.equal(rows.length, 1);
      assert.equal((JSON.parse(String(rows[0]?.['data'])) as JsonObject)['next_step'], 'send us the deck');
      assert.deepEqual(
        d.rows('SELECT state FROM extracted_items').map((r) => r['state']),
        ['done'],
      );
    });
});
