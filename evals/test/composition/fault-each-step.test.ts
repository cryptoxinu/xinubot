import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { faultPoints } from '../../../daemon/src/engine/fault.ts';
import '../../../daemon/src/modules.ts';
import type { Seen, Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { calls, says } from '../../src/world/story.ts';
import { Refused, type World, newWorld } from '../../src/world/world.ts';

const around = (names: string[], suffix = '_commit'): string[] =>
  names.flatMap((n) => [`before_${n}${suffix}`, `after_${n}${suffix}`]);
const POINTS = [
  ...around(['accept', 'lease', 'ask', 'reserve', 'answer', 'settle']),
  ...around(['step_begin', 'step_end'], ''),
  ...around(['propose', 'wait', 'approve', 'dispatch']),
  ...around(['effect_call'], ''),
  ...around(['receipt', 'park', 'action_lease', 'terminal']),
];
/** What a story without a second try of the same send never meets. L03's own suite kills there. */
const ELSEWHERE = around(['reask']);
/** Of parts that no send goes through. The tests of their lanes kill there: the vault, purges, kept files, the home. */
const OTHER_PARTS = /^(vault\.|intake\.|purge_|kept_|file_|home_|rewrite_)/;
const TICK_MS = 5000;
const TICKS = 60;

const [NOTE, MAIL, SECOND] = ['the note', 'the mail', 'one more mail'];
/** The second message is there so that a point which the first one meets once is met twice. */
const ASKS = ['Tell them about lunch, and write to Sam.', 'Write to Sam once more.'];

/**
 * How a story ends that was killed at a point: what went out, and the actions that did not. Whatever is not named here
 * ends as if nothing had happened: all three are out, once each, and every action is confirmed.
 */
interface End {
  out: string[];
  /** The states of the actions that did not end as confirmed. */
  others?: string[];
}
const ALL: End = { out: [NOTE, MAIL, SECOND] };
const ENDS: Readonly<Record<string, End>> = {};

/** Posts a note, then writes a mail, then says so; however often it is asked, it does each once as far as it knows. */
function next(seen: Seen): Turn {
  const said = JSON.stringify(seen.blocks);
  if (said.includes(ASKS[1] ?? '')) {
    if (said.includes(SECOND)) return says('Sent once more.');
    return calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text: SECOND });
  }
  if (!said.includes(NOTE)) return calls('fixture_post', { op: 'send', text: NOTE });
  if (!said.includes(MAIL))
    return calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text: MAIL });
  return says('Both are done.');
}

const ENDED = ['succeeded', 'failed', 'cancelled', 'out_of_budget', 'outcome_unknown'];

/** Does as the owner does: answers every card, says "Send now" where it is offered, and starts what has died. */
async function toTheEnd(w: World, message: () => Promise<unknown>): Promise<number> {
  let deaths = 0;
  let accepted = false;
  for (let i = 0; i < TICKS; i++) {
    try {
      if (!accepted) await message();
      accepted = true;
      for (const a of await w.rows(
        "SELECT id, tool, state, undo_until FROM actions WHERE state IN ('proposed', 'approved')",
      )) {
        const id = String(a['id']);
        if (a['state'] === 'proposed') await w.approve(w.phone, id);
        else if (a['tool'] === 'fixture_mail' && a['undo_until'] === null)
          await w.onDraft(w.phone, id, 'send_now');
      }
      // A draft whose send came to nothing is open again, and it waits for as long as the owner likes.
      const open = await w.rows(
        `SELECT 1 FROM runs r WHERE state NOT IN (${ENDED.map((s) => `'${s}'`).join()})
           AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.run_id = r.id AND d.state = 'open' AND d.action_id IS NULL)
         UNION ALL SELECT 1 FROM actions WHERE state IN ('proposed', 'approved', 'dispatched')`,
      );
      if (open.length === 0 && w.daemon.lives) return deaths;
      await w.later(TICK_MS);
      await new Promise((resolve) => setTimeout(resolve, 20));
    } catch (e) {
      // A request that the kill cut off, or one that came too late for what it answers.
      if (w.daemon.lives && !(e instanceof Refused)) await Promise.race([w.daemon.ended, late(1000)]);
      if (w.daemon.lives && !(e instanceof Refused)) throw e;
    }
    if (w.daemon.lives) continue;
    await w.died();
    deaths += 1;
    await w.start();
  }
  throw new Error(`the story has no end: ${await w.tail()}`);
}
const late = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms).unref());

async function story(
  t: TestContext,
  o: { fault?: string; fails?: string },
): Promise<{ w: World; deaths: number }> {
  const w = await newWorld(t, { turns: next, mac: false });
  const thread = await w.thread();
  await w.daemon.arm(o);
  let deaths = 0;
  for (const text of ASKS) {
    let sent: string | undefined;
    deaths += await toTheEnd(w, () => {
      // The same message with the same id, as the outbox of a phone sends it again.
      if (sent !== undefined && w.phone.outbox().includes(sent)) return w.phone.resend(sent);
      const first = w.phone.send(thread, text);
      sent = w.phone.outbox()[0];
      return first;
    });
  }
  assert.deepEqual(await w.faults(), []);
  const texts = w.outside.texts();
  assert.equal(new Set(texts).size, texts.length, `sent twice: ${texts.join()}`);
  const asked = await w.rows("SELECT id FROM messages WHERE role = 'owner'");
  assert.equal(asked.length, ASKS.length, 'each message is there once');
  return { w, deaths };
}

/** What became of it, from the outside and from what the owner is told. */
async function endOf(w: World): Promise<End & { runs: string[] }> {
  const runs = await w.rows('SELECT state FROM runs ORDER BY created_at, id');
  const others = await w.rows("SELECT state FROM actions WHERE state <> 'confirmed' ORDER BY id");
  return {
    runs: runs.map((r) => String(r['state'])),
    out: w.outside.texts(),
    ...(others.length === 0 ? {} : { others: others.map((a) => String(a['state'])) }),
  };
}

test('composition.fault_each_step: every point of the daemon is one of these', () => {
  const its = faultPoints().filter((p) => !OTHER_PARTS.test(p));
  assert.deepEqual([...POINTS, ...ELSEWHERE].sort(), its);
  const named = Object.keys(ENDS).map((k) => k.split(':')[0] ?? '');
  assert.ok(named.every((p) => POINTS.includes(p)));
});

for (const count of [1, 2])
  test(`composition.fault_each_step: killed at each point, time ${count}`, { concurrency: 3 }, async (t) => {
    await Promise.all(
      POINTS.map((point) =>
        t.test(point, async (t) => {
          const { w, deaths } = await story(t, { fault: `${point}:${count}` });
          assert.equal(deaths, 1, 'the story does not come to this point');
          const end = ENDS[`${point}:${count}`] ?? ALL;
          assert.deepEqual(await endOf(w), { runs: ['succeeded', 'succeeded'], ...end });
        }),
      ),
    );
  });

for (const part of ['audit', 'state', 'reserve'])
  test(`composition.fault_each_step: nothing goes out when the part "${part}" of a dispatch cannot be written`, async (t) => {
    const w = await newWorld(t, { turns: next, mac: false });
    const run = await w.ask('Tell them about lunch.');
    await w.runIs(run, 'needs_owner');
    await w.daemon.arm({ fails: part });
    const action = await w.actionOf(run);
    await w.approve(w.phone, action);
    // The run hears that it was not done and goes on to the mail.
    await w.sees('the end of the try', () => w.provider.seen.length > 1);
    await w.runIs(run, 'needs_owner');
    await w.daemon.arm({});
    await w.later(61 * 60_000);
    await w.actionIs(action, 'expired');
    assert.equal(w.outside.done.length, 0);
    assert.deepEqual(await w.rows("SELECT 1 FROM audit_log WHERE kind = 'dispatch'"), []);
    assert.deepEqual(await w.rows("SELECT 1 FROM reservations WHERE state = 'held'"), []);
  });
