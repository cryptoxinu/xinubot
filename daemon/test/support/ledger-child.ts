/**
 * One act that takes something away, in a daemon of its own that a test kills with `XINU_FAULT`. It gets the data
 * folder, the act and what it is done to.
 */
import type { TestContext } from 'node:test';
import { dataDir } from '../../src/store/datadir.ts';
import { rest } from './engine-start.ts';
import { ledgerLab } from './ledger-lab.ts';
import { endWithParent } from './orphan.ts';

endWithParent();
const [root = '', act = '', id = '', more = ''] = process.argv.slice(2);
const x = await ledgerLab({ after: () => undefined } as unknown as TestContext, { dir: dataDir(root) });
const devices = x.p.port('devices');
switch (act) {
  case 'purge':
    await x.purger.purge(more, [id]);
    break;
  case 'forget':
    await x.purger.forget(more, [id]);
    break;
  case 'revoke':
    devices.revoke(id, 'owner');
    break;
  case 'drop':
    devices.dropApproval(id, more, 'owner');
    break;
  case 'host off':
    x.p.tx((t) => {
      t.prepare('DELETE FROM policy_items WHERE key = ?').run([id]);
      x.ledger.hostApprovalOff(t, id);
    });
    break;
  default:
    throw new Error(`no act has the name ${act}`);
}
await rest();
process.exit(0);
