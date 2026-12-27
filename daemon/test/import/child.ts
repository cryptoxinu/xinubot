import '../support/not-the-owners.ts';
import { parseArgs } from 'node:util';
import { runProgram } from '../../src/program.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { trashIn } from '../support/open-folder.ts';

// The program that ships, with the importer of folders on, which no build of the owner has yet.
const { values } = parseArgs({ options: { data: { type: 'string' }, port: { type: 'string' } } });
const { data = '', port = '0' } = values;
await runProgram({
  dir: dataDir(data),
  address: { port: Number(port) },
  toTrash: trashIn(data),
  outside: { importer: true },
});
