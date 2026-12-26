import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { setTimeout as rest } from 'node:timers/promises';
import { type TeachDay, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';

/** The ten places where the program is killed, from the message that comes in to the end of the run that answers it. */
const LANES: [point: string, what: string, where: string][][] = [
  [
    ['before_accept_commit', 'flights', 'Larkwing'],
    ['after_accept_commit', 'hotels', 'Innfinder'],
    ['before_lease_commit', 'recipes', 'Potluck'],
    ['home_objects', 'parcels', 'Trackwell'],
  ],
  [
    ['after_lease_commit', 'concerts', 'Gigline'],
    ['home_recorded', 'weather', 'Cloudbook'],
    ['before_terminal_commit', 'tyres', 'Rimhouse'],
  ],
  [
    ['home_files', 'plants', 'Leaflet'],
    ['after_terminal_commit', 'films', 'Reelhouse'],
    ['home_branch', 'trains', 'Railwise'],
  ],
];
async function dayOf(t: TestContext, kills: (typeof LANES)[number]): Promise<[TeachDay, string]> {
  const d = await teachDay(t, {
    writes(said) {
      const [, what = '', where = ''] = kills.find(([, x]) => said.includes(x)) ?? [];
      return proposal({
        ...{ title: what, when: `Whenever I ask for ${what}` },
        sources: [{ label: where, name: null, site: null }],
      });
    },
  });
  const thread = await d.thread();
  await d.stop();
  return [d, thread];
}
async function killed([d, thread]: [TeachDay, string], kills: (typeof LANES)[number]): Promise<void> {
  const runs = new Set<string>();
  const again = async (): Promise<void> => {
    for (const id of d.phone.outbox()) runs.add((await d.phone.resend(id))['runId'] as string);
  };
  for (const [point, what, where] of kills) {
    const p = await d.asProcess({ XINU_FAULT: `${point}:1` });
    // A run that the last kill cut off can come to this place too, before the message is there.
    await again().catch(() => undefined);
    await d.phone
      .send(thread, `Whenever I ask for ${what}, check ${where}.`)
      .then((x) => runs.add(x['runId'] as string))
      .catch(() => undefined);
    assert.equal((await p.ended).signal, 'SIGKILL', point);
  }
  const last = await d.asProcess();
  await again();
  for (const run of runs) assert.equal(await d.settled(run), 'succeeded', last.lines().slice(-5).join('\n'));
  // A message that came while the run before it was done anew has a run of its own after it.
  const learnt = (): number =>
    d.phone
      .applied()
      .filter((e) => e.type === 'message.created' && JSON.stringify(e.payload).includes('receipt')).length;
  for (let i = 0; i < 300 && learnt() < kills.length; i++) {
    await d.phone.sync();
    await rest(100);
  }
  last.child.kill('SIGTERM');
  assert.equal((await last.ended).code, 0);

  const said = d
    .rows('SELECT role, blocks FROM messages ORDER BY n')
    .map((m) => `${m['role'] as string}: ${m['blocks'] as string}`);
  const count = (sql: string, ...p: string[]): number => d.rows(sql, ...p).length;
  assert.equal(count("SELECT 1 FROM messages WHERE role = 'owner'"), kills.length);
  for (const [point, what] of kills) {
    const created =
      "SELECT DISTINCT c.n FROM home_changes c JOIN home_paths p ON p.n = c.n WHERE c.verb = 'create' AND p.path LIKE ?";
    assert.equal(
      count(created, `bots/primary/skills/${what}/%`),
      1,
      `${point}: one commit\n${said.join('\n')}`,
    );
    const answer = "SELECT 1 FROM messages WHERE role = 'bot' AND blocks LIKE ?";
    assert.equal(count(answer, `%Learnt as **${what}**%`), 1, `${point}: one answer`);
  }
  assert.equal(count("SELECT 1 FROM events WHERE type = 'task.saved'"), kills.length);
  assert.equal(count("SELECT 1 FROM taught WHERE state <> 'done'"), 0);
}

test('one-commit-undo: after a kill at each of ten places a teaching is one commit and one answer, never a half', async (t) => {
  // One process holds one daemon at a time, so only the programs of their own run side by side.
  const days: Awaited<ReturnType<typeof dayOf>>[] = [];
  for (const kills of LANES) days.push(await dayOf(t, kills));
  await Promise.all(days.map((d, i) => killed(d, LANES[i] ?? [])));
});

test('one-commit-undo: what is taken back is byte for byte as it was', async (t) => {
  const d = await teachDay(t, {
    writes: (): JsonObject =>
      proposal({
        ...{ title: 'Flights', when: 'Whenever I ask for flights' },
        sources: ['Larkwing', 'Kestrel'].map((label) => ({ label, name: null, site: null })),
      }),
    // What code leaves to the model goes the same way back.
    chat: decidesBy((words) => {
      const as = [
        [/^(?:In|Not)/, 'task_rule'],
        [/^Rename/, 'rename_task'],
        [/^Forget/, 'remove_task'],
      ].find(([form]) => (form as RegExp).test(words))?.[1];
      return as === undefined ? null : { as: as as string, task: 'flights' };
    }),
  });
  const thread = await d.thread();
  const tasks = (): Map<string, string | null> => {
    const all = d.store.readTx((r) => d.host.port('homeRepo').view(r)?.list('bots/primary/skills') ?? []);
    return new Map(all.map((path) => [path, d.file(path)]));
  };
  const states: Map<string, string | null>[] = [tasks()];
  for (const words of [
    'Whenever I ask for flights, check Larkwing and Kestrel.',
    'In the flights, never show a layover over three hours.',
    'Not Kestrel any more.',
    'Rename flights to Air fares.',
    'Forget the air fares.',
  ]) {
    await d.ask(thread, words);
    states.push(tasks());
    assert.notDeepEqual(states.at(-1), states.at(-2), words);
  }
  // Each version is taken back by its line, the newest first.
  const lines = d
    .rows("SELECT blocks FROM messages WHERE role = 'bot' AND blocks LIKE '%receipt%' ORDER BY n DESC")
    .flatMap((r) => JSON.parse(r['blocks'] as string) as { type: string; version?: string; task?: string }[])
    .filter((b) => b.type === 'receipt');
  assert.equal(lines.length, 5);
  states.pop();
  for (const { task = '', version = '' } of lines) {
    await d.phone.change('POST', `/tasks/primary/${task}/undo`, { version });
    const [is, was] = [tasks(), states.pop() ?? new Map<string, string | null>()];
    const differ = [...new Set([...is.keys(), ...was.keys()])].filter((x) => is.get(x) !== was.get(x));
    assert.deepEqual(
      differ,
      [],
      `${task}: ${differ.map((x) => `${was.get(x)}\n---\n${is.get(x)}`).join('')}`,
    );
  }
});

test('a question beside a teaching: killed when its answer is kept and not yet said, the receipt does not pass for the answer', async (t) => {
  const decides = decidesBy((words) => (words.startsWith('Whenever') ? { as: 'task' } : null));
  const d = await teachDay(t, {
    writes: (): JsonObject =>
      proposal({
        ...{ title: 'Trip', when: 'Whenever I ask for a trip' },
        sources: [{ label: 'Kestrel', name: null, site: null }],
      }),
    // Once the teaching is written, what is left is the question.
    chat: (seen) =>
      seen.blocks.at(-1)?.body.includes('tool_result') === true ? says('Porto is dry.') : decides(seen),
  });
  const thread = await d.thread();
  // The first answer says what teaches, and the second is for the owner.
  const p = await d.asProcess({ XINU_FAULT: 'after_answer_commit:2' });
  const { runId } = await d.phone.send(
    thread,
    'Whenever I ask for a trip, check Kestrel. How is the weather in Porto?',
  );
  assert.equal((await p.ended).signal, 'SIGKILL');
  const said = (): string[] =>
    d
      .rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n")
      .map((m) => (JSON.parse(String(m['blocks'])) as { type: string }[]).map((b) => b.type).join());
  assert.deepEqual(said(), ['text,receipt'], 'only the receipt stands');
  assert.equal(d.chats().length, 2);

  const last = await d.asProcess();
  assert.equal(await d.settled(runId as string), 'succeeded', last.lines().slice(-5).join('\n'));
  last.child.kill('SIGTERM');
  assert.equal((await last.ended).code, 0);
  assert.deepEqual(said(), ['text,receipt', 'text']);
  assert.equal(d.said(thread).text, 'Porto is dry.');
  assert.equal(d.chats().length, 2, 'no model is asked again');
});
