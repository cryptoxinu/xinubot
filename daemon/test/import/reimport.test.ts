import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { jobsIn } from '../../src/bots/import/convert/schedule.ts';
import { Keys } from '../../src/bots/import/keys.ts';
import { importStart } from '../support/import-lab.ts';
import { JOBS, oldFolder } from '../support/old-assistant.ts';

test('a changed journal updates the untouched copy and leaves the owner’s edits alone', async (t) => {
  const x = await importStart(t);
  const home = x.d.host.port('homeRepo');
  const source = 'memory/2026-03-01.md';
  const root = oldFolder(t, { [source]: 'The deck is oak.\n' });
  const keep = async (edited = false): Promise<string> => {
    const { id, report } = await x.bring({ root });
    const path = report.items.find((i) => i.as === 'note')?.target;
    assert.ok(path);
    const { known } = await x.list(id);
    assert.equal(known.length, 1);
    const [line] = known;
    assert.ok(line);
    assert.equal(line.ticked, !edited);
    if (edited) assert.match(line.notes.join(), /Keep the spare boards/);
    await x.keep(id, [line.proposalId]);
    return path;
  };
  const path = await keep();
  const original = await home.read(path);
  assert.ok(original?.includes('imported_from'));
  const edited = `${original}Keep the spare boards.\n`;
  await home.commit({
    verb: 'edit',
    actor: { kind: 'owner', deviceId: x.d.phone.id },
    origin: 'owner',
    files: [{ path, text: edited }],
  });
  writeFileSync(join(root, source), 'The deck is ash.\n');
  const copy = await keep(true);
  assert.notEqual(copy, path);
  assert.match((await home.read(copy)) ?? '', /ash/);
  writeFileSync(join(root, source), 'The deck is pine.\n');
  assert.equal(await keep(), copy);
  assert.match((await home.read(copy)) ?? '', /pine/);
  assert.equal(await home.read(path), edited);
});

test('import.same_source: a second assistant with a file of the same name takes no note of the first', async (t) => {
  const x = await importStart(t);
  const home = x.d.host.port('homeRepo');
  const source = 'notes/boat.md';
  const holding = (text: string): string => oldFolder(t, { [source]: `${text}\n` });
  const look = async (root: string) => {
    const { id, report } = await x.bring({ root });
    const line = (await x.list(id)).known.find((k) => k.source === source);
    const path = report.items.find((i) => i.source === source)?.target;
    assert.ok(line !== undefined && path !== undefined);
    return { path, notes: line.notes.join(), keep: () => x.keep(id, [line.proposalId]) };
  };
  const [first, second] = [holding('The boat is red.'), holding('The boat is green.')];
  const red = await look(first);
  await red.keep();
  const green = await look(second);
  assert.notEqual(green.path, red.path);
  assert.doesNotMatch(green.notes, /takes the place/);
  await green.keep();
  assert.match((await home.read(red.path)) ?? '', /red/);
  assert.match((await home.read(green.path)) ?? '', /green/);

  // The same folder once more, and its line says what it does.
  writeFileSync(join(first, source), 'The boat is blue.\n');
  const blue = await look(first);
  assert.equal(blue.path, red.path);
  assert.match(blue.notes, /takes the place of the note that an earlier import of this file brought/);
  // One that still waits goes only for a later state of its own file.
  const third = await look(holding('The boat is white.'));
  assert.ok(![red.path, green.path].includes(third.path));
  assert.equal(x.waiting().filter((w) => w.endsWith(red.path)).length, 1, 'the line of the first is gone');
  writeFileSync(join(first, source), 'The boat is black.\n');
  const black = await look(first);
  assert.equal(black.path, red.path);
  assert.match(black.notes, /takes the place of an older line of this file that still waited/);
  await black.keep();
  assert.match((await home.read(red.path)) ?? '', /black/);
  assert.match((await home.read(green.path)) ?? '', /green/);
});

const identity = { 'bots/harbour/SOUL.md': 'Name: Harbour\n\nReads the log.\n' };
const work = {
  'bots/harbour/skills/weekly-report/SKILL.md':
    '---\nname: weekly-report\ndescription: Writes the weekly report\n---\n\nSummarise the log.\n',
  'cron/jobs.json': JSON.stringify({ version: 1, jobs: JOBS.slice(0, 1) }),
};

test('a preview counts identical routines once per new bot, just as the import does', async (t) => {
  const x = await importStart(t);
  const jobs = ['harbour', 'lantern', 'harbour'].map((agentId, n) => ({
    ...JOBS[0],
    id: `morning-${n}`,
    agentId,
  }));
  const root = oldFolder(t, {
    ...identity,
    'bots/lantern/SOUL.md': 'Name: Lantern\n\nReads the charts.\n',
    'cron/jobs.json': JSON.stringify({ version: 1, jobs }),
  });
  const dry = await x.bring({ root, dryRun: true });
  assert.equal(dry.report.found.routines, 2);
  assert.equal(dry.report.bySkip.duplicate, 1);
  assert.deepEqual(x.waiting(), []);
  assert.equal(x.count('SELECT count(*) FROM import_items'), 0);
  const { id, report } = await x.bring({ root });
  assert.deepEqual(report.found, dry.report.found);
  assert.equal(report.bySkip.duplicate, 1);
  assert.deepEqual((await x.list(id)).routines.map((r) => r.bot).sort(), ['harbour', 'lantern']);
});

test('the same task and routine can go to two bots in one space, once each', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { ...identity, ...work });
  for (const targetBot of ['reader', 'writer']) {
    const seed = oldFolder(t, { [`bots/${targetBot}/SOUL.md`]: `Name: ${targetBot}\n\nReads papers.\n` });
    const [bot] = (await x.list((await x.bring({ root: seed })).id)).bots;
    assert.ok(bot);
    await x.accept(bot.proposalId, { signed: true });
    const { id } = await x.bring({ root, targetBot });
    const { bots, tasks, routines } = await x.list(id);
    assert.equal(bots[0]?.brings, 0);
    assert.deepEqual([tasks[0]?.bot, routines[0]?.bot], [targetBot, targetBot]);
    if (targetBot === 'reader') {
      // Simulate the space-only task key and the source-bot routine key of an earlier version.
      const source = 'bots/harbour/skills/weekly-report/SKILL.md';
      const text = JSON.stringify([['SKILL.md', work[source]]]);
      const keys = new Keys(id, () => x.d.host.clock.now());
      const task = tasks[0];
      const routine = routines[0];
      const schedule = 'cron/jobs.json';
      const [job] = jobsIn(schedule, work[schedule]);
      assert.ok(task && routine && job);
      x.d.store.tx((tx) => {
        const update = tx.prepare('UPDATE import_items SET key = ? WHERE proposal_id = ?');
        update.run([keys.of(tx, source, text, 'task:work'), task.proposalId]);
        const words = JSON.stringify([job.prompt, job.when, job.zone ?? null]);
        update.run([keys.of(tx, schedule, words, 'routine:work:harbour'), routine.proposalId]);
      });
    }
    const again = await x.bring({ root, targetBot });
    assert.equal(again.report.totals.unchanged, 3);
  }
});

test('rejecting a pending bot also rejects later additions only for that bot', async (t) => {
  const x = await importStart(t);
  const first = await x.bring({ root: oldFolder(t, identity) });
  const [bot] = (await x.list(first.id)).bots;
  assert.ok(bot);
  const root = oldFolder(t, {
    ...identity,
    ...work,
    'bots/harbour-two/SOUL.md': 'Name: Harbour Two\n\nChecks the tide.\n',
    'bots/harbour-two/skills/weekly-report/SKILL.md': work['bots/harbour/skills/weekly-report/SKILL.md'],
  });
  const { id } = await x.bring({ root });
  const later = await x.list(id);
  assert.equal(later.bots.find((b) => b.slug === bot.slug)?.proposalId, bot.proposalId);
  assert.equal((await x.list(first.id)).bots[0]?.brings, 2);
  await x.reject(bot.proposalId);
  const after = await x.list(id);
  assert.equal(after.tasks.find((a) => a.bot === bot.slug)?.state, 'rejected');
  assert.equal(after.routines[0]?.state, 'rejected');
  assert.equal(after.tasks.find((a) => a.bot === 'harbour-two')?.state, 'open');
  assert.equal(after.bots.find((b) => b.slug === 'harbour-two')?.brings, 1);
});
