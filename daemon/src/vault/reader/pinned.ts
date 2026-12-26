import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BUILD_KIND } from '../../build-info.ts';
import type { ModelFiles } from '../../local-model/sandbox.ts';

/** Qwen3.5-4B, 4 bits, Apache-2.0 (docs/plan/dependencies.md). */
const MODEL = {
  name: 'Qwen3.5-4B-Q4_K_M.gguf',
  sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
} as const;

/**
 * The model lies beside the daemon in the signed app, and the program is the one that memory uses. A development build
 * may be told of a folder with both. Nothing here fetches them.
 */
export function pinnedReader(): ModelFiles | null {
  const told = BUILD_KIND === 'release' ? undefined : process.env['XINU_READER_DIR'];
  const program = join(told ?? join(import.meta.dirname, 'embedder'), 'llama-server');
  const file = join(told ?? join(import.meta.dirname, 'reader'), MODEL.name);
  return existsSync(program) && existsSync(file) ? { program, file, sha256: MODEL.sha256 } : null;
}
