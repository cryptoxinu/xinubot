import { ofRunsThatGo } from '../documents/purge.ts';
import type { RowPlace } from '../memory/purge/rows.ts';

/** What a purge takes out of the jobs on files, also while their module is off: names, checks and lines of the files. */
export const fileJobRows: RowPlace[] = [
  {
    ...{ name: 'file_jobs.args file_jobs.checks file_jobs.outputs file_jobs.fault', table: 'file_jobs' },
    ...{ kind: 'document', ids: 'fjb_', key: 'x.id', at: 'x.created_at', goes: ofRunsThatGo('file_jobs') },
    remove: 'DELETE FROM file_jobs WHERE id = :key',
  },
];
