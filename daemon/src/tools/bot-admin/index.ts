import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BotRecipe, JsonObject, Labels } from '@xinu/proto';
import { readBot, writeBot } from '../../bots/bot-file.ts';
import type { Edits } from '../../bots/edits.ts';
import { draftOfFiles } from '../../bots/file-proposals.ts';
import { frontOf } from '../../bots/front-matter.ts';
import { putFile } from '../../bots/git/objects.ts';
import { type HomeKind, requirePath } from '../../bots/home-paths.ts';
import type { Home } from '../../bots/home-repo.ts';
import { parsed } from '../../bots/import/recipe.ts';
import { textOf } from '../../bots/import/registry.ts';
import { isSlug, isSpace } from '../../bots/names.ts';
import { wayOf } from '../../bots/needs-proposal.ts';
import { type Makers, type NewBot, makeBot, requireNew, textOfNew } from '../../bots/new-bot.ts';
import type { ProposalDraft, Proposals } from '../../bots/proposals.ts';
import { recipeOf, recipeText } from '../../bots/recipe-export.ts';
import { MAX_RECIPE_BYTES, RECIPE_FORM, folderOf, readRecipe } from '../../bots/recipe.ts';
import type { Bot, Roster } from '../../bots/roster.ts';
import { starter, starters } from '../../bots/starters.ts';
import { actionContent } from '../../engine/freeze.ts';
import { type Reader, readAction } from '../../engine/rows.ts';
import type { Action } from '../../engine/types.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { registerFacts } from '../../policy/index.ts';
import { names } from '../../policy/settings.ts';
import type { Clock, Redactor } from '../../ports.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import type { LabelStore, Tool, ToolContext, ToolResult } from '../types.ts';

const NAME = 'bot_admin';
/** An approval shows no more than this (`readPayload`), so a larger bot comes as an import. */
const MAX_SHOWN_BYTES = 64 * 1024;
const NONE = { readsPrivate: false, returnsUntrusted: false };

export interface BotAdminParts extends Makers {
  store: () => Store;
  blobs: () => BlobStore;
  redactor: () => Redactor;
  labels: () => Pick<LabelStore, 'read'>;
  repo: Home;
  roster: Roster;
  edits: Edits;
  proposals: () => Proposals;
  clock: Clock;
  /** The folder of the workspaces. */
  workspaces: string;
}

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const names64 = { type: 'array', items: text(64) };
const CREATE = {
  type: 'object',
  properties: {
    slug: { ...text(64), description: 'Short name of the new bot: small letters, digits and -' },
    spaces: { ...names64, minItems: 1, maxItems: 2, description: 'work, personal or both' },
    starter: { type: 'string', enum: starters(), description: 'A bot that ships with this program' },
    recipeBlob: { ...text(64), description: 'SHA-256 of a recipe file attached in this chat' },
    name: text(40),
    role: { ...text(100), description: 'One line on what it is for' },
    soul: text(2000),
    memory: text(2200),
    tools: { type: 'array', items: text(128), maxItems: 100 },
    look: {
      type: 'object',
      properties: { colour: text(7), symbol: text(64) },
      required: ['colour', 'symbol'],
      additionalProperties: false,
    },
    model: {
      type: 'object',
      properties: { primary: text(300), background: text(300), writing: text(300) },
      additionalProperties: false,
    },
    mode: { type: 'string', description: 'Ignored: only the owner sets it' },
    grants: { type: 'array', items: {}, description: 'Ignored: only the owner gives them' },
    reason: text(300),
  },
  required: ['slug', 'spaces', 'reason'],
  additionalProperties: false,
};
const EDIT = {
  type: 'object',
  properties: {
    bot: text(64),
    path: {
      ...text(400),
      description:
        'In the folder of the bot. SOUL.md is read in all its spaces; what belongs to one space goes to memory/<space>/MEMORY.md or a note',
    },
    newText: { type: 'string', maxLength: 100_000 },
    baseCommit: { type: 'string', maxLength: 64, description: 'The commit of the text that you changed' },
    reason: text(300),
  },
  required: ['bot', 'path', 'newText', 'baseCommit', 'reason'],
  additionalProperties: false,
};
const EXPORT = {
  type: 'object',
  properties: { bot: text(64), includeNotes: { type: 'boolean' } },
  required: ['bot'],
  additionalProperties: false,
};

interface CreateArgs {
  slug: string;
  spaces: string[];
  starter?: string;
  recipeBlob?: string;
  name?: string;
  role?: string;
  soul?: string;
  memory?: string;
  tools?: string[];
  look?: { colour: string; symbol: string };
  model?: Record<string, string>;
}
interface EditArgs {
  bot: string;
  path: string;
  newText: string;
  baseCommit: string;
  reason: string;
}

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};
const blocked = (why: string): never => {
  throw new XinuError('policy_blocked', why);
};
const answer = (value: JsonObject, more: Partial<ToolResult> = {}): ToolResult => ({
  ...{ content: [{ type: 'text', text: JSON.stringify(value) }], origin: 'system' },
  ...more,
});

/** With what a bot makes another one, asks for a change of its own texts, and gives a bot away as a file. */
export function botAdmin(o: BotAdminParts): Tool {
  /** The folder that a call asks for, and whether it came from a file of somebody else. */
  async function wanted(args: CreateArgs, ctx: ToolContext): Promise<NewBot> {
    const { slug, spaces } = args;
    if (!isSlug(slug)) wrong('slug', 'is no short name');
    if (!spaces.every(isSpace) || new Set(spaces).size < spaces.length) wrong('spaces', 'are work, personal');
    const { bot } = folderOf(await recipeFor(args, ctx), {
      slug,
      spaces,
      check: (p, t) => o.repo.check(p, t),
    });
    if (args.model === undefined) return bot;
    const models = Object.entries(args.model).map(([role, ref]) => {
      const cut = ref.indexOf('/');
      return [role, { provider: ref.slice(0, cut), model: ref.slice(cut + 1) }] as const;
    });
    const path = `bots/${slug}/BOT.yaml`;
    return {
      slug,
      files: bot.files.map((f) => {
        if (f.path !== path) return f;
        const { file, says } = readBot(f.text ?? '');
        const made = writeBot({ ...file, model: { fallback: [], ...Object.fromEntries(models) } }, says);
        o.repo.check(path, made);
        return { path, text: made };
      }),
    };
  }
  async function recipeFor(args: CreateArgs, ctx: ToolContext): Promise<BotRecipe> {
    const { recipeBlob, name, soul } = args;
    const ways = [args.starter, recipeBlob, name].filter((x) => x !== undefined);
    if (ways.length !== 1) wrong('starter', 'or recipeBlob or name: give one of the three');
    if (args.starter !== undefined) return starter(args.starter);
    if (recipeBlob !== undefined) {
      if (!o.store().readTx((r) => isAttached(r, ctx.threadId, recipeBlob)))
        throw new XinuError('not_found', 'no such file in this chat', { field: 'recipeBlob' });
      return readRecipe(parsed(await textOf(o.blobs(), recipeBlob, MAX_RECIPE_BYTES))).recipe;
    }
    if (name === undefined || soul === undefined) return wrong('soul', 'goes with name');
    return readRecipe({
      schemaVersion: 1,
      profile: {
        ...{ name, soul },
        ...(args.role === undefined ? {} : { role: args.role }),
        ...(args.look === undefined ? {} : { look: args.look }),
      },
      memory: { core: args.memory ?? '', notes: [] },
      ...{ skills: [], automations: [], plugins: [], gettingStarted: '', tools: args.tools ?? [] },
    }).recipe;
  }

  function create(args: CreateArgs & JsonObject, ctx: ToolContext): ToolResult {
    const { key, approved } = ctx;
    if (key === undefined || approved === undefined) throw new EffectNotApplied();
    const made = o.store().tx((t) => {
      const row = t
        .prepare(
          "SELECT device_id, body, key_id, signature FROM approvals WHERE action_id = ? AND decision <> 'deny' ORDER BY created_at DESC, id DESC LIMIT 1",
        )
        .get([key]);
      // Nothing but the owner's own signature on this very text makes a bot.
      if (row === undefined || typeof row['body'] !== 'string') throw new EffectNotApplied();
      const { labels } = o.labels().read(ctx.threadId);
      return makeBot(t, o, {
        text: new TextDecoder().decode(approved.payload),
        signed: {
          ...{ body: row['body'], keyId: String(row['key_id']), signature: String(row['signature']) },
          action: actionContent(readAction(t, key)),
        },
        deviceId: String(row['device_id']),
        actor: { kind: 'bot', bot: ctx.bot, runId: ctx.runId },
        origin: args.recipeBlob !== undefined ? 'imported' : labels.untrusted ? 'untrusted' : 'agent',
        told: { actionId: key, ...(args.recipeBlob === undefined ? {} : { recipeBlob: args.recipeBlob }) },
      });
    });
    const ignored = ['mode', 'grants'].filter((k) => args[k] !== undefined);
    const { slug, commit } = made;
    return answer(
      { status: 'created', slug, commit, ...(ignored.length === 0 ? {} : { ignored }) },
      { receipt: { level: 'read_back', ref: { commit }, at: made.at } },
    );
  }

  /** A bot of this run's space. That another one exists is not told. */
  const botHere = (r: Reader, slug: string, ctx: ToolContext): Bot => {
    const bot = o.roster.find(r, slug);
    if (bot === null || !bot.rights.spaces.includes(ctx.space))
      throw new XinuError('not_found', 'no such bot works in this space');
    if (bot.state === 'archived')
      throw new XinuError('conflict', 'this bot is put away', { reason: 'archived' });
    return bot;
  };
  /** The primary bot, and one whose list of tools names the operation, may do it for the others too (rule 15). */
  const forOthers = (r: Reader, slug: string, operation: string): boolean => {
    const own = o.roster.find(r, slug)?.rights;
    return own !== undefined && (own.primary || names(own.allow ?? [], NAME, operation));
  };

  function proposeEdit(args: EditArgs, ctx: ToolContext): ToolResult {
    const root = `bots/${args.bot}/`;
    const path = args.path.startsWith(root) ? args.path : root + args.path;
    const proposalId = o.store().tx((t) => {
      const target = botHere(t, args.bot, ctx);
      const kind = requirePath(path);
      const { labels, sources } = o.labels().read(ctx.threadId);
      const way = wayOf({
        ...{ by: 'bot', origin: 'agent', kind, tainted: labels.untrusted },
        ...{ own: args.bot === ctx.bot, forOthers: forOthers(t, ctx.bot, 'propose_edit') },
      });
      if (way !== 'proposal') blocked('a bot does not change this file');
      requireSpace(t, path, kind, args.newText, ctx.space);
      o.edits.requireBase(t, path, args.baseCommit);
      o.repo.check(path, args.newText);
      const { files, items } = o.edits.sort(t, [{ path, text: args.newText }]);
      if (items.length > 0) blocked('only the owner changes what a bot may do');
      if (files.length === 0)
        throw new XinuError('conflict', 'nothing would change', { reason: 'unchanged' });
      const elsewhere =
        kind === 'memory' || kind === 'note' ? [] : target.rights.spaces.filter((s) => s !== ctx.space);
      const also = elsewhere.map((s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`).join(' and ');
      const reason = args.reason.replaceAll(/\s+/g, ' ');
      return o.proposals().queue(t, {
        ...{ kind: KIND_OF[kind] ?? 'home_edit', origin: 'agent', tainted: labels.untrusted, labels },
        ...draftOfFiles(t, { home: o.repo, roster: o.roster }, files),
        source: {
          ...{ bot: target.slug, by: ctx.bot, threadId: ctx.threadId, runId: ctx.runId, reason: args.reason },
          ...(elsewhere.length > 0 ? { alsoReadIn: elsewhere } : {}),
          ...(labels.untrusted ? { from: sources.map((s) => ({ ...s })) } : {}),
        },
        oneLine: `${also === '' ? '' : `Also read in ${also}. `}${reason}`.slice(0, 200),
      });
    });
    return answer({ status: 'queued', proposalId });
  }
  /** What is written of one space stays there, though the folder of the bot has files of both. */
  function requireSpace(r: Reader, path: string, kind: HomeKind, newText: string, space: string): void {
    if (kind === 'memory' && !path.endsWith(`/memory/${space}/MEMORY.md`))
      blocked('this memory is of another space');
    if (kind !== 'note') return;
    const there = o.repo.view(r)?.read(path) ?? null;
    if (spaceOfNote(newText) !== space || (there !== null && spaceOfNote(there) !== space))
      blocked(`a note names its space in its first lines, here: space: ${space}`);
  }

  function exported(args: { bot: string; includeNotes?: boolean }, ctx: ToolContext): ToolResult {
    const { recipe, removed } = o.store().readTx((r) => {
      const bot = botHere(r, args.bot, ctx);
      if (args.bot !== ctx.bot && !forOthers(r, ctx.bot, 'export')) blocked('a bot gives only itself away');
      const view = o.repo.view(r);
      if (view === null) throw new XinuError('conflict', 'there is nothing to export yet');
      return recipeOf(r, {
        ...{ bot, space: ctx.space, view, includeNotes: args.includeNotes === true },
        ...{ now: o.clock.now(), redactor: o.redactor() },
      });
    });
    const name = `${args.bot}${RECIPE_FORM}`;
    const data = new TextEncoder().encode(recipeText(recipe));
    if (data.byteLength > MAX_RECIPE_BYTES)
      throw new XinuError('invalid_argument', 'the bot is too large for one file');
    const folder = join(o.workspaces, ctx.runId);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    putFile(join(folder, name), data, false);
    const labels: Labels = {
      ...o.labels().read(ctx.threadId).labels,
      spaces: [ctx.space],
    };
    const { sha256: blob } = o
      .store()
      .tx((t) => o.blobs().putIn(t, data, { mediaType: 'application/json', origin: 'agent', labels }));
    // The owner sees the file before it goes anywhere (rule 27).
    const cardId = ctx.cards.create('file', { blob, name });
    return answer({ path: name, cardId, removed: removed.map((r) => ({ ...r })) });
  }

  return {
    name: NAME,
    load: 'deferred',
    description:
      'Make a new bot, propose a change of the texts of a bot (its soul, memory, notes and plain settings), or save a bot as a recipe file. The owner confirms a new bot and each proposed change.',
    localSummary: 'Make a bot, propose a change of a bot’s texts, save a bot as a file.',
    operations: {
      create: { schema: CREATE, effect: 'external_effect', labels: NONE },
      propose_edit: { schema: EDIT, effect: 'internal_write', labels: NONE },
      export: { schema: EXPORT, effect: 'internal_write', labels: NONE },
    },
    async facts(_, given, ctx) {
      const args = given as CreateArgs;
      const bot = await wanted(args, ctx);
      o.store().readTx((r) => requireNew(r, o, bot));
      const shown = textOfNew(bot);
      // What is signed is what is kept, so nothing may be taken out of it later.
      if (o.redactor().redact(shown, 'store').text !== shown)
        throw new XinuError('invalid_argument', 'the texts of a bot hold no secret');
      const payload = new TextEncoder().encode(shown);
      if (payload.byteLength > MAX_SHOWN_BYTES)
        throw new XinuError('invalid_argument', 'this bot is too large to show: import its recipe file');
      return {
        ...{ subject: null, risks: ['new_bot'], account: null, machine: 'host', payload },
        target: { slug: args.slug, spaces: args.spaces },
      };
    },
    run: (op, args, ctx) =>
      Promise.try(() => {
        if (op === 'create') return create(args as CreateArgs & JsonObject, ctx);
        if (op === 'propose_edit') return proposeEdit(args as EditArgs, ctx);
        return exported(args as { bot: string; includeNotes?: boolean }, ctx);
      }),
    lookup: (_, action) =>
      Promise.try(() => (o.store().readTx((r) => wasMade(r, action)) ? 'applied' : 'not_applied')),
    summary: (op) =>
      op === 'create' ? 'Making a bot' : op === 'export' ? 'Saving a bot as a file' : 'Proposing a change',
  };
}

const KIND_OF: Partial<Record<HomeKind, ProposalDraft['kind']>> = { soul: 'soul', memory: 'memory_file' };

function spaceOfNote(note: string): unknown {
  try {
    return frontOf(note)['space'];
  } catch {
    return undefined;
  }
}
const isAttached = (r: Reader, threadId: string, sha: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM messages m, json_each(m.blocks) b
       WHERE m.thread_id = ? AND json_extract(b.value, '$.blob') = ? LIMIT 1`,
    )
    .get([threadId, sha]) !== undefined;

/** Whether the run of this action made the bot. A name is used once, so no other bot can be taken for it. */
const wasMade = (r: Reader, { runId, target: { slug } }: Action): boolean =>
  typeof slug === 'string' &&
  r
    .prepare(
      `SELECT 1 FROM home_changes c JOIN home_paths p ON p.n = c.n
       WHERE c.run_id = ? AND c.verb = 'create' AND p.path = ?`,
    )
    .get([runId, `bots/${slug}/BOT.yaml`]) !== undefined;

export function registerBotAdminFacts(): void {
  // No operation of it reads an address or sends anything to one.
  registerFacts(NAME, '*', []);
}
