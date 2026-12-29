import type { RunState } from '@xinu/proto';
import { validateFileHandoffCard, validateRedactReviewCard } from '@xinu/proto/validators';
import type { DaemonModule } from '../host.ts';
import { onCardAnswer } from '../gateway/mount.ts';
import { registerSystemJob } from '../engine/module.ts';
import { isActive } from '../engine/rows.ts';
import { idMaker } from '../ids.ts';
import { registerFacts, registerStoreAccess, registerSubjectRule } from '../policy/index.ts';
import type { EventRow } from '../store/index.ts';
import { registerBotCard } from '../tools/bot-cards.ts';
import { folderSubjects } from '../tools/files/files-write.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { accessIn } from '../tools/files/place.ts';
import { registerLinks } from '../web/address-record.ts';
import { DocsWorker } from './docs.ts';
import { handoffAnswer } from './handoff.ts';
import { FileJobs, type JobParts } from './job.ts';
import { ownerPause } from './rows.ts';
import { reviewAnswer } from './review.ts';
import { type ToolParts, fileJobTool } from './tool.ts';
import { Ways } from './way.ts';

declare module '../host.ts' {
  interface PortMap {
    fileJobs: FileJobs;
  }
}

export interface FileJobsOptions {
  /** The data folder. */
  folder: string;
  /** For tests: the version of macOS, how long a call holds, another way to do a kind, and when it looks at the Mac again. */
  version?: string;
  holdMs?: NonNullable<ToolParts['holdMs']>;
  kinds?: JobParts['kinds'];
  lookMs?: number;
}

/** Work on whole PDFs, done by libraries in closed processes and checked by readers that share nothing with the writer (L50a, L50b). */
export function fileJobsModule(o: FileJobsOptions): DaemonModule {
  let jobs: FileJobs | null = null;

  function saw(events: readonly EventRow[]): void {
    for (const e of events) {
      if (e.type === 'system.paused') {
        const { by } = e.payload as { by: string };
        if (ownerPause(by)) jobs?.stopAll();
        else jobs?.park();
      }
      if (e.type === 'system.resumed') void jobs?.look();
      // The owner has answered, and perhaps no run is left that would go on with it.
      if (e.type === 'filejob.changed' && (e.payload as { state?: string } | null)?.state === 'review')
        void jobs?.look();
      if (e.type !== 'run.state') continue;
      const { runId, state } = e.payload as { runId: string; state: RunState };
      if (!isActive(state)) jobs?.endedRun(runId, state);
    }
  }

  return {
    name: 'file-jobs',
    core: false,
    requires: ['toolRegistry', 'helper'],
    wants: ['fileParts', 'documentWork'],
    wire(h) {
      let files: FileParts | null = null;
      h.extend('fileParts', (p) => (files = p));
      const parts = (): FileParts => files ?? h.port('fileParts');
      const ways = new Ways(() => h.port('helper'), o.version);
      const made = new FileJobs({
        ...{ data: o.folder, store: () => h.store, blobs: () => h.port('blobs'), clock: h.clock },
        ...{ log: () => h.log, newId: () => newId('fjb') },
        docs: new DocsWorker(() => h.port('helper'), h.clock),
        ...{ documents: () => h.port('documentWork'), ways },
        ...(o.lookMs === undefined ? {} : { lookMs: o.lookMs }),
        ...(o.kinds === undefined ? {} : { kinds: o.kinds }),
      });
      const newId = idMaker(h.clock);
      jobs = made;
      h.provide('fileJobs', made);
      h.extend('toolRegistry', (r) =>
        r.register(
          fileJobTool({
            ...{ jobs: () => made, files: parts, ways, store: () => h.store },
            editor: () => h.port('documentWork').editor,
            ...(o.holdMs === undefined ? {} : { holdMs: o.holdMs }),
          }),
        ),
      );
      registerFacts('file_job', '*', []);
      registerSubjectRule('file_job', '*', null, folderSubjects);
      registerStoreAccess('file_job', (target) => accessIn(parts())(target));
      // Changed lines of a file of others may name an address. It opens no page, and nobody vouches for it.
      registerLinks('file_job', () => [], { opens: false });
      registerSystemJob('file_jobs.upkeep', 'daily@04:20', () => made.tidy());
      registerBotCard('redact_review', validateRedactReviewCard);
      registerBotCard('file_handoff', validateFileHandoffCard);
      onCardAnswer('redact_review', reviewAnswer(h.clock));
      onCardAnswer('file_handoff', handoffAnswer({ store: () => h.store, clock: h.clock }));
    },
    async work(h, t) {
      // After the commit, as a job that is stopped writes its own row.
      const undo = h.store.onCommit((events) => (t.live() ? queueMicrotask(() => saw(events)) : undefined));
      t.signal.addEventListener('abort', undo, { once: true });
      await jobs?.recover();
    },
    async stop() {
      await jobs?.close();
    },
  };
}
