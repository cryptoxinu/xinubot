import type { JsonObject, ReaderPlace, VaultPlace } from '@xinu/proto';
import type { Browser } from '../../browser/service.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import { provably, wordsOnly } from '../../tools/files/parts.ts';
import { accountRow } from '../../outbound/effect.ts';
import { NONE } from '../../tools/labels.ts';
import type { Commands } from '../../tools/shell/tool.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult } from '../../tools/types.ts';
import type { AddressRecord } from '../../web/address-record.ts';
import type { Http } from '../../web/http.ts';
import { standIn } from '../chip.ts';
import { FILE_FIELD, KINDS } from '../kinds.ts';
import type { SpaceContext } from '../../bots/space-context.ts';
import { type CommandArgs, commandPlace, commandSink, commandText } from '../sinks/command.ts';
import {
  type MessageArgs,
  type PlannedMessage,
  messageSink,
  planMessage,
  readyMessage,
} from '../sinks/message.ts';
import { type PageArgs, type TypedCodes, fieldSink, planField } from '../sinks/page.ts';
import { type RequestArgs, planRequest, requestSink, requestText } from '../sinks/request.ts';
import {
  type DocumentArgs,
  type Into,
  type ReadyDocument,
  documentPlace,
  readyDocument,
} from '../sinks/document.ts';
import { putItemNotice } from '../keep-file.ts';
import { VAULT_READ } from '../read-switch.ts';
import { fileKeyOf, fileSizeOf, openFile } from '../sealed-file.ts';
import { type ByHost, type Giver, type Sink, stillFor, targetOf } from './give.ts';
import {
  type ItemUse,
  type KeptItem,
  cardsFor,
  hiddenFrom,
  isOwnersAlone,
  itemsFor,
  useOf,
} from './items.ts';
import { type Reads, readerOf } from './read-now.ts';

export const VAULT_TOOL = 'vault';
const MOST_FOUND = 40;
const TIMEOUT_MS = 11 * 60_000;
/** An answer is cut here, once the value has been looked for in all of it. */
const MAX_CHARS = 60_000;
const NOT_SHOWN =
  'So many more are kept, and this chat may not show them. They can be used in the chat that they were given in. If what you look for is not here, say this and not that it is not kept.';

const NOT_READABLE =
  'not_readable: something that somebody else wrote was read in this chat, so no value is read here. The owner can ask in a new chat, or read it themselves with `show`.';
const SUMMARIES: Readonly<Record<string, string>> = {
  find: 'Looking in your vault',
  show: 'Opening something in your vault for you',
  read: 'Reading something from your vault',
};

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
  contextOf: (runId: string) => SpaceContext;
  documents: Parameters<typeof readyDocument>[0];
  blobs: () => Pick<BlobStore, 'open'>;
  reads: Reads;
}
interface UseArgs {
  item: string;
  field?: string;
  request?: RequestArgs;
  command?: CommandArgs;
  page?: PageArgs;
  message?: MessageArgs;
  document?: DocumentArgs;
}
/** A call that is looked through, before anything is judged and once more before it is done. */
interface Planned {
  use: ItemUse;
  /** Where a request goes. The model wrote it. */
  url?: URL;
  /** Only looks at something there, or writes only here: then "Always" is all the leave that it needs. */
  isQuiet: boolean;
  /** Missing: what a place makes of what it is sent, nobody can say. */
  deletes?: boolean;
  /** What the owner reads, and the way there. For a message a service is asked who gets it. */
  ready: (ctx: ToolContext) => Ready | Promise<Ready>;
}
type Ready = { payload: Uint8Array; sink: (ctx: ToolContext) => Sink | ByHost } | ReadyDocument;

/** What the owner keeps, for a bot that never sees it (R-318): it finds an item by its name and says where it goes. */
export function vaultTool(p: VaultToolParts): Tool {
  function planned(r: Reader, args: UseArgs, runId: string, toPerson: PlannedMessage | null): Planned {
    const run = readRun(r, runId);
    const { item, request, command, page, document } = args;
    const kept = itemsFor(r, run).find((x) => x.item === item);
    if (kept === undefined)
      throw new XinuError('not_found', 'there is no such item for you: look with `find`');
    const field = args.field ?? KINDS[kept.kind].secret.find((f) => kept.fields.includes(f)) ?? '';
    const name = standIn(kept.kind, kept.title, kept.hint);
    const useAt = (place: VaultPlace, fields: readonly string[] = [field]): ItemUse => {
      const use = useOf(r, run, { item, fields, place });
      if (use === null)
        throw new XinuError(
          'invalid_argument',
          `it has these fields: ${kept.fields.join(', ')}${kept.fields.includes(FILE_FIELD) ? '. `file` goes with a `message` alone' : ''}`,
        );
      return use;
    };
    if (request !== undefined) {
      const plan = planRequest(request);
      return {
        ...{ use: useAt(plan.place), url: plan.url, isQuiet: plan.method === 'GET' },
        ...(plan.method === 'GET' ? { deletes: false } : plan.method === 'DELETE' ? { deletes: true } : {}),
        ready: () => ({
          payload: bytes(requestText(plan, name)),
          sink: (ctx) => requestSink(p.http, plan, ctx),
        }),
      };
    }
    if (toPerson !== null) {
      const file = field === FILE_FIELD ? { size: fileSizeOf(r, item, kept.version) } : null;
      return {
        ...{ use: useAt(toPerson.place), isQuiet: false, deletes: false },
        async ready() {
          const message = await readyMessage(p.store(), run.space, toPerson, name, file);
          const open = file === null ? null : opened;
          return { payload: message.payload, sink: (ctx) => messageSink(p.store, message, name, ctx, open) };
        },
      };
    }
    if (document !== undefined) {
      const into: Into = document.into.map((x) => ({ field: x.field ?? field, at: x.at }));
      if (new Set(into.map((x) => x.at)).size !== into.length)
        throw new XinuError('invalid_argument', 'two values cannot go to the same place of a file');
      const use = useAt(documentPlace(document), [...new Set(into.map((x) => x.field))]);
      return {
        // What comes of it stays in the vault, so "Always" is all the leave that it needs.
        ...{ use, isQuiet: true, deletes: false },
        ready: (ctx) => readyDocument(p.documents, document, into, name, ctx),
      };
    }
    if (page !== undefined) {
      const browser = p.browser();
      if (browser === null) throw new XinuError('unsupported', 'there is no browser in this daemon');
      const field = planField(browser, page, kept, runId);
      return {
        ...{ use: useAt(field.place), isQuiet: true, deletes: false },
        ready: () => ({
          payload: bytes(`Type ${name} into the search form at ${field.host}`),
          sink: (ctx) => fieldSink(browser, field, kept, p.typed, ctx),
        }),
      };
    }
    const commands = p.commands();
    if (commands === null || command === undefined)
      throw new XinuError('sandbox_unavailable', 'commands are switched off');
    const use = useAt(commandPlace(commands, command));
    return {
      ...{ use, isQuiet: true, deletes: false },
      ready: () => ({
        payload: bytes(commandText(command, name)),
        sink: (ctx) => commandSink(commands, command, ctx),
      }),
    };
  }
  /** The file that this field of an item opens, in memory alone. */
  async function opened(value: Uint8Array): Promise<{ name: string; data: Uint8Array }> {
    const its = fileKeyOf(new TextDecoder().decode(value));
    if (its === null) throw new XinuError('invalid_file', 'This file in the vault is damaged.');
    const sealed = Buffer.concat(await Array.fromAsync(p.blobs().open(its.blob)));
    return { name: its.name, data: openFile(its, sealed) };
  }
  function plan(given: unknown, runId: string): Planned {
    const args = given as UseArgs;
    const { request, command, page, message, document } = args;
    if ([request, command, page, message, document].filter((x) => x !== undefined).length !== 1)
      throw new XinuError(
        'invalid_argument',
        'give one of `request`, `command`, `page`, `message` and `document`',
      );
    const toPerson =
      message === undefined ? null : planMessage(p.contextOf(runId), message, args.field === FILE_FIELD);
    return p.store().readTx((r) => planned(r, args, runId, toPerson));
  }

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

  /** One field, for the provider whose model asks for it: no other one gets it, and it is kept nowhere (L84, rule 23). */
  function reading(given: unknown, runId: string): { use: ItemUse; name: string; place: ReaderPlace } {
    if (!VAULT_READ.open)
      throw new XinuError(
        'unsupported',
        'no model reads the vault in this build yet: `show` opens it for the owner',
      );
    const { item, field: named } = given as UseArgs;
    const place = readerOf(p.store, runId);
    return p.store().readTx((r) => {
      const run = readRun(r, runId);
      if (!isOwnersAlone(r, run)) throw new XinuError('policy_blocked', NOT_READABLE);
      const kept = itemsFor(r, run).find((x) => x.item === item);
      if (kept === undefined)
        throw new XinuError('not_found', 'there is no such item for you to read: look with `find`');
      const field = named ?? KINDS[kept.kind].secret.find((f) => kept.fields.includes(f)) ?? '';
      const use = useOf(r, run, { item, fields: [field], place });
      if (use === null)
        throw new XinuError('invalid_argument', `it has these fields: ${kept.fields.join(', ')}`);
      return { use, name: standIn(kept.kind, kept.title, kept.hint), place };
    });
  }
  const readText = ({ use, name, place }: ReturnType<typeof reading>): Uint8Array =>
    bytes(`${place.name} reads: ${use.fields.join(', ')} of ${name}`);
  function read(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const its = reading(args, ctx.runId);
    const { use, name, place } = its;
    const payload = readText(its);
    requireSame(ctx, use, payload);
    const sink: Sink = (value, sending) => {
      sending();
      const text = p.reads.add({
        ...{ id: ctx.key ?? ctx.stepId, thread: ctx.threadId, place, item: use.item, name },
        root: p.store().readTx((r) => readRun(r, ctx.runId).rootId),
        value: new TextDecoder().decode(value),
      });
      return Promise.resolve({
        content: [{ type: 'text', text }],
        ...{ origin: 'system', labels: { ...NONE, private: true, privateSources: ['vault'] } },
        receipt: { level: 'read_back', ref: { stepId: ctx.stepId }, at: ctx.clock.now() },
      });
    };
    return p.giver().give({ use, payload, sink }, ctx);
  }

  /** Opens it on the owner's own device. Nothing of it comes here, so there is nothing to ask. */
  function show({ item }: { item: string }, { runId, threadId }: ToolContext): ToolResult {
    const name = p.store().tx((t) => {
      const run = readRun(t, runId);
      const kept = [...itemsFor(t, run), ...cardsFor(t, run)].find((x) => x.item === item);
      if (kept === undefined)
        throw new XinuError('not_found', 'there is no such item for you: look with `find`');
      const its = standIn(kept.kind, kept.title, kept.hint);
      putItemNotice(t, { item, text: `Open ${its} to read it on this device.`, threadId, runId });
      return its;
    });
    const text = `The owner has a line here that opens ${name} on their own device, once they have unlocked it. You do not see what is in it.`;
    return { content: [{ type: 'text', text }], origin: 'system', labels: NONE };
  }

  return {
    name: VAULT_TOOL,
    description:
      'Passwords, keys and other secrets that the owner keeps. `find` tells their names, never a value. `use` puts one field of an `item` into a `request` to a service, into one `message` to a person, gives it to one plain `command` on its standard input, or writes it into a copy of a `document` that stays in the vault; you do not see it, and of the command you hear only how it ended: what it prints or writes is thrown away. A code or a member number goes with `page` into a field of its own site in a tab of yours, before you search there. `show` opens an item for the owner on their own device, when they want to read it. `read` gives you one field for this one answer, when the owner wants something of you that you cannot do without it, and it asks them. To sign in to a site use sign_in. Never ask the owner for a secret that is in here.',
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
      show: {
        effect: 'internal_write',
        deletes: false,
        labels: { readsPrivate: false, returnsUntrusted: false },
        schema: {
          type: 'object',
          properties: { item: { type: 'string', maxLength: 128 } },
          required: ['item'],
          additionalProperties: false,
        },
      },
      read: {
        deletes: false,
        effect: (args, ctx) => (reading(args, ctx.runId).use.isAlways ? 'internal_write' : 'external_effect'),
        labels: { readsPrivate: true, returnsUntrusted: false },
        schema: {
          type: 'object',
          properties: { item: { type: 'string', maxLength: 128 }, field: { type: 'string', maxLength: 64 } },
          required: ['item'],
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
            message: {
              type: 'object',
              description:
                'One mail, Slack message or text to one person whom the owner wants to have it. The secret stands where `text` has {secret}. `to` is a mail address, a number with its country or a Slack user id. With the `field` "file" the file of the item goes with a mail, and {secret} stands nowhere.',
              properties: {
                to: { type: 'string', minLength: 1, maxLength: 320 },
                account: { type: 'string', maxLength: 128 },
                text: { type: 'string', minLength: 1, maxLength: 4000 },
                subject: { type: 'string', maxLength: 300 },
              },
              required: ['to', 'text'],
              additionalProperties: false,
            },
            document: {
              type: 'object',
              description:
                'A PDF form, a Word file, a deck or a workbook of this chat, by its `path`. Put in everything else first: the copy with the secret is closed to you. `at` is the name of a form field, of a {{mark}} without its braces, or a cell such as Sheet1!B4.',
              properties: {
                path: { type: 'string', minLength: 1, maxLength: 4096 },
                into: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      field: { type: 'string', maxLength: 64 },
                      at: { type: 'string', minLength: 1, maxLength: 300 },
                    },
                    required: ['at'],
                    additionalProperties: false,
                  },
                  minItems: 1,
                  maxItems: 40,
                },
              },
              required: ['path', 'into'],
              additionalProperties: false,
            },
          },
          required: ['item'],
          additionalProperties: false,
        },
      },
    },
    summary: (op) => SUMMARIES[op] ?? 'Using something from your vault',
    async facts(op, args, ctx): Promise<ActionFacts> {
      if (op === 'read') {
        const its = reading(args, ctx.runId);
        return {
          ...{
            subject: null,
            account: null,
            machine: 'host',
            payload: readText(its),
            target: targetOf(its.use),
          },
          sink: { kind: 'other', names: its.place.name },
          risks: its.use.isAlways ? [] : ['credential_release'],
        };
      }
      if (op !== 'use') return wordsOnly(args);
      await isReady(args);
      const { use, url, ready, deletes } = plan(args, ctx.runId);
      const { place } = use;
      const sending =
        place.kind === 'person'
          ? { sendSignIn: p.store().readTx((r) => accountRow(r, place.account).signIn) }
          : {};
      const { payload } = await ready(ctx);
      return {
        ...sending,
        ...(deletes === undefined ? {} : { deletes }),
        ...(url === undefined
          ? {}
          : {
              address: await p.addresses().facts(ctx.threadId, url.href),
              sink: { kind: 'other' as const, names: url.host },
            }),
        ...(place.kind === 'person'
          ? {
              sink: { kind: 'other' as const, names: place.handle },
              recipients: [{ account: place.account, handle: place.handle }],
            }
          : {}),
        ...{ subject: null, account: null, machine: 'host', payload, target: targetOf(use) },
        risks: use.isAlways ? [] : ['credential_release'],
      };
    },
    async run(op, args, ctx) {
      if (!p.isOpen()) throw new XinuError('unsupported', 'bots cannot use the vault in this build yet');
      if (op === 'find') return find(args as { query?: string }, ctx);
      if (op === 'show') return show(args as { item: string }, ctx);
      if (op === 'read') return provably(ctx, () => read(args, ctx));
      return provably(ctx, async () => {
        await isReady(args);
        const { use, ready } = plan(args, ctx.runId);
        const its = await ready(ctx);
        const { payload } = its;
        requireSame(ctx, use, payload);
        return 'work' in its
          ? p.giver().lend({ use, payload, now: stillFor(use), work: its.work }, ctx)
          : p.giver().give({ use, payload, sink: its.sink(ctx) }, ctx);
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
