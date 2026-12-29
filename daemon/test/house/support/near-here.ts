import { type Duplex, duplexPair } from 'node:stream';
import { systemClock } from '../../../src/clock.ts';
import { sayWaysOut } from '../../../src/house/local/ways-out.ts';
import { nearProgram } from '../../../src/house/near/program.ts';
import { simulatedOpen } from '../../../src/house/near/send.ts';
import type { NearSide } from '../../../src/house/ports.ts';
import { ROUTER } from '../../../src/house/simulated-host.ts';
import { createLogger } from '../../../src/log.ts';
import { PatternRedactor } from '../../../src/redact/pattern-redactor.ts';

/**
 * What `xinu-near` does for things of the simulated house, in this process: the same code over the same sockets. On a busy
 * machine a process of its own for each thing takes longer to start than whoever asked waits.
 */
export function nearHere(): NearSide {
  const running = new Map<number, Duplex[]>();
  const stop = (slot: number): Promise<void> => {
    for (const end of running.get(slot) ?? []) end.destroy();
    running.delete(slot);
    return Promise.resolve();
  };
  const clock = systemClock;
  const log = createLogger({
    write: (line) => process.stderr.write(line),
    ...{ clock, redactor: new PatternRedactor() },
  });
  return {
    async start(slot, port) {
      await stop(slot);
      const [stream, its] = duplexPair();
      const [host, itsHost] = duplexPair();
      const ends = [stream, its, host, itsHost];
      for (const end of ends) end.on('error', () => undefined);
      nearProgram({
        open: simulatedOpen,
        ...{ stream: its, host: itsHost, port, clock, log },
        faces: () => ({ simulated: [{ address: '127.0.0.9', cidr: '127.0.0.9/8', internal: false }] }),
        isFrom: (address) => address === '127.0.0.1',
      });
      sayWaysOut(host, [ROUTER]);
      running.set(slot, ends);
      return { stream, onEnd: (fn) => void stream.once('close', fn) };
    },
    stop,
  };
}
