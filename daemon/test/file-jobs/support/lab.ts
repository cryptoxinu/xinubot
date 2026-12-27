import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { TestContext } from 'node:test';
import type { CardRecord, Json, JsonObject, Labels, Origin } from '@xinu/proto';
import { documentsModule } from '../../../src/documents/module.ts';
import { type FileJobsOptions, fileJobsModule } from '../../../src/file-jobs/module.ts';
import type { Helper } from '../../../src/helper/client.ts';
import type { FileJobs } from '../../../src/file-jobs/job.ts';
import { WORD, WORKBOOK } from '../../../src/file-jobs/types.ts';
import { noteUpload } from '../../../src/gateway/files.ts';
import { cardAnswers } from '../../../src/gateway/ports.ts';
import { cardRecord } from '../../../src/store/cards.ts';
import { refOf } from '../../../src/tools/outcome.ts';
import type { Called, WaitEnd } from '../../../src/tools/types.ts';
import { PlainRunner } from '../../documents/support/runner.ts';
import { type CoreTools, coreTools, onRealTime, said, words } from '../../support/core-tools.ts';
import type { AtWork } from '../../support/engine-start.ts';
import { fakeModule } from '../../support/fake-start.ts';
import { NO_LABELS } from '../../support/temp-store.ts';
import { Desk } from './desk.ts';

export interface JobLab extends CoreTools {
  desk: Desk;
  runner: PlainRunner;
  jobs: FileJobs;
  /** Puts these files into the workspace of a run and asks for a job on them, as `a.pdf`, `b.pdf` and so on. */
  job(
    w: AtWork,
    files: readonly Buffer[],
    options: JsonObject,
    o?: { origin?: Origin; labels?: Labels },
  ): Promise<Called>;
  /** The rows of `file_jobs`. */
  rows(): Record<string, unknown>[];
  /** The files that cards show. */
  shown(): { blob: string; name: string }[];
  /** How many PDFs, pictures, Word files and workbooks the store keeps. What the engine notes of each call lies there too, and is no file of a job. */
  blobs(): number;
  bytes(blob: string): Promise<Buffer>;
  /** The newest card that waits for the owner, or the one of this job. */
  asked(kind: 'redact_review' | 'file_handoff', jobId?: string): CardRecord;
  /** The owner answers it on the phone, as the gateway takes an answer. */
  replies(
    kind: 'redact_review' | 'file_handoff',
    answer: Json,
    o?: { device?: string; jobId?: string },
  ): void;
  /** The run goes on after its wait has ended. */
  goOn(w: AtWork, c: Called, by?: WaitEnd['by']): Promise<Called>;
  /** A file that a device has sent, by its digest. */
  sent(bytes: Buffer, mediaType: string, device?: string): Promise<string>;
}

/**
 * The tool as the daemon runs it: real store, engine, policy and documents, with a plain child in place of the sandbox.
 * `host`: who does the work of Xinu Host in this data folder. Without it that is `Desk`.
 */
export async function jobLab(
  t: TestContext,
  { host, ...o }: Omit<FileJobsOptions, 'folder'> & { host?: (folder: string) => Helper } = {},
): Promise<JobLab> {
  const desk = new Desk();
  const runner = new PlainRunner();
  const x = await coreTools(t, {
    canary: () => Promise.resolve([]),
    more: (folder) => {
      desk.root = folder;
      return [
        documentsModule({ folder, sandbox: runner }),
        fakeModule('helper', { wire: (h) => h.provide('helper', host?.(folder) ?? desk.helper) }),
        onRealTime(fileJobsModule({ folder, version: '27.3.0', ...o })),
      ];
    },
  });
  const all = (sql: string): Record<string, unknown>[] => x.p.read((r) => r.prepare(sql).all());
  const more: Omit<JobLab, keyof CoreTools | 'jobs'> = {
    ...{ desk, runner },
    async job(w, files, options, given = {}) {
      const inputs: JsonObject[] = [];
      for (const [i, bytes] of files.entries()) {
        const path = `${'abcdefghijk'[i] ?? 'z'}.pdf`;
        await x.placed(w, path, bytes, { origin: 'owner', ...given });
        inputs.push({ path });
      }
      return x.call(w, 'file_job', { op: 'start', inputs, options });
    },
    rows: () => all('SELECT * FROM file_jobs ORDER BY id'),
    shown: () => x.p.cards('file').map((c) => c.body as unknown as { blob: string; name: string }),
    blobs: () =>
      all(
        `SELECT 1 FROM blobs WHERE media_type IN ('application/pdf', 'image/png', '${WORD}', '${WORKBOOK}')`,
      ).length,
    bytes: async (blob) => Buffer.concat(await Array.fromAsync(x.p.port('blobs').open(blob))),
    asked: (kind, jobId) => {
      const row = x.p.read((r) =>
        r
          .prepare(
            `SELECT * FROM cards WHERE kind = ? AND ? IN ('', body ->> '$.jobId') ORDER BY rowid DESC LIMIT 1`,
          )
          .get([kind, jobId ?? '']),
      );
      return row === undefined ? assert.fail(`no card of the kind ${kind}`) : cardRecord(row);
    },
    replies: (kind, answer, { device = x.p.phone.deviceId, jobId } = {}) =>
      x.p.tx((t) => {
        const card = more.asked(kind, jobId);
        assert.equal(card.state, 'open', 'the card takes no answer any more');
        const take = cardAnswers.get(kind) ?? assert.fail(`nobody takes an answer to ${kind}`);
        const next = take(t, card, answer, { deviceId: device, kind: 'phone', epoch: 0 });
        if (typeof next === 'object' && 'final' in next)
          t.updateCard(card.id, { body: next.final, state: 'resolved', resolvedBy: device });
      }),
    goOn: async (w, c, by = 'answer') => {
      const ref = refOf(c.stepId, c.wait ?? assert.fail(`it does not wait: ${words(c)}`));
      w.ctx = { ...w.ctx, resumed: { ref, by } };
      const all = await x.executor.resume(w.ctx);
      w.ctx = { ...w.ctx };
      return all.find((r) => r.result.stepId === c.stepId)?.result ?? assert.fail('the call did not go on');
    },
    sent: async (bytes, mediaType, device = x.p.phone.deviceId) => {
      const about = { maxBytes: bytes.length, mediaType, origin: 'owner' as const, labels: NO_LABELS };
      const { sha256 } = await x.p.port('blobs').put(Readable.from([bytes]), about);
      x.p.tx((t) => noteUpload(t, { deviceId: device, sha256, mediaType, at: x.p.clock.now() }));
      return sha256;
    },
  };
  Object.defineProperty(x, 'jobs', { get: () => x.p.port('fileJobs') });
  return Object.assign(x, more) as JobLab;
}

/** The answer of the tool. */
export const answerOf = (c: Called): JsonObject => said(c);
export const failedIn = (c: Called): string[] =>
  (said(c)['checks'] as { name: string; ok: boolean | null }[]).flatMap((x) =>
    x.ok === true ? [] : [x.name],
  );
