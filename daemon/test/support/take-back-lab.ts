import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { ImportedLine, JsonObject } from '@xinu/proto';
import type { ImportLab } from './import-lab.ts';
import { JOBS, oldFolder } from './old-assistant.ts';

export const lineOf = (known: readonly ImportedLine[], words: string): ImportedLine =>
  known.find((k) => k.text.includes(words)) ?? assert.fail(`no line says "${words}"`);
/** What memory holds, in order. */
export const values = (x: ImportLab): string[] =>
  x.d.rows('SELECT value FROM facts WHERE valid_to IS NULL ORDER BY value').map((r) => String(r['value']));
/** The imports that the page of what is known offers to take back. */
export const offered = async (x: ImportLab, space = 'work'): Promise<string[]> => {
  const page = (await x.d.phone.call('GET', `/memory/search?space=${space}`)) as {
    imports?: { id: string; at: number }[];
  };
  return (page.imports ?? []).map((i) => i.id);
};

/** The files of `home/` whose path has this in it, as they are now. */
export const homeOf = (x: ImportLab, path: RegExp): Record<string, string> =>
  x.d.store.readTx((r) => {
    const view = x.d.host.port('homeRepo').view(r);
    const all = [...(view?.list('') ?? [])].filter((p) => path.test(p));
    return Object.fromEntries(all.map((p) => [p, view?.read(p) ?? '']));
  });
/** The paths of all versions that `home/` has ever had with these words in them. */
export async function everIn(x: ImportLab, words: string): Promise<string[]> {
  const found = new Set<string>();
  for await (const { path, text } of x.d.host.port('homeRepo').versions())
    if (text.includes(words)) found.add(path);
  return [...found];
}
/** The columns of the database in which these words stand. */
export const rowsWith = (x: ImportLab, words: string): string[] =>
  x.d
    .rows(
      "SELECT m.name AS t, c.name AS c FROM sqlite_schema m, pragma_table_info(m.name) c WHERE m.type = 'table'",
    )
    .flatMap(({ t, c }) => {
      const at = `${String(t)}.${String(c)}`;
      try {
        return x.count(`SELECT count(*) FROM "${String(t)}" WHERE instr("${String(c)}", ?)`, words) > 0
          ? [at]
          : [];
      } catch {
        // A table of the word index has columns that nobody can read by themselves.
        return [];
      }
    });
/** The owner changes files by their own hand. */
export async function byHand(x: ImportLab, files: Record<string, string | null>): Promise<void> {
  await x.d.host.port('homeRepo').commit({
    ...{ verb: 'edit', actor: { kind: 'owner', deviceId: x.d.phone.id }, origin: 'owner' },
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
  });
}
/** A bot of the owner, from an import of its own that nobody takes back. */
export async function withReader(t: TestContext, x: ImportLab): Promise<void> {
  const root = oldFolder(t, { 'bots/reader/SOUL.md': 'Name: Reader\n\nReads papers.\n' });
  const [bot] = (await x.list((await x.bring({ root })).id)).bots;
  await x.accept(bot?.proposalId ?? assert.fail('there is no bot'), { signed: true });
}
/** One task and one routine of an old assistant. */
export const WORK = {
  'bots/harbour/SOUL.md': 'Name: Harbour\n\nReads the log.\n',
  'bots/harbour/skills/weekly-report/SKILL.md':
    '---\nname: weekly-report\ndescription: Writes the weekly report\n---\n\nSummarise the log.\n',
  'cron/jobs.json': JSON.stringify({ version: 1, jobs: JOBS.slice(0, 1) }),
};
const OF_READER = /^bots\/reader\/(?:skills|automations)\//;
/** The reader has the task and the routine of an import now. Gives the import, and their files. */
export async function withWork(
  t: TestContext,
  x: ImportLab,
): Promise<{ id: string; files: Record<string, string> }> {
  await withReader(t, x);
  const { id } = await x.bring({ root: oldFolder(t, WORK), targetBot: 'reader' });
  const { tasks, routines } = await x.list(id);
  for (const p of [tasks[0], routines[0]])
    await x.accept(p?.proposalId ?? assert.fail('there is no work'), { signed: true });
  const files = homeOf(x, OF_READER);
  assert.ok(Object.keys(files).some((p) => p.endsWith('/SKILL.md')));
  assert.ok(Object.keys(files).some((p) => p.endsWith('/automation.json')));
  return { id, files };
}
/** The owner removes both, and makes their own under the same names. Gives their files. */
export async function ownInstead(
  x: ImportLab,
  files: Record<string, string>,
): Promise<Record<string, string>> {
  await byHand(x, Object.fromEntries(Object.keys(files).map((p) => [p, null])));
  assert.deepEqual(homeOf(x, OF_READER), {});
  const own = Object.fromEntries(
    Object.entries(files).map(([p, text]) => [
      p,
      text
        .replace('Summarise the log.', 'Count the boats.')
        .replace('List what is due today.', 'Say what I planned.'),
    ]),
  );
  await byHand(x, own);
  assert.deepEqual(homeOf(x, OF_READER), own);
  return own;
}
export const ofReader = (x: ImportLab): Record<string, string> => homeOf(x, OF_READER);

/** What the phone shows before the yes: what goes with it, as `title: words`. */
export async function sheetOf(x: ImportLab, ref: string): Promise<string[]> {
  const { items } = (await x.d.phone.call('GET', `/memory/search?places=1&refs=${ref}`)) as unknown as {
    items: (JsonObject & { title: string; preview: string })[];
  };
  return items.map((i) => `${i.title}: ${i.preview}`);
}
