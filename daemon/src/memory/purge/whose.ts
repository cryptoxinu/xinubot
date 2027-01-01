import { dirname } from 'node:path';
import type { Json } from '@xinu/proto';
import { Files } from '../../gateway/files.ts';
import { orderKey } from '../../policy/standing-purge.ts';
import { Visibility } from '../../gateway/private.ts';
import { type Row, type Store, cardRecord, eventRow } from '../../store/index.ts';
import { systemOfCursor } from '../../systems/book-labels.ts';
import type { Reader } from '../types.ts';
import { blobRef, homeRef, pathRef, pathsByRef, runOfPath } from './files.ts';
import type { Digest } from './rows.ts';

export interface Asks {
  store: Store;
  root: string;
  deviceId: string;
  now: number;
  digest: Digest;
  kept?: ReadonlySet<string>;
}
interface Context {
  row: (sql: string, ...args: string[]) => Row | undefined;
  rows: (sql: string, ...args: string[]) => Row[];
  seen: Visibility;
  deviceId: string;
  /** The rule of another ref. One of a kind that has no rule is told only where nothing is private. */
  other: (ref: string) => boolean;
  blob: (ref: string) => boolean;
  copy: (key: string) => boolean;
  order: (key: string) => Row | undefined;
  home: (ref: string) => boolean;
  file: (ref: string) => boolean;
}
/** `key`: the ref without its beginning. */
type Rule = (x: Context, key: string, ref: string) => boolean;
type Ref = Parameters<Visibility['shows']>[0];

const START = /^[a-z]+[_:]/;
const startOf = (ref: string): string => START.exec(ref)?.[0] ?? '';

/** What the owner has for all of their devices: no talk is named in it, and every device reads it in the apps. */
const EVERYONE: Rule = () => true;
/** It can be of any talk and does not say of which, so it is told to nobody that something is kept from. */
const UNSAID: Rule = ({ seen }) => seen.all;
/** The row itself is named by its ref. */
const itself =
  (what: Ref): Rule =>
  ({ seen }, _, ref) =>
    seen.shows(what, ref);
const isIn = (x: Context, what: Ref | 'threadId', id: unknown): boolean =>
  typeof id !== 'string' ||
  (what === 'threadId' ? x.seen.thread(id) : what === 'runId' ? x.seen.run(id) : x.seen.shows(what, id));
/** It belongs to all that its row names in these columns. `by`: what the row is found with. */
const belongs =
  (sql: string, columns: Readonly<Record<string, Ref | 'threadId'>>, by: 'key' | 'ref' = 'ref'): Rule =>
  (x, key, ref) => {
    const row = x.row(sql, by === 'key' ? key : ref);
    return Object.entries(columns).every(([column, what]) => isIn(x, what, row?.[column]));
  };
const ofRun = (sql: string, by?: 'key'): Rule => belongs(sql, { run_id: 'runId' }, by);
const ofThread = (sql: string, by?: 'key'): Rule => belongs(sql, { thread_id: 'threadId' }, by);
// A transcript line, including a note about a handover, has the audience of its call. The key is <call>:<n>.
const callLine = ofThread(
  "SELECT thread_id FROM call_talks WHERE call_id = substr(?1, 1, instr(?1, ':') - 1)",
  'key',
);
const denial = ofRun('SELECT run_id FROM actions WHERE id = ?', 'key');

/** `<bot>/<slug>` of an automation: as with its files, for whom it was asked for and for whom it works. */
const automation = ({ seen }: Context, name: string): boolean => {
  const [bot = '', slug = ''] = name.split('/');
  return seen.file(`bots/${bot}/automations/${slug}`, { before: true });
};
/** What a system kept belongs to the talk in which that version of it was made. */
const ofVersion = (table: string, key: string): Rule =>
  ofThread(
    `SELECT v.thread_id FROM ${table} x JOIN system_versions v
       ON v.bot = x.bot AND v.slug = x.slug AND v.digest = x.digest WHERE x.${key} = ?`,
    'key',
  );
/** An order or a price stands in the book of its system too, and is for nobody else, whoever made that version. */
const inBook =
  (table: string): Rule =>
  (x, key, ref) => {
    const row = x.row(`SELECT bot, slug FROM ${table} WHERE rowid = ?`, key);
    if (row === undefined) return true;
    const isTheirs = x.seen.system({ bot: String(row['bot']), slug: String(row['slug']) });
    return isTheirs && ofVersion(table, 'rowid')(x, key, ref);
  };
/** `<source>:<item>`: where the item was given, and the item. */
const taken = (key: string): { source: string; item: string } => {
  const at = key.lastIndexOf(':');
  return { source: key.slice(0, at), item: key.slice(at + 1) };
};
const ITEMS = /itm_[0-9A-Za-z]+/g;

/**
 * Who may be told of a row, by how its ref begins. The vault, the copies of the web and the mandates say by themselves for
 * whom they are, also where no talk is private. A kind without a rule is told to nobody, so a new table needs one here
 * (test `purge.whose`).
 */
const RULES: ReadonlyMap<string, Rule> = new Map(
  Object.entries({
    // Conversations.
    thr_: ({ seen }, _, ref) => seen.thread(ref),
    'title:': ({ seen }, key) => seen.thread(key),
    'state:': ({ seen }, key) => seen.stateKey(key),
    run_: ({ seen }, _, ref) => seen.run(ref),
    msg_: itself('messageId'),
    try_: ({ row, seen }, _, ref) => {
      const id = row('SELECT message_id FROM owner_attempts WHERE id = ?', ref)?.['message_id'];
      return typeof id !== 'string' || seen.messageWork(id);
    },
    crd_: ({ row, seen }, _, ref) => {
      const card = row('SELECT * FROM cards WHERE id = ?', ref);
      return card === undefined || seen.card(cardRecord(card));
    },
    'evt:': ({ row, seen }, key) => {
      const event = row('SELECT * FROM events WHERE seq = CAST(? AS INTEGER)', key);
      return event === undefined || seen.event(eventRow(event));
    },
    /** `<device>:<operation>`: what a device was answered. */
    'op:': ({ row, seen, deviceId }, key) => {
      if (key.startsWith(`${deviceId}:`)) return true;
      const body = row("SELECT response FROM client_ops WHERE device_id || ':' || client_op_id = ?", key)?.[
        'response'
      ];
      if (typeof body !== 'string') return true;
      return (
        seen.object(JSON.parse(body) as Json) && [...body.matchAll(ITEMS)].every(([item]) => seen.vault(item))
      );
    },
    act_: itself('actionId'),
    drf_: itself('draftId'),
    prp_: itself('proposalId'),
    sty_: ofRun('SELECT run_id FROM style_events WHERE id = ?'),
    fpk_: ofThread('SELECT thread_id FROM find_picks WHERE id = ?'),
    fnd_: ofThread('SELECT c.thread_id FROM finds f JOIN cards c ON c.id = f.card_id WHERE f.id = ?'),
    // The Mac shares its selection only with the owner's devices.
    'apple:': ({ row, deviceId }) =>
      !!row("SELECT 1 FROM devices WHERE id=? AND is_owners=1 AND state='enrolled'", deviceId),
    wsh_: ofThread('SELECT thread_id FROM wishes WHERE id = ?'),
    mtg_: ofThread('SELECT thread_id FROM meetings WHERE id = ?'),
    'mtl:': (x, key) => {
      const { source } = taken(key);
      return source.startsWith('mtg_') && x.other(source);
    },
    'cll:': ofThread('SELECT thread_id FROM calls WHERE action_id = ?', 'key'),
    'cli:': ofThread('SELECT thread_id FROM call_ins WHERE call_id = ?', 'key'),
    'clt:': ofThread('SELECT thread_id FROM call_talks WHERE call_id = ?', 'key'),
    'cln:': callLine,
    'clw:': callLine,
    'clp:': ofThread(
      'SELECT t.thread_id FROM call_promises p JOIN call_talks t ON t.call_id = p.call_id WHERE p.id = ?',
      'key',
    ),
    'cls:': EVERYONE,
    'clb:': EVERYONE,
    // The memory.
    fct_: belongs('SELECT source_msg FROM facts WHERE id = ?', { source_msg: 'messageId' }),
    chk_: (x, _, ref) => {
      const part = x.row('SELECT kind, path FROM chunks WHERE id = ?', ref);
      const path = String(part?.['path'] ?? '');
      switch (String(part?.['kind'])) {
        // The path of a round is the message that it began with.
        case 'round':
          return x.seen.shows('messageId', path);
        // The path of a file or a picture begins with its ref.
        case 'document':
        case 'pending':
          return x.other(path.replace(/#.*$/s, ''));
        default:
          return x.seen.file(path, { before: true });
      }
    },
    rcl_: ofRun('SELECT run_id FROM recall_log WHERE id = ?'),
    mad_: (x, _, ref) => {
      const line = x.row('SELECT run_id, target FROM memory_audit WHERE id = ?', ref);
      const about = String(line?.['target'] ?? '');
      return isIn(x, 'runId', line?.['run_id']) && (!RULES.has(startOf(about)) || x.other(about));
    },
    tmb_: UNSAID,
    ent_: EVERYONE,
    'sent:': EVERYONE,
    wkp_: EVERYONE,
    wks_: EVERYONE,
    wkl_: EVERYONE,
    // The vault.
    itm_: ({ seen }, _, ref) => seen.vault(ref),
    'vlv:': ({ seen }, key) => {
      const [item = '', version] = key.split(':');
      return seen.vault(item, Number(version));
    },
    'vlt:': (x, key) => {
      const { source, item } = taken(key);
      return x.seen.standIn(item, source) && x.other(source);
    },
    'vlf:': (x, key) => {
      const { source, item } = taken(key);
      return x.seen.vault(item) && (!RULES.has(startOf(source)) || x.other(source));
    },
    'pay:': (x, key) => {
      const purchase = x.row('SELECT item_id, run_id FROM purchases WHERE id = ?', key);
      return (
        purchase !== undefined &&
        x.seen.vault(String(purchase['item_id'])) &&
        x.seen.run(String(purchase['run_id']))
      );
    },
    /** Where a kept item was used: for whoever is told of the item and of the run. */
    'vlu:': (x, key) => {
      const use = x.row('SELECT item_id, run_id FROM vault_uses WHERE id = ?', key);
      return use === undefined || (x.seen.vault(String(use['item_id'])) && isIn(x, 'runId', use['run_id']));
    },
    // Files and pictures.
    'blob:': ({ blob }, _, ref) => blob(ref),
    'file:': ({ file }, _, ref) => file(ref),
    'home:': ({ home }, _, ref) => home(ref),
    'path:': ({ home }, _, ref) => home(ref),
    'aim:': belongs('SELECT said FROM aims WHERE n = CAST(? AS INTEGER)', { said: 'messageId' }, 'key'),
    'kpt:': ofRun('SELECT run_id FROM kept_files WHERE id = ?', 'key'),
    dfl_: ofThread('SELECT thread_id FROM doc_files WHERE id = ?'),
    dce_: ofThread('SELECT thread_id FROM doc_edits WHERE id = ?'),
    doc_: ofThread('SELECT thread_id FROM documents WHERE id = ?'),
    // A version has the same audience as its document, even when the owner made it.
    'dvr:': (x, key) => x.other(taken(key).source),
    fjb_: ofThread('SELECT thread_id FROM file_jobs WHERE id = ?'),
    dpr_: ofThread('SELECT thread_id FROM desk_projects WHERE id = ?'),
    djb_: ofThread('SELECT thread_id FROM desk_jobs WHERE id = ?'),
    pic_: belongs('SELECT thread_id, run_id FROM picture_refs WHERE id = ?', {
      ...{ thread_id: 'threadId', run_id: 'runId' },
    }),
    /** `<blob>:<page>:<copy>`: what is known of a picture is for whoever has one of its places. */
    'pnt:': (x, key) =>
      x
        .rows('SELECT id FROM picture_refs WHERE blob = ?', key.split(':')[0] ?? '')
        .some(({ id }) => x.other(String(id))),
    mpc_: ofThread('SELECT thread_id FROM made_pictures WHERE id = ?'),
    'cch:': ({ copy }, key) => copy(key),
    fld_: EVERYONE,
    // Views.
    vw_: ofThread('SELECT thread_id FROM views WHERE id = ?'),
    'vwr:': ofThread("SELECT thread_id FROM views WHERE id = substr(?1, 1, instr(?1, ':') - 1)", 'key'),
    'vws:': ofThread('SELECT thread_id FROM views WHERE id = ?', 'key'),
    'vwe:': ofThread('SELECT thread_id FROM views WHERE id = ?', 'key'),
    // Work.
    'biv:': ofThread(
      "SELECT value ->> '$.thread' AS thread_id FROM meta WHERE key = 'bot_interview:' || ?",
      'key',
    ),
    lse_: ofRun('SELECT run_id FROM leases WHERE id = ?'),
    tsk_: belongs('SELECT root_run_id, thread_id FROM tasks WHERE id = ?', {
      ...{ root_run_id: 'runId', thread_id: 'threadId' },
    }),
    ofr_: ofRun('SELECT run_id FROM task_offers WHERE id = ?'),
    trn_: ofRun('SELECT run_id FROM task_runs WHERE id = ?'),
    'spc:': ofRun('SELECT run_id FROM site_pace WHERE rowid = ?', 'key'),
    'tgt:': belongs(
      "SELECT message_id FROM taught WHERE message_id || ':' || from_at = ?",
      { message_id: 'messageId' },
      'key',
    ),
    ern_: ofThread('SELECT thread_id FROM errands WHERE id = ?'),
    /** `<errand>:<rev>:<field>` */
    'erl:': ofThread("SELECT thread_id FROM errands WHERE id = substr(?1, 1, instr(?1, ':') - 1)", 'key'),
    'aut:': automation,
    'txo:': (x, key) =>
      isIn(x, 'messageId', x.row('SELECT message_id FROM text_orders WHERE id = ?', key)?.['message_id']),
    'sto:': (x, key) => {
      const order = x.order(key);
      return (
        order !== undefined &&
        automation(x, String(order['bot']) + '/' + String(order['automation'])) &&
        isIn(x, 'messageId', order['message_id'])
      );
    },
    'wat:': automation,
    occ_: (x, _, ref) => {
      const o = x.row('SELECT bot, automation, run_id FROM occurrences WHERE id = ?', ref);
      return (
        o === undefined ||
        (isIn(x, 'runId', o['run_id']) && automation(x, `${String(o['bot'])}/${String(o['automation'])}`))
      );
    },
    'sys:': ({ seen }, key) => {
      const [bot = '', slug = ''] = key.split('/');
      return seen.file(`bots/${bot}/systems/${slug}`);
    },
    'svs:': ofThread(
      "SELECT thread_id FROM system_versions WHERE bot || '/' || slug || '/' || digest = ?",
      'key',
    ),
    'srn:': ofVersion('system_runs', 'occurrence_id'),
    'sor:': inBook('system_orders'),
    'smk:': inBook('system_marks'),
    'spg:': ofThread(
      `SELECT v.thread_id FROM system_pages x JOIN system_versions v
       ON v.bot = x.bot AND v.slug = x.slug AND v.digest = x.digest
       WHERE x.bot || '/' || x.slug || '/' || x.digest || '/' || x.page = ?`,
      'key',
    ),
    // Trackers.
    rec_: EVERYONE,
    'rch:': EVERYONE,
    'col:': EVERYONE,
    'ctm:': EVERYONE,
    'xit:': EVERYONE,
    'shb:': EVERYONE,
    'shl:': EVERYONE,
    // What the owner has allowed and set.
    grt_: ({ seen }, _, ref) => seen.grant(ref),
    mnd_: ({ seen }, _, ref) => seen.mandate(ref),
    'mdr:': (x, key) => {
      const draft = x.row('SELECT run_id, mandate_id FROM mandate_drafts WHERE id = ?', key);
      return isIn(x, 'runId', draft?.['run_id']) && x.seen.mandate(String(draft?.['mandate_id'] ?? ''));
    },
    'den:': denial,
    'pol:': EVERYONE,
    'rul:': (x, key, ref) => {
      const row = x.row('SELECT kind, key FROM rule_changes WHERE n = CAST(? AS INTEGER)', key);
      return row?.['kind'] !== 'denial' || denial(x, String(row['key']), ref);
    },
    'cty:': EVERYONE,
    'mdl:': ofThread('SELECT thread_id FROM model_changes WHERE id = ?', 'key'),
    'out:': belongs('SELECT root_id FROM outward_text WHERE id = ?', { root_id: 'runId' }, 'key'),
    'aud:': ({ row, seen }, key) => {
      const line = row('SELECT kind, body FROM audit_log WHERE n = CAST(? AS INTEGER)', key);
      return (
        line === undefined ||
        seen.audit({ kind: String(line['kind']), body: JSON.parse(String(line['body'])) as Json })
      );
    },
    // The house.
    'hse:': EVERYONE,
    'hhm:': EVERYONE,
    'hwt:': EVERYONE,
    rm_: EVERYONE,
    hl_: EVERYONE,
    'hdv:': EVERYONE,
    prt_: EVERYONE,
    grp_: EVERYONE,
    'hnm:': EVERYONE,
    'hsn:': EVERYONE,
    'hst:': EVERYONE,
    'hlg:': belongs('SELECT card_id FROM house_log WHERE id = ?', { card_id: 'cardId' }, 'key'),
    'hdy:': EVERYONE,
    // What came in from outside.
    acc_: EVERYONE,
    'from:': EVERYONE,
    'tgm:': EVERYONE,
    'tgc:': EVERYONE,
    imp_: EVERYONE,
    och_: EVERYONE,
    'och:': EVERYONE,
    'chats:': EVERYONE,
    /** `<account>:<stream>`: the place in a stream, or what the button of a card needs. */
    'cur:': (x, key) => {
      const owner = /^(?:aut|sys):[^:]+/.exec(key)?.[0];
      if (owner !== undefined && !x.other(owner)) return false;
      // A book on paper has no automation, and with its labels, or those of a step, the whole of it goes.
      const system = systemOfCursor(key);
      if (system !== null && !x.seen.system(system)) return false;
      const cards = [...key.matchAll(/crd_[0-9A-Z]{26}/g)];
      if (owner === undefined && cards.length === 0) return x.seen.all;
      return cards.every(([id]) => x.other(id));
    },
  } satisfies Record<string, Rule>),
);
/** Whether somebody has said who may be told of rows whose refs begin like this. */
export const hasRule = (ref: string): boolean => RULES.has(startOf(ref));

/**
 * Whether a device may be told what stands at a path below the data folder. A log or a copy that does not say whose it is
 * can be of any talk, so it is told to nobody that something is kept from.
 */
export const pathRule =
  (seen: Visibility) =>
  (path: string): boolean => {
    if (seen.all) return true;
    const run = runOfPath(path);
    const thread = run === null ? null : seen.threadOf('runId', run);
    return thread !== null && seen.thread(thread);
  };

/** What is read once for all refs, and only when the first of its kind is asked for. */
const once = <T>(read: () => T): (() => T) => {
  let known: { value: T } | null = null;
  return () => (known ??= { value: read() }).value;
};

/** Whether a device may be told of a ref of a purge: of nothing that its own rule keeps from it. */
export function ruleFor(r: Reader, o: Asks): (ref: string) => boolean {
  const seen = new Visibility(r, o.deviceId);
  const rows = (sql: string, ...args: string[]): Row[] => r.prepare(sql).all(args);
  const files = new Files({ store: o.store, r, deviceId: o.deviceId, now: o.now });
  const hiddenFiles = once(
    () =>
      new Set(
        rows('SELECT sha256 FROM blobs')
          .map((b) => String(b['sha256']))
          .filter((sha) => files.held(sha) === null)
          .map((sha) => blobRef(o.digest, sha)),
      ),
  );
  /** Copies of the web say themselves for whom they were read. One that says nothing is not among them. */
  const copies = once(() => {
    const said = rows('SELECT key, blob, private_to FROM cache WHERE private_to IS NOT NULL').map((c) => ({
      ...{ key: String(c['key']), blob: blobRef(o.digest, String(c['blob'])) },
      isShown: c['private_to'] === '' || c['private_to'] === o.deviceId,
    }));
    const blobs = Map.groupBy(said, (c) => c.blob);
    return {
      keys: new Map(said.map((c) => [o.digest(c.key), c.isShown])),
      blobs: new Map([...blobs].map(([ref, all]) => [ref, all.some((c) => c.isShown)])),
    };
  });
  /** The sealed files of the items that are kept from this device. */
  const sealed = once(
    () =>
      new Set(
        rows('SELECT item_id, version, blob FROM vault_versions WHERE blob IS NOT NULL')
          .filter((v) => !seen.vault(String(v['item_id']), Number(v['version'])))
          .map((v) => blobRef(o.digest, String(v['blob']))),
      ),
  );
  const orders = once(
    () => new Map(rows('SELECT * FROM standing_orders').map((row) => [orderKey(row, o.digest), row])),
  );
  const paths = once(() => pathsByRef(o.root, o.digest));
  /** Every file of `home/` that there was, and every folder, by the digest in their refs. */
  const inHome = once(() => {
    const all = new Set<string>();
    for (const { path } of rows('SELECT DISTINCT path FROM home_paths'))
      for (let at = String(path); at !== '.' && !all.has(at); at = dirname(at)) all.add(at);
    return new Map([...all].flatMap((path) => [homeRef, pathRef].map((of) => [of(o.digest, path), path])));
  });
  const isPathShown = pathRule(seen);
  const x: Context = {
    ...{ rows, seen, deviceId: o.deviceId },
    row: (sql, ...args) => r.prepare(sql).get(args),
    other: (ref) => RULES.get(startOf(ref))?.(x, ref.slice(startOf(ref).length), ref) ?? seen.all,
    blob: (ref) => copies().blobs.get(ref) ?? (!sealed().has(ref) && (seen.all || !hiddenFiles().has(ref))),
    order: (key) => orders().get(key),
    copy: (key) => copies().keys.get(key) ?? seen.all,
    file(ref) {
      if (seen.all) return true;
      const path = paths().get(ref);
      return path !== undefined && isPathShown(path);
    },
    home(ref) {
      if (seen.all) return true;
      // Behind the file a line of it can stand.
      const file = ref.split(':').slice(0, 2).join(':');
      if (o.kept?.has(file)) return false;
      const path = inHome().get(file);
      return path !== undefined && seen.file(path, { before: true });
    },
  };
  return (ref) => hasRule(ref) && x.other(ref);
}
