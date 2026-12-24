/** Writes the vectors of the synthetic world: `node embed-world.ts <folder> <model> <plain|header> <rows>`. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPLE, Llama, MODELS, apple } from './embed.ts';
import { Store, embedText } from './store.ts';
import { buildWorld } from './world.ts';

const [dir = '', name = '', how = 'header', rows = '50000'] = process.argv.slice(2);
const model = [...MODELS, ...APPLE].find((m) => m.name === name);
if (model === undefined) throw new Error(`no model ${name}`);
const world = buildWorld(Number(rows));
const names = new Store(':memory:', [], world.people, []);
const llama = new Llama(18400 + MODELS.indexOf(model));
try {
  if (!APPLE.includes(model))
    await llama.start(join(dir, 'dl', model.file), [
      '--embedding',
      '--pooling',
      model.pooling,
      '-ngl',
      '99',
      '-c',
      '16384',
      '-np',
      '32',
      '-b',
      '4096',
      '-ub',
      '4096',
    ]);
  const embed = (t: string[], batch?: number): Promise<Float32Array> =>
    APPLE.includes(model) ? apple(join(dir, 'run', 'apple'), model, t) : llama.embed(t, model.dim, batch);
  const t = performance.now();
  const v = await embed(world.items.map((i) => model.text + embedText(i, how as 'plain' | 'header')));
  const seconds = (performance.now() - t) / 1000;
  const base = join(dir, 'run', `${name}-${how}-${rows}`);
  writeFileSync(`${base}.f32`, v);
  // The question as asked, and with the full name of a person written behind a nickname.
  const asked = world.questions.map((q) => model.query + q.text);
  const known = world.questions.map((q) => {
    const more = names
      .entities(q.text)
      .filter((p) => !q.text.includes(p.name))
      .map((p) => p.name);
    return model.query + q.text + (more.length > 0 ? ` (${more.join(', ')})` : '');
  });
  writeFileSync(`${base}.q.f32`, await embed(asked, 64));
  writeFileSync(`${base}.k.f32`, await embed(known, 64));
  console.log(name, how, rows, 'seconds', seconds.toFixed(0));
} finally {
  await llama.stop();
}
