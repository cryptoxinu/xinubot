import { XinuError } from '../../errors.ts';
import type { Adapter } from '../wire.ts';
import type { Wire } from '../types.ts';

const loaders: Record<Wire, () => Promise<{ adapter: Adapter }>> = {
  anthropic: () => import('./anthropic.ts'),
  openai: () => import('./openai.ts'),
  google: () => import('./google.ts'),
  openai_compatible: () => import('./openai-compatible.ts'),
};
/**
 * The adapters that may be offered and used (R-074). This list is kept by hand: one that fails its live run (E1), or whose
 * run lacks a required case, is taken out here, and every profile that needs it then reads as misconfigured.
 */
export const RELEASED: readonly Wire[] = ['anthropic', 'openai', 'google', 'openai_compatible'];
const loaded = new Set<Wire>();

/** Those that ask for pictures. They need no library: one request, and one answer that is read whole. */
const makers: Partial<Record<Wire, () => Promise<{ adapter: Adapter }>>> = {
  openai: () => import('./openai-pictures.ts'),
  google: () => import('./google-pictures.ts'),
};

/** Loads an adapter, and the library behind it, on the first request that needs it. */
export async function loadAdapter(wire: Wire, makes?: 'pictures'): Promise<Adapter> {
  if (makes === 'pictures') {
    const load = makers[wire];
    if (load === undefined) throw new XinuError('unsupported', 'nobody makes pictures there');
    return (await load()).adapter;
  }
  const { adapter } = await loaders[wire]();
  loaded.add(wire);
  return adapter;
}
export const loadedAdapters = (): Wire[] => [...loaded];
