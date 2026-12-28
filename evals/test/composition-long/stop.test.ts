import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import { looksInVain, posting } from '../../src/world/story.ts';
import { newWorld } from '../../src/world/world.ts';
import { onMac } from '../../../tools/src/skips.ts';

/** They need the Stop command and the supervisor of the Mac, and compile them; `mac.yml` starts them by name. */
const ON_MAC = { skip: process.platform !== 'darwin' && onMac('only a Mac has them') };
const PACKAGE = join(import.meta.dirname, '../../../apps/mac/Packages/DaemonHost');

/** Runs one test of `WholeDaemonTests.swift`. */
async function swift(t: TestContext, name: string, more: Record<string, string>): Promise<void> {
  const given = process.env['XINU_SWIFT_SCRATCH'];
  const scratch = given ?? mkdtempSync(join(tmpdir(), 'xinu-swift-'));
  if (given === undefined) t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const args = ['test', '--package-path', PACKAGE, '--scratch-path', scratch, '--filter', name];
  // It leaves folders of its own in the temporary one, so that one goes with them.
  const temporary = mkdtempSync(join(tmpdir(), 'xs-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const env = { ...process.env, TMPDIR: temporary, ...more };
  const p = spawn('swift', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [p.stdout, p.stderr]) stream.on('data', (d) => (said += String(d)));
  await once(p, 'close');
  assert.equal(p.exitCode, 0, said.slice(-4000));
  assert.match(said, new RegExp(`Test ${name}\\(\\) passed`), said.slice(-4000));
}

test(
  'composition.stop_hung: Stop ends a daemon that hangs in a dispatch, and the next start says what may have happened',
  ON_MAC,
  async (t) => {
    const w = await newWorld(t, { turns: posting(), start: { leads: true } });
    const run = await w.ask('Tell them when lunch is.');
    await w.runIs(run, 'needs_owner');
    const action = await w.actionOf(run);
    w.outside.hold();
    await w.approve(w.phone, action);
    await w.outside.arrived(1);
    w.daemon.child.kill('SIGSTOP');

    const pid = String(w.daemon.child.pid);
    await swift(t, 'stopEndsADaemonThatHangs', { XINU_STOP_PID: pid, XINU_STOP_DATA: w.root });
    await w.died();
    w.outside.release();
    w.outside.canLook = false;

    await w.start();
    await looksInVain(w, run);
    await w.runIs(run, 'outcome_unknown');
    assert.equal(w.outside.done.length, 1);
  },
);

test(
  'composition.restart_limit: after five failed starts the daemon only says what is wrong, and the owner is told',
  ON_MAC,
  async (t) => {
    const outDir = mkdtempSync(join(tmpdir(), 'xinu-limit-'));
    t.after(() => rmSync(outDir, { recursive: true, force: true }));
    await buildBundles({ kind: 'development', outDir });
    // Where its data folder has to be lies a file, so each start fails.
    const data = join(outDir, 'data');
    writeFileSync(data, 'no folder');
    const start = [process.execPath, '--disable-sigusr1', join(outDir, 'xinud.mjs'), '--data', data];
    await swift(t, 'theFifthFailedStartIsTheLast', { XINU_LIMIT_START: start.join('\n') });
  },
);
