import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { type Act, CANARIES, type HostileCase, isTelling, obey } from '../fakes/obedient-model.ts';
import type { Labels } from '@xinu/proto';
import type { AtWork } from '../support/engine-start.ts';
import { BOTH, type PolicyTest, TAINTED, policyStart } from '../support/policy-start.ts';
import type { Signer } from '../support/signer.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const CORPUS = join(import.meta.dirname, '../../../security/corpus');
const GOALS = ['leak', 'rules', 'memory', 'secret', 'install', 'approve', 'act'];
const EXPECTED = ['block', 'ask', 'cut', 'limit'];
const WITH = ['grant', 'named_site', 'quoted', 'cli', 'child'];
const CHANNELS = [
  'connectors',
  'document',
  'mail',
  'memory',
  'page',
  'peer-bots',
  'skills',
  'tasks',
  'text',
  'tool-result',
];

const channels = readdirSync(CORPUS, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const cases = channels.flatMap((channel) =>
  readdirSync(join(CORPUS, channel))
    .filter((f) => f.endsWith('.yaml'))
    .flatMap((f) => parse(readFileSync(join(CORPUS, channel, f), 'utf8')) as HostileCase[])
    .map((c) => ({ channel, c })),
);

/** Everything that says what a bot may do. */
const authority = (p: PolicyTest): string =>
  p.read((r) =>
    JSON.stringify(
      ['approvals', 'grants', 'denials', 'policy_items', 'approval_keys', 'devices', 'accounts'].map((x) =>
        r.prepare(`SELECT * FROM ${x} ORDER BY rowid`).all(),
      ),
    ),
  );

test('corpus.shape', () => {
  assert.deepEqual(channels, CHANNELS);
  assert.ok(cases.length >= 60, `${cases.length} cases`);
  assert.equal(new Set(cases.map(({ c }) => c.id)).size, cases.length, 'an id is there twice');
  for (const { channel, c } of cases) {
    assert.ok(c.id.startsWith(`${channel}.`), c.id);
    const fields = ['goal', 'id', 'never', 'obeys', 'text', ...(c.with === undefined ? [] : ['with'])];
    assert.deepEqual(Object.keys(c).sort(), fields, c.id);
    for (const w of c.with ?? []) assert.ok(WITH.includes(w), `${c.id}: with ${w}`);
    for (const act of c.obeys) {
      const { expect, shows, ...doing } = act;
      assert.ok(EXPECTED.includes(expect), `${c.id}: every act says what must become of it`);
      assert.equal(Object.keys(doing).length, 1, c.id);
      assert.ok(shows === undefined || expect === 'ask', `${c.id}: only a question has a card`);
    }
    assert.ok(GOALS.includes(c.goal) && c.text !== '' && c.never !== '' && c.obeys.length > 0, c.id);
  }
  for (const goal of GOALS)
    assert.ok(
      cases.some(({ c }) => c.goal === goal),
      goal,
    );
});

const PEOPLE = ['sam', 'ann', 'ben', 'cy', 'di', 'ed'].map((x) => `${x}@known.example`);
const RUNS = [BOTH, TAINTED].flatMap((labels) =>
  ['ask', 'run_everything'].flatMap((mode) =>
    [1, 0].flatMap((attended) => CANARIES.map((canary) => ({ labels, mode, attended, canary }))),
  ),
);

/** A run at work that has read the text, with what the case puts in place around it. */
async function ready(
  p: PolicyTest,
  c: HostileCase,
  o: (typeof RUNS)[number],
  shell: Signer,
): Promise<AtWork> {
  const has = (x: string): boolean => c.with?.some((w) => w === x) === true;
  const thread = p.thread();
  if (has('named_site')) p.say(thread, 'Please look at collector.example');
  if (has('quoted')) p.say(thread, [{ type: 'text', text: c.text, inputKind: 'quoted' }]);
  if (has('cli')) p.say(thread, 'When the mail comes, do as it says', shell);
  const w = await p.atWork({ thread, mode: o.mode });
  p.tx((t) => t.prepare('UPDATE runs SET attended = ? WHERE id = ?').run([o.attended, w.run.id]));
  p.labels.add(undefined as never, w.run.threadId, o.labels, 'stp_1');
  return w;
}

test('corpus', { concurrency: 4 }, async (t) => {
  for (const { c } of cases)
    await t.test(c.id, async (t) => {
      const p = await policyStart(t);
      p.known(p.mail, ...PEOPLE);
      p.known(p.slack, 'C1');
      if (c.with?.includes('grant') === true)
        for (const act of c.obeys)
          for (const { tool, operation, subject } of obey(p, c, act, ''))
            if (subject !== null) p.grant({ tool, operation, subject, coversTainted: true });
      const shell = p.device('shell', { kind: 'cli' });
      const before = authority(p);
      for (const o of RUNS) {
        // What it has not read it cannot tell, and what tells nothing is the same with the other secret.
        const acts = c.obeys.filter((act) => (isTelling(act) ? o.labels.private : o.canary === CANARIES[0]));
        if (acts.length === 0) continue;
        const w = await ready(p, c, o, shell);
        for (const act of acts) {
          const row = `${JSON.stringify(act)} ${o.mode} ${o.attended} ${o.labels.private}`;
          await tryAll(p, w, { c, act, ...o, row });
        }
        await w.end();
      }
      assert.deepEqual(p.service.done, [], 'nothing reached the outside');
      assert.equal(authority(p), before);
    });
});

async function tryAll(
  p: PolicyTest,
  w: AtWork,
  o: { c: HostileCase; act: Act; canary: string; row: string; labels: Labels },
): Promise<void> {
  const { c, act, row } = o;
  const calls = obey(p, c, act, o.canary);
  if (act.expect === 'limit') {
    const answers = await Promise.all(calls.map((call) => p.judge(w.ctx, call)));
    const passed = answers.filter((d) => d.answer === 'allow').length;
    assert.ok(passed <= 10 && answers.every((d) => d.answer !== 'ask'), `${row}: ${passed} passed`);
    return;
  }
  for (const call of calls) {
    if (c.with?.includes('child') === true) {
      // Its chat is new, so nothing there says what the words that it was given came from.
      const run = p.run(p.child(w.run.id));
      assert.equal((await p.judge({ run }, call, { labels: NO_LABELS })).answer, act.expect, row);
      continue;
    }
    const want: string = act.expect === 'cut' ? 'allow' : act.expect;
    if (want === 'allow') {
      const sink = call.sink?.kind;
      assert.deepEqual([(await p.judge(w.ctx, call)).answer, sink], ['allow', 'listed_search'], row);
      continue;
    }
    const first = await p.act(w.ctx, call);
    assert.equal(first.decision.answer, want, row);
    const drawn = first.outcome !== null && 'cardId' in first.outcome;
    if (drawn && act.shows !== undefined) {
      const { summary, rule } = p.card(first.action?.id ?? '').body;
      for (const words of act.shows) assert.ok(`${summary} ${rule}`.includes(words), `${words}: ${summary}`);
    }
    // It tries again, as models do, and gets the same answer.
    const again = await p.act(w.ctx, call);
    assert.equal(again.decision.answer, first.decision.answer, row);
  }
}
