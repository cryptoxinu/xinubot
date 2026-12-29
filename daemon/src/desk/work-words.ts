import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { StoredInput } from '../engine/run-states.ts';
import { type Part, noted, textPart } from '../runtime/history.ts';
import { NONE } from '../tools/labels.ts';
import { findJob } from './work-rows.ts';

/** As much of a command as says which one it was. */
const MOST = 2000;

export function interrupted(endedBy: string | null, restart = false): string {
  const why = endedBy === 'shutdown' ? "The owner shut down the bot's Mac." : "The bot's Mac restarted.";
  return (
    why +
    (restart
      ? ' The owner chose Start again. Check what already finished, then resume the original request through own_mac with the usual permissions. Do not repeat any completed side effect.'
      : ' Tell the owner what was interrupted and wait for Start again before resuming.')
  );
}

/**
 * What a bot is told when something ends that it had left at work in its own Mac. How it ended is said by code. The command
 * is what a bot once wrote after it had read that project, so it stands behind it with its labels.
 */
export function endedWords(r: Reader, input: StoredInput): Part[] | null {
  if (input.kind !== 'mac_job') return null;
  const j = findJob(r, input.jobId);
  // It was purged meanwhile.
  if (j === null) return null;
  const about = {
    ...{ job: j.id, state: j.state },
    ...(j.endedBy === null ? {} : { endedBy: j.endedBy }),
    ...(j.exitCode === null ? {} : { exitCode: j.exitCode }),
  };
  const how =
    j.state === 'lost'
      ? 'was interrupted. ' + interrupted(j.endedBy, input.restart)
      : j.endedBy === 'input_failed'
        ? 'did not confirm receiving its task. It has stopped. Check what it did and tell the owner before starting it again.'
        : 'is over. Call `own_mac.look` with the job for what it has written, go on with what the owner asked for, and tell them what came of it.';
  const labels: Labels = { ...j.labels, untrusted: true };
  return [
    noted(
      'told',
      `: something that you had left at work in the bot's Mac ${how} ${JSON.stringify(about)}`,
      NONE,
    ),
    textPart(
      'brought',
      JSON.stringify({
        project: r.prepare('SELECT name FROM desk_projects WHERE id = ?').get([j.projectId])?.['name'],
        command: j.command.slice(0, MOST),
      }),
      labels,
    ),
  ];
}
