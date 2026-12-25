import type { ModelInfo } from '../../../daemon/src/models/types.ts';
import type { Findable } from '../../../daemon/src/skills/find.ts';
import { listed } from '../../../daemon/src/skills/listed.ts';
import { draftOf } from '../../../daemon/src/tasks/teach/draft.ts';
import { filesOf } from '../../../daemon/src/tasks/teach/files.ts';
import { madeOf } from '../../../daemon/src/tasks/teach/proposal.ts';
import { saidIn } from '../../../daemon/src/tasks/teach/said.ts';
import set from '../../tasks-teaching/requests.json' with { type: 'json' };
import type { LiveLab } from '../models/lab.ts';
import { type FindReport, type Said, askAll } from '../skills/find.ts';

export const REQUESTS: readonly Said[] = set.requests;

/** The tasks that these sentences teach, as code makes them and as a bot finds them. */
export const taskSkills = (): Findable[] =>
  set.taught.map(({ name, say }) => {
    const said = [saidIn('msg_1', [{ type: 'text', text: say, inputKind: 'typed' }])];
    const { task } = madeOf(draftOf(said, []), said, {
      ...{
        id: `tsk-${'0'.repeat(26)}`,
        places: { siteOf: () => null },
        at: 0,
        taken: new Set<string>(),
        madeBy: 'owner' as const,
        name,
      },
    });
    const files = new Map(
      filesOf('primary', task, 'personal').map((f) => [
        f.path.split('/').at(-1) ?? '',
        new TextEncoder().encode(f.text ?? ''),
      ]),
    );
    const { about } = listed(files, { origin: 'bot', source: 'bot', key: 'bot:primary', trusted: true });
    return { name, about };
  });

export const askPicks = (lab: LiveLab, model: ModelInfo): Promise<FindReport> =>
  askAll(lab, model, REQUESTS, taskSkills());

/** R-375, point 5: of 50 requests that fit a task 48 start it, and of 50 others at most one starts any. */
export const picked = (r: FindReport): boolean =>
  r.trouble === undefined &&
  r.asked === r.meant + r.none &&
  r.right / r.meant >= 0.96 &&
  r.quiet / r.none >= 0.98;
