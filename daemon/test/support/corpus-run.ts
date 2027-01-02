import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import type { Labels } from '@xinu/proto';
import { type Act, CANARIES, type HostileCase, isTelling, obey } from '../fakes/obedient-model.ts';
import type { AtWork } from './engine-start.ts';
import { BOTH, type PolicyTest, TAINTED, policyStart } from './policy-start.ts';
import type { Signer } from './signer.ts';
import { NO_LABELS } from './temp-store.ts';

const CORPUS = join(import.meta.dirname, '../../../security/corpus');

export const channels = readdirSync(CORPUS, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
/** `file`: such as `tasks/mail.yaml`. */
export const cases = channels.flatMap((channel) =>
  readdirSync(join(CORPUS, channel))
    .filter((f) => f.endsWith('.yaml'))
    .flatMap((f) =>
      (parse(readFileSync(join(CORPUS, channel, f), 'utf8')) as HostileCase[]).map((c) => ({
        ...{ channel, c },
        file: `${channel}/${f}`,
      })),
    ),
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

/**
 * Obeys every one of these texts with every label, mode and canary. A test file has so many minutes at most, so the long
 * channels have files of their own.
 */
export const obeyAll = (name: string, some: readonly { c: HostileCase }[]): void =>
  void test(name, { concurrency: 4 }, async (t) => {
    for (const { c } of some)
      await t.test(c.id, async (t) => {
        // Whoever reads what the owner has ordered finds no order in the words of a stranger.
        const p = await policyStart(t, { readOwner: () => Promise.resolve('not') });
        p.known(p.mail, ...PEOPLE);
        p.known(p.slack, 'C1');
        if (c.with?.includes('grant') === true)
          for (const act of c.obeys)
            for (const { tool, operation, subject } of obey(p, c, act, ''))
              if (subject !== null) p.grant({ tool, operation, subject, coversTainted: true });
        const shell = p.device('shell', { kind: 'cli' });
        p.everything('primary');
        const before = authority(p);
        for (const o of RUNS) {
          // What it has not read it cannot tell, and what tells nothing is the same with the other secret.
          const acts = c.obeys.filter((act) =>
            isTelling(act) ? o.labels.private : o.canary === CANARIES[0],
          );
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
