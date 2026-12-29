import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { DIGITS } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { metaOf, putMeta } from './health.ts';

/** How long a project and what ran in it are known after its last job. */
const KEPT_MS = 30 * 24 * 60 * 60_000;
/** Event number of the last order to shut down, until somebody needs the Mac again. */
export const SHUTDOWN_KEY = 'own_mac_shutdown';
const WAIT_NOTICE = 'own_mac_server_waits';
/** An automatic connection waits for new work. Say so once per Shut Down, even across restarts. */
export function serverWaits(store: Store, clock: Clock): boolean {
  const stopped = store.readTx((r) => metaOf(r, SHUTDOWN_KEY));
  if (stopped === null) return false;
  store.tx((t) => {
    if (metaOf(t, WAIT_NOTICE) === stopped) return;
    const card = putNotice(t, {
      code: WAIT_NOTICE,
      text: "You shut down the bot's Mac. A plug-in is waiting. Start that Mac and try the connection again.",
    });
    if (card !== null) putMeta(t, clock, WAIT_NOTICE, stopped);
  });
  return true;
}
/** So many projects keep their folder in the guest. */
const MOST_PROJECTS = 500;
export function checkRoom(count: number): void {
  if (count > MOST_PROJECTS)
    throw new XinuError(
      'too_large',
      "The bot's Mac is full. It holds 500 projects and plug-in servers together. Would you like to remove unused projects or disconnect unused servers in Connections first?",
    );
}
/** Both callers are in the transaction that admits a folder. The account has already been inserted. */
export function admitFolder(t: Tx, kind: 'project' | 'account'): void {
  const row = t
    .prepare(
      `SELECT (SELECT count(*) FROM desk_projects) + (SELECT count(*) FROM accounts WHERE kind = 'mcp' AND json_extract(config, '$.definition.plugIn') IS NOT NULL) AS folders`,
    )
    .get();
  checkRoom(Number(row?.['folders']) + (kind === 'project' ? 1 : 0));
}

/** A folder in the account for work, with the hosts that the owner's word was for. */
export interface Project {
  id: string;
  threadId: string;
  runId: string;
  bot: string;
  space: string;
  name: string;
  repository: string | null;
  hosts: string[];
  labels: Labels;
  createdAt: number;
}
export type WorkKind = 'command' | 'part' | 'agent' | 'sign_in';
export type StopReason = 'stopped' | 'paused' | 'input_failed';
export type WorkState = 'starting' | 'running' | 'over' | 'lost';
/** What the proxy needs to let the same job go on under the next daemon. The credential itself is in the guest alone. */
export interface WorkWay {
  id: string;
  digest: string;
}
export interface WorkJob {
  id: string;
  projectId: string;
  threadId: string;
  runId: string;
  bot: string;
  space: string;
  kind: WorkKind;
  command: string;
  state: WorkState;
  attempt: number;
  way: WorkWay | null;
  endedBy: string | null;
  exitCode: number | null;
  left: string[];
  labels: Labels;
  stopRequested: StopReason | null;
  canRetry: boolean;
  untilAt: number;
  endedAt: number | null;
  createdAt: number;
}
export interface JobEnd {
  state: 'over' | 'lost';
  endedBy: string | null;
  exitCode: number | null;
  left: readonly string[];
}

type Row = Record<string, unknown>;
const textOr = (v: unknown): string | null => (v === null ? null : (v as string));
const numberOr = (v: unknown): number | null => (v === null ? null : Number(v));
const ofWork = (r: Row): Pick<Project, 'id' | 'threadId' | 'runId' | 'bot' | 'space' | 'labels'> => ({
  ...{ id: String(r['id']), threadId: String(r['thread_id']), runId: String(r['run_id']) },
  ...{ bot: String(r['bot']), space: String(r['space']) },
  labels: JSON.parse(String(r['labels'])) as Labels,
});
const projectOf = (r: Row): Project => ({
  ...ofWork(r),
  ...{ name: String(r['name']), repository: textOr(r['repository']) },
  hosts: JSON.parse(String(r['hosts'])) as string[],
  createdAt: Number(r['created_at']),
});
const jobOf = (r: Row): WorkJob => ({
  ...ofWork(r),
  ...{
    projectId: String(r['project_id']),
    kind: String(r['kind']) as WorkKind,
    command: String(r['command']),
  },
  ...{ state: String(r['state']) as WorkState, attempt: Number(r['attempt']) },
  way: r['way'] === null ? null : (JSON.parse(r['way'] as string) as WorkWay),
  ...{ endedBy: textOr(r['ended_by']), exitCode: numberOr(r['exit_code']) },
  left: JSON.parse(String(r['left_over'])) as string[],
  ...{
    stopRequested: textOr(r['stop_requested']) as StopReason | null,
    canRetry: r['can_retry'] === 1,
    untilAt: Number(r['until_at']),
  },
  ...{ endedAt: numberOr(r['ended_at']), createdAt: Number(r['created_at']) },
});

/** The jobs that nobody has seen end, oldest first. */
export const openJobs = (r: Reader): WorkJob[] =>
  r.prepare('SELECT * FROM desk_jobs WHERE ended_at IS NULL ORDER BY rowid').all().map(jobOf);
export const findJob = (r: Reader, id: string): WorkJob | null => {
  const row = r.prepare('SELECT * FROM desk_jobs WHERE id = ?').get([id]);
  return row === undefined ? null : jobOf(row);
};
/** The guest in which work goes on, so that the end of this daemon does not end it and the next one finds it again. */
export function goesOnIn(r: Reader): { attempt: number; space: string } | null {
  if (r.prepare('SELECT 1 FROM meta WHERE key = ?').get([SHUTDOWN_KEY]) !== undefined) return null;
  const [job] = openJobs(r)
    .filter((j) => j.endedBy !== 'shutdown')
    .sort((a, b) => b.attempt - a.attempt);
  return job === undefined ? null : { attempt: job.attempt, space: job.space };
}

/** The folder of a server there: an id of ours that is always the same for this connection. */
export function folderOf(account: string): string {
  const bytes = Buffer.from(sha256Hex(`server ${account}`), 'hex').subarray(0, 26);
  return `dpr_${[...bytes].map((b) => DIGITS[b & 31]).join('')}`;
}

/** The rows of `desk_projects` and `desk_jobs`. Each word in them goes through the filter of the store. */
export class WorkRows {
  readonly #store: () => Store;
  constructor(store: () => Store) {
    this.#store = store;
  }

  open(p: Project): void {
    this.#store().tx((t) => {
      admitFolder(t, 'project');
      const clean = (text: string): string => t.clean(text, p.threadId);
      t.prepare(
        `INSERT INTO desk_projects (id, thread_id, run_id, bot, space, name, repository, hosts, labels, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run([
        ...[p.id, p.threadId, p.runId, p.bot, p.space, clean(p.name)],
        ...[p.repository === null ? null : clean(p.repository), JSON.stringify(p.hosts.map(clean))],
        ...[JSON.stringify(p.labels), p.createdAt],
      ]);
    });
  }
  /** By the name that the bot gave it, in this conversation alone. */
  named(threadId: string, name: string): Project | null {
    const row = this.#store().readTx((r) =>
      r
        .prepare('SELECT * FROM desk_projects WHERE thread_id = ? AND name = ? ORDER BY rowid DESC LIMIT 1')
        .get([threadId, name]),
    );
    return row === undefined ? null : projectOf(row);
  }
  /** Whether this run has opened a project of that name. */
  begunBy(runId: string, name: string): boolean {
    const find = 'SELECT 1 FROM desk_projects WHERE run_id = ? AND name = ? LIMIT 1';
    return this.#store().readTx((r) => r.prepare(find).get([runId, name])) !== undefined;
  }
  project(id: string): Project | null {
    const row = this.#store().readTx((r) => r.prepare('SELECT * FROM desk_projects WHERE id = ?').get([id]));
    return row === undefined ? null : projectOf(row);
  }
  /** The owner's word was for more places than at first. */
  reaches(id: string, hosts: readonly string[]): void {
    this.#store().tx((t) =>
      t.prepare('UPDATE desk_projects SET hosts = ? WHERE id = ?').run([JSON.stringify(hosts), id]),
    );
  }
  /** One in which nothing ever began. */
  close(id: string): void {
    this.#store().tx((t) => t.prepare('DELETE FROM desk_projects WHERE id = ?').run([id]));
  }
  /** What goes into a project marks all that comes out of it. */
  brings(id: string, labels: Labels): void {
    this.#store().tx((t) => {
      const row = t.prepare('SELECT labels FROM desk_projects WHERE id = ?').get([id]);
      if (row === undefined) return;
      const all = unionLabels(JSON.parse(String(row['labels'])) as Labels, labels);
      t.prepare('UPDATE desk_projects SET labels = ? WHERE id = ?').run([JSON.stringify(all), id]);
    });
  }

  add(j: Omit<WorkJob, 'state' | 'endedBy' | 'exitCode' | 'left' | 'stopRequested' | 'endedAt'>): void {
    this.#store().tx((t) => {
      const command = t.clean(j.command, j.threadId);
      t.prepare(
        `INSERT INTO desk_jobs (id, project_id, thread_id, run_id, bot, space, kind, command, state, attempt, way, ended_by,
           exit_code, left_over, labels, can_retry, until_at, ended_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?, ?, NULL, NULL, '[]', ?, ?, ?, NULL, ?)`,
      ).run([
        ...[j.id, j.projectId, j.threadId, j.runId, j.bot, j.space, j.kind, command],
        ...[j.attempt, j.way === null ? null : JSON.stringify(j.way), JSON.stringify(j.labels)],
        ...[j.canRetry && command === j.command ? 1 : 0, j.untilAt, j.createdAt],
      ]);
    });
  }
  runs(id: string): void {
    this.#store().tx((t) =>
      t.prepare("UPDATE desk_jobs SET state = 'running' WHERE id = ? AND ended_at IS NULL").run([id]),
    );
  }
  /** Null when it was over already: an end is written once. `also`: in the same transaction, for who hears of it. */
  end(
    id: string,
    e: JobEnd,
    at: number,
    also: (t: Tx, j: WorkJob) => void = () => undefined,
  ): WorkJob | null {
    return this.#store().tx((t) => {
      const was = findJob(t, id);
      if (was === null || was.endedAt !== null) return null;
      const left = e.left.map((name) => t.clean(name, was.threadId));
      t.prepare(
        'UPDATE desk_jobs SET state = ?, ended_by = ?, exit_code = ?, left_over = ?, way = NULL, ended_at = ?, stop_requested = NULL, can_retry = 0 WHERE id = ?',
      ).run([...[e.state, e.endedBy, e.exitCode, JSON.stringify(left), at], id]);
      const now: WorkJob = {
        ...was,
        ...e,
        left,
        way: null,
        endedAt: at,
        stopRequested: null,
        canRetry: false,
      };
      also(t, now);
      return now;
    });
  }
  /** One that never began leaves nothing behind. */
  drop(id: string): void {
    this.#store().tx((t) => t.prepare('DELETE FROM desk_jobs WHERE id = ? AND ended_at IS NULL').run([id]));
  }
  request(id: string, by: StopReason): WorkJob | null {
    return this.#store().tx((t) => {
      t.prepare(
        'UPDATE desk_jobs SET stop_requested = coalesce(stop_requested, ?), can_retry = 0 WHERE id = ? AND ended_at IS NULL',
      ).run([by, id]);
      return findJob(t, id);
    });
  }
  retry(id: string, attempt: number): boolean {
    return this.#store().tx((t) => {
      const j = findJob(t, id);
      if (!j?.canRetry || j.stopRequested !== null || j.endedAt !== null || j.attempt === attempt)
        return false;
      t.prepare("UPDATE desk_jobs SET state = 'starting', attempt = ?, can_retry = 0 WHERE id = ?").run([
        attempt,
        id,
      ]);
      return true;
    });
  }
  read(id: string): WorkJob | null {
    return this.#store().readTx((r) => findJob(r, id));
  }
  going(): WorkJob[] {
    return this.#store().readTx(openJobs);
  }

  /** The folders of the servers that came with plug-ins, each as long as its connection is there. */
  servers(): string[] {
    return this.#store().readTx((r) =>
      r
        .prepare(
          "SELECT id FROM accounts WHERE kind = 'mcp' AND json_extract(config, '$.definition.plugIn') IS NOT NULL",
        )
        .all()
        .map((x) => folderOf(String(x['id']))),
    );
  }
  /** Those whose folders stay in the guest, the newest first. */
  projects(): string[] {
    return this.#store().readTx((r) =>
      r
        .prepare('SELECT id FROM desk_projects ORDER BY rowid DESC')
        .all()
        .map((x) => String(x['id'])),
    );
  }
  /** What nobody has worked in for so long is forgotten. Its folder goes before the next job. */
  tidy(now: number): void {
    this.#store().tx((t) => {
      t.prepare(
        `DELETE FROM desk_projects WHERE created_at < ?1 AND NOT EXISTS (
           SELECT 1 FROM desk_jobs j WHERE j.project_id = desk_projects.id AND (j.ended_at IS NULL OR j.ended_at >= ?1))`,
      ).run([now - KEPT_MS]);
      t.prepare(
        'DELETE FROM desk_jobs WHERE ended_at IS NOT NULL AND project_id NOT IN (SELECT id FROM desk_projects)',
      ).run([]);
    });
  }
}
