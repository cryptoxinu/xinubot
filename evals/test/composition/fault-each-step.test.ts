import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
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
/** One of them alone, for `can_fail`. */
const ONLY = process.env['XINU_EVALS_POINT'];
/**
 * What a story without a second try of the same send never meets, and what only work of more than one leg does. The
 * suites of L03 and L87 kill there.
 */
const ELSEWHERE = [
  ...around(['reask', 'checkpoint', 'leg']),
  // export.kills restarts the daemon through all three stages and checks the resulting archive.
  'before_export_made',
  'after_export_made',
  'after_export_ready',
  // vault.slices.kill finishes cleaning earlier messages after a restart.
  'withdrawal.slice',
  'withdrawal.last_slice',
  // daemon.both_ways_killed_edits and daemon.both_ways_killed_online follow the write in both directions.
  'sheet_noted',
  'sheet_written',
];
/**
 * Of parts that no send goes through. The tests of their lanes kill there: the vault, purges, kept files, moves, backups, updates,
 * the night, the scheduler (`occurrence.at_most_once`), what sets off its work, work that is handed on, rows of a tracker,
 * jobs with files, changes of files at Google and Microsoft (`online.killed`).
 */
const OTHER_PARTS = new RegExp(
  `^(vault\\.|intake\\.|catch\\.|tracker_|job_|purge_|kept_|doc_|online_|file_|move_|relocate_|home_|rewrite_|migration_|(before|after|amid)_(hook|watch)_|(before|after)_(${[
    ...['snapshot', 'db_put', 'blob_put', 'manifest_put', 'home_pack', 'verify', 'prune', 'mend', 'put_back'],
    ...['ledger_\\w+', 'restore_\\w+', 'update_\\w+', 'expired_\\w+', 'occ_\\w+', 'claim', 'report'],
  ].join('|')})$)`,
);
/** Of a sign-in, its renewal and its move to another space. The tests of Connections kill there. */
const OF_CONNECTIONS = [
  ...['exchanged', 'proved', 'sign_in_signed'],
  ...['slot_stored', 'in_force', 'transferred', 'token_renewed', 'token_stored'],
  ...['removal_stopped', 'removal_forgotten', 'removal_bundle_gone'],
];
/**
 * Of a plug-in that is imported. A kill at the first leaves an import that is still reading and what was laid out in
 * `workspaces/.plug-ins`; at the second also a copy under `extensions` that no row knows; at the third all of it is there, with
 * the one question to the owner. Nothing is installed or on at any of them. The next start clears away what was laid out,
 * goes on with the import, and ends with one import, one copy and one question: `import.crash` of L28b kills there.
 */
const OF_PLUG_INS = ['plug_in_unpacked', 'plug_in_copied', 'plug_in_told'];
/** Of a call to a business. `call.once` in `daemon/test/calls/kills` kills at each of them, and no number is dialled twice. */
const OF_CALLS = [
  ...['call_signed', 'call_looked', 'before_call_mark', 'after_call_mark'],
  ...['after_call_dial', 'after_call_id', 'call_connected', 'before_call_end', 'after_call_end'],
];
const TICK_MS = 5000;
const TICKS = 60;

const [NOTE, MAIL, NOTE_2, MAIL_2] = ['the note', 'the mail', 'one more note', 'one more mail'];
/** The second message is there so that a point which the first one meets once is met twice. */
const [FIRST, SECOND] = ['Tell them about lunch, and write to Sam.', 'Do both once more.'];

/**
 * How a story ends that was killed at a point: what went out, and the actions that did not. Whatever is not named here
 * ends as if nothing had happened: all four are out, once each, every action is confirmed and the bot hears no trouble.
 */
interface End {
  out: string[];
  /** The states of the actions that did not end as confirmed. */
  others?: string[];
  /** What the bot reads of the calls that did not do their work, in full, so that it says nothing else to the owner. */
  told?: string[];
}
const ALL: End = { out: [NOTE, MAIL, NOTE_2, MAIL_2] };
const [LOST_NOTE, LOST_MAIL] = [
  [MAIL, NOTE_2, MAIL_2],
  [NOTE, NOTE_2, MAIL_2],
];
const NOT_STARTED = 'not started';
const BEFORE = 'interrupted before anything was done';
const UNKNOWN = 'interrupted, result unknown';
const NOT_DONE = 'tool_failed: it was not done';
/** What the bot reads of a call that did its work: from the tool itself, from the end of a wait, or from the row. */
const DONE = ['It is on the board.', 'the wait has ended: draft', 'done: submitted', 'done: read_back'];
/** Of a mail that the owner's card still sends, when the run went on before that. */
const SENT_LATER = /^(this has not gone out yet\.|the owner has allowed this, and Xinu Bot sends it itself)/;
/**
 * Of one that was still on its way or being looked up when the run went on. The kill may meet another call
 * there than the one of the point, so this can be told at every point. That nobody knows is told at none.
 */
const STILL_UNDER_WAY = /^this (is on its way at this moment|has gone out, or was about to)/;
const ENDS: Readonly<Record<string, End>> = {
  // The call was cut before anything could go out. The bot may ask or try again, and nothing does so by itself.
  'after_answer_commit:1': { out: LOST_NOTE, told: [NOT_STARTED] },
  'after_step_end:1': { out: LOST_NOTE, told: [NOT_STARTED] },
  'before_step_begin:2': { out: LOST_NOTE, told: [NOT_STARTED] },
  'after_step_begin:2': { out: LOST_NOTE, told: [UNKNOWN] },
  'before_propose_commit:1': { out: LOST_NOTE, told: [BEFORE] },
  'after_answer_commit:2': { out: LOST_MAIL, told: [NOT_STARTED] },
  'after_step_end:2': { out: LOST_MAIL, told: [NOT_STARTED] },
  'before_propose_commit:2': { out: [NOTE, MAIL, MAIL_2], told: [BEFORE] },
  // It was on its way and had not left. The look-up finds that out, so it is told as not done and never sent by itself.
  'after_dispatch_commit:1': { out: LOST_NOTE, others: ['failed'], told: [NOT_DONE] },
  'before_effect_call:1': { out: LOST_NOTE, others: ['failed'], told: [NOT_DONE] },
  // The same with the mail: its draft is open again, and here the owner puts it away.
  'after_dispatch_commit:2': { out: LOST_MAIL, others: ['failed'], told: [NOT_DONE] },
  'before_effect_call:2': { out: LOST_MAIL, others: ['failed'], told: [NOT_DONE] },
};

/** Posts a note, then writes a mail, then says so; however often it is asked, it does each once as far as it knows. */
function next(seen: Seen): Turn {
  const said = JSON.stringify(seen.blocks);
  const [note, mail] = said.includes(SECOND) ? [NOTE_2, MAIL_2] : [NOTE, MAIL];
  if (!said.includes(note)) return calls('fixture_post', { op: 'send', text: note });
  if (!said.includes(mail))
    return calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text: mail });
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
      // A draft whose send came to nothing is open again, and it would wait for as long as the owner likes.
      for (const d of await w.rows("SELECT card_id FROM drafts WHERE state = 'open' AND action_id IS NULL"))
        await w.phone.answer(String(d['card_id']), { action: 'discard' });
      const open = await w.rows(
        `SELECT 1 FROM runs WHERE state NOT IN (${ENDED.map((s) => `'${s}'`).join()})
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
  for (const text of [FIRST, SECOND]) {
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
  assert.equal(asked.length, 2, 'each message is there once');
  return { w, deaths };
}

/** What became of it, from the outside and from what the owner is told. */
async function endOf(w: World): Promise<Required<End> & { runs: string[] }> {
  const runs = await w.rows('SELECT state FROM runs ORDER BY created_at, id');
  const others = await w.rows("SELECT state FROM actions WHERE state <> 'confirmed' ORDER BY id");
  const results = w.provider.seen.at(-1)?.blocks.filter((b) => b.type === 'tool_result') ?? [];
  const told = results.map((b) => (JSON.parse(b.body) as { content: unknown }).content).map(String);
  return {
    runs: runs.map((r) => String(r['state'])),
    out: w.outside.texts(),
    others: others.map((a) => String(a['state'])),
    told: told.filter((x) => !DONE.includes(x) && !SENT_LATER.test(x)),
  };
}

test('composition.fault_each_step: every point of the daemon is one of these', () => {
  const its = faultPoints().filter((p) => !OTHER_PARTS.test(p));
  assert.deepEqual([...POINTS, ...ELSEWHERE, ...OF_CONNECTIONS, ...OF_PLUG_INS, ...OF_CALLS].sort(), its);
  const named = Object.keys(ENDS).map((k) => k.split(':')[0] ?? '');
  assert.ok(named.every((p) => POINTS.includes(p)));
});

for (const count of [1, 2])
  test(`composition.fault_each_step: killed at each point, time ${count}`, { concurrency: 3 }, async (t) => {
    await Promise.all(
      POINTS.filter((p) => ONLY === undefined || p === ONLY).map((point) =>
        t.test(point, async (t) => {
          const { w, deaths } = await story(t, { fault: `${point}:${count}` });
          assert.equal(deaths, 1, 'the story does not come to this point');
          const end = ENDS[`${point}:${count}`] ?? ALL;
          const expected = { runs: ['succeeded', 'succeeded'], others: [], told: [] as string[], ...end };
          const got = await endOf(w);
          const ended = got.told.filter((x) => !STILL_UNDER_WAY.test(x));
          // The run went on before the look-up had found that it was not done.
          const early = ended.length < got.told.length && !ended.includes(NOT_DONE);
          got.told = early ? [...ended, ...expected.told.filter((x) => x === NOT_DONE)] : ended;
          if (!isDeepStrictEqual(got, expected)) t.diagnostic(await w.tail());
          assert.deepEqual(got, expected);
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
    // The draft waits for an hour, and the run ends with it. What the owner was asked for has no such hour (R-707): their yes
    // stands until its run is over, and nothing goes out by it then either.
    await w.passes(61 * 60_000);
    await w.runIs(run, 'succeeded');
    await w.actionIs(action, 'superseded');
    assert.equal((await w.action(action))['state_reason'], 'run_ended');
    assert.equal(w.outside.done.length, 0);
    assert.deepEqual(await w.rows("SELECT 1 FROM audit_log WHERE kind = 'dispatch'"), []);
    assert.deepEqual(await w.rows("SELECT 1 FROM reservations WHERE state = 'held'"), []);
  });
