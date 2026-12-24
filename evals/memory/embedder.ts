import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { systemClock } from '../../daemon/src/clock.ts';
import type { Logger } from '../../daemon/src/log.ts';
import { EmbedderChild, type PinnedModel } from '../../daemon/src/memory/embed/child.ts';
import type { After, Embed } from './lab.ts';

/** The two candidates of docs/plan/dependencies.md, as files in one folder beside `llama-server`. */
export const MODELS: Readonly<Record<string, Omit<PinnedModel, 'program'>>> = {
  bekko: {
    model: 1,
    file: 'bekko-embedding-v1-a25m-Q8_0.gguf',
    sha256: 'f905325002c0ac60729f0abefaf5ea515a8e233f74fe07445ec2a613b5694795',
  },
  granite: {
    model: 2,
    file: 'granite-embedding-97M-multilingual-r2-Q8_0.gguf',
    sha256: '25155b89638e501ac33495fa278d551d7545e1e2f62722a499bba1f064c080f2',
    pooling: 'cls',
  },
};

/** The product's own child in its sandbox, awake and ready. Its socket lies in a folder that is gone afterwards. */
export async function realEmbedder(
  t: After,
  folder: string,
  name = 'bekko',
): Promise<{ embed: Embed; pid: () => number | undefined }> {
  const known = MODELS[name];
  if (known === undefined) throw new Error(`no model is called ${name}`);
  // Short, because the path of a socket may have about a hundred characters.
  const dir = mkdtempSync('/tmp/xinu-embed-');
  const pinned = { ...known, program: join(folder, 'llama-server'), file: join(folder, known.file) };
  let child!: EmbedderChild;
  const awake = new Promise<void>((done, fail) => {
    child = new EmbedderChild({
      ...{ clock: systemClock, log: () => ({ error: () => undefined }) as unknown as Logger, pinned },
      ...{ socket: join(dir, 'embed.sock'), woken: done, slept: () => undefined },
      report: (why) => {
        if (why !== null) fail(new Error(why));
      },
    });
    child.wake();
  });
  t.after(() => {
    child.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await awake;
  return { embed: (texts) => child.embed(texts, new AbortController().signal), pid: () => child.pid };
}
