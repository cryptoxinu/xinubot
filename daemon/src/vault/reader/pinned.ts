import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BUILD_KIND } from '../../build-info.ts';
import type { ModelFiles } from '../../local-model/sandbox.ts';

/** Qwen3.5-4B, 4 bits, Apache-2.0 (docs/plan/dependencies.md). */
const MODEL = {
  name: 'Qwen3.5-4B-Q4_K_M.gguf',
  sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
} as const;

/** Where `scripts/install-mac.sh` puts it: it is too big for the signed app, and nobody but root can change it there (R-299a). */
const SHARED = '/Library/Application Support/Xinu Bot/models';

/**
 * The model lies at the one place of this Mac for all installations, under its digest; the program is the one that memory
 * uses, beside the daemon in the signed app. A development build may be told of a folder with both. Nothing here fetches
 * them.
 */
export function pinnedReader({ app = import.meta.dirname, shared = SHARED } = {}): ModelFiles | null {
  const told = BUILD_KIND === 'release' ? undefined : process.env['XINU_READER_DIR'];
  const program = join(told ?? join(app, 'embedder'), 'llama-server');
  const file = told === undefined ? join(shared, `${MODEL.sha256}.gguf`) : join(told, MODEL.name);
  return existsSync(program) && existsSync(file) ? { program, file, sha256: MODEL.sha256 } : null;
}
