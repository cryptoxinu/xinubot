import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { chromium } from 'playwright-core';
import { Chrome } from '../../src/browser/chrome/chrome.ts';
import { ProfileFolder } from '../../src/browser/chrome/folder.ts';
import type { ChromeGroup } from '../../src/browser/chrome/group.ts';
import {
  type Proc,
  familyOf,
  macBrowserSystem,
  pinExecutable,
  sameProcess,
} from '../../src/browser/chrome/system.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';
import { codeIs } from '../support/temp-store.ts';

const FOLDER = '/d/profiles/work';
const marker = '--xinu-launch=test';
const BOOT = 'boot-1';
const chrome = pinExecutable(import.meta.filename);

/** A Mac with invented processes. */
function mac(t: TestContext) {
  const records = mkdtempSync(join(tmpdir(), 'xinu-folder-'));
  t.after(() => rmSync(records, { recursive: true, force: true }));
  const clock = new FakeClock();
  const s = {
    boot: BOOT,
    ps: [] as Proc[],
    /** Those that a signal reached, one after the other. */
    ended: [] as number[],
    orders: 0,
    looks: 0,
    /** What the next answer of the Mac waits for. */
    waits: null as Promise<void> | null,
    isSilent: false,
  };
  const system = {
    boot: () => Promise.resolve(s.boot),
    async processesOf() {
      s.looks += 1;
      const { waits } = s;
      s.waits = null;
      const snapshot = [...s.ps];
      await waits;
      if (s.isSilent) throw new Error('/bin/ps gave no answer');
      return snapshot;
    },
    end(ps: readonly Proc[], _signal: string, may = () => true) {
      s.orders += 1;
      // As the Mac does it: who is there now, by all that names a process, and a word before each signal.
      for (const p of [...s.ps]) {
        if (!ps.some((x) => sameProcess(x, p))) continue;
        if (!may()) break;
        s.ended.push(p.pid);
        s.ps = s.ps.filter((x) => x !== p);
      }
      return Promise.resolve();
    },
  };
  const now = Math.floor(clock.now() / 1000);
  const proc = (pid: number, ppid: number, pgid = pid, startedAt = now): Proc => ({
    ...{ pid, ppid, pgid, startedAt, startedMicros: 42, executable: import.meta.filename },
    command: `chrome ${marker} --user-data-dir=${FOLDER}`,
    uid: process.getuid?.() ?? -1,
  });
  const record = (pid: number, more: object = {}): void => {
    mkdirSync(records, { recursive: true });
    const text = JSON.stringify({
      pid,
      startedAt: now,
      startedMicros: 42,
      role: 'browser',
      group: true,
      boot: BOOT,
      ...more,
    });
    writeFileSync(join(records, `${pid}.json`), text);
  };
  return {
    clock,
    s,
    now,
    proc,
    record,
    system,
    records,
    folder: () => new ProfileFolder({ clock, system, records }, FOLDER),
  };
}
const never = (): Promise<never> => new Promise(() => undefined);

test('folder.whose: ended is the child that came with the launch, what hangs below it and its group, and nobody else', async (t) => {
  const { clock, s, now, proc, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  const own = [proc(71, process.pid), proc(72, 71, 71), proc(73, 1, 71), proc(74, 73)];
  const others = [
    proc(80, 1),
    proc(81, 80, 80),
    proc(82, 1, 82, now + 30),
    // Its number is that of a group of ours, but it began before that.
    proc(83, 1, 71, now - 60),
  ];
  // Begun by this program, but in its own group: a tool that it runs, and no browser.
  others.push(proc(84, process.pid, process.pid));
  s.ps = [...others.slice(-1), ...own, ...others.slice(0, -1)];
  const work = f.clear();
  await clock.advance(1000);
  assert.equal(await work, 'other');
  assert.deepEqual(
    [s.ended, s.ps.map((p) => p.pid), f.isClear],
    [[71, 72, 73, 74], [84, 80, 81, 82, 83], true],
  );
});

test('folder.group: what has lost its parent is still ours, and a number that somebody else has by now is not', async (t) => {
  const { clock, s, now, proc, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  s.ps = [proc(71, process.pid), proc(72, 71, 71)];
  assert.deepEqual((await f.processes()).length, 2);
  // The first is gone, and one that nobody had seen has the kernel for its parent.
  s.ps = [proc(75, 1, 71, now + 1)];
  const work = f.clear();
  await clock.advance(1000);
  assert.deepEqual([await work, s.ended], ['gone', [75]]);

  const g = folder();
  g.begins(never(), chrome, marker);
  s.ps = [proc(91, process.pid)];
  await g.processes();
  s.ps = [proc(91, 1, 91, now + 9), proc(92, 91, 91, now + 9)];
  const again = g.clear();
  await clock.advance(1000);
  assert.deepEqual([await again, s.ended], ['other', [75]]);
});

test('folder.reused: a number that goes to somebody else between the look and the signal gets none', async (t) => {
  const { clock, s, proc, system, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  s.ps = [proc(71, process.pid), proc(72, 71, 71)];
  const end = system.end.bind(system);
  system.end = (...args) => {
    // In the same second, so only the exact start tells them apart.
    s.ps = s.ps.map((p) => (p.pid === 72 ? { ...p, ppid: 1, pgid: 72, startedMicros: 43 } : p));
    return end(...args);
  };
  const work = f.clear();
  await clock.advance(1000);
  assert.deepEqual([await work, s.ended, s.ps.map((p) => p.pid)], ['other', [71], [72]]);
});

test('folder.birth: a helper that was seen before it had its own program stays ours, and is ended', async (t) => {
  const { clock, s, now, proc, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  const helper = proc(72, 71, 71);
  s.ps = [proc(71, process.pid), helper];
  await f.processes();
  // The same one, a moment later. The other one only has its number.
  s.ps = [proc(71, process.pid), { ...helper, executable: '/Apps/Chrome Helper' }];
  assert.deepEqual(
    (await f.processes()).map((p) => p.pid),
    [71, 72],
  );
  const work = f.clear();
  await clock.advance(1000);
  assert.deepEqual([await work, s.ended], ['gone', [71, 72]]);

  const g = folder();
  g.begins(never(), chrome, marker);
  s.ps = [proc(81, process.pid), proc(82, 81, 81)];
  await g.processes();
  s.ps = [{ ...proc(82, 1, 82, now), startedMicros: 43, executable: '/Apps/Chrome Helper' }];
  const again = g.clear();
  await clock.advance(1000);
  assert.deepEqual([await again, s.ended], ['other', [71, 72]]);
});

test('folder.unseen: what a Chrome leaves that ended before the first look is ours by the group that we hold', async (t) => {
  const { clock, s, proc, folder } = mac(t);
  const f = folder();
  const group = { id: 71, forget: () => undefined } as unknown as ChromeGroup;
  f.begins(Promise.reject(new Error('it ended')), chrome, marker, clock.now(), group);
  s.ps = [proc(72, 1, 71), proc(80, 1)];
  const work = f.clear();
  await clock.advance(1000);
  assert.deepEqual([await work, s.ended, s.ps.map((p) => p.pid)], ['other', [72], [80]]);
});

test('folder.evidence: that nothing is there is no end of a launch that can still come', async (t) => {
  const { clock, s, proc, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  let isOver = false;
  const work = f.clear().then(() => (isOver = true));
  await clock.advance(5000);
  assert.deepEqual([isOver, f.isClear], [false, false]);
  // It comes late, and is ended.
  s.ps = [proc(71, process.pid)];
  await clock.advance(1000);
  await work;
  assert.deepEqual([s.ended, f.isClear], [[71], true]);

  // The library says that nothing came of it.
  const launch = Promise.withResolvers<void>();
  const g = folder();
  g.begins(launch.promise, chrome, marker);
  const failed = g.clear();
  await clock.advance(1000);
  assert.equal(g.isClear, false);
  launch.reject(new Error('no such file'));
  await clock.advance(1000);
  assert.deepEqual([await failed, g.isClear], ['gone', true]);

  // It did open, and nobody is there any more. A word that comes while the Mac answers waits for the next look.
  const opened = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  const o = folder();
  o.begins(opened.promise, chrome, marker);
  s.waits = answer.promise;
  const [before, over] = [s.looks, o.clear()];
  opened.resolve();
  await settle();
  answer.resolve();
  await clock.advance(1000);
  assert.deepEqual([await over, s.looks - before], ['gone', 2]);
  // With somebody there who can be what it left, that is not known.
  const u = folder();
  u.begins(Promise.resolve(), chrome, marker);
  s.ps = [proc(72, 1, 72, Math.floor(clock.now() / 1000))];
  const unsure = assert.rejects(u.clear(), codeIs('conflict'));
  await clock.advance(20_000);
  await unsure;
  s.ps = [];

  // Nobody ever says it: then it is not over, also not after all its time.
  const h = folder();
  h.begins(never(), chrome, marker);
  const unknown = assert.rejects(h.clear(), codeIs('conflict'));
  await clock.advance(80_000);
  await unknown;
  assert.equal(h.isClear, false);
});

test('folder.unknown: a Mac that does not answer has not said that nothing is there', async (t) => {
  const { clock, s, proc, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  s.ps = [proc(71, process.pid)];
  await f.processes();
  s.isSilent = true;
  const work = assert.rejects(f.clear(), /no answer/);
  await clock.advance(5000);
  await work;
  assert.deepEqual([f.isClear, s.ended], [false, []]);
  // One that never comes back counts the same.
  s.isSilent = false;
  s.waits = never();
  const next = f.clear();
  await clock.advance(30_000);
  assert.deepEqual([await next, f.isClear, s.ended], ['gone', true, [71]]);
  // And before a start: then none begins.
  s.isSilent = true;
  await assert.rejects(folder().prepare(new AbortController().signal), /no answer/);
});

test('folder.once: whoever asks while one is at work waits for that one', async (t) => {
  const { clock, s, proc, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  s.ps = [proc(71, process.pid)];
  const all = [f.clear(), f.clear(), f.clear()];
  await clock.advance(1000);
  assert.deepEqual([await Promise.all(all), s.orders, s.looks], [['gone', 'gone', 'gone'], 1, 2]);
  assert.equal(await f.clear(), 'gone');
  assert.equal(s.looks, 2, 'what is over is not looked for');
});

test('folder.released: what comes back late ends nothing of whoever has the folder now', async (t) => {
  const { clock, s, proc, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  s.ps = [proc(71, process.pid)];
  await f.processes();
  const look = Promise.withResolvers<void>();
  s.waits = look.promise;
  const work = assert.rejects(f.clear(), codeIs('tool_failed'));
  await settle();
  f.release();
  look.resolve();
  await clock.advance(1000);
  await work;
  assert.deepEqual(s.ended, []);
});

test('folder.prepare: what a crash left is ended by our record of it, and nothing without one', async (t) => {
  const { clock, s, now, proc, record, folder, records } = mac(t);
  const { signal } = new AbortController();
  // The whole of it, and only what is left of its group.
  for (const ps of [[proc(71, 1), proc(72, 71, 71)], [proc(72, 1, 71, now + 2)]]) {
    record(71);
    s.ps = ps;
    const work = folder().prepare(signal);
    await clock.advance(1000);
    await work;
    assert.deepEqual(readdirSync(records), []);
    assert.deepEqual(
      s.ended.splice(0),
      ps.map((p) => p.pid),
    );
  }
  for (const more of [{ startedAt: now - 5 }, { role: 'job' }, { boot: 'boot-0' }]) {
    record(71, more);
    s.ps = [proc(71, 1)];
    await assert.rejects(folder().prepare(signal), codeIs('conflict'));
  }
  // Even a child of this program: no launch of this start began it.
  s.ps = [proc(90, process.pid)];
  await assert.rejects(folder().prepare(signal), codeIs('conflict'));
  assert.deepEqual(s.ended, []);
  // One of ours beside it is ended, and the start fails for the other.
  record(71);
  s.ps = [proc(71, 1), proc(80, 1)];
  const work = assert.rejects(folder().prepare(signal), codeIs('conflict'));
  await clock.advance(1000);
  await work;
  assert.deepEqual([s.ended, s.ps.map((p) => p.pid)], [[71], [80]]);
});

test('folder.recovery: helpers move during boot lookup and a reused number stays untouched', async (t) => {
  const { clock, s, proc, record, folder, system, records } = mac(t);
  record(71);
  record(81);
  s.ps = [proc(71, 1), proc(72, 71, 75), proc(73, 72, 75), proc(74, 1, 71), proc(81, 1)];
  Object.assign(system, {
    processesOf: (path: string, groups: ReadonlySet<number>, known: ReadonlySet<number>) =>
      Promise.resolve(familyOf(path, s.ps, process.pid, groups, known)),
  });
  system.boot = () => {
    s.ps = [
      { ...proc(72, 1), command: 'helper' },
      { ...proc(73, 1), command: 'other', startedMicros: 43 },
      { ...proc(74, 1), command: 'helper' },
      proc(81, 1),
    ];
    return Promise.resolve(BOOT);
  };
  const work = assert.rejects(folder().prepare(new AbortController().signal), codeIs('conflict'));
  await clock.advance(1000);
  await work;
  assert.deepEqual(s.ended, [72, 74, 81]);
  assert.deepEqual(
    s.ps.map((p) => p.pid),
    [73],
  );
  assert.deepEqual(readdirSync(records), []);
});

test('folder.cancel_recovery: a verified helper stays known when the next lookup is cancelled', async (t) => {
  const { clock, s, proc, record, folder, system, records } = mac(t);
  const f = folder();
  record(71);
  record(81);
  s.ps = [proc(71, 1), proc(72, 71, 71), proc(81, 1)];
  Object.assign(system, {
    processesOf: (path: string, groups: ReadonlySet<number>, known: ReadonlySet<number>) =>
      Promise.resolve(familyOf(path, s.ps, process.pid, groups, known)),
  });
  const stop = new AbortController();
  let checks = 0;
  t.mock.method(stop.signal, 'throwIfAborted', () => {
    if (++checks === 2) {
      s.ps = [{ ...proc(72, 1), command: 'helper' }];
      stop.abort(new Error('cancelled'));
      throw new Error('cancelled');
    }
  });
  await assert.rejects(f.prepare(stop.signal), /cancelled/);
  const clearing = f.clear();
  await clock.advance(1000);
  assert.equal(await clearing, 'gone');
  assert.deepEqual(s.ended, [72]);
  assert.deepEqual(readdirSync(records), ['81.json']);
});

test('folder.replacement: cleanup leaves a newer record at the same path', async (t) => {
  const { clock, s, proc, record, folder, system, records } = mac(t);
  record(71);
  s.ps = [proc(71, 1)];
  const end = system.end.bind(system);
  system.end = (...args) => {
    record(71, { startedMicros: 43 });
    return end(...args);
  };
  const work = folder().prepare(new AbortController().signal);
  await clock.advance(1000);
  await work;
  assert.deepEqual(readdirSync(records), ['71.json']);
});

test('folder.reverse: an empty answer from before the first sighting cannot end a launch', async (t) => {
  const { clock, s, proc, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  const answer = Promise.withResolvers<void>();
  s.waits = answer.promise;
  const work = f.clear();
  s.ps = [proc(71, process.pid)];
  assert.equal((await f.processes()).length, 1);
  answer.resolve();
  await clock.advance(1000);
  assert.deepEqual([await work, s.ended], ['gone', [71]]);
});

test('folder.main: a later snapshot identifies the leader after its helper, with the exact start', async (t) => {
  const { clock, s, proc, folder } = mac(t);
  const f = folder();
  f.begins(Promise.resolve(), chrome, marker);
  const main = { ...proc(71, process.pid), startedMicros: 999_998 };
  const helper = { ...proc(72, 71, 71), startedMicros: 999_999 };
  s.ps = [helper, { ...main, command: 'chrome' }];
  const found = f.main(new AbortController().signal);
  await settle();
  s.ps = [helper, main];
  await clock.advance(1000);
  assert.deepEqual(await found, main);
  assert.equal(s.looks, 2);
  s.ps = [{ ...main, startedMicros: 999_999 }];
  assert.deepEqual(await f.processes(), []);
});

test('folder.main: repeated sightings never qualify an old leader or a different launch', async (t) => {
  const { clock, s, proc, now, folder } = mac(t);
  const f = folder();
  f.begins(Promise.resolve(), chrome, marker);
  s.ps = [
    { ...proc(71, process.pid, 71, now - 2), startedMicros: 999_999 },
    { ...proc(72, process.pid), command: `chrome ${marker}2 --user-data-dir=${FOLDER}` },
  ];
  const found = f.main(new AbortController().signal);
  await clock.advance(2000);
  assert.equal(await found, undefined);
  assert.deepEqual(s.ended, []);
});

test('folder.main: cancellation cuts off the wait for another snapshot', async (t) => {
  const { clock, s, proc, folder } = mac(t);
  const f = folder();
  f.begins(Promise.resolve(), chrome, marker);
  const stop = new AbortController();
  const stopped = assert.rejects(f.main(stop.signal), /cancelled/);
  await settle();
  stop.abort(new Error('cancelled'));
  s.ps = [proc(71, process.pid)];
  await clock.advance(1000);
  await stopped;
  assert.deepEqual([s.looks, s.ended], [1, []]);
});

test('folder.detached: only the executable, launch and profile together identify the leader', async (t) => {
  const { s, proc, folder } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  s.ps = [
    { ...proc(71, process.pid), executable: 'tool' },
    { ...proc(72, process.pid), command: `chrome --user-data-dir=${FOLDER}` },
    { ...proc(73, process.pid), command: `chrome ${marker} --output=${FOLDER}` },
    { ...proc(74, process.pid), uid: -1 },
  ];
  assert.deepEqual(await f.processes(), []);
  s.ps.push(proc(75, process.pid));
  assert.deepEqual(
    (await f.processes()).map((p) => p.pid),
    [75],
  );
});

test('folder.hardlink: only the same file and the child of this launch qualify', async (t) => {
  const { s, proc, folder, records, now } = mac(t);
  const trusted = join(records, 'Chrome');
  const alternate = join(await fs.realpath(records), 'other', 'Chrome');
  await fs.mkdir(join(records, 'other'));
  await fs.writeFile(trusted, 'one');
  await fs.link(trusted, alternate);
  const f = folder();
  const pin = pinExecutable(trusted);
  f.begins(never(), pin, marker);
  const main = { ...proc(71, process.pid), executable: alternate };
  for (const change of [
    { uid: -1 },
    { ppid: 1 },
    { pgid: 72 },
    { pid: 1, pgid: 1 },
    { startedAt: now - 2 },
    { command: `chrome ${marker}2 --user-data-dir=${FOLDER}` },
    { command: `chrome ${marker} --user-data-dir=${FOLDER}2` },
  ]) {
    s.ps = [{ ...main, ...change }];
    assert.deepEqual(await f.processes(), []);
  }
  s.ps = [main];
  assert.deepEqual(await f.main(new AbortController().signal), main);
  assert.deepEqual(await f.processes(), [main]);
  for (const change of [{ startedMicros: 43 }, { uid: -1 }]) {
    s.ps = [{ ...main, ...change }];
    assert.deepEqual(await f.processes(), []);
  }
  s.ps = [main];
  await fs.unlink(alternate);
  await fs.writeFile(alternate, 'one');
  assert.deepEqual(await f.processes(), []);
  assert.equal(sameProcess({ ...main, pin }, main), false);
  assert.equal(await f.clear(), 'other');
  assert.deepEqual(s.ended, []);
});

test('folder.renamed: a Chrome that was seen before its program got a second name stays ours, and is ended', async (t) => {
  const { clock, s, proc, folder, records } = mac(t);
  const trusted = join(records, 'Chrome');
  const alternate = join(await fs.realpath(records), 'other', 'Chrome');
  await fs.mkdir(join(records, 'other'));
  await fs.writeFile(trusted, 'one');
  const f = folder();
  f.begins(never(), pinExecutable(trusted), marker);
  const main = { ...proc(71, process.pid), executable: trusted };
  s.ps = [main];
  assert.deepEqual(await f.processes(), [main]);
  await fs.link(trusted, alternate);
  const renamed = { ...main, executable: alternate };
  // Another start, another account and another file under that name are still somebody else.
  for (const change of [{ startedMicros: 43 }, { uid: -1 }, { executable: import.meta.filename }]) {
    s.ps = [{ ...renamed, ...change }];
    assert.deepEqual(await f.processes(), []);
  }
  await fs.rename(alternate, `${alternate}.kept`);
  await fs.writeFile(alternate, 'one');
  s.ps = [renamed];
  assert.deepEqual(await f.processes(), []);
  await fs.rename(`${alternate}.kept`, alternate);
  // A helper that is first seen after that comes with it.
  const helper = proc(72, 1, 71);
  s.ps = [renamed, helper];
  assert.deepEqual(await f.processes(), [renamed, helper]);
  const work = f.clear();
  await clock.advance(1000);
  assert.deepEqual([await work, s.ended, f.occupied], ['gone', [71, 72], false]);
});

test('folder.renamed_back: a Chrome that was seen by the second name of its program first stays ours by the first one', async (t) => {
  const { clock, s, proc, folder, records } = mac(t);
  const trusted = join(records, 'Chrome');
  const alternate = join(await fs.realpath(records), 'other', 'Chrome');
  await fs.mkdir(join(records, 'other'));
  await fs.writeFile(trusted, 'one');
  await fs.link(trusted, alternate);
  const f = folder();
  f.begins(never(), pinExecutable(trusted), marker);
  const main = { ...proc(71, process.pid), executable: alternate };
  s.ps = [main];
  assert.deepEqual(await f.processes(), [main]);
  const back = { ...main, executable: trusted };
  for (const change of [{ startedMicros: 43 }, { uid: -1 }, { executable: import.meta.filename }]) {
    s.ps = [{ ...back, ...change }];
    assert.deepEqual(await f.processes(), []);
  }
  s.ps = [back];
  assert.deepEqual(await f.processes(), [back]);
  const work = f.clear();
  await clock.advance(1000);
  assert.deepEqual([await work, s.ended, f.occupied], ['gone', [71], false]);
});

test('folder.hardlink: missing files, symbolic links and replacements give no ownership', async (t) => {
  const { s, proc, folder, records } = mac(t);
  const trusted = join(records, 'Chrome');
  const alternate = join(await fs.realpath(records), 'other', 'Chrome');
  await fs.mkdir(join(records, 'other'));
  assert.throws(() => pinExecutable(trusted));
  assert.throws(() => pinExecutable(records));
  await fs.writeFile(trusted, 'one');
  const f = folder();
  f.begins(never(), pinExecutable(trusted), marker);
  s.ps = [{ ...proc(71, process.pid), executable: alternate }];
  assert.deepEqual(await f.processes(), []);
  const alias = join(await fs.realpath(records), 'alias');
  await fs.symlink(records, alias);
  s.ps = [{ ...proc(71, process.pid), executable: join(alias, 'Chrome') }];
  assert.deepEqual(await f.processes(), []);
  s.ps = [{ ...proc(71, process.pid), executable: alternate }];
  await fs.symlink(trusted, alternate);
  assert.throws(() => pinExecutable(alternate));
  assert.deepEqual(await f.processes(), []);
  await fs.unlink(alternate);
  await fs.writeFile(alternate, 'one');
  assert.deepEqual(await f.processes(), []);
  await fs.unlink(alternate);
  await fs.link(trusted, alternate);
  await fs.unlink(trusted);
  assert.deepEqual(await f.processes(), []);
  await fs.symlink(alternate, trusted);
  assert.deepEqual(await f.processes(), []);
  await fs.unlink(trusted);
  await fs.writeFile(trusted, 'two');
  assert.deepEqual(await f.processes(), []);
  s.ps = [{ ...proc(71, process.pid), executable: trusted }];
  assert.deepEqual(await f.processes(), []);
  await fs.unlink(alternate);
  await fs.link(trusted, alternate);
  s.ps = [{ ...proc(71, process.pid), executable: alternate }];
  assert.deepEqual(await f.processes(), []);
});

test('folder.identity: uncertain records and a reused number never authorize a signal', async (t) => {
  const { s, proc, record, folder, clock } = mac(t);
  const { signal } = new AbortController();
  for (const more of [{ boot: undefined }, { pid: 72 }, { group: false }, { startedMicros: undefined }]) {
    record(71, more);
    s.ps = [proc(72, 1, 71)];
    const work = assert.rejects(folder().prepare(signal), codeIs('conflict'));
    await clock.advance(1000);
    await work;
  }
  record(71);
  s.boot = '';
  s.ps = [proc(72, 1, 71)];
  const unknown = assert.rejects(folder().prepare(signal), codeIs('conflict'));
  await clock.advance(1000);
  await unknown;
  s.boot = BOOT;
  s.ps = [{ ...proc(71, 1), startedMicros: 43 }];
  await assert.rejects(folder().prepare(signal), codeIs('conflict'));
  assert.deepEqual(s.ended, []);
});

test('folder.publication: a late boot answer cannot publish after cancellation', async (t) => {
  const { clock, s, proc, system, records } = mac(t);
  const app = join(records, 'Chrome.app');
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(app, 'Contents', 'MacOS', 'Google Chrome'), '');
  const boot = Promise.withResolvers<string>();
  const asked = Promise.withResolvers<void>();
  system.boot = () => {
    asked.resolve();
    return boot.promise;
  };
  t.mock.method(
    chromium,
    'launchPersistentContext',
    (profile: string, options: { executablePath: string; args: string[] }) => {
      const command = `${options.executablePath} ${options.args.join(' ')} --user-data-dir=${profile}`;
      s.ps = [{ ...proc(71, process.pid), executable: options.executablePath, command }];
      // The child already exists while the library is still returning its launch promise.
      clock.set(2500);
      return Promise.resolve({
        on: () => undefined,
        addInitScript: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  );
  const stop = new AbortController();
  const way = {
    issue: () =>
      Promise.resolve({ id: 'test', host: '127.0.0.1' as const, port: 1234, username: '', password: '' }),
    revoke: () => undefined,
  };
  const start = Chrome.start(
    {
      clock,
      records,
      system: { ...macBrowserSystem, ...system, socketsOf: () => Promise.resolve([]) },
      proxy: () => way,
    },
    {
      app,
      profile: join(records, 'work'),
      downloads: records,
      signal: stop.signal,
      onFault: () => undefined,
      onGone: () => undefined,
    },
  );
  const stopped = assert.rejects(start, /cancelled/);
  await asked.promise;
  stop.abort(new Error('cancelled'));
  await clock.advance(1000);
  await stopped;
  boot.resolve(BOOT);
  await settle();
  assert.deepEqual(readdirSync(records).sort(), ['Chrome.app', 'work']);
});

test('folder.rename: cancellation waits for an in-flight rename and removes its record', async (t) => {
  const { clock, s, proc, folder, records } = mac(t);
  const f = folder();
  const main = proc(71, process.pid);
  f.begins(never(), chrome, marker);
  s.ps = [main];
  await f.processes();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof rename>) => {
    entered.resolve();
    await resume.promise;
    await rename(...args);
  });
  const stop = new AbortController();
  const cancelled = assert.rejects(f.record(main, stop.signal), /cancelled/);
  await entered.promise;
  stop.abort(new Error('cancelled'));
  const clearing = f.clear();
  await settle();
  assert.deepEqual([s.ended, readdirSync(records)], [[], ['71.json.new']]);
  resume.resolve();
  await clock.advance(1000);
  await cancelled;
  assert.deepEqual([await clearing, s.ended, readdirSync(records)], ['gone', [71], []]);
});

test('folder.moved: a known helper that leaves its group remains ours until its exact start disappears', async (t) => {
  const { clock, s, proc, folder, system } = mac(t);
  const f = folder();
  f.begins(never(), chrome, marker);
  s.ps = [proc(71, process.pid), proc(72, 71, 71)];
  await f.processes();
  s.ps = [{ ...proc(72, 1), command: '' }];
  const list = system.processesOf.bind(system);
  Object.assign(system, {
    processesOf: (_path: string, _groups: Set<number>, known: Set<number>) =>
      known?.has(72) ? list() : Promise.resolve([]),
  });
  const work = f.clear();
  await clock.advance(1000);
  assert.deepEqual([await work, s.ended], ['gone', [72]]);
});

test('folder.retry: a failed proxy cannot retry over a new occupant', async (t) => {
  const { clock, records, system, proc, s } = mac(t);
  let tries = 0;
  const way = {
    issue: () => {
      tries++;
      s.ps = [proc(71, 1)];
      return Promise.reject(new Error('no way out'));
    },
    revoke: () => undefined,
  };
  const start = Chrome.start(
    {
      clock,
      records,
      system: { ...macBrowserSystem, ...system, socketsOf: () => Promise.resolve([]) },
      proxy: () => way,
    },
    {
      app: '/Chrome',
      profile: join(records, 'work'),
      downloads: records,
      onFault: () => undefined,
      onGone: () => undefined,
    },
  );
  const refused = assert.rejects(start, codeIs('conflict'));
  await clock.advance(2000);
  await refused;
  assert.deepEqual([tries, s.ended], [1, []]);
});
