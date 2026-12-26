// Runs both candidates over real workbooks: once with no edit, which compares the library's values with the ones that
// Excel stored, and once for each edit that `corpus.py pick` chose. `corpus.py judge` reads the outcome.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Edit } from '../../daemon/test/fixtures/workbooks/edits.ts';
import { apply as library } from './formualizer.ts';
import { apply as patch } from './patch.ts';

const work = process.env['E20_WORK']!;
const out = join(work, 'corpus-out');
mkdirSync(out, { recursive: true });
const plan = JSON.parse(readFileSync(join(work, 'corpus-plan.json'), 'utf8')) as { file: string; edits?: Edit[] }[];
const say = (error: unknown) => ({ ok: false, why: String((error as Error).message ?? error).slice(0, 200) });
const runs = [];
for (const { file, edits } of plan) {
  if (edits === undefined) continue;
  const bytes = readFileSync(join(work, 'corpus/f', file));
  const recalculate = async (changes: Edit[], name: string) => {
    try {
      const result = await library(bytes, changes, { complete: true, raised: true });
      writeFileSync(join(out, name), result.bytes);
      return { ok: true, out: join(out, name) };
    } catch (error) {
      return say(error);
    }
  };
  const baseline = await recalculate([], `base-${file}`);
  const done = [];
  for (const [i, change] of edits.entries()) {
    let own;
    try {
      const result = patch(bytes, [change]);
      const name = join(out, `patch-${i}-${file}`);
      writeFileSync(name, result.bytes);
      own = { ok: true, out: name, manifest: result.manifest, derived: result.derived };
    } catch (error) {
      own = say(error);
    }
    done.push({ change, patch: own, formualizer: baseline.ok ? await recalculate([change], `lib-${i}-${file}`) : baseline });
  }
  runs.push({ file, baseline, edits: done });
}
writeFileSync(join(work, 'corpus-runs.json'), JSON.stringify(runs));
