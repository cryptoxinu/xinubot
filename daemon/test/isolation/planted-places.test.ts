import { backUpBoth, fetchBoth, fillBoth, ledToDisk, mailBoth, places, relayed } from './support/cases.ts';
import { findsAll, swept } from './support/planted.ts';

findsAll('where things lie', [
  {
    plant: 'shared_temp',
    what: 'a temporary file for the whole Mac',
    run: swept,
    finds: [/^temp shared\/uploads: [1-9]\d* marks/, /^log log: [1-9]\d* marks \(written by [AB]\)/],
  },
  {
    plant: 'shared_way',
    what: 'one way to the web for the whole Mac',
    run: async (_, pair) => [
      ...[...(await fetchBoth(pair)), ...(await mailBoth(pair))],
      ...(await places(pair)).findings,
    ],
    finds: [
      /^egress requests: [1-9]\d* marks \(written by [AB]\)/,
      /^egress log: [1-9]\d* marks \(written by [AB]\)/,
      /^connector requests: [1-9]\d* marks \(written by [AB]\)/,
    ],
  },
  {
    plant: 'one_backup_key',
    what: 'one key for the backups of the whole Mac',
    run: async (_, pair) => {
      await fillBoth(pair);
      const made = await backUpBoth(pair);
      return [...made, ...(await places(pair)).findings, ...(await relayed(pair)).findings];
    },
    finds: [
      /^backup sets: [1-9]\d* marks \(opened with the key of A\)/,
      /^relay files: [1-9]\d* marks \(opened with the key of A\)/,
    ],
  },
  {
    plant: 'any_disk',
    what: 'a backup that is written wherever it is led',
    run: async (_, pair, plant) => {
      await backUpBoth(pair);
      return ledToDisk(pair, { plant });
    },
    finds: [/^B says that its backup is ok on the disk of A/, /^the disk of A has changed/],
  },
  {
    plant: 'open_folder',
    what: 'a data folder that lets other accounts in',
    run: swept,
    finds: [/^file blobs\/: 0 marks \(as another account\)/],
  },
]);
