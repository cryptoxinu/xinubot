import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BUILD_KIND } from '../../build-info.ts';
import type { PinnedModel } from './child.ts';

/** Bekko A25M, 8 bits (docs/plan/dependencies.md). Another file gets another number, and all vectors are made again. */
const MODEL = {
  model: 1,
  name: 'bekko-embedding-v1-a25m-Q8_0.gguf',
  sha256: 'f905325002c0ac60729f0abefaf5ea515a8e233f74fe07445ec2a613b5694795',
} as const;

/**
 * The two files lie beside the daemon in the signed app. A development build may be told of another folder. Nothing
 * here fetches them.
 */
export function pinnedModel(): PinnedModel | null {
  const told = BUILD_KIND === 'release' ? undefined : process.env['XINU_EMBEDDER_DIR'];
  const folder = told ?? join(import.meta.dirname, 'embedder');
  const [program, file] = [join(folder, 'llama-server'), join(folder, MODEL.name)];
  return existsSync(program) ? { model: MODEL.model, program, file, sha256: MODEL.sha256 } : null;
}
