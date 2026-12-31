import { ofRunsThatGo } from '../documents/purge.ts';
import type { RowPlace } from '../memory/purge/rows.ts';

/**
 * What a purge takes out of the work in the bot's own Mac, also while its module is off. The folder of a project goes there
 * before the next job, as no row names it any more.
 */
export const deskWorkRows: RowPlace[] = [
  {
    ...{ name: 'desk_projects.name desk_projects.repository desk_projects.hosts', table: 'desk_projects' },
    ...{ kind: 'document', ids: 'dpr_', key: 'x.id', at: 'x.created_at' },
    goes: ofRunsThatGo('desk_projects'),
    remove: 'DELETE FROM desk_projects WHERE id = :key',
  },
  {
    ...{ name: 'desk_jobs.command desk_jobs.left_over', table: 'desk_jobs', kind: 'document' },
    ...{ ids: 'djb_', key: 'x.id', at: 'x.created_at', goes: ofRunsThatGo('desk_jobs') },
    remove: 'DELETE FROM desk_jobs WHERE id = :key',
  },
];
