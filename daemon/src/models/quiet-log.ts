import type { Logger } from '../log.ts';

/** The same log, for places where money or an answer depends on what comes next: a line that fails is lost, no more. */
export function quietLog(log: () => Logger): () => Logger {
  const quietly = (write: () => void): void => {
    try {
      write();
    } catch {
      // There is nowhere left to say it.
    }
  };
  const quiet: Logger = {
    info: (...line) => quietly(() => log().info(...line)),
    error: (...line) => quietly(() => log().error(...line)),
  };
  return () => quiet;
}
