import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { DIGITS } from '../ids.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';

/** How long a project and what ran in it are known after its last job. */
const KEPT_MS = 30 * 24 * 60 * 60_000;
/** So many projects keep their folder in the guest. */
const MOST_PROJECTS = 500;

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
/** `lost`: the Mac went away under it. Nobody knows how far it came, and it is never begun again by itself. */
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
  isTold: boolean;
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
  ...{ isTold: r['is_told'] === 1, untilAt: Number(r['until_at']) },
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
  const [job] = openJobs(r).filter((j) => j.state === 'running');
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

  add(j: Omit<WorkJob, 'state' | 'endedBy' | 'exitCode' | 'left' | 'isTold' | 'endedAt'>): void {
    this.#store().tx((t) => {
      t.prepare(
        `INSERT INTO desk_jobs (id, project_id, thread_id, run_id, bot, space, kind, command, state, attempt, way, ended_by,
           exit_code, left_over, labels, is_told, until_at, ended_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?, ?, NULL, NULL, '[]', ?, 0, ?, NULL, ?)`,
      ).run([
        ...[j.id, j.projectId, j.threadId, j.runId, j.bot, j.space, j.kind, t.clean(j.command, j.threadId)],
        ...[j.attempt, j.way === null ? null : JSON.stringify(j.way), JSON.stringify(j.labels)],
        ...[j.untilAt, j.createdAt],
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
        'UPDATE desk_jobs SET state = ?, ended_by = ?, exit_code = ?, left_over = ?, way = NULL, ended_at = ? WHERE id = ?',
      ).run([...[e.state, e.endedBy, e.exitCode, JSON.stringify(left), at], id]);
      const now: WorkJob = { ...was, ...e, left, way: null, endedAt: at };
      also(t, now);
      return now;
    });
  }
  /** One that never began leaves nothing behind. */
  drop(id: string): void {
    this.#store().tx((t) => t.prepare('DELETE FROM desk_jobs WHERE id = ? AND ended_at IS NULL').run([id]));
  }
  told(t: Tx, id: string): void {
    t.prepare('UPDATE desk_jobs SET is_told = 1 WHERE id = ?').run([id]);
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
        .prepare('SELECT id FROM desk_projects ORDER BY rowid DESC LIMIT ?')
        .all([MOST_PROJECTS])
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
