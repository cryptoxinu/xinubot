import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { WORK } from '../../src/desk/work-open.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { plays, says } from '../kept/talk.ts';
import { sign } from '../support/choice.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { answersIn, does, macForWork } from '../support/work-lab.ts';
import { TWO, installed, lab, refusal, settingOf, shown } from './support.ts';

const ORDER = 'Count the beans with the garden helper.';

// Read by what registers with the daemon, so it stands before the first one starts. This file is a process of its own.
WORK.open = true;

test('shell.guest_parts: the program of a skill of somebody else runs in the bot’s own Mac, and never on this one', async (t) => {
  const { vm, work, parts, allows } = await macForWork(t);
  const x = await lab(
    t,
    plays({
      [ORDER]: [
        does('open', { project: 'garden' }),
        does('skill', { project: 'garden', skill: 'garden-helper:sowing' }),
        does('run', { project: 'garden', command: 'skills/sowing/scripts/count.sh' }),
        says('There are beans.'),
      ],
    }),
    { ...parts, swap: (m, root) => parts.swap(onOneDisk(m, root), root) },
  );
  const { d } = x;
  await allows(d);
  const report = await installed(x, 'garden', TWO);
  const item = report.items.find((i) => i.kind === 'skill' && i.name === 'sowing');
  const script = report.items.find((i) => i.kind === 'script') ?? assert.fail();
  assert.ok(item?.kind === 'skill');
  assert.match(script.text, /runs in the bot's own Mac alone/);
  const [one] = await shown(d);
  assert.deepEqual(
    one?.items.flatMap((i) => (i.kind === 'script' ? [i.unsupported] : [])),
    [undefined],
  );

  // No program has a switch of its own, and with the bot's own Mac nobody is told to wait for one.
  for (const key of [`${item.key}/scripts/count.sh@${script.sha256}`, 'extension:garden-helper:beds']) {
    const asked = { items: [{ kind: 'thing_setting', key, value: 'allow' }] };
    const no = await refusal(d.phone.change('POST', '/policy/pending', asked));
    assert.deepEqual([no['code'], no['details']], ['unsupported', { kind: 'not_allowed' }], key);
    assert.match(textAt(no, 'message'), /once you turn its skill on/);
  }

  // What was "not built" before: the owner signs the skill with its program, by its digest.
  const value = settingOf(item.digest, { scripts: { 'scripts/count.sh': script.sha256 } });
  const items = [{ kind: 'thing_setting', key: item.key, value }];
  const { pendingId, diffDigest, policyVersion } = await d.phone.change('POST', '/policy/pending', { items });
  await sign(d, { kind: 'policy', pendingId, diffDigest, policyVersion } as JsonObject);

  let laid = '';
  work.plays = (j, at) => {
    laid = [...at.in.values()].map(String).join('');
    work.ends(j, 0, j.asked.argv.includes('skills/sowing') ? 'laid out' : 'beans');
  };
  assert.equal(await d.ask(await d.thread(), ORDER), 'succeeded', d.lines.slice(-6).join(''));
  assert.deepEqual([vm.orders[0], work.jobs.size], ['start', 2]);
  assert.match(laid, /echo beans/);
  assert.match(answersIn(d.script.seen.at(-1) ?? assert.fail()), /beans/);
  const [run] = d.rows('SELECT run_id FROM desk_jobs');
  assert.ok(
    !existsSync(join(d.root, 'workspaces', String(run?.['run_id']), 'skills')),
    'nothing of it lies here',
  );
  assert.equal(d.rows("SELECT 1 FROM actions WHERE tool = 'shell'").length, 0);
});
