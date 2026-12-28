import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Read,
  TWO,
  accept,
  importFolder,
  lab,
  readImport,
  shown,
  skill,
  waiting,
} from '../extensions/support.ts';

test('import.report: each install, update and return has its own stored proposal to sign', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const signed = new Set<string>();
  const sign = async ({ id, state, report }: Read): Promise<void> => {
    assert.equal(state, 'ready', JSON.stringify(report));
    const proposals = await waiting(d);
    assert.equal(proposals.length, 1);
    const proposal = proposals[0];
    assert.ok(proposal);
    const [row] = d.rows("SELECT report ->> '$.proposalId' AS proposal FROM imports WHERE id = ?", id);
    assert.equal(row?.['proposal'], proposal.id);
    assert.equal(report.proposalId, proposal.id);
    assert.ok(!signed.has(proposal.id));
    await accept(d, report.proposalId);
    signed.add(proposal.id);
  };
  const first = await importFolder(x, 'garden', TWO);
  await sign(first);
  await sign(await importFolder(x, 'garden', { ...TWO, 'skills/peas/SKILL.md': skill('peas') }));
  await sign(await readImport(d, { kind: 'previous', id: first.report.id }));
  assert.equal((await shown(d))[0]?.digest, first.report.digest);
});

test('import.report: a failure after queuing rolls back the proposal and its offer together', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const proposals = d.host.port('proposals');
  const queue = proposals.queue.bind(proposals);
  let queued = false;
  t.mock.method(proposals, 'queue', (...args: Parameters<typeof queue>) => {
    const id = queue(...args);
    if (args[1].kind !== 'extension') return id;
    queued = true;
    throw new Error('stopped after queuing');
  });
  const { state, report } = await importFolder(x, 'garden', TWO);
  assert.ok(queued);
  assert.equal(state, 'failed');
  assert.equal(report.proposalId, undefined);
  assert.deepEqual(await waiting(d), []);
  assert.deepEqual(d.rows("SELECT id FROM proposals WHERE kind = 'extension'"), []);
  assert.deepEqual(d.rows("SELECT id FROM extensions WHERE state = 'offered'"), []);
});
