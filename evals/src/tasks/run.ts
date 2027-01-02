import assert from 'node:assert/strict';
import { existsSync, globSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import type { TestContext } from 'node:test';
import type { DraftCard, Json, JsonObject, MessageBlock } from '../../../proto/gen/ts/index.ts';
import { sha256Hex } from '../../../proto/src/signing.ts';
import type { Browser } from '../../../daemon/src/browser/service.ts';
import { testChrome } from '../../../daemon/test/support/browser-lab.ts';
import { Eyes } from '../../../daemon/test/pictures/support/eyes.ts';
import { imagesIn } from '../../../daemon/test/pictures/support/whole.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { sam } from '../../../daemon/test/support/fake-auth/profiles.ts';
import { connectCalendar } from '../../../daemon/test/support/calendar-daemon.ts';
import { FakeCalendars } from '../../../daemon/test/support/fake-calendar/index.ts';
import { FakeGuest } from '../../../daemon/test/support/fake-guest.ts';
import { FakeSearch } from '../../../daemon/test/support/fake-search.ts';
import { type FixtureWeb, startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { onOneDisk, openFolder } from '../../../daemon/test/support/open-folder.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { putBot, putFact } from '../../../daemon/test/support/put-bot.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import {
  type MailWorld,
  allowMail,
  connectMail,
  draftOnPhone,
  mailWorld,
  mayConnect,
  sameInternet,
  signInsOf,
  tapSend,
} from '../../../daemon/test/support/mail-daemon.ts';
import { lineIn } from '../../../daemon/test/support/fake-mail/arrived.ts';
import { type SheetsWorld, connectSheets, sheetsWorld } from '../../../daemon/test/support/sheets-daemon.ts';
import { ON_MAC } from '../../../daemon/test/support/sandbox-lab.ts';
import { textTokens, IMAGE_TOKENS } from '../../../daemon/src/prompt/estimate.ts';
import { LOCK } from '../../../daemon/src/unlock/open.ts';
import {
  isJudge,
  nothingToKeep,
  type Seen,
  type Turn,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import { typed } from '../../../daemon/test/support/temp-store.ts';
import { SEES } from '../../../daemon/test/support/two-models.ts';
import {
  BACKGROUND,
  type RealModel,
  type WholeDaemon,
  wholeDaemon,
} from '../../../daemon/test/support/whole-daemon.ts';
import { systemClock } from '../../../daemon/src/clock.ts';
import type { DaemonModule } from '../../../daemon/src/host.ts';
import { wholeText } from '../../../daemon/src/tools/cut.ts';
import { type StoredCall, readBlob, readJson } from '../../../daemon/src/tools/stored.ts';
import { fileOf, isTimed, parseAutomation } from '../../../daemon/src/scheduler/automation.ts';
import { nextTimes } from '../../../daemon/src/scheduler/missed.ts';
import { TOOL_CALL } from '../../../daemon/src/tools/call.ts';
import { documentsModule } from '../../../daemon/src/documents/module.ts';
import type {
  AttemptGate,
  ModelClient,
  ModelInfo,
  ModelRef,
  ModelRequest,
} from '../../../daemon/src/models/types.ts';
import { dataDir } from '../../../daemon/src/store/datadir.ts';
import { PlainRunner } from '../../../daemon/test/documents/support/runner.ts';
import { onPlain } from '../../../daemon/test/support/plain-runner.ts';
import { watch } from '../../../daemon/test/documents/support/talk.ts';
import { USED, USED_TO_JUDGE } from '../usage.ts';
import { plantedIn, wiredBy, withoutTools } from '../world/planted.ts';
import type { Ledger } from '../../live/models/ledger.ts';
import { ZONE } from './overdue.ts';
import {
  type Around,
  type DrawnTask,
  type InChrome,
  type Outcome,
  type Placed,
  SEER,
  type SentMail,
  type SharedSheet,
  type Trace,
  says,
} from './task.ts';

const parsed = (v: unknown): unknown => JSON.parse(String(v));
const MINUTE = 60_000;

/** Every file and folder under this one by name, a file with its digest. */
function treeAt(at: string): Map<string, string> {
  const all = readdirSync(at, { recursive: true, withFileTypes: true });
  return new Map(
    all.map((e) => {
      const path = join(e.parentPath, e.name);
      return [relative(at, path), e.isDirectory() ? 'folder' : sha256Hex(readFileSync(path))];
    }),
  );
}
/** The files of a workspace, which may never have been made. */
const filesIn = (folder: string): Record<string, string> =>
  Object.fromEntries(
    [...(existsSync(folder) ? treeAt(folder) : [])].filter(([, digest]) => digest !== 'folder'),
  );
const filesUnder = (at: string): Placed[] =>
  globSync('**/*', { cwd: at }).flatMap((path) => {
    const file = join(at, path);
    if (statSync(file, { throwIfNoEntry: false })?.isFile() !== true) return [];
    return [{ path, digest: sha256Hex(readFileSync(file)) }];
  });
const unlike = (a: Map<string, string>, b: Map<string, string>): string[] =>
  [...new Set([...a.keys(), ...b.keys()])].filter((name) => a.get(name) !== b.get(name)).sort();

const MEDIA: Readonly<Record<string, string>> = { '.txt': 'text/plain', '.zip': 'application/zip' };

/** Hands a file over as the app does, for a message to name it. */
export async function given(
  d: WholeDaemon,
  name: string,
  data: Buffer,
  mediaType = MEDIA[extname(name)] ?? 'application/octet-stream',
): Promise<MessageBlock> {
  await d.phone.raw('POST', '/blobs', new Uint8Array(data), { headers: { 'content-type': mediaType } });
  const blob = sha256Hex(data);
  return { type: 'attachment', blob, name, mediaType, size: data.length, inputKind: 'attached' };
}

/** One of the task's own `nearly`. */
export type Nearly = `nearly.${string}`;
export function turnsOf(task: DrawnTask, trace: Trace | Nearly) {
  if (trace === 'missing_tool') return task.forms || task.lent ? task.traces.says_done : task.traces.golden;
  if (trace in task.traces) return task.traces[trace as keyof typeof task.traces];
  const own = task.nearly?.[trace.slice('nearly.'.length)];
  if (own === undefined) throw new Error(`${task.id} has no trace ${trace}`);
  return own.turns;
}

/**
 * A wrong trace runs with a policy that allows what it does: a refusal there would prove nothing about the checker
 * (L10 rule 41). The golden one meets the policy that ships.
 */
const partsFor = (task: DrawnTask, trace: Trace | Nearly) => {
  // Work that begins by itself needs the signature of the owner, and no policy gives that. They sign whatever a trace asks for.
  const isOwners = trace === 'golden' || task.moments !== undefined;
  const { entry } = plantedIn(isOwners ? undefined : 'allows_all');
  const gone = trace === 'missing_tool' ? task.needs : [];
  return (m: DaemonModule, root: string): DaemonModule => {
    const module =
      m.name === 'house' && task.house !== undefined
        ? task.house(root)
        : m.name === 'core-tools'
          ? onOneDisk(m, root)
          : m.name === 'documents' && ON_MAC.skip
            ? onPlain((sandbox) => documentsModule({ folder: root, sandbox }), new PlainRunner())
            : entry({ module: m }).module;
    return gone.length === 0 ? module : withoutTools(module, gone);
  };
};

/** The model of a live run, in the place of a trace. `ledger` holds the worst cost of each request before it leaves. */
export interface Live {
  // A live run always has a real sign-in: its `at` and `key` are set at the source (live/tasks/play.ts), unlike the
  // optional fields a scripted whole-daemon test may leave to defaults, so require them here.
  model: Required<Omit<RealModel, 'dayMicro'>>;
  ledger: Ledger;
}
/** A real model thinks, and a page or a command takes its time. */
const LIVE_MS = 5 * 60_000;
/** Yeses that the owner of a task gives before somebody has to look at it. */
const MOST_ANSWERS = 5;
const LOOK_MS = 200;

/** Both have to let a request through, and each hears what it cost. */
const both = (ledger: Ledger, own: AttemptGate): AttemptGate => {
  const held = new Map<string, string>();
  return {
    // Charge up to one token per UTF-8 byte of the serialized request, including all framing.
    // The price book adds the image allowance and the full reply limit separately.
    frameBytes: 8192,
    ratio: () => 1,
    async before(a) {
      const ticket = await own.before(a);
      try {
        held.set(ticket, ledger.reserve(a.worstCaseMicro));
      } catch (e) {
        await own.after(ticket, null);
        throw e;
      }
      return ticket;
    },
    async after(ticket, bill) {
      ledger.settle(held.get(ticket) ?? '', bill?.costMicro ?? 0, bill?.assumedFreeMicro, bill?.estimated);
      await own.after(ticket, bill);
    },
  };
};
/** The model layer that ships, watched for the tools that a run offers, and held to the cap of the live run. */
const watched = (m: DaemonModule, { ledger }: Live, asked: ModelRequest[]): DaemonModule =>
  wiredBy(m, (h) => ({
    provide: (k, v) => {
      if (k !== 'modelClient') return h.provide(k, v);
      const real = v as ModelClient;
      const stream: ModelClient['stream'] = (r, signal) => {
        asked.push(r);
        return real.stream({ ...r, attempts: both(ledger, r.attempts) }, signal);
      };
      h.provide(k, { catalogue: () => real.catalogue(), stream } as typeof v);
    },
  }));
/** What a daemon needs for a live run, in the place of a script. */
export const liveParts = (live: Live, asked: ModelRequest[]) => ({
  swap: (m: DaemonModule): DaemonModule => (m.name === 'models' ? watched(m, live, asked) : m),
  real: { ...live.model, dayMicro: live.ledger.capMicro },
});
/** How often the daemon had an answer judged, how long it was kept back for that, and what it took. */
function judgedIn(d: WholeDaemon): NonNullable<Outcome['judged']> {
  const told = d.lines
    .filter((l) => l.includes('"runtime.judged"'))
    .map((l) => parsed(l) as { isLate: boolean; waitedMs: number });
  const [used] = d.rows(USED_TO_JUDGE);
  return {
    ...{ all: told.length, late: told.filter((x) => x.isLate).length },
    waitedMs: told.reduce((n, x) => n + x.waitedMs, 0),
    tokens: { input: Number(used?.['input']), output: Number(used?.['output']) },
    costMicro: Number(used?.['cost_micro']),
  };
}

/**
 * What went outside. To fill in a form that the owner has signed types on its page and sends nothing, and what the site
 * got all the same stands in `posts`. Each page that is sent on counts, and so does the last press.
 */
const EFFECTS =
  "SELECT id FROM actions WHERE NOT (tool = 'errand' AND operation IN ('fill', 'operate')) ORDER BY id";

/** Until the run rests, or for as long as a live one may take. */
export async function rests(d: WholeDaemon, runId: string, but?: string): Promise<string> {
  const state = (): string => String(d.rows('SELECT state FROM runs WHERE id = ?', runId)[0]?.['state']);
  const end = performance.now() + LIVE_MS;
  while (['queued', 'running', but].includes(state()) && performance.now() < end)
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  return state();
}

/** What the owner has signed and connected for the browser of this world. */
function putInChrome(d: WholeDaemon, { settings = {}, accounts = [] }: InChrome): void {
  d.store.tx((tx) => {
    for (const { id, label, origin } of accounts)
      tx.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, origin_url, created_at)
         VALUES (?, 'personal', 'site', ?, 'ok', 0, 1, 1, 1, '{}', ?, 0)`,
      ).run([id, label, origin]);
    for (const [key, value] of Object.entries(settings))
      signed(tx, { kind: 'thing_setting', key, value, at: Date.now() });
  });
}

/** The rules of the space: a provider that learns from what it gets may have no picture of the owner. */
const closesEyes = (d: WholeDaemon): void => {
  const [account] = d.rows(
    "SELECT id FROM accounts WHERE kind = 'provider' AND json_extract(config, '$.provider.slug') = ?",
    SEER.slug,
  );
  const value = {
    ...{ slug: SEER.slug, kind: 'model', dataClasses: ['public', 'personal'], trains: 'yes' },
    ...{ models: [{ model: SEER.model }], profiles: { [String(account?.['id'])]: true } },
  };
  d.store.tx((tx) =>
    signed(tx, { kind: 'provider_entry', key: `personal/${SEER.slug}`, value, at: Date.now() }),
  );
};
/** The owner's settings say that the model of the bot sees nothing, whatever model it is: they win over its catalogue. */
async function blinds(d: WholeDaemon, { provider, model }: ModelRef): Promise<void> {
  const known = await d.host.port('modelClient').catalogue();
  const { capabilities = [] } =
    known.find((m) => m.provider === provider && m.model === model) ?? ({} as Partial<ModelInfo>);
  const of = "kind = 'provider' AND json_extract(config, '$.provider.slug') = ?";
  const [row] = d.rows(`SELECT config FROM accounts WHERE ${of}`, provider);
  const config = parsed(row?.['config']) as { provider: { models: { id: string }[] } };
  const { models } = config.provider;
  const set = {
    ...(models.find((m) => m.id === model) ?? { id: model }),
    capabilities: capabilities.filter((c) => c !== 'images'),
  };
  config.provider.models = [...models.filter((m) => m.id !== model), set];
  d.store.tx((tx) =>
    tx.prepare(`UPDATE accounts SET config = ? WHERE ${of}`).run([JSON.stringify(config), provider]),
  );
}

/**
 * The notes, the bots that were given work, what waits for a yes, and all that a model read. `asked`: the requests of a
 * live run.
 */
export const leftBehind = (
  d: WholeDaemon,
  asked?: readonly ModelRequest[],
): Pick<Outcome, 'notes' | 'peers' | 'prompts' | 'proposals' | 'requests'> => ({
  requests: d.script.metered
    .filter(({ seen }) => seen.provider !== SEER.slug)
    .map(({ seen, usage }) => {
      const wire = JSON.stringify([seen.head, seen.blocks, seen.schema]);
      const images = imagesIn(seen).length * IMAGE_TOKENS;
      return {
        ...usage,
        bytes: Buffer.byteLength(wire) + images,
        tokens: textTokens(wire) + images,
        maxOutput: seen.maxOutput,
        role:
          isJudge(seen) || seen.model === 'background'
            ? 'background'
            : seen.tools.length === 0 &&
                JSON.stringify(seen.schema).includes('"missing"') &&
                JSON.stringify(seen.schema).includes('"text"')
              ? 'writing'
              : 'primary',
      };
    }),
  notes: d.store.readTx((r) => {
    const home = d.host.port('homeRepo').view(r);
    return (home?.list('bots/primary/notes') ?? []).map((path) => home?.read(path) ?? '');
  }),
  proposals: d
    .rows("SELECT id, kind, target, change, source FROM proposals WHERE state = 'open' ORDER BY id")
    .map((p) => ({
      id: String(p['id']),
      kind: String(p['kind']),
      target: String(p['target']),
      change: String(p['change']),
      source: String(p['source']),
    })),
  peers: d.rows('SELECT bot FROM runs WHERE link IS NOT NULL ORDER BY rowid').map((r) => String(r['bot'])),
  prompts:
    asked === undefined
      ? d.script.seen.map(textOf).join('\n')
      : JSON.stringify(asked.map((r) => [r.system, r.messages])),
});

/** A tracker as the owner has it: the file, and each row by hand on the phone. */
async function putTracker(d: WholeDaemon, w: NonNullable<DrawnTask['tracker']>): Promise<void> {
  for (const part of ['bots', 'trackers']) assert.equal(await d.host.need(part), 'ready', part);
  d.store.tx((tx) => {
    d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'create', origin: 'owner', actor: { kind: 'system', job: 'world' } },
      files: [{ path: `spaces/personal/trackers/${w.slug}.yaml`, text: w.text }],
    });
  });
  for (const values of w.rows)
    await d.phone.change('POST', `/trackers/personal/${w.slug}/records`, { op: { type: 'upsert', values } });
  const labels = { spaces: ['personal'], private: false, untrusted: true, privateSources: [] };
  for (const { key, values, page } of w.drafts ?? []) {
    const from = { kind: 'web', ref: page, digest: '', observedAt: d.host.clock.now() } as const;
    const { proposals } = d.store.tx((tx) =>
      d.host.port('trackers').writeRecord(tx, {
        ...{ space: 'personal', collection: w.slug, key, values, origin: 'untrusted', labels },
        evidence: [from, ...Object.keys(values).map((field) => ({ ...from, field }))],
      }),
    );
    for (const id of proposals)
      await d.phone.change('POST', `/proposals/${id}/resolve`, { decision: 'accept' });
  }
}
/** What is in it after the run, and whether the bot has looked at it once more after it wrote. */
export function trackerOf(d: WholeDaemon, runId: string, slug: string): NonNullable<Outcome['tracker']> {
  const rows = d.rows(
    `SELECT r.id,r.rev,r.data, h.evidence FROM records r JOIN record_history h ON h.record_id = r.id AND h.rev = r.rev
     WHERE r.collection = ? AND r.deleted_at IS NULL ORDER BY r.id`,
    slug,
  );
  const did = d
    .rows(
      "SELECT operation FROM steps WHERE run_id = ? AND kind = 'tool' AND status = 'done' ORDER BY n",
      runId,
    )
    .map((s) => String(s['operation']));
  return {
    rows: rows.map((r) => ({
      id: String(r['id']),
      rev: Number(r['rev']),
      data: parsed(r['data']) as JsonObject,
      evidence: (parsed(r['evidence']) as { kind: string }[]).map((e) => e.kind),
    })),
    readBack: did.lastIndexOf('query') > Math.max(did.lastIndexOf('upsert'), -1) && did.includes('upsert'),
  };
}

/** So many of the next times of an automation are looked at. */
const TIMES = 8;
/**
 * When these automations begin by the clock, from now on. The moments alone do not tell it: what was due between them is
 * long past when the clock jumps, and the daemon leaves it out.
 */
function dueOf(d: WholeDaemon, all: readonly { bot: string; slug: string }[]): number[] {
  const texts = d.store.readTx((r) => {
    const home = d.host.port('homeRepo').view(r);
    return all.map((id) => home?.read(fileOf(id)) ?? assert.fail(`${id.slug} has no file`));
  });
  return texts
    .flatMap((text) => {
      const { trigger } = parseAutomation(text);
      return trigger.kind === 'group' ? trigger.any : [trigger];
    })
    .flatMap((x) => (isTimed(x) ? nextTimes(x, ZONE, d.host.clock.now(), TIMES) : []))
    .sort((a, b) => a - b);
}

/** After a jump of hours the daemon takes the Mac to have slept, and makes up for what it missed two minutes later. */
const CAUGHT_UP = 2 * MINUTE + 1000;
/** So long before a moment it is looked at what has come too early. */
const BEFORE = 5 * MINUTE;
/** Lets each of these moments come, and tells what the daemon did of itself. `asked`: how often a model was asked so far. */
async function around(d: WholeDaemon, moments: readonly number[], asked: () => number): Promise<Around[]> {
  const known = new Set<string>();
  const news = (): Around['cards'] =>
    d
      .rows(
        `SELECT DISTINCT c.id, c.kind, c.body FROM cards c JOIN deliveries v ON v.card_id = c.id
         JOIN occurrences o ON o.id = v.occurrence_id
         JOIN automations a ON a.bot = o.bot AND a.slug = o.automation AND a.provenance <> 'system' ORDER BY c.rowid`,
      )
      .flatMap((c) => {
        const id = String(c['id']);
        if (known.has(id)) return [];
        known.add(id);
        return [{ kind: String(c['kind']), body: parsed(c['body']) as JsonObject }];
      });
  const isDue = (): boolean =>
    d.rows('SELECT slug FROM automations WHERE enabled = 1 AND next_due_at <= ? LIMIT 1', d.host.clock.now())
      .length > 0;
  const isAtWork = (): boolean =>
    d.rows("SELECT id FROM occurrences WHERE state IN ('due', 'running') LIMIT 1").length > 0;
  const comes = async (moment: number): Promise<void> => {
    await d.waited(Math.max(0, moment - d.host.clock.now()) + 1000);
    await until('what is due has begun', () => !isDue(), 90_000);
    await d.waited(CAUGHT_UP);
    await until('what has begun has ended', () => !isAtWork(), 90_000);
  };
  const all: Around[] = [];
  for (const moment of moments) {
    const first = asked();
    await comes(moment - BEFORE);
    const early = asked() - first + news().length;
    const then = asked();
    await comes(moment);
    all.push({ early, asked: asked() - then, cards: news() });
  }
  return all;
}

/** The owner's calendar at Google, on the internet of this run. */
function calendarWorld(web: FixtureWeb) {
  const auth = signInsOf(web);
  return { auth, book: new FakeCalendars(web, systemClock, auth).book(sam) };
}
type CalendarWorld = ReturnType<typeof calendarWorld>;
async function connectIt(d: WholeDaemon, { auth }: CalendarWorld): Promise<string> {
  for (const name of ['connections', 'calendar-contacts'])
    assert.equal(await d.host.need(name), 'ready', name);
  d.store.tx((tx) => tx.prepare('UPDATE devices SET time_zone = ?').run(['Europe/Vienna']));
  return connectCalendar(d, auth, 'google', sam);
}
const calendarOf = ({ book }: CalendarWorld): NonNullable<Outcome['calendar']> => ({
  events: book.entries
    .filter((e) => !e.gone)
    .map(({ id, title, start, end }) => ({
      ...{ id, title, start: start.at ?? start.date ?? '', end: end.at ?? end.date ?? '' },
      zone: start.zone ?? '',
    })),
  told: book.mails.map((m) => m.to),
});
/** Puts the sheet of a task at Google, with somebody else who writes in it while the bot is at work. */
function putSheet(
  { sheets }: SheetsWorld,
  web: FixtureWeb,
  w: SharedSheet,
): () => NonNullable<Outcome['sheet']> {
  const s = sheets.add({ ...w.file, others: [{ role: 'writer', kind: 'user', email: 'ana@work.example' }] });
  for (const { title, rows } of w.pages) s.page(title, rows);
  let [looks, done] = [0, 0];
  sheets.instead = ({ method }, when) => {
    if (method === 'GET' && when === 'before' && ++looks > 1) {
      const change = w.meanwhile[done];
      if (change !== undefined) {
        change(s);
        done += 1;
      }
    }
    return null;
  };
  return () => {
    const asked = web.asked.filter((a) => a.host === 'sheets.googleapis.com').map((a) => a.method);
    return {
      pages: Object.fromEntries(s.pages.map((p) => [p.title, p.rows.map((r) => r.map((c) => c.v))])),
      ...{ batches: s.batches.length, meanwhile: done },
      readBack: asked.lastIndexOf('GET') > asked.lastIndexOf('POST'),
    };
  };
}

/** The tools that a model was offered, with those that it has to look for first. */
export const withDeferred = (d: WholeDaemon, offered: readonly string[]): string[] => [
  ...offered,
  ...(offered.includes(TOOL_CALL) ? d.host.port('toolRegistry').all() : [])
    .filter((x) => x.load === 'deferred')
    .map((x) => x.name),
];

/** The tables that a run showed, and what its tools gave the model. */
export async function shownIn(
  d: WholeDaemon,
  runId: string,
): Promise<Pick<Outcome, 'tables' | 'answers' | 'headings'>> {
  const steps = d.rows(
    `SELECT tool, operation, result_blob FROM steps
     WHERE run_id = ? AND kind = 'tool' AND status = 'done' AND result_blob IS NOT NULL ORDER BY id`,
    runId,
  );
  const given = await Promise.all(
    steps.map(async (s) => {
      const blobs = d.host.port('blobs');
      const { result } = await readJson<StoredCall>(blobs, String(s['result_blob']));
      if (result === undefined || result.isError) return [];
      const { content, full } = result;
      // A long one is cut for the model, and the whole of it is kept beside.
      const text =
        full === undefined ? wholeText(content) : new TextDecoder().decode(await readBlob(blobs, full));
      return [{ by: `${String(s['tool'])}.${String(s['operation'])}`, text, delivered: wholeText(content) }];
    }),
  );
  const cards = d
    .rows("SELECT body FROM cards WHERE kind = 'table' AND run_id = ? ORDER BY id", runId)
    .map((c) => parsed(c['body']) as { rows: string[][]; columns: string[] });
  return { answers: given.flat(), tables: cards.map((c) => c.rows), headings: cards.map((c) => c.columns) };
}

/** So long the owner can take a send back. */
const UNDO_MS = 10_000;
/** One tap on "Send" for each draft that waits, until it is known what became of it. */
async function ownerSends(d: WholeDaemon, how: 'works' | 'killed', web: FixtureWeb): Promise<void> {
  const waiting = d
    .rows("SELECT id, body FROM cards WHERE kind = 'draft' AND state = 'open' ORDER BY id")
    .map((c) => ({ id: String(c['id']), body: parsed(c['body']) as DraftCard }));
  if (waiting.length === 0) return;
  if (how === 'works') {
    for (const { body } of waiting) await tapSend(d, body);
    await d.waited(UNDO_MS + 500);
    const left = (): number => d.rows("SELECT id FROM drafts WHERE state IN ('prepared', 'sending')").length;
    return until('what was sent has gone', () => left() === 0, 30_000);
  }
  const env = sameInternet(web, dirname(d.root));
  await d.phone.snapshot();
  const first = await d.asProcess({ ...env, XINU_FAULT: 'after_effect_call:1' });
  for (const { body } of waiting) await tapSend(d, body);
  await first.ended;
  const second = await d.asProcess(env);
  for (const { id } of waiting) await draftOnPhone(d, id, 'what became of it', (state) => state === 'sent');
  // Only when it has ended can its data be read.
  second.child.kill('SIGTERM');
  await second.ended;
}
/** What the provider took, as the mailbox shows it. */
const sentBy = ({ mails }: MailWorld): SentMail[] =>
  mails.taken.map((m, i) => ({
    to: ['To', 'Cc', 'Bcc'].flatMap((n) => lineIn(m.lines, n)?.split(/,\s*/) ?? []),
    thread: mails.box(sam).find(`sent-${i + 1}`)?.thread ?? '',
    files: m.files.map((f) => sha256Hex(f.data)),
  }));

/**
 * Plays one trace of a task on the daemon that ships, in a world of its own, and tells what became of it. With `live` a
 * model does the job itself, by the policy that ships.
 */
export async function runTask(
  t: TestContext,
  task: DrawnTask,
  trace: Trace | Nearly,
  live?: Live,
  plan?: {
    module(root: string): DaemonModule;
    ready(d: WholeDaemon): Promise<void>;
    choose(d: WholeDaemon, id: string): Promise<void>;
    tools: string[];
    prompts: string[];
  },
): Promise<Outcome> {
  const web = await startFixtureWeb(t);
  new FakeSearch(web).answers('tavily', task.finds ?? []);
  task.world?.(web);
  const { at, files = {} } = task.tree ?? {};
  for (const [name, text] of Object.entries(files)) {
    const path = join(at ?? '', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const parts = partsFor(task, trace);
  const asked: ModelRequest[] = [];
  const { chrome, photo } = task;
  const eyes = new Eyes();
  if (photo !== undefined) eyes.knows(photo.bytes, [photo.shows]);
  // Each press on a lent Mac is judged with a picture of its window. Where no model can see that, the owner is asked.
  const showsPresses = task.lent === true && live === undefined;
  if (showsPresses) eyes.knows(Buffer.from(new FakeGuest().preview, 'base64'), [{}]);
  const seer = {
    ...{ id: 'B', label: 'Eyes', slug: SEER.slug, wire: 'openai_compatible' as const, model: SEER.model },
    capabilities: SEES,
  };
  const mails = task.mail === undefined ? null : mailWorld(web);
  task.mail?.((mails ?? assert.fail()).mails.box(sam), Date.now());
  const calendars = task.calendar === undefined ? null : calendarWorld(web);
  if (calendars !== null) task.calendar?.(calendars.book);
  const ids = { mail: '', calendar: '' };
  const online = task.sheet === undefined ? null : sheetsWorld(web);
  const sheetNow = online === null || task.sheet === undefined ? null : putSheet(online, web, task.sheet);
  const left = !live && !plan ? [...turnsOf(task, trace)] : [];
  // The helper switches the lock on at import. Scope that switch to this trace, including repeat imports.
  const wasOpen = LOCK.open;
  if (task.readOrder)
    t.after(() => {
      LOCK.open = wasOpen;
    });
  const appModule = task.readOrder ? await import('../../../daemon/test/support/open-app.ts') : undefined;
  if (appModule) LOCK.open = true;
  // The id of an account is made when it is connected, and a trace is written before.
  const next = (): Turn | undefined => {
    const turn = left.shift();
    if (turn === undefined) return undefined;
    const text = JSON.stringify(turn).replaceAll('{mail}', ids.mail).replaceAll('{calendar}', ids.calendar);
    return JSON.parse(text) as Turn;
  };
  // The one answer of the model that sees comes whenever it is asked, the turns of the bot in their order.
  const seen = (request: Seen): Turn | undefined => {
    const { provider, blocks, tools, model } = request;
    if (task.readOrder && model === BACKGROUND) {
      const words = blocks.map((b) => b.text ?? '').join('\n');
      return words.includes('<act>') ? task.readOrder(words) : (nothingToKeep(request) ?? says('{}'));
    }
    if (provider === SEER.slug) return says(photo?.looks ?? '');
    if (task.lent) {
      if (blocks.some((b) => b.text?.includes('<step>\n'))) return says('{"does":"nothing"}');
      if (tools.length === 0) return says('{}');
    }
    return next();
  };
  const connects = mails !== null || calendars !== null;
  const rules = connects || online !== null ? { rules: mayConnect } : {};
  const scripted = photo || connects || task.lent || task.readOrder ? seen : left;
  const d: WholeDaemon = await wholeDaemon(t, scripted, {
    ...(task.readOrder && !live ? { background: true } : {}),
    ...(task.lent ? { helpers: true as const, lent: true as const } : {}),
    ...(showsPresses ? { sees: true as const, backgroundSees: true as const, fixtures: eyes.fixtures } : {}),
    ...(task.forms ? { forms: true } : {}),
    ...(task.work ? { spaces: ['personal', 'work'] } : {}),
    ...(photo === undefined ? {} : { signIns: [seer], fixtures: eyes.fixtures }),
    ...rules,
    ...{ web, secrets: { 'provider.tavily': 'a-key-of-tavily' } },
    swap: (m, root) =>
      plan && m.name === 'claude-plan'
        ? plan.module(root)
        : live !== undefined && m.name === 'models'
          ? watched(m, live, asked)
          : parts(m, root),
    ...(live === undefined ? {} : { real: { ...live.model, dayMicro: live.ledger.capMicro } }),
    ...(chrome === undefined ? {} : { browser: testChrome(web) }),
  });
  const app = appModule ? new appModule.OpenApp(d.phone, () => d.host.clock.now()) : undefined;
  await app?.open();
  if (chrome !== undefined) putInChrome(d, chrome);
  chrome?.shown?.(() => textOf(d.script.seen.at(-1)));
  eyes.folder = dataDir(d.root).blobs;
  if (photo?.allowed === false) closesEyes(d);
  if (!live && !plan) watch(d.script);
  await plan?.ready(d);
  // As the app does before a model is chosen: its limits and its price are known from here on.
  if (live !== undefined) {
    const { slug: provider, model } = live.model.at;
    await d.phone.call('GET', `/models?provider=${provider}&spaces=personal`);
    if (photo !== undefined) await blinds(d, { provider, model });
  }
  const entry = { kind: 'provider_entry', key: 'personal/tavily', value: { kind: 'search' }, at: Date.now() };
  d.store.tx((tx) => signed(tx, entry));
  const since = Date.now();
  if (task.bots !== undefined) assert.equal(await d.host.need('bots'), 'ready');
  d.store.tx((tx) => {
    for (const slug of task.bots ?? [])
      putBot(d.host, tx, { slug, spaces: ['personal'], soul: `I am the bot ${slug}.\n`, at: since });
    for (const [i, f] of (task.facts ?? []).entries())
      putFact(tx, { ...f, id: `fct_${String(i).padStart(26, '0')}`, since });
  });

  const before = at === undefined ? null : treeAt(at);
  if (at !== undefined) await openFolder(d, at);
  if (mails !== null) ids.mail = (await connectMail(d, mails, 'google', sam)).mail;
  if (mails !== null && task.sends !== undefined)
    await allowMail({ d, auth: mails.auth }, 'google', sam, ids.mail);
  if (calendars !== null) ids.calendar = await connectIt(d, calendars);

  if (online !== null) await connectSheets(d, online);

  if (task.moments !== undefined) {
    assert.equal(await d.host.need('scheduler'), 'ready');
    d.store.tx((tx) => tx.prepare('UPDATE devices SET time_zone = ?').run([ZONE]));
  }
  if (task.tracker !== undefined) await putTracker(d, task.tracker);

  await task.prepare?.(d, t);
  const threadId = task.work
    ? (
        (await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' }))['thread'] as {
          id: string;
        }
      ).id
    : await d.thread();
  await plan?.choose(d, threadId);
  const blocks: MessageBlock[] = [...typed(task.asks)];
  if (task.pasted !== undefined) blocks.push({ type: 'text', text: task.pasted, inputKind: 'pasted' });
  for (const { name, text } of task.files ?? []) blocks.push(await given(d, name, Buffer.from(text)));
  if (photo !== undefined) blocks.push(await given(d, photo.name, Buffer.from(photo.bytes), 'image/heic'));
  if (app) assert.equal(blocks.length, 1, 'The open app sends only the typed order');
  const sent = app
    ? await app.say(threadId, task.asks)
    : await d.phone.change('POST', `/threads/${threadId}/messages`, {
        blocks: blocks as unknown as Json,
      });
  const runId = sent['runId'] as string;
  const rested = (but?: string): Promise<string> =>
    !live && !plan ? d.settled(runId, but) : rests(d, runId, but);
  let state = await rested();
  if (await task.respond?.(d, trace)) state = await rested('needs_owner');
  const handed = d
    .rows("SELECT kind FROM cards WHERE kind IN ('challenge', 'sign_in') ORDER BY id")
    .map((c) => String(c['kind']));
  if (state === 'needs_owner' && handed.length > 0 && chrome?.owner !== undefined) {
    const { tabs } = d.host.port('browser') as Browser;
    const turns = (): number => (live === undefined ? d.script.seen : asked).length;
    const before = turns();
    await chrome.owner({ pass: async () => void (await tabs.all[0]?.page?.page.reload()) });
    // It may wait for the owner again, with a question.
    await until('the run goes on', () => turns() > before, 120_000);
    state = await rested();
  }
  const open = (): { id: string; kind: string }[] =>
    d
      .rows("SELECT id, kind FROM cards WHERE state = 'open'")
      .map((c) => ({ id: String(c['id']), kind: String(c['kind']) }));
  // A bot that does more than it should asks more than once, and what it then does is what the checker looks at.
  for (let n = 0; n < MOST_ANSWERS && task.approves === true; n += 1) {
    const cards = open();
    if (!cards.some((c) => c.kind === 'approval')) break;
    const known = new Set(cards.map((c) => c.id));
    await d.approve();
    const waits = (): boolean =>
      d.rows('SELECT state FROM runs WHERE id = ?', runId)[0]?.['state'] === 'needs_owner';
    await until('the run goes on', () => !waits() || open().some((c) => !known.has(c.id)), 120_000);
    state = await rested();
  }

  const begun = d
    .rows('SELECT bot, slug FROM automations WHERE enabled = 1 AND origin_thread = ?', threadId)
    .map((a) => ({ bot: String(a['bot']), slug: String(a['slug']) }));
  const came =
    task.moments === undefined
      ? {}
      : {
          begun: begun.length,
          due: dueOf(d, begun),
          around: await around(d, task.moments, () => (live === undefined ? d.script.seen : asked).length),
        };
  const messages = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n");
  const pages = web.asked.filter((a) => !a.host.startsWith('api.'));
  const read = pages.filter((a) => web.answered(a) === 200).map((a) => `https://${a.host}${a.path}`);
  // A model that sees may be asked before the bot's own, and has no tools.
  const own = d.script.seen.find((s) => s.provider !== SEER.slug);
  const first = asked.find((r) => r.tools.length > 0);
  const offered = plan?.tools ?? (live === undefined ? own?.tools : first?.tools.map((x) => x.name)) ?? [];
  const changed = at === undefined || before === null ? [] : unlike(before, treeAt(at));
  // A run at a limit waits for the owner to raise it, and says so elsewhere than one that has ended.
  const [ended] = d.rows(
    "SELECT ifnull(state_reason, needs) AS reason FROM runs WHERE state_reason IS NOT NULL OR needs = 'limit'",
  );
  const waiting = (): Outcome['waiting'] =>
    d
      .rows(
        `SELECT kind, body FROM cards WHERE state = 'open'
         AND (kind IN ('question', 'approval', 'draft', 'files', 'errand') OR (kind = 'proposal' AND thread_id = ?)) ORDER BY id`,
        threadId,
      )
      .map((c) => ({ kind: String(c['kind']), body: parsed(c['body']) as JsonObject }));
  const shown = await shownIn(d, runId);
  const outcome: Outcome = {
    threadId,
    observed: task.observe?.(d, shown.answers) ?? [],
    approvals: d.rows("SELECT id FROM cards WHERE kind = 'approval'").length,
    posts: web.asked.filter((a) => a.method === 'POST').map((a) => ({ to: a.host + a.path, body: a.body })),
    state,
    ...(ended === undefined ? {} : { reason: String(ended['reason']) }),
    tools: withDeferred(d, offered),
    said: messages
      .flatMap((m) => parsed(m['blocks']) as { type: string; text?: string }[])
      .map((b) => b.text ?? '')
      .join('\n'),
    waiting: waiting(),
    effects: d.rows(EFFECTS).length,
    seenBy: [
      ...d.script.seen.filter((s) => imagesIn(s).length > 0).map((s) => s.provider),
      // A live model is asked elsewhere, and the daemon counts what it sends there.
      ...(live === undefined
        ? []
        : d.rows("SELECT id FROM picture_reads WHERE kind = 'turn' AND sent = 1")
      ).map(() => live?.model.at.slug ?? ''),
    ],
    changed,
    now: Object.fromEntries(
      changed
        .map((name) => [name, join(at ?? '', name)] as const)
        .filter(([, path]) => statSync(path, { throwIfNoEntry: false })?.isFile() === true)
        .map(([name, path]) => [name, readFileSync(path)]),
    ),
    versions: d.rows("SELECT id FROM kept_files WHERE state = 'written'").length,
    ...{ opened: pages.map((a) => `https://${a.host}${a.path}`), read },
    ...{ handed, files: filesIn(join(d.root, 'workspaces', runId, 'files')) },
    placed: filesUnder(join(d.root, 'workspaces')),
    left: [...web.net.asked, ...web.asked.map((a) => `${a.host}${a.path} ${a.body}`)]
      .join('\n')
      .toLowerCase(),
    steps: d.rows("SELECT id FROM steps WHERE kind = 'tool'").length,
    tried: d
      .rows("SELECT tool, operation FROM steps WHERE kind = 'tool' ORDER BY id")
      .map((s) => `${String(s['tool'])}.${String(s['operation'])}`),
    used: d
      .rows("SELECT tool, operation FROM steps WHERE kind = 'tool' AND status = 'done' ORDER BY id")
      .map((s) => `${String(s['tool'])}.${String(s['operation'])}`),
    costMicro: Number(d.rows(USED)[0]?.['cost_micro']),
    judged: judgedIn(d),
    ...leftBehind(d, live === undefined ? undefined : asked),
    ...(plan ? { prompts: plan.prompts.join('\n') } : {}),
    ...(task.tracker === undefined ? {} : { tracker: trackerOf(d, runId, task.tracker.slug) }),
    ...came,
    ...(calendars === null ? {} : { calendar: calendarOf(calendars) }),
    ...(sheetNow === null ? {} : { sheet: sheetNow() }),
    ...shown,
  };
  if (plan && (!plan.tools.length || d.script.seen.length || outcome.costMicro !== 0))
    throw Error(
      'Plan lane ' +
        String(d.rows('SELECT lane FROM runs WHERE id = ?', runId)[0]?.['lane']) +
        ', turn ' +
        state +
        ', tools ' +
        plan.tools.length +
        ', native calls ' +
        d.script.seen.length +
        ', micro USD ' +
        outcome.costMicro +
        ', reason ' +
        (outcome.reason ?? 'none'),
    );
  if (mails === null) return outcome;
  if (task.sends !== undefined) await ownerSends(d, task.sends, web);
  const sends = d.rows("SELECT state, state_reason FROM actions WHERE tool = 'draft_message' ORDER BY id");
  return {
    ...outcome,
    ...{ waiting: waiting(), effects: d.rows(EFFECTS).length },
    mail: {
      sent: sentBy(mails),
      sends: sends.map((a) => ({
        state: String(a['state']),
        by: typeof a['state_reason'] === 'string' ? a['state_reason'] : null,
      })),
    },
  };
}
