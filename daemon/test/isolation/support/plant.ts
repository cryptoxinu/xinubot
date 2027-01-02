/** Loaded before the daemon when a fault is planted. */
import { cutSource } from '../../support/cut-source.ts';
import { PLANTS, type PlantName } from './plants.ts';

const { searchParams } = new URL(import.meta.url);
Object.assign(globalThis, { planted: { shared: searchParams.get('shared') ?? '' } });
cutSource(PLANTS[searchParams.get('name') as PlantName]);
