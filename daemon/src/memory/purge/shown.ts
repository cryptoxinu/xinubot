import type { Json } from '@xinu/proto';
import { Files } from '../../gateway/files.ts';
import { Visibility } from '../../gateway/private.ts';
import { forDraft, isShownTo } from '../../policy/mandates/audience.ts';
import { type Row, type Store, cardRecord, eventRow } from '../../store/index.ts';
import type { Reader } from '../types.ts';
import { blobRef, homeRef, pathRef, pathsByRef, runOfPath } from './files.ts';
import type { Digest } from './rows.ts';
import type { RefStart } from './starts.ts';

interface Asks {
  store: Store;
  root: string;
  deviceId: string;
  now: number;
  digest: Digest;
  /** The files of `home/` that are kept from this device, by `keptInHome`. */
  kept: ReadonlySet<string>;
}
const ID = '[a-z]+_[0-9A-Z]{26}';
const FILE_OF = new RegExp(`^${ID}`);
/** `<bot>/<slug>`, with more behind it or not. */
const namesIn = (key: string): [bot: string, slug: string] => {
  const [bot = '', slug = ''] = key.split('/');
  return [bot, slug];
};

/** What the rules below ask. What leads to no talk belongs to none, and so to every device. */
class Look {
  readonly seen: Visibility;
  readonly #r: Reader;
  readonly #o: Asks;
  readonly #isPathShown: (path: string) => boolean;
  #hidden: ReadonlySet<string> | null = null;
  #copies: ReadonlyMap<string, boolean> | null = null;
  #keys: ReadonlyMap<string, Row> | null = null;
  #paths: ReadonlyMap<string, string> | null = null;

  constructor(r: Reader, o: Asks) {
    this.#r = r;
    this.#o = o;
    this.seen = new Visibility(r, o.deviceId);
    this.#isPathShown = pathShownTo(r, o);
  }

  row(sql: string, key: string): Row | undefined {
    return this.#r.prepare(sql).get([key]);
  }
  /** The column `id` of a row. */
  id(sql: string, key: string): string | null {
    const id = this.row(sql, key)?.['id'];
    return typeof id === 'string' ? id : null;
  }
  thread(id: unknown): boolean {
    return typeof id !== 'string' || this.seen.thread(id);
  }
  message(id: unknown): boolean {
    return typeof id !== 'string' || this.seen.shows('messageId', id);
  }
  /** By its talk, those of the runs above it and the automation that it is of. */
  run(id: unknown): boolean {
    return typeof id !== 'string' || this.seen.run(id);
  }
  card(id: string): boolean {
    const row = this.row('SELECT * FROM cards WHERE id = ?', id);
    return row === undefined || this.seen.card(cardRecord(row));
  }
  event(seq: string): boolean {
    const row = this.row('SELECT * FROM events WHERE seq = CAST(? AS INTEGER)', seq);
    return row === undefined || this.seen.event(eventRow(row));
  }
  draft(id: string): boolean {
    const row = this.row('SELECT mandate_id, run_id FROM mandate_drafts WHERE id = ?', id);
    if (row === undefined) return true;
    const run = row['run_id'];
    const its = forDraft(this.#r, {
      mandateId: String(row['mandate_id']),
      ...(typeof run === 'string' ? { runId: run } : {}),
    });
    return isShownTo(its, this.#o.deviceId);
  }
  /** By whom it is for now; one that is gone, and with `before` any, also by whom it has been for. */
  automation(bot: unknown, slug: unknown, before = false): boolean {
    return this.seen.file(`bots/${String(bot)}/automations/${String(slug)}`, { before });
  }
  /** By the talk that made it and by that of its version in force, as its list has it. */
  system(bot: string, slug: string): boolean {
    return this.seen.file(`bots/${bot}/systems/${slug}`);
  }
  /** A whole object that names its talk or its run itself. */
  object(sql: string, key: string): boolean {
    const body = this.id(sql, key);
    return body === null || this.seen.object(JSON.parse(body) as Json);
  }

  /** A stored file. Copies of the web say themselves for whom they were read. */
  blob(ref: string): boolean {
    const { digest, deviceId, store, now } = this.#o;
    this.#copies ??= new Map(
      this.#r
        .prepare(
          `SELECT blob, max(private_to IN ('', ?)) AS shown FROM cache WHERE private_to IS NOT NULL GROUP BY blob`,
        )
        .all([deviceId])
        .map((c) => [blobRef(digest, String(c['blob'])), c['shown'] === 1]),
    );
    const isCopyShown = this.#copies.get(ref);
    if (isCopyShown !== undefined) return isCopyShown;
    if (this.seen.all) return true;
    if (this.#hidden === null) {
      const files = new Files({ store, r: this.#r, deviceId, now });
      const all = this.#r.prepare('SELECT sha256 FROM blobs').all();
      const kept = all.map((b) => String(b['sha256'])).filter((sha) => files.held(sha) === null);
      this.#hidden = new Set(kept.map((sha) => blobRef(digest, sha)));
    }
    return !this.#hidden.has(ref);
  }
  /** What was fetched or searched for, by a digest of its address. */
  fetched(key: string): boolean {
    const { digest, deviceId } = this.#o;
    this.#keys ??= new Map(
      this.#r
        .prepare('SELECT key, blob, private_to FROM cache')
        .all()
        .map((c) => [digest(String(c['key'])), c]),
    );
    const row = this.#keys.get(key);
    if (row === undefined) return true;
    const whose = row['private_to'];
    return typeof whose === 'string'
      ? whose === '' || whose === deviceId
      : this.blob(blobRef(digest, String(row['blob'])));
  }
  /** What a model saw in a picture is told where one of the talks that have the picture is. */
  picture(sha: string): boolean {
    const refs = this.#r.prepare('SELECT thread_id FROM picture_refs WHERE blob = ?').all([sha]);
    return refs.length === 0
      ? this.blob(blobRef(this.#o.digest, sha))
      : refs.some((x) => this.thread(x['thread_id']));
  }
  /** A file below the data folder. */
  file(ref: string): boolean {
    this.#paths ??= pathsByRef(this.#o.root, this.#o.digest);
    const path = this.#paths.get(ref);
    return path !== undefined && this.#isPathShown(path);
  }
  /** A file of `home/`, or a line of one: `home:<file>:<line>`. */
  home(ref: string): boolean {
    return !this.#o.kept.has(ref.split(':').slice(0, 2).join(':'));
  }
}

/** Whether a device may be told of what stands under a ref. `key` is what comes behind its start. */
type Rule = (x: Look, key: string, ref: string) => boolean;
interface Told {
  rule: Rule;
  /** It says itself for whom it is, so it is asked also when no talk is kept from this device. */
  isAlways?: true;
}
/** Of the whole house or of a space, and never of one talk: every device sees it on its own screens. */
const SHARED: Told = { rule: () => true };
const byThread = (sql: string): Told => ({ rule: (x, key) => x.thread(x.id(sql, key)) });
const byRun = (sql: string): Told => ({ rule: (x, key) => x.run(x.id(sql, key)) });
const byView: Told = {
  rule: (x, _, ref) =>
    x.thread(x.id('SELECT thread_id AS id FROM views WHERE id = ?', /vw_[^:]+/.exec(ref)?.[0] ?? '')),
};
/** What a step of a system has kept is of the talk that its version was made in. */
const byVersion = (table: string, key: string): Told =>
  byThread(`SELECT v.thread_id AS id FROM ${table} x JOIN system_versions v
              ON v.bot = x.bot AND v.slug = x.slug AND v.digest = x.digest WHERE CAST(x.${key} AS TEXT) = ?`);
/** As the list of the vault has it: by the talk of the version in force, and a version by its own. */
const byItem: Told = {
  rule(x, _, ref) {
    const [, item = '', version] = /(itm_[0-9A-Z]+)(?::(\d+))?/.exec(ref) ?? [];
    const isThere =
      x.row("SELECT 1 FROM vault_items WHERE id = ? AND state <> 'removed'", item) !== undefined;
    return !isThere || x.seen.vault(item, version === undefined ? undefined : Number(version));
  },
};
/** `<message or card>:<item>`: the words around a value, in the talk where they stand. */
const bySource: Told = {
  rule(x, key) {
    const [source = ''] = key.split(':');
    return source.startsWith('crd_') ? x.card(source) : x.message(source);
  },
};
const DOCUMENT = byThread('SELECT thread_id AS id FROM doc_files WHERE id = ?');
const PICTURE = byThread('SELECT thread_id AS id FROM picture_refs WHERE id = ?');
const SYSTEM: Told = { rule: (x, key) => x.system(...namesIn(key)) };
/** A refusal has the id of the action that was refused. */
const DENIAL = byRun('SELECT run_id AS id FROM actions WHERE id = ?');
const IN_HOME: Told = { rule: (x, _, ref) => x.home(ref) };
const OF_AUTOMATION: Told = { rule: (x, key) => x.automation(...namesIn(key)) };

/**
 * For every kind of thing that a purge names, by how its refs begin: who may hear of it. Each place of a purge has one of
 * these starts (`RefStart`), so that a new kind without a rule is an error of the types and not a row that is told to
 * everybody.
 */
const RULES = {
  msg_: { rule: (x, _, ref) => x.message(ref) },
  act_: { rule: (x, _, ref) => x.seen.shows('actionId', ref) },
  drf_: { rule: (x, _, ref) => x.seen.shows('draftId', ref) },
  prp_: { rule: (x, _, ref) => x.seen.shows('proposalId', ref) },
  crd_: { rule: (x, _, ref) => x.card(ref), isAlways: true },
  'evt:': { rule: (x, key) => x.event(key), isAlways: true },
  'title:': { rule: (x, key) => x.thread(key) },
  'state:': { rule: (x, key) => x.seen.stateKey(key) },
  'blob:': { rule: (x, _, ref) => x.blob(ref), isAlways: true },
  'file:': { rule: (x, _, ref) => x.file(ref) },
  'home:': IN_HOME,
  'path:': IN_HOME,
  // All that was read in one connection, by its name.
  'from:': SHARED,

  // Memory.
  fct_: { rule: (x, _, ref) => x.message(x.id('SELECT source_msg AS id FROM facts WHERE id = ?', ref)) },
  chk_: {
    // The path of a round is the message that it began with, and that of a document or a picture begins with its id.
    rule(x, _, ref) {
      const path = x.id('SELECT path AS id FROM chunks WHERE id = ?', ref) ?? '';
      const id = FILE_OF.exec(path)?.[0] ?? '';
      if (id.startsWith('msg_')) return x.message(id);
      if (id.startsWith('dfl_')) return DOCUMENT.rule(x, id, id);
      if (id.startsWith('pic_')) return PICTURE.rule(x, id, id);
      return x.seen.file(path, { before: true });
    },
  },
  rcl_: byRun('SELECT run_id AS id FROM recall_log WHERE id = ?'),
  mad_: byRun('SELECT run_id AS id FROM memory_audit WHERE id = ?'),
  sty_: byRun('SELECT run_id AS id FROM style_events WHERE id = ?'),
  'tgt:': { rule: (x, key) => x.message(key.split(':')[0]) },
  tmb_: SHARED,
  ent_: SHARED,
  'sent:': SHARED,
  wkp_: SHARED,
  wks_: SHARED,
  wkl_: SHARED,
  // The chats of an earlier assistant, which the owner has brought along for a space.
  imp_: SHARED,
  och_: SHARED,
  'och:': SHARED,

  // Work.
  lse_: byRun('SELECT run_id AS id FROM leases WHERE id = ?'),
  tsk_: {
    rule(x, _, ref) {
      const row = x.row('SELECT root_run_id, thread_id FROM tasks WHERE id = ?', ref);
      return x.run(row?.['root_run_id']) && x.thread(row?.['thread_id']);
    },
  },
  trn_: byRun('SELECT run_id AS id FROM task_runs WHERE id = ?'),
  wsh_: byThread('SELECT thread_id AS id FROM wishes WHERE id = ?'),
  'kpt:': byRun('SELECT run_id AS id FROM kept_files WHERE CAST(id AS TEXT) = ?'),
  ern_: byThread('SELECT thread_id AS id FROM errands WHERE id = ?'),
  // `erl:<errand>:<rev>:<field>`
  'erl:': byThread("SELECT thread_id AS id FROM errands WHERE id = substr(?1, 1, instr(?1, ':') - 1)"),
  'cll:': byThread('SELECT thread_id AS id FROM calls WHERE action_id = ?'),
  // Under which name and number the owner is reached, for all calls.
  'clb:': SHARED,
  vw_: byView,
  'vwr:': byView,
  'vws:': byView,
  'vwe:': byView,
  'mdl:': byThread('SELECT thread_id AS id FROM model_changes WHERE id = ?'),
  'out:': byRun('SELECT root_id AS id FROM outward_text WHERE CAST(id AS TEXT) = ?'),
  'op:': {
    rule: (x, key) =>
      x.object("SELECT response AS id FROM client_ops WHERE device_id || ':' || client_op_id = ?", key),
  },
  'aud:': {
    rule: (x, key) => x.object('SELECT body AS id FROM audit_log WHERE n = CAST(? AS INTEGER)', key),
  },

  // Automations, and where a source or a button has got to.
  'aut:': OF_AUTOMATION,
  'wat:': OF_AUTOMATION,
  occ_: {
    rule(x, _, ref) {
      const row = x.row('SELECT bot, automation, run_id FROM occurrences WHERE id = ?', ref);
      if (row === undefined) return true;
      return row['run_id'] === null
        ? x.automation(row['bot'], row['automation'], true)
        : x.run(row['run_id']);
    },
  },
  'cur:': {
    rule(x, key, ref) {
      const [, whose, name = ''] = /^(aut|sys):([^:]+)/.exec(key) ?? [];
      if (whose === 'aut' && !OF_AUTOMATION.rule(x, name, ref)) return false;
      if (whose === 'sys' && !SYSTEM.rule(x, name, ref)) return false;
      return [...key.matchAll(/crd_[0-9A-Z]{26}/g)].every(([id]) => x.card(id));
    },
  },

  // What the owner has allowed and refused.
  mnd_: { rule: (x, _, ref) => x.seen.mandate(ref), isAlways: true },
  grt_: { rule: (x, _, ref) => x.seen.grant(ref), isAlways: true },
  'mdr:': { rule: (x, key) => x.draft(key), isAlways: true },
  'den:': DENIAL,
  'rul:': {
    rule(x, key, ref) {
      const row = x.row('SELECT kind, key FROM rule_changes WHERE n = CAST(? AS INTEGER)', key);
      return row?.['kind'] !== 'denial' || DENIAL.rule(x, String(row['key']), ref);
    },
  },
  'pol:': SHARED,
  'cty:': SHARED,
  acc_: SHARED,
  fld_: SHARED,
  // A chat of Telegram and its messages are of the connection, and so of its space.
  'tgm:': SHARED,
  'tgc:': SHARED,
  'cch:': { rule: (x, key) => x.fetched(key), isAlways: true },

  // The vault.
  itm_: byItem,
  'vlv:': byItem,
  'vlt:': bySource,
  'vlf:': bySource,
  // Where an item was used, by the work that used it.
  'vlu:': byRun('SELECT run_id AS id FROM vault_uses WHERE id = ?'),

  // Files, and what was made of them.
  dfl_: DOCUMENT,
  dce_: byThread('SELECT thread_id AS id FROM doc_edits WHERE id = ?'),
  fjb_: byThread('SELECT thread_id AS id FROM file_jobs WHERE id = ?'),
  fpk_: byThread('SELECT thread_id AS id FROM find_picks WHERE id = ?'),
  pic_: PICTURE,
  mpc_: byThread('SELECT thread_id AS id FROM made_pictures WHERE id = ?'),
  'pnt:': { rule: (x, key) => x.picture(key.split(':')[0] ?? '') },

  // Systems.
  'svs:': byThread(
    "SELECT thread_id AS id FROM system_versions WHERE bot || '/' || slug || '/' || digest = ?",
  ),
  'sys:': SYSTEM,
  'srn:': byVersion('system_runs', 'occurrence_id'),
  'sor:': byVersion('system_orders', 'rowid'),
  'smk:': byVersion('system_marks', 'rowid'),
  // `spg:<bot>/<slug>/<digest>/<page>`
  'spg:': byThread(`SELECT v.thread_id AS id FROM system_pages x JOIN system_versions v
    ON v.bot = x.bot AND v.slug = x.slug AND v.digest = x.digest
    WHERE x.bot || '/' || x.slug || '/' || x.digest || '/' || x.page = ?`),

  // Trackers, the sheets that they follow, and the house.
  rec_: SHARED,
  'rch:': SHARED,
  'col:': SHARED,
  'ctm:': SHARED,
  'xit:': SHARED,
  'shb:': SHARED,
  'shl:': SHARED,
  'hse:': SHARED,
  rm_: SHARED,
  hl_: SHARED,
  'hdv:': SHARED,
  prt_: SHARED,
  grp_: SHARED,
  'hnm:': SHARED,
  'hsn:': SHARED,
  'hst:': SHARED,
  'hlg:': SHARED,
  'hdy:': SHARED,
} satisfies Record<RefStart, Told>;
const TOLD: ReadonlyMap<string, Told> = new Map(Object.entries(RULES));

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

/** Whether a device may be told of an item of a purge. What begins in no way that we know may be of any talk. */
export function shownTo(r: Reader, o: Asks): (ref: string) => boolean {
  const x = new Look(r, o);
  return (ref) => {
    const start = /^[a-z]+[_:]/.exec(ref)?.[0] ?? '';
    const told = TOLD.get(start);
    if (x.seen.all && told?.isAlways !== true) return true;
    return told !== undefined && told.rule(x, start.endsWith(':') ? ref.slice(start.length) : ref, ref);
  };
}

/** The refs of the files of `home/`, as they are and as they were, that are kept from a device. */
export async function keptInHome(
  versions: () => AsyncIterable<{ path: string }>,
  o: { read: <T>(fn: (r: Reader) => T) => T; deviceId: string; digest: Digest },
): Promise<ReadonlySet<string>> {
  if (o.read((r) => new Visibility(r, o.deviceId).all)) return new Set();
  const paths = new Set<string>();
  for await (const { path } of versions()) paths.add(path);
  return o.read((r) => {
    const seen = new Visibility(r, o.deviceId);
    const kept = [...paths].filter((path) => !seen.file(path, { before: true }));
    return new Set(kept.flatMap((path) => [homeRef(o.digest, path), pathRef(o.digest, path)]));
  });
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
