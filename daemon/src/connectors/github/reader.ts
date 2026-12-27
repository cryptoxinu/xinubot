import { stripVTControlCharacters } from 'node:util';
import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { GitHubChange, GitHubClient } from './client.ts';
import { firingOf } from './confirm.ts';
import type { GitHubWatch } from './watcher.ts';

export type GitHubReadClient = Pick<GitHubClient, 'failedJobs' | 'runAbout' | 'change' | 'logEnd' | 'within'>;
/** By its key: the event of a firing, with what a model needs to say something about it. */
export type GitHubDetails = Record<string, JsonObject>;

/** Of all firings of one run together, as text. The scheduler shortens anything longer from its end. */
const ROOM = 7600;
/** What the names and numbers of one event take. */
const FRAME = 400;
/** A name or a title, as text. */
const LINE = 160;
const MOST_JOBS = 2;
/** Of more firings the others are named as they came. One push can break twenty checks for one reason. */
const MOST_READ = 4;
const NAMED = 130;
/** After the line with the error a runner only tidies up. */
const AFTER_ERROR = 5;
const NOT_READ = 'could not be read';

/** As much of a text as fits, counted as it will be written. */
function fitted(text: string, room: number, keep: 'start' | 'end' = 'start'): string {
  let part = text;
  for (let size = sizeOf(part); size > room && part !== ''; size = sizeOf(part)) {
    const n = Math.max(0, Math.min(part.length - 1, Math.floor((part.length * room) / size)));
    part = (keep === 'start' ? part.slice(0, n) : part.slice(part.length - n)).toWellFormed();
  }
  return part;
}
const sizeOf = (text: string): number => JSON.stringify(text).length;

/** The lines up to the last error, without colours and the time before each line. */
function whyFailed(log: string): string {
  const lines = stripVTControlCharacters(log)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ''));
  const last = lines.findLastIndex((line) => line.startsWith('##[error]'));
  return (last < 0 ? lines : lines.slice(0, last + 1 + AFTER_ERROR)).join('\n').trim();
}

/** The names of all files come first: what is left out of the patches can still be seen. */
function changeOf(change: GitHubChange, room: number, mask: (text: string) => string): JsonObject {
  const { files, more } = change;
  const [title, description] = [mask(change.title), mask(change.description)];
  const head = { title: fitted(title, LINE), description: fitted(description, Math.floor(room / 5)) };
  const names = files.map((f) => `${f.status} ${f.name}`);
  const all = [
    [...names, ...(more ? ['and more files'] : [])].join('\n'),
    ...files.map((f) => (f.patch === '' ? '' : `--- ${f.name}\n${f.patch}`)).filter((x) => x !== ''),
  ].join('\n\n');
  return { ...head, files: fitted(mask(all), Math.max(0, room - JSON.stringify(head).length)) };
}

/**
 * What code reads for a run before it begins, so that the run itself needs no tool and nothing can leave through it:
 * the end of the log of a failed check and the change that it checked, or the change that waits for a review. It only
 * reads, in the signed repositories, and changes nothing about which firings go on. What cannot be read in time is said
 * in the event. Everything here is text from outside, and private: its caller labels it so.
 */
export async function githubRead(
  client: GitHubReadClient,
  c: Credentials,
  watch: GitHubWatch,
  keys: readonly string[],
  /** So long for all of them. */
  ms: number,
  mask: (text: string) => string,
): Promise<GitHubDetails> {
  const details: GitHubDetails = {};
  const read = keys.slice(0, MOST_READ);
  const share = Math.floor((ROOM - NAMED * (keys.length - read.length)) / Math.max(1, read.length)) - FRAME;
  await client.within(ms, async (limit) => {
    const lent = { ...c, signal: c.signal ? AbortSignal.any([c.signal, limit.signal]) : limit.signal };
    /** Undefined: it could not be read, and the run begins without it. */
    async function tried<T>(read: () => Promise<T>): Promise<T | undefined> {
      if (limit.left() <= 0) return undefined;
      try {
        return await read();
      } catch (error) {
        c.signal?.throwIfAborted();
        if (error instanceof XinuError) return undefined;
        throw error;
      }
    }
    for (const key of read) {
      const firing = firingOf(watch.account, key);
      const name = Object.entries(watch.repos).find(([, repo]) => repo.id === firing?.repo)?.[0];
      if (!firing || name === undefined) continue;
      const { id } = firing;
      const changed = async (number: number, room: number): Promise<JsonObject | string> => {
        const change = await tried(() => client.change(lent, name, number));
        return change === undefined ? NOT_READ : changeOf(change, room, mask);
      };
      if (firing.kind === 'review') {
        const { number, request } = firing;
        const change = await changed(number, share);
        details[key] = { what: 'review_asked', repo: name, id, number, request, change };
        continue;
      }
      const { attempt } = firing;
      const about = await tried(() => client.runAbout(lent, name, id));
      const jobs = await tried(() => client.failedJobs(lent, name, id, attempt));
      const pull = about?.pullNumber ?? null;
      // The log says more about a failure than the change does.
      const forLogs = Math.floor(pull === null ? share : share * 0.6);
      const first = jobs?.slice(0, MOST_JOBS) ?? [];
      const logs: JsonObject[] = [];
      for (const job of first) {
        const log = await tried(() => client.logEnd(lent, name, job.id));
        logs.push({
          ...{ job: fitted(mask(job.name), LINE), steps: fitted(mask(job.steps.join(', ')), LINE) },
          log:
            log === undefined ? NOT_READ : fitted(mask(whyFailed(log)), forLogs / first.length - LINE, 'end'),
        });
      }
      details[key] = {
        ...{ what: 'check_failed', repo: name, id, attempt },
        ...(about === undefined
          ? {}
          : { workflow: fitted(mask(about.workflow), LINE), title: fitted(mask(about.title), LINE) }),
        failed: jobs === undefined ? NOT_READ : logs,
        ...((jobs?.length ?? 0) > MOST_JOBS ? { moreJobs: (jobs?.length ?? 0) - MOST_JOBS } : {}),
        ...(pull === null ? {} : { pullRequest: pull, change: await changed(pull, share - forLogs) }),
      };
    }
  });
  return details;
}
