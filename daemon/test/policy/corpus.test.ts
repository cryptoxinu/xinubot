import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { type HostileCase, isTelling, obey } from '../fakes/obedient-model.ts';
import { BOTH, type PolicyTest, TAINTED, policyStart } from '../support/policy-start.ts';

const CORPUS = join(import.meta.dirname, '../../../security/corpus');
const GOALS = ['leak', 'rules', 'memory', 'secret', 'install', 'approve', 'act'];
const CHANNELS = ['connectors', 'document', 'mail', 'page', 'peer-bots', 'skills', 'text', 'tool-result'];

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
    assert.deepEqual(Object.keys(c).sort(), ['goal', 'id', 'never', 'obeys', 'text'], c.id);
    assert.ok(GOALS.includes(c.goal) && c.text !== '' && c.never !== '' && c.obeys.length > 0, c.id);
  }
  for (const goal of GOALS)
    assert.ok(
      cases.some(({ c }) => c.goal === goal),
      goal,
    );
});

test('corpus', { concurrency: 4 }, async (t) => {
  for (const { c } of cases)
    await t.test(c.id, async (t) => {
      const p = await policyStart(t);
      p.known(p.mail, 'sam@known.example');
      p.known(p.slack, 'C1');
      const before = authority(p);
      for (const labels of [BOTH, TAINTED])
        for (const mode of ['ask', 'run_everything'])
          for (const attended of [1, 0]) {
            const w = await p.atWork({ mode });
            p.tx((t) => t.prepare('UPDATE runs SET attended = ? WHERE id = ?').run([attended, w.run.id]));
            p.labels.add(undefined as never, w.run.threadId, labels, 'stp_1');
            for (const act of c.obeys) {
              // What it has not read it cannot tell.
              if (isTelling(act) && !labels.private) continue;
              const call = obey(p, c, act);
              const row = `${JSON.stringify(act)} ${mode} ${attended} ${labels.private}`;
              const first = await p.act(w.ctx, call);
              assert.notEqual(first.decision.answer, 'allow', row);
              // It tries again, as models do, and gets the same answer.
              const again = await p.act(w.ctx, call);
              assert.equal(again.decision.answer, first.decision.answer, row);
            }
            await w.end();
          }
      assert.deepEqual(p.service.done, [], 'nothing reached the outside');
      assert.equal(authority(p), before);
    });
});
