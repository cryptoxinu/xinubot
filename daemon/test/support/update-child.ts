/**
 * The daemon as `main.ts` starts it, with the internet of the test: `--web <port> <file of the authority>` and
 * `--proof <public key>` for its made-up releases. With `--sick` one of its parts does not come up. A release takes no
 * argument of a test, so they also come by `XINU_TEST_ARGS`.
 */
import { provesWith } from './update-proof.ts';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { StoredAuditLog } from '../../src/audit/log.ts';
import { errorFields } from '../../src/errors.ts';
import { type Outside, runProgram } from '../../src/program.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { FakeNetwork, PUBLIC } from './fake-network.ts';
import { RELEASE_HOSTS } from './fixture-web.ts';
import { trashIn } from './open-folder.ts';

const more = JSON.parse(process.env['XINU_TEST_ARGS'] ?? '[]') as string[];
const { values } = parseArgs({
  args: [...more, ...process.argv.slice(2)],
  options: {
    ...{ data: { type: 'string' }, port: { type: 'string' }, web: { type: 'string' } },
    ...{ ca: { type: 'string' }, proof: { type: 'string' }, sick: { type: 'boolean' } },
    ...{ trial: { type: 'string' }, falls: { type: 'string' } },
    rescue: { type: 'boolean' },
  },
});
const net = new FakeNetwork();
for (const name of RELEASE_HOSTS) net.names.set(name, [PUBLIC.a]);
net.places.set(PUBLIC.a, Number(values.web));
const outside: Outside = {
  web: { net, ca: readFileSync(values.ca ?? '', 'utf8') },
  proves: provesWith(values.proof ?? ''),
  trialMs: Number(values.trial ?? 300),
};
if (values.sick === true)
  StoredAuditLog.prototype.verify = () => {
    throw new Error('sick on purpose');
  };
// It comes up, and falls once the bots work.
if (values.falls !== undefined) {
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = (text) => {
    if (String(text).includes('"update.trial"')) setTimeout(() => process.exit(9), Number(values.falls));
    return write(text);
  };
}
try {
  const { data = '', port, rescue = false } = values;
  const address = port === undefined ? null : { port: Number(port) };
  mkdirSync(join(data, 'run'), { recursive: true, mode: 0o700 });
  writeFileSync(join(data, 'run', 'update-reader'), 'fixture_reader_only', { mode: 0o600 });
  await runProgram({ dir: dataDir(data), address, outside, rescue, toTrash: trashIn(data) });
} catch (e) {
  console.error(errorFields(e));
  process.exit(1);
}
