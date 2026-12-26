/**
 * Fetches the pinned embedder for a measurement on GitHub's Linux, and prints the folder that holds it.
 *
 *   node evals/live/skills/fetch-embedder.ts
 *
 * The model file is the one that ships. The program is the same build of llama.cpp, made for Linux. How far its numbers
 * are from those of the Mac has not been measured.
 */
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { MODELS } from '../../memory/embedder.ts';
import { ROOT, isMain } from '../../../tools/src/lib.ts';
import { type PinnedTool, fetchTool, pinnedFile, pinnedTools } from '../../../tools/src/fetch-tools.ts';

const PLATFORM = 'evals-linux-x64';
const SERVER: PinnedTool = {
  ...{ name: 'llama-server', version: 'b10090', platform: PLATFORM },
  url: 'https://github.com/ggml-org/llama.cpp/releases/download/b10090/llama-b10090-bin-ubuntu-x64.tar.gz',
  sha256: '07368c47ab8202002390a8550c699615574e2d6015549493a4c635e336f87675',
};

/** The folder of `llama-server` with its libraries and the model beside it. */
export async function fetchEmbedder(): Promise<string> {
  const model = pinnedTools().find((t) => t.name === 'bekko-embedding');
  if (model === undefined || MODELS['bekko'] === undefined) throw new Error('the model is not pinned');
  await Promise.all([fetchTool(SERVER), fetchTool(model)]);
  const archive = pinnedFile(SERVER.name, { tools: [SERVER], platform: PLATFORM });
  execFileSync('tar', ['-xzf', archive, '-C', join(ROOT, 'tools', '.cache')]);
  const folder = join(ROOT, 'tools', '.cache', 'llama-b10090');
  copyFileSync(pinnedFile(model.name, { platform: model.platform }), join(folder, MODELS['bekko'].file));
  return folder;
}

if (isMain(import.meta.url)) console.log(await fetchEmbedder());
