import type { JsonObject, VaultPlace } from '@xinu/proto';
import type { Browser } from '../../browser/service.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import { provably, wordsOnly } from '../../tools/files/parts.ts';
import { NONE } from '../../tools/labels.ts';
import type { Commands } from '../../tools/shell/tool.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult } from '../../tools/types.ts';
import type { AddressRecord } from '../../web/address-record.ts';
import type { Http } from '../../web/http.ts';
import { standIn } from '../chip.ts';
import { KINDS } from '../kinds.ts';
import { type CommandArgs, commandPlace, commandSink, commandText } from '../sinks/command.ts';
import { type PageArgs, type TypedCodes, fieldSink, planField } from '../sinks/page.ts';
import { type RequestArgs, planRequest, requestSink, requestText } from '../sinks/request.ts';
import { type Giver, type Sink, targetOf } from './give.ts';
import { type ItemUse, type KeptItem, hiddenFrom, itemsFor, useOf } from './items.ts';

export const VAULT_TOOL = 'vault';
const MOST_FOUND = 40;
const TIMEOUT_MS = 11 * 60_000;
/** An answer is cut here, once the value has been looked for in all of it. */
const MAX_CHARS = 60_000;
const NOT_SHOWN =
  'So many more are kept, and this chat may not show them. They can be used in the chat that they were given in. If what you look for is not here, say this and not that it is not kept.';

export interface VaultToolParts {
  store: () => Store;
  isOpen: () => boolean;
  http: Http;
  commands: () => Commands | null;
  /** The part that runs commands starts only when somebody needs it. */
  commandsReady: () => Promise<unknown>;
  addresses: () => Pick<AddressRecord, 'facts'>;
  giver: () => Giver;
  browser: () => Browser | null;
  typed: TypedCodes;
}
interface UseArgs {
  item: string;
  field?: string;
  request?: RequestArgs;
  command?: CommandArgs;
  page?: PageArgs;
}
/** A call that is looked through, before anything is judged and once more before it is done. */
interface Planned {
  use: ItemUse;
  payload: Uint8Array;
  /** Where a request goes. The model wrote it. */
  url?: URL;
  /** Only looks at something there, or writes only here: then "Always" is all the leave that it needs. */
  isQuiet: boolean;
  /** Missing: what a place makes of what it is sent, nobody can say. */
  deletes?: boolean;
  sink: (ctx: ToolContext) => Sink;
}

/** What the owner keeps, for a bot that never sees it (R-318): it finds an item by its name and says where it goes. */
export function vaultTool(p: VaultToolParts): Tool {
  function planned(r: Reader, args: UseArgs, runId: string): Planned {
    const run = readRun(r, runId);
    const { item, request, command, page } = args;
    if ([request, command, page].filter((x) => x !== undefined).length !== 1)
      throw new XinuError('invalid_argument', 'give one of `request`, `command` and `page`');
    const kept = itemsFor(r, run).find((x) => x.item === item);
    if (kept === undefined)
      throw new XinuError('not_found', 'there is no such item for you: look with `find`');
    const field = args.field ?? KINDS[kept.kind].secret.find((f) => kept.fields.includes(f)) ?? '';
    const name = standIn(kept.kind, kept.title, kept.hint);
    const useAt = (place: VaultPlace): ItemUse => {
      const use = useOf(r, run, { item, field, place });
      if (use === null)
        throw new XinuError('invalid_argument', `it has these fields: ${kept.fields.join(', ')}`);
      return use;
    };
    if (request !== undefined) {
      const plan = planRequest(request);
      return {
        ...{
          use: useAt(plan.place),
          payload: bytes(requestText(plan, name)),
          ...{ url: plan.url, isQuiet: plan.method === 'GET' },
          ...(plan.method === 'GET' ? { deletes: false } : plan.method === 'DELETE' ? { deletes: true } : {}),
        },
        sink: (ctx) => requestSink(p.http, plan, ctx),
      };
    }
    if (page !== undefined) {
      const browser = p.browser();
      if (browser === null) throw new XinuError('unsupported', 'there is no browser in this daemon');
      const field = planField(browser, page, kept, runId);
      return {
        ...{ use: useAt(field.place), payload: bytes(`Type ${name} into the search form at ${field.host}`) },
        ...{ isQuiet: true, deletes: false },
        sink: (ctx) => fieldSink(browser, field, kept, p.typed, ctx),
      };
    }
    const commands = p.commands();
    if (commands === null || command === undefined)
      throw new XinuError('sandbox_unavailable', 'commands are switched off');
    const use = useAt(commandPlace(commands, command));
    return {
      ...{ use, payload: bytes(commandText(command, name)), isQuiet: true, deletes: false },
      sink: (ctx) => commandSink(commands, command, ctx),
    };
  }
  const plan = (args: unknown, runId: string): Planned =>
    p.store().readTx((r) => planned(r, args as UseArgs, runId));

  const isReady = async (args: unknown): Promise<void> => {
    if ((args as UseArgs).command !== undefined) await p.commandsReady();
  };

  function find({ query }: { query?: string }, ctx: ToolContext): ToolResult {
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const { all, hidden } = p.store().readTx((r) => {
      const run = readRun(r, ctx.runId);
      return { all: itemsFor(r, run), hidden: hiddenFrom(r, run) };
    });
    const fit = all.filter((x) => {
      const text = JSON.stringify([x.title, x.kind, x.hint, x.places]).toLowerCase();
      return words.every((w) => text.includes(w));
    });
    const items = fit.slice(0, MOST_FOUND).map(shownOf);
    const more = fit.length - items.length;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            ...{ items, ...(more > 0 ? { more } : {}) },
            ...(hidden > 0 ? { notShownHere: hidden, note: NOT_SHOWN } : {}),
          }),
        },
      ],
      origin: 'system',
      labels: { ...NONE, private: true, privateSources: ['vault'] },
    };
  }

  return {
    name: VAULT_TOOL,
    description:
      'Passwords, keys and other secrets that the owner keeps. `find` tells their names, never a value. `use` puts one field of an `item` into a `request` to a service or gives it to one plain `command` on its standard input; you do not see it, and of the command you hear only how it ended: what it prints or writes is thrown away. A code or a member number goes with `page` into a field of its own site in a tab of yours, before you search there. To sign in to a site use sign_in. Never ask the owner for a secret that is in here.',
    load: 'always',
    isOffered: p.isOpen,
    operations: {
      find: {
        effect: 'read',
        labels: { readsPrivate: true, returnsUntrusted: false },
        schema: {
          type: 'object',
          properties: { query: { type: 'string', maxLength: 200 } },
          additionalProperties: false,
        },
      },
      use: {
        effect(args, ctx) {
          const { use, isQuiet } = plan(args, ctx.runId);
          return use.isAlways && isQuiet ? 'internal_write' : 'external_effect';
        },
        deletes: 'by_call',
        labels: { readsPrivate: false, returnsUntrusted: true },
        timeoutMs: TIMEOUT_MS,
        maxChars: MAX_CHARS,
        schema: {
          type: 'object',
          properties: {
            item: { type: 'string', maxLength: 128 },
            field: { type: 'string', maxLength: 64 },
            request: {
              type: 'object',
              description:
                'The secret goes into `header` (after `scheme`, such as Bearer), or into the field `into` of `json` or `form`.',
              properties: {
                url: { type: 'string', maxLength: 2000 },
                method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
                header: { type: 'string', maxLength: 64 },
                scheme: { type: 'string', pattern: '^[A-Za-z][A-Za-z-]{0,19}$' },
                into: { type: 'string', minLength: 1, maxLength: 64 },
                json: { type: 'object', additionalProperties: true },
                form: { type: 'object', additionalProperties: { type: 'string', maxLength: 4000 } },
                accept: { type: 'string', pattern: '^[\\w.+*/;=, -]{1,100}$' },
              },
              required: ['url'],
              additionalProperties: false,
            },
            command: {
              type: 'object',
              properties: {
                command: { type: 'string', minLength: 1, maxLength: 4000 },
                cwd: { type: 'string', minLength: 1, maxLength: 4096 },
                folders: { type: 'array', items: { type: 'string', maxLength: 64 }, maxItems: 4 },
                timeoutSeconds: { type: 'integer', minimum: 1, maximum: 600 },
              },
              required: ['command'],
              additionalProperties: false,
            },
            page: {
              type: 'object',
              description: 'The field of an open page of its own site, by the last snapshot of that tab',
              properties: {
                tab: { type: 'string', maxLength: 64 },
                snapshotId: { type: 'string', maxLength: 40 },
                ref: { type: 'string', maxLength: 40 },
              },
              required: ['tab', 'snapshotId', 'ref'],
              additionalProperties: false,
            },
          },
          required: ['item'],
          additionalProperties: false,
        },
      },
    },
    summary: (op) => (op === 'find' ? 'Looking in your vault' : 'Using something from your vault'),
    async facts(op, args, ctx): Promise<ActionFacts> {
      if (op === 'find') return wordsOnly(args);
      await isReady(args);
      const { use, payload, url, deletes } = plan(args, ctx.runId);
      return {
        ...(deletes === undefined ? {} : { deletes }),
        ...(url === undefined
          ? {}
          : {
              address: await p.addresses().facts(ctx.threadId, url.href),
              sink: { kind: 'other' as const, names: url.host },
            }),
        ...{ subject: null, account: null, machine: 'host', payload, target: targetOf(use) },
        risks: use.isAlways ? [] : ['credential_release'],
      };
    },
    async run(op, args, ctx) {
      if (!p.isOpen()) throw new XinuError('unsupported', 'bots cannot use the vault in this build yet');
      if (op === 'find') return find(args as { query?: string }, ctx);
      return provably(ctx, async () => {
        await isReady(args);
        const { use, payload, sink } = plan(args, ctx.runId);
        requireSame(ctx, use, payload);
        return p.giver().give({ use, payload, sink: sink(ctx) }, ctx);
      });
    },
  };
}

/** The item can have been renamed since, or have another version: the owner said yes to what stood there. */
function requireSame({ approved }: ToolContext, use: ItemUse, payload: Uint8Array): void {
  if (approved === undefined) return;
  const { item, version } = approved.target;
  if (Buffer.compare(approved.payload, payload) !== 0 || item !== use.item || version !== use.version)
    throw new XinuError('conflict', 'this item is not what it was when you asked for it: ask once more');
}
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const shownOf = ({ item, kind, title, hint, fields, places, choice }: KeptItem): JsonObject => ({
  ...{ item, kind, title: standIn(kind, title, hint), fields, asks: choice === 'ask' },
  places: places.map((x) => ({ ...x })),
});
