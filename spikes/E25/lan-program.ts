import { parseArgs } from 'node:util';
import { systemClock } from '../../daemon/src/clock.ts';
import { inherited } from '../../daemon/src/house/local/dialer.ts';
import { MatterDriver } from '../../daemon/src/house/local/matter/driver.ts';
import { HouseProgram } from '../../daemon/src/house/local/program.ts';
import { secretsOver } from '../../daemon/src/house/local/secrets.ts';
import { dialedSigns } from '../../daemon/src/house/local/signs.ts';
import { Things } from '../../daemon/src/house/local/things.ts';
import { createLogger } from '../../daemon/src/log.ts';
import { PatternRedactor } from '../../daemon/src/redact/pattern-redactor.ts';
import { homeDialer, placeHere } from './home-dialer.ts';

// `xinu-house` as `main.ts` puts it together, with a dialer for a real interface in the place of the loopback one.
globalThis.fetch = () => Promise.reject(new Error('the house asks nothing on the internet'));
const { dir = '', families = '4,6' } = parseArgs({
  options: { dir: { type: 'string' }, families: { type: 'string' } },
}).values;
const clock = systemClock;
const log = createLogger({
  write: (line) => process.stderr.write(line),
  ...{ clock, redactor: new PatternRedactor() },
});
process.on('uncaughtException', (e) => {
  process.stderr.write(`${e.stack}\n`);
  process.exit(1);
});
const stream = inherited(3);
const secrets = secretsOver(inherited(4));
const dialer = homeDialer(placeHere(), families.split(',').map(Number) as (4 | 6)[]);
const things = new Things({ dir, clock });
const program = new HouseProgram({
  ...{ stream, dialer, clock, log, signs: dialedSigns({ dialer, clock, log }) },
  drivers: [new MatterDriver({ dir, dialer, secrets, clock, log, things })],
});
const end = (): void => {
  clock.setTimer(5_000, () => process.exit(1));
  void program.stop().then(() => process.exit(0));
};
stream.once('close', end);
process.once('SIGTERM', end);
void program.start();
