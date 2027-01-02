import fs, { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type {
  ApprovalDecision,
  BotRecipe,
  FileEditAnswer,
  Json,
  JsonObject,
  Labels,
  PolicyPendingAnswer,
  ProposalRecord,
} from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { BotsOptions } from '../../src/bots/module.ts';
import type { RunContext } from '../../src/engine/types.ts';
import { EffectNotApplied } from '../../src/engine/types.ts';
import { proposalRecord } from '../../src/gateway/records.ts';
import type { DaemonModule, Host } from '../../src/host.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import { botCards } from '../../src/tools/bot-cards.ts';
import type { ToolContext, ToolResult } from '../../src/tools/types.ts';
import { FakeDevices } from './devices.ts';
import { type AtWork, rest } from './engine-start.ts';
import { confirm } from './policy-changes.ts';
import { type Done, type PolicyTest, policyStart } from './policy-start.ts';

// No test here pulls the plug (`home-crash.test.ts` does), and waiting for the disk is most of their time.
fs.fsyncSync = () => undefined;
syncBuiltinESMExports();

/** What `bot_admin` answers, by its operation. */
interface Said {
  status: string;
  proposalId: string;
  ignored?: string[];
  path: string;
  removed: { kind: string; count: number }[];
}
interface Report {
  proposalId: string;
  error?: string;
  details?: JsonObject;
}

export interface BotsTest extends PolicyTest {
  /** `home/` on the disk. */
  root: string;
  onDisk(path: string): string | null;
  write(path: string, text: string): void;
  /** The text in force. */
  text(path: string): string | null;
  commitOf(path: string): string;
  /** An edit of the owner on the route, from the last commit of the file unless another is given. */
  edit(path: string, text: string | null, baseCommit?: string): Promise<FileEditAnswer>;
  /** Signs a change that waits, as its sheet shows it. */
  sign(pendingId: string, more?: JsonObject): Promise<JsonObject>;
  /** Stages one right of a bot and signs it. */
  right(key: string, value: Json, more?: JsonObject): Promise<JsonObject>;
  proposals(kind?: string): ProposalRecord[];
  /** Accepts a proposal, with a signature unless `plain`. */
  accept(id: string, o?: JsonObject & { plain?: true }): Promise<JsonObject>;
  reject(id: string): Promise<JsonObject>;
  /** Hands a recipe over and waits for the report. */
  bring(
    recipe: unknown,
    slug: string,
    spaces?: string[],
    name?: string,
  ): Promise<{ state: string; report: Report }>;
  /** A bot from a recipe that the owner signed. Unless its recipe has a profile, it is called as its short name. */
  made(slug: string, o?: { spaces?: string[]; recipe?: Partial<BotRecipe>; name?: string }): Promise<void>;
  /** A call of `bot_admin`, as the executor makes it for this run. */
  admin(w: AtWork, op: string, args: JsonObject): Promise<Said>;
  /** The same with the labels of the result. */
  result(
    w: AtWork,
    op: string,
    args: JsonObject,
    more?: Partial<ToolContext>,
  ): Promise<{ said: Json; labels: Labels | undefined }>;
  /** Asks for a bot and answers. Nothing is sent when `decision` is null. */
  create(w: AtWork, args: JsonObject, decision: ApprovalDecision | null): Promise<Done & { said?: Said }>;
  /** How many commits there are. */
  commits(): number;
}

export const RECIPE: BotRecipe = {
  schemaVersion: 1,
  profile: { name: 'Ada', soul: 'Ada keeps the reading list.\n' },
  ...{ memory: { core: '', notes: [] }, skills: [], automations: [], plugins: [], gettingStarted: '' },
  tools: ['fixture_send'],
};

/** The real policy, engine and bots with a phone that signs. */
export async function botsStart(
  t: TestContext,
  wire: (h: Host) => void = () => undefined,
  /** The real tools and what else stands on them; `wire` provides the registry and the labels then. */
  tools?: (dir: DataDir) => DaemonModule[],
  more?: (dir: DataDir) => DaemonModule[],
  beside?: (dir: DataDir) => DaemonModule[],
  ships?: Pick<BotsOptions, 'starterOf' | 'free'> & { version?: () => string },
): Promise<BotsTest> {
  const devices = new FakeDevices();
  const p = devices.of(
    await policyStart(t, {
      bots: 'real',
      ...(tools === undefined ? {} : { tools }),
      ...(more === undefined ? {} : { late: more }),
      ...(beside === undefined ? {} : { beside }),
      ...(ships === undefined ? {} : { ships }),
      wire(h) {
        devices.wire(h);
        wire(h);
      },
    }),
  );
  /** The module works from the moment it is started, and a test begins when that is done. */
  const isReady = async (): Promise<void> => {
    if ((await p.f.host?.need('bots')) !== 'ready') throw new Error(p.f.lines.join('\n'));
    await rest();
  };
  await isReady();
  const crash = p.crash.bind(p);
  p.crash = async (meanwhile) => {
    await crash(meanwhile);
    await isReady();
  };
  const root = join(p.f.dir.root, 'home');
  const home = () => p.port('homeRepo');
  const cardsOf = (ctx: RunContext) =>
    botCards({
      ...{ runId: ctx.run.id, threadId: ctx.run.threadId, commit: (fn) => ctx.commit(fn) },
      labels: () => p.labels.read(ctx.run.threadId).labels,
    });
  const contextOf = (ctx: RunContext, more: Partial<ToolContext> = {}): ToolContext => ({
    ...{ runId: ctx.run.id, stepId: 'stp_none', threadId: ctx.run.threadId, bot: ctx.run.bot },
    ...{ space: ctx.run.space, attended: true, signal: ctx.signal, stopping: ctx.signal, clock: p.clock },
    ...{ cards: cardsOf(ctx), blobs: p.port('blobs'), progress: () => undefined },
    commit: () => {
      throw new Error('no step is kept here');
    },
    ...more,
  });
  const tool = () => {
    const found = p
      .port('toolRegistry')
      .all()
      .find((x) => x.name === 'bot_admin');
    if (found === undefined) throw new Error('there is no bot_admin');
    return found;
  };
  const saidIn = (r: ToolResult): Said => {
    const [block] = r.content;
    return JSON.parse(block?.type === 'text' ? block.text : '') as Said;
  };
  const b: BotsTest = Object.assign(p, {
    root,
    onDisk: (path: string) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null),
    write: (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    },
    text: (path: string) => p.read((r) => home().view(r)?.read(path) ?? null),
    commitOf: (path: string) => p.read((r) => home().lastChange(r, path)?.commit ?? ''),
    edit: (path: string, text: string | null, baseCommit = b.commitOf(path)) =>
      p.route<FileEditAnswer>('POST /home/file', { body: { path, text, baseCommit, clientOpId: 'op' } }),
    async sign(pendingId: string, more: JsonObject = {}) {
      const row = p.read((r) => r.prepare('SELECT diff FROM proposals WHERE id = ?').get([pendingId]));
      const { policyVersion } = await p.route<{ policyVersion: number }>('GET /policy');
      return confirm(p, { pendingId, policyVersion, diffDigest: sha256Hex(String(row?.['diff'])) }, more);
    },
    async right(key: string, value: Json, more: JsonObject = {}) {
      const a = await p.route<PolicyPendingAnswer>('POST /policy/pending', {
        body: { items: [{ kind: 'bot_permission', key, value }] },
      });
      return confirm(p, a, more);
    },
    proposals: (kind?: string) =>
      p.read((r) =>
        r
          .prepare("SELECT * FROM proposals WHERE state = 'open' AND (?1 IS NULL OR kind = ?1) ORDER BY id")
          .all([kind ?? null])
          .map(proposalRecord),
      ),
    accept: (id: string, { plain, ...more }: JsonObject & { plain?: true } = {}) => {
      const diff = p.read((r) => r.prepare('SELECT diff FROM proposals WHERE id = ?').get([id]))?.['diff'];
      const body = { decision: 'accept', clientOpId: 'op', ...more };
      if (plain === true) return p.route('POST /proposals/{id}/resolve', { params: { id }, body });
      const signed = { kind: 'proposal', proposalId: id, diffDigest: sha256Hex(String(diff)) };
      return p.signedRoute(
        'POST /proposals/{id}/resolve',
        { ...signed, confirmReplace: false },
        { params: { id }, beside: body },
      );
    },
    reject: (id: string) =>
      p.route('POST /proposals/{id}/resolve', {
        ...{ params: { id }, body: { decision: 'reject', clientOpId: 'op' } },
      }),
    async bring(recipe: unknown, slug: string, spaces = ['work'], name?: string) {
      const { importId } = await p.route<{ importId: string }>('POST /imports', {
        body: {
          kind: 'recipe',
          input: { slug, spaces, recipe, ...(name === undefined ? {} : { name }) },
          clientOpId: 'op',
        },
      });
      for (;;) {
        await rest();
        const row = await p.route<{ state: string; report: Report }>('GET /imports/{id}', {
          params: { id: importId },
        });
        if (row.state !== 'reading') return row;
      }
    },
    async made(slug: string, o: { spaces?: string[]; recipe?: Partial<BotRecipe>; name?: string } = {}) {
      const called = slug.charAt(0).toUpperCase() + slug.slice(1).replaceAll('-', ' ');
      const name = o.name ?? (o.recipe?.profile === undefined ? called : undefined);
      const { report } = await b.bring({ ...RECIPE, ...o.recipe }, slug, o.spaces, name);
      await b.accept(report.proposalId);
    },
    admin: async (w: AtWork, op: string, args: JsonObject) =>
      saidIn(await tool().run(op, args, contextOf(w.ctx))),
    async result(w: AtWork, op: string, args: JsonObject, more?: Partial<ToolContext>) {
      const r = await tool().run(op, args, contextOf(w.ctx, more));
      return { said: saidIn(r) as unknown as Json, labels: r.labels };
    },
    async create(w: AtWork, args: JsonObject, decision: ApprovalDecision | null) {
      const facts = await tool().facts?.('create', args, contextOf(w.ctx));
      if (facts === undefined) throw new Error('no facts');
      const done = await p.propose(w.ctx, {
        ...{ tool: 'bot_admin', operation: 'create', effect: 'external_effect' },
        ...facts,
      });
      if (done.action === null || decision === null) return done;
      const { id } = done.action;
      p.decide(id, decision);
      if (p.action(id).state !== 'approved') return { ...done, action: p.action(id) };
      let said: Said | undefined;
      const action = await w.ctx.effects.dispatch(id, async (key, signal, { target }, payload) => {
        const r = await tool().run(
          'create',
          args,
          contextOf(w.ctx, { key, signal, approved: { target, payload } }),
        );
        said = saidIn(r);
        if (r.receipt === undefined) throw new EffectNotApplied();
        return r.receipt;
      });
      return { ...done, action, ...(said === undefined ? {} : { said }) };
    },
    commits: () => Number(p.read((r) => r.prepare('SELECT count(*) AS n FROM home_changes').get([]))?.['n']),
  });
  return b;
}
