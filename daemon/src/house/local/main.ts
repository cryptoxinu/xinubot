import { parseArgs } from 'node:util';
import { systemClock } from '../../clock.ts';
import { createLogger } from '../../log.ts';
import { PatternRedactor } from '../../redact/pattern-redactor.ts';
import { inherited, loopbackDialer } from './dialer.ts';
import { MatterDriver } from './matter/driver.ts';
import { HouseProgram } from './program.ts';
import { secretsOver } from './secrets.ts';
import { dialedSigns } from './signs.ts';
import { Things } from './things.ts';
import { WaysOut } from './ways-out.ts';

/** Whoever starts it leaves the channel here, and the way to the secrets and to what it says of the network. */
const CHANNEL_FD = 3;
const SECRETS_FD = 4;
/** For the devices to hear that it goes. */
const LAST_MS = 5_000;

/**
 * `xinu-house`: the one program that speaks with the devices of the home. Until L92j it knows the loopback interface
 * alone, whoever starts it.
 */
function main(): void {
  // The house asks nobody on the internet, whatever a library may want of it (R-460).
  globalThis.fetch = () => Promise.reject(new Error('the house asks nothing on the internet'));
  const { dir, hub } = parseArgs({ options: { dir: { type: 'string' }, hub: { type: 'string' } } }).values;
  if (dir === undefined || hub === undefined) throw new Error('it needs --dir and --hub');
  const clock = systemClock;
  const log = createLogger({
    write: (line) => process.stderr.write(line),
    ...{ clock, redactor: new PatternRedactor() },
  });
  process.on('uncaughtException', (e) => {
    log.error('house.crashed', e);
    process.exit(1);
  });
  const stream = inherited(CHANNEL_FD);
  const secrets = secretsOver(inherited(SECRETS_FD), new WaysOut());
  const dialer = loopbackDialer({ log, clock, hub: Number(hub) });
  const things = new Things({ dir, clock });
  const program = new HouseProgram({
    ...{ stream, clock, log, signs: dialedSigns({ dialer, clock, log }) },
    drivers: [new MatterDriver({ dir, dialer, secrets, clock, log, things })],
  });
  const end = (): void => {
    clock.setTimer(LAST_MS, () => process.exit(1));
    void program.stop().then(() => process.exit(0));
  };
  stream.once('close', end);
  process.once('SIGTERM', end);
  void program.start();
}

main();
