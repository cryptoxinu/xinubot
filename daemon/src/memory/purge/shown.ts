import type { Json } from '@xinu/proto';
import { Files } from '../../gateway/files.ts';
import { Visibility } from '../../gateway/private.ts';
import { type Store, cardRecord, eventRow } from '../../store/index.ts';
import type { Reader } from '../types.ts';
import { blobRef, pathsByRef, runOfPath } from './files.ts';
import type { Digest } from './rows.ts';

type Ref = Parameters<Visibility['shows']>[0];
/** Rows that name what they belong to, by how their refs begin. */
const NAMED: Readonly<Record<string, Ref>> = {
  ...{ msg_: 'messageId', act_: 'actionId', drf_: 'draftId', prp_: 'proposalId' },
};
/** Rows that belong to a run, a message or a thread that stands in one of their columns. */
const OF: Readonly<Record<string, readonly [Ref | 'threadId', string]>> = {
  fct_: ['messageId', 'SELECT source_msg AS id FROM facts WHERE id = ?'],
  // The path of a round is the message that it began with.
  chk_: ['messageId', "SELECT path AS id FROM chunks WHERE kind = 'round' AND id = ?"],
  rcl_: ['runId', 'SELECT run_id AS id FROM recall_log WHERE id = ?'],
  lse_: ['runId', 'SELECT run_id AS id FROM leases WHERE id = ?'],
  sty_: ['runId', 'SELECT run_id AS id FROM style_events WHERE id = ?'],
  tsk_: ['runId', 'SELECT root_run_id AS id FROM tasks WHERE id = ?'],
  'mdr:': ['runId', "SELECT run_id AS id FROM mandate_drafts WHERE 'mdr:' || id = ?"],
  // Where it was asked for or works, the private one of the two first.
  'aut:': [
    'threadId',
    `SELECT t.id FROM automations a JOIN threads t ON t.id IN (a.origin_thread, a.thread_id)
     WHERE 'aut:' || a.bot || '/' || a.slug = ? ORDER BY t.private_to IS NULL LIMIT 1`,
  ],
  'tgt:': [
    'messageId',
    "SELECT message_id AS id FROM taught WHERE 'tgt:' || message_id || ':' || from_at = ?",
  ],
  trn_: ['runId', 'SELECT run_id AS id FROM task_runs WHERE id = ?'],
  'kpt:': ['runId', "SELECT run_id AS id FROM kept_files WHERE 'kpt:' || id = ?"],
  ern_: ['threadId', 'SELECT thread_id AS id FROM errands WHERE id = ?'],
  // `erl:<errand>:<rev>:<field>`
  'erl:': ['threadId', 'SELECT thread_id AS id FROM errands WHERE id = substr(?, 5, 30)'],
  'cll:': ['threadId', 'SELECT thread_id AS id FROM calls WHERE action_id = substr(?, 5)'],
  'cli:': ['threadId', 'SELECT thread_id AS id FROM call_ins WHERE call_id = substr(?, 5)'],
  'clt:': ['threadId', 'SELECT thread_id AS id FROM call_talks WHERE call_id = substr(?, 5)'],
  // `cln:<call>:<n>`
  'cln:': ['threadId', 'SELECT thread_id AS id FROM call_talks WHERE call_id = substr(?, 5, 30)'],
  'clw:': ['threadId', 'SELECT thread_id AS id FROM call_talks WHERE call_id = substr(?, 5, 30)'],
  'clp:': [
    'threadId',
    'SELECT t.thread_id AS id FROM call_promises p JOIN call_talks t ON t.call_id = p.call_id WHERE p.id = substr(?, 5)',
  ],
  vw_: ['threadId', 'SELECT thread_id AS id FROM views WHERE id = ?'],
  'vwr:': [
    'threadId',
    "SELECT thread_id AS id FROM views WHERE id = substr(?, 5, instr(substr(?1, 5), ':') - 1)",
  ],
  'vws:': ['threadId', 'SELECT thread_id AS id FROM views WHERE id = substr(?, 5)'],
  'vwe:': ['threadId', 'SELECT thread_id AS id FROM views WHERE id = substr(?, 5)'],
};
/** Whole rows, whose JSON names the thread or the run. */
const HOLDS: Readonly<Record<string, string>> = {
  'op:': "SELECT response AS body FROM client_ops WHERE 'op:' || device_id || ':' || client_op_id = ?",
  'aud:': 'SELECT body FROM audit_log WHERE n = CAST(substr(?, 5) AS INTEGER)',
};

interface Asks {
  store: Store;
  root: string;
  deviceId: string;
  now: number;
  digest: Digest;
}
/**
 * Whether a device may be told what stands at a path below the data folder. A log or a copy that does not say whose it is
 * can be of any talk, so it is told to nobody that something is kept from.
 */
export function pathShownTo(r: Reader, o: Pick<Asks, 'deviceId'>): (path: string) => boolean {
  const seen = new Visibility(r, o.deviceId);
  return (path) => {
    if (seen.all) return true;
    const run = runOfPath(path);
    const thread = run === null ? null : seen.threadOf('runId', run);
    return thread !== null && seen.thread(thread);
  };
}

/** Whether a device may be told of an item of a purge: of nothing that `Visibility` keeps from it. */
export function shownTo(r: Reader, o: Asks): (ref: string) => boolean {
  const seen = new Visibility(r, o.deviceId);
  const files = new Files({ store: o.store, r, deviceId: o.deviceId, now: o.now });
  let hiddenFiles: Set<string> | null = null;
  const isHiddenFile = (ref: string): boolean => {
    hiddenFiles ??= new Set(
      r
        .prepare('SELECT sha256 FROM blobs')
        .all()
        .map((b) => String(b['sha256']))
        .filter((sha) => files.held(sha) === null)
        .map((sha) => blobRef(o.digest, sha)),
    );
    return hiddenFiles.has(ref);
  };
  let copies: Map<string, boolean> | null = null;
  /** Copies of the web say themselves for whom they were read. Undefined: no copy, or one that says nothing. */
  const isCopyShown = (ref: string): boolean | undefined => {
    copies ??= new Map(
      r
        .prepare(
          `SELECT blob, max(private_to IN ('', ?)) AS shown FROM cache WHERE private_to IS NOT NULL GROUP BY blob`,
        )
        .all([o.deviceId])
        .map((c) => [blobRef(o.digest, String(c['blob'])), c['shown'] === 1]),
    );
    return copies.get(ref);
  };
  const isPathShown = pathShownTo(r, o);
  let paths: ReadonlyMap<string, string> | null = null;
  return (ref) => {
    const start = /^[a-z]+[_:]/.exec(ref)?.[0] ?? '';
    if (start === 'crd_') {
      const row = r.prepare('SELECT * FROM cards WHERE id = ?').get([ref]);
      return row === undefined || seen.card(cardRecord(row));
    }
    if (start === 'evt:') {
      const row = r.prepare('SELECT * FROM events WHERE seq = ?').get([Number(ref.slice(start.length))]);
      return row === undefined || seen.event(eventRow(row));
    }
    const isShown = start === 'blob:' ? isCopyShown(ref) : undefined;
    if (isShown !== undefined) return isShown;
    if (seen.all) return true;
    if (start === 'title:') return seen.thread(ref.slice(start.length));
    if (start === 'state:') return seen.stateKey(ref.slice(start.length));
    if (start === 'blob:') return !isHiddenFile(ref);
    if (start === 'file:') {
      paths ??= pathsByRef(o.root, o.digest);
      const path = paths.get(ref);
      return path !== undefined && isPathShown(path);
    }
    const name = NAMED[start];
    if (name !== undefined) return seen.shows(name, ref);
    const holds = HOLDS[start];
    if (holds !== undefined) {
      const body = r.prepare(holds).get([ref])?.['body'];
      return typeof body !== 'string' || seen.object(JSON.parse(body) as Json);
    }
    const [what, sql] = OF[start] ?? [];
    const id = sql === undefined ? undefined : r.prepare(sql).get([ref])?.['id'];
    if (what === undefined || typeof id !== 'string') return true;
    return what === 'threadId' ? seen.thread(id) : seen.shows(what, id);
  };
}

/**
 * The open cards that ask about a device, or tell what became of one, with the events that carry them. No purge takes
 * them out: with the card would go the question, and with it what holds a stranger's device up (R-530).
 */
export function askedAbout(r: Reader): ReadonlySet<string> {
  const cards = r
    .prepare("SELECT id FROM cards WHERE state = 'open' AND json_type(body, '$.device') IS NOT NULL")
    .all()
    .map((c) => String(c['id']));
  if (cards.length === 0) return new Set();
  const events = r
    .prepare(
      `SELECT seq FROM events WHERE json_extract(payload, '$.card.id') IN (SELECT value FROM json_each(?))`,
    )
    .all([JSON.stringify(cards)])
    .map((e) => `evt:${String(e['seq'])}`);
  return new Set([...cards, ...events]);
}
