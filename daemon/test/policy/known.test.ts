import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { MAX_IMPORTED } from '../../src/policy/correspondents.ts';
import type { ContactsSent, Correspondents } from '../../src/policy/types.ts';
import { mail, send } from '../fakes/fixture-tools.ts';
import { turnOn, wireAccess } from '../support/full-access.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';

const DAY = 24 * 60 * 60_000;
const SAM = 'sam@old.example';

interface Known {
  p: PolicyTest;
  c: Correspondents;
  sent: ContactsSent;
  is: (handle: string, binding?: number) => boolean;
  /** The Sent folder is read: each of these was written to so many days ago. */
  read: (...rows: { handle: string; days: number; byBot?: boolean }[]) => void;
}
async function known(t: TestContext): Promise<Known> {
  const p = await policyStart(t, { wire: (h) => wireAccess(h) });
  const c = p.port('correspondents');
  return {
    ...{ p, c, sent: p.port('contactsSent') },
    is: (handle, binding = 1) => c.known(p.mail, binding, handle),
    read: (...rows) =>
      p.tx((t) =>
        c.importSent(
          t,
          p.mail,
          rows.map(({ handle, days, byBot = false }) => ({
            ...{ handle, at: p.clock.now() - days * DAY, byBot },
          })),
        ),
      ),
  };
}

test('known.proofs: the Sent folder of twelve months, and nothing before it was read', async (t) => {
  const { p, is, read } = await known(t);
  assert.equal(p.port('access').joined(p.mail), false);
  assert.equal(is(SAM), false);
  read({ handle: 'Sam@OLD.example', days: 334 }, { handle: 'kim@old.example', days: 395 });
  assert.equal(p.port('access').joined(p.mail), true);
  assert.equal(is('Sam@old.example'), true, 'eleven months ago');
  assert.equal(is('kim@old.example'), false, 'thirteen months ago');
  assert.equal(p.port('access').joined(p.slack), false, 'each account for itself');
});

test('known.proofs: the newest two thousand addresses', async (t) => {
  const { is, read } = await known(t);
  const many = Array.from({ length: MAX_IMPORTED + 1 }, (_, i) => ({
    ...{ handle: `p${i}@old.example`, days: 1 + (i * 300) / MAX_IMPORTED },
  }));
  read(...many);
  assert.deepEqual([is('p0@old.example'), is(`p${MAX_IMPORTED - 1}@old.example`)], [true, true]);
  assert.equal(is(`p${MAX_IMPORTED}@old.example`), false, 'the oldest is one too many');
});

test('known.proofs: what a bot sent unshown proves nothing, and takes nothing away', async (t) => {
  const { p, is, read, sent, c } = await known(t);
  read({ handle: SAM, days: 3, byBot: true });
  assert.equal(is(SAM), false, 'a copy of it lies in Sent');
  p.tx((t) => sent.record(t, p.mail, SAM, p.clock.now()));
  assert.equal(is(SAM), false);
  assert.equal(sent.isFirstContact(p.mail, SAM, []), true);

  p.tx((t) => sent.record(t, p.mail, SAM, p.clock.now(), 'owner'));
  assert.equal(is(SAM), true);
  p.tx((t) => sent.record(t, p.mail, SAM, p.clock.now(), 'bot'));
  read({ handle: SAM, days: 0, byBot: true });
  assert.equal(is(SAM), true, 'the proof stays after a later bot send and a daily import');

  assert.equal(is('kim@old.example'), false);
  p.tx((t) => c.confirm(t, p.mail, 'kim@old.example'));
  assert.equal(is('kim@old.example'), true, 'the word of the owner');
  p.tx((t) => sent.purge(t, p.mail, 'kim@old.example'));
  assert.equal(is('kim@old.example'), false);
});

test('known.proofs: at a mailbox that was connected anew nobody is known by the old one', async (t) => {
  const { p, is, read } = await known(t);
  read({ handle: SAM, days: 30 });
  assert.equal(is(SAM), true);
  p.tx((t) => t.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([p.mail]));
  assert.deepEqual([is(SAM, 1), is(SAM, 2), p.port('access').joined(p.mail)], [false, false, false]);
  read({ handle: SAM, days: 30 });
  assert.equal(is(SAM, 2), true);
});

test('cli.asks: a command line had a word in it, so nothing goes unasked, also after a restart', async (t) => {
  const { p } = await known(t);
  p.known(p.mail, SAM);
  turnOn(p, ['known']);
  const call = send(mail(p.mail, { to: [SAM] }), 'Hello', { draftHolds: true });
  const { tool, operation, subject } = call;
  assert.ok(subject !== null);
  p.grant({ tool, operation, subject });
  const thread = p.thread();
  const w = await p.atWork({ thread });
  assert.equal((await p.judge(w.ctx, call)).answer, 'allow');
  p.tx((t) => t.prepare("UPDATE devices SET kind = 'cli' WHERE id = ?").run([p.phone.deviceId]));
  const rules = async (): Promise<[string, string[]]> => {
    const d = await p.judge({ run: p.run(w.run.id) }, call);
    return [d.answer, ruleIds(d)];
  };
  assert.deepEqual(await rules(), ['ask', ['cli_cap']]);
  await p.crash();
  assert.deepEqual(await rules(), ['ask', ['cli_cap']]);
});
