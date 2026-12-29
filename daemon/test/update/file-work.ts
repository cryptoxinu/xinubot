import { JobRows } from '../../src/file-jobs/rows.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

/** The update sees a file whose run has already gone. */
export async function fileWork(d: WholeDaemon): Promise<(state: 'running' | 'queued' | 'review') => boolean> {
  const id = 'fjb_00000000000000000000000001';
  const rows = new JobRows(() => d.store);
  rows.add(
    {
      id,
      threadId: await d.thread(),
      runId: 'run_00000000000000000000000001',
      bot: 'primary',
      space: 'work',
      labels: NO_LABELS,
      args: { options: { kind: 'pdf.ocr' }, inputs: [] },
    },
    d.host.clock.now(),
  );
  rows.move(id, 'running');
  return (state) => rows.move(id, state);
}
