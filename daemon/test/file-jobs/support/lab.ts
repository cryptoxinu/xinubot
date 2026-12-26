import type { TestContext } from 'node:test';
import type { JsonObject, Labels, Origin } from '@xinu/proto';
import { documentsModule } from '../../../src/documents/module.ts';
import { type FileJobsOptions, fileJobsModule } from '../../../src/file-jobs/module.ts';
import type { Helper } from '../../../src/helper/client.ts';
import type { FileJobs } from '../../../src/file-jobs/job.ts';
import type { Called } from '../../../src/tools/types.ts';
import { PlainRunner } from '../../documents/support/runner.ts';
import { type CoreTools, coreTools, onRealTime, said } from '../../support/core-tools.ts';
import type { AtWork } from '../../support/engine-start.ts';
import { fakeModule } from '../../support/fake-start.ts';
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
  /** How many PDFs and pictures the store keeps. What the engine notes of each call lies there too, and is no file of a job. */
  blobs(): number;
  bytes(blob: string): Promise<Buffer>;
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
    blobs: () => all("SELECT 1 FROM blobs WHERE media_type IN ('application/pdf', 'image/png')").length,
    bytes: async (blob) => Buffer.concat(await Array.fromAsync(x.p.port('blobs').open(blob))),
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
