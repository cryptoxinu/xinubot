import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { inLanes } from '../support/fault-harness.ts';
import { type LedgerLab, ledgerLab } from '../support/ledger-lab.ts';

const CHILD = join(import.meta.dirname, '../support/ledger-child.ts');
const TOMB = `tmb_${'1'.padStart(26, '0')}`;
const HOST = 'mac_approval_on_host';

async function killed(root: string, args: string[], fault: string): Promise<boolean> {
  const env: NodeJS.ProcessEnv = { ...process.env, XINU_FAULT: fault };
  delete env['NODE_TEST_CONTEXT'];
  const p = spawn(process.execPath, [CHILD, root, ...args], { env, stdio: ['pipe', 'inherit', 'inherit'] });
  await once(p, 'close');
  return p.signalCode === 'SIGKILL';
}

interface Act {
  name: string;
  prepare(x: LedgerLab): { args: string[]; isDone: () => boolean };
}
const ACTS: Act[] = [
  {
    name: 'purge',
    prepare(x) {
      const id = x.message('gone');
      return { args: [id, TOMB], isDone: () => x.blocks(id) === '[]' };
    },
  },
  {
    name: 'forget',
    prepare(x) {
      const id = x.message('hidden');
      return { args: [id, TOMB], isDone: () => !x.shown(id) };
    },
  },
  {
    name: 'revoke',
    prepare(x) {
      const { deviceId } = x.p.device('one');
      return { args: [deviceId], isDone: () => x.deviceState(deviceId) === 'revoked' };
    },
  },
  {
    name: 'drop',
    prepare(x) {
      const { deviceId, keyId } = x.p.device('one');
      return { args: [deviceId, keyId], isDone: () => x.keyState(keyId) === 'retired' };
    },
  },
  {
    name: 'host off',
    prepare(x) {
      x.p.item('thing_setting', HOST, 'allow');
      return { args: [HOST], isDone: () => !x.p.port('hostApproval').allowed() };
    },
  },
];

test('ledger.order: killed around its line, nothing is gone unrecorded, and what is recorded is done', async (t) => {
  const cases = ACTS.flatMap((act) =>
    ['before_ledger_append', 'after_ledger_append'].map((point) => ({ act, point })),
  );
  await inLanes(3, cases, async ({ act, point }) => {
    const x = await ledgerLab(t);
    const { args, isDone } = act.prepare(x);
    assert.equal(isDone(), false);
    const name = `${act.name}, ${point}`;
    await x.p.crashWith(async () => {
      assert.ok(await killed(x.p.f.dir.root, [act.name, ...args], `${point}:1`), `${name}: it was killed`);
    });
    const noted = x.lines().filter((l) => l.kind !== 'key' || act.name === 'drop');
    // Memory notes a tombstone before it asks for its line, so a start ends that work whether the line is there or not.
    const isRecorded = point === 'after_ledger_append' || act.name === 'purge' || act.name === 'forget';
    assert.deepEqual([noted.length, isDone()], [isRecorded ? 1 : 0, isRecorded], name);
  });
});
