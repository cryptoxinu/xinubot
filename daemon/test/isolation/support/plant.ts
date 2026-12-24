/** Loaded before the daemon when a fault is planted: changes the source on its way in, and never the file. */
import { registerHooks } from 'node:module';
import { PLANTS, type PlantName } from './plants.ts';

const { searchParams } = new URL(import.meta.url);
const plant = PLANTS[searchParams.get('name') as PlantName];
Object.assign(globalThis, { planted: { shared: searchParams.get('shared') ?? '' } });

registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    const cuts = plant.filter(({ file }) => url.endsWith(`/daemon/src/${file}`));
    if (cuts.length === 0) return loaded;
    let source = Buffer.from(loaded.source as Uint8Array).toString();
    for (const { file, from, to } of cuts) {
      // Code that has moved on since makes the plant fail, and not pass unseen.
      if (source.split(from).length !== 2) throw new Error(`the plant no longer fits ${file}`);
      source = source.replace(from, () => to);
    }
    return { ...loaded, source };
  },
});
