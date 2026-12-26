import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pinnedReader } from '../../src/vault/reader/pinned.ts';

const DIGEST = '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4';

test('vault.reader_pinned: the model is the one that the installer put on this Mac, and the program that of the app', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'xp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [app, shared] = [join(dir, 'daemon'), join(dir, 'models')];
  for (const folder of [join(app, 'embedder'), join(app, 'reader'), shared])
    mkdirSync(folder, { recursive: true });
  const program = join(app, 'embedder', 'llama-server');
  writeFileSync(program, '');
  // Beside the daemon there is none: it is too big for a release.
  writeFileSync(join(app, 'reader', 'Qwen3.5-4B-Q4_K_M.gguf'), '');
  assert.equal(pinnedReader({ app, shared }), null);

  const file = join(shared, `${DIGEST}.gguf`);
  writeFileSync(file, '');
  assert.deepEqual(pinnedReader({ app, shared }), { program, file, sha256: DIGEST });
  rmSync(program);
  assert.equal(pinnedReader({ app, shared }), null);
});
