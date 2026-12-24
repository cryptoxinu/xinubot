/**
 * The daemon as `main.ts` starts it, with the internet of the test: `--web <port> <file of the authority>` and
 * `--proof <public key>` for its made-up releases. With `--sick` one of its parts does not come up.
 */
import { provesWith } from './update-proof.ts';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { StoredAuditLog } from '../../src/audit/log.ts';
import { errorFields } from '../../src/errors.ts';
import { type Outside, run } from '../../src/program.ts';
import { FakeNetwork, PUBLIC } from './fake-network.ts';
import { RELEASE_HOSTS } from './fixture-web.ts';

const { values } = parseArgs({
  options: {
    ...{ data: { type: 'string' }, port: { type: 'string' }, web: { type: 'string' } },
    ...{ ca: { type: 'string' }, proof: { type: 'string' }, sick: { type: 'boolean' } },
  },
});
const net = new FakeNetwork();
for (const name of RELEASE_HOSTS) net.names.set(name, [PUBLIC.a]);
net.places.set(PUBLIC.a, Number(values.web));
const outside: Outside = {
  web: { net, ca: readFileSync(values.ca ?? '', 'utf8') },
  proves: provesWith(values.proof ?? ''),
};
if (values.sick === true)
  StoredAuditLog.prototype.verify = () => {
    throw new Error('sick on purpose');
  };
try {
  await run(values.data ?? '', { port: Number(values.port) }, outside);
} catch (e) {
  console.error(errorFields(e));
  process.exit(1);
}
