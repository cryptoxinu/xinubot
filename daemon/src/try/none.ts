import type { DaemonModule } from '../host.ts';
import { TryFolder } from './folder.ts';

const AGAIN_MS = 5_000;

/**
 * In the place of `tryModule` where a daemon starts without its parts: in rescue, and while it waits for the owner's word.
 * No try-out runs then, and nobody could delete one, so a copy that is there goes. It needs no database for that. `root`:
 * the data folder itself.
 */
export function noTryModule({ root }: { root: string }): DaemonModule {
  let timer: { cancel(): void } | null = null;
  let hasStopped = false;
  return {
    name: 'try',
    // Its turn is first: the other parts begin over a minute, and what is private does not wait for them.
    core: true,
    requires: [],
    wire: () => undefined,
    // Nobody waits for it: this start is there to say what is wrong.
    work(h) {
      const folder = new TryFolder(root);
      const goes = async (): Promise<void> => {
        try {
          if (folder.isEmpty()) return;
          await folder.remove();
          h.log.info('try.gone');
        } catch (e) {
          h.log.error('try.gone', e);
          if (!hasStopped) timer = h.clock.setTimer(AGAIN_MS, () => void goes());
        }
      };
      void goes();
      return Promise.resolve();
    },
    stop() {
      hasStopped = true;
      timer?.cancel();
      return Promise.resolve();
    },
  };
}
