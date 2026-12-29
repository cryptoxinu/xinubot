import type { JsonObject, WikiPageKind } from '@xinu/proto';
import type { Tx } from '../../store/index.ts';
import type { At, WikiOrder } from '../../wiki/ordered.ts';
import { type WikiReader, wikiLabels } from '../../wiki/read.ts';
import { type Link, type LinksOf, addressesIn } from '../../web/address-record.ts';
import { facts, wordsOnly } from '../files/parts.ts';
import type { Operation, Tool, ToolResult } from '../types.ts';

export const WIKI_TOOL = 'wiki';
const TIMEOUT_MS = 60_000;

const id = { type: 'string', minLength: 1, maxLength: 64 };
const object = (properties: JsonObject, required: string[]): JsonObject => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const read: Omit<Operation, 'schema'> = {
  ...{ effect: 'read', labels: 'per_result', timeoutMs: TIMEOUT_MS },
};

interface Args {
  kind?: WikiPageKind;
  query?: string;
  page?: string;
  source?: string;
  offset?: number;
}
interface OrderArgs {
  name?: string;
  page?: string;
  what?: Extract<WikiOrder, { do: 'add' }>['what'];
  file?: string;
  address?: string;
  pages?: string[];
}
const write: Omit<Operation, 'schema'> = {
  ...{ effect: 'internal_write', deletes: false, labels: 'per_result', timeoutMs: TIMEOUT_MS },
};
const NAME = { type: 'string', minLength: 1, maxLength: 120 };
const PAGE = { ...NAME, description: 'Its id or its name' };

/**
 * It reads, and does what the owner has ordered: begins a page, gives it one more name, or takes something of the owner's
 * into the wiki. No bot writes a line on a page: that is for the night, from the sources alone.
 */
export function wikiTool({
  reader,
  ordered,
}: {
  reader: () => WikiReader;
  ordered: (t: Tx, at: At, order: WikiOrder) => JsonObject;
}): Tool {
  return {
    name: WIKI_TOOL,
    description:
      'The wiki of this space: pages on people, companies and projects, each line with its source. Read one before you answer where things stand. When the owner tells you to, start a page, give one another name, or add to the wiki a file, an address, your last answer or their own words.',
    load: 'deferred',
    localSummary: 'Read the pages of the wiki, start one, and add to it what you say',
    operations: {
      index: {
        ...read,
        schema: object(
          {
            kind: { type: 'string', enum: ['person', 'company', 'project'] },
            query: { type: 'string', minLength: 1, maxLength: 120, description: 'A part of a name' },
          },
          [],
        ),
      },
      page: { ...read, schema: object({ page: { ...id, description: 'An id from the index' } }, ['page']) },
      source: {
        ...read,
        schema: object(
          {
            source: { ...id, description: 'An id that stands behind a line' },
            offset: { type: 'integer', minimum: 0, maximum: 1_000_000 },
          },
          ['source'],
        ),
      },
      start: {
        ...write,
        schema: object(
          { name: { ...NAME, description: 'Of whom or what the page is, as the owner calls it' } },
          ['name'],
        ),
      },
      name: {
        ...write,
        schema: object(
          { page: PAGE, name: { ...NAME, description: 'One more name. Of a company: its mail domain' } },
          ['page', 'name'],
        ),
      },
      add: {
        ...write,
        schema: object(
          {
            what: {
              type: 'string',
              enum: ['file', 'address', 'answer', 'words'],
              description:
                '`file`: a text file that the owner put into this talk. `address`: a web page whose address they wrote here. `answer`: your answer before their last message. `words`: that message itself.',
            },
            file: { ...NAME, maxLength: 300, description: 'Its name. Without it all that came last' },
            address: { type: 'string', minLength: 1, maxLength: 2048 },
            pages: { type: 'array', maxItems: 10, items: PAGE },
          },
          ['what'],
        ),
      },
    },
    async run(operation, given, ctx): Promise<ToolResult> {
      const order = orderIn(operation, given as OrderArgs);
      if (order !== null)
        return ctx.commit((t) => ({
          ...{ content: facts(ordered(t, ctx, order)), origin: 'system', labels: wikiLabels(ctx.space) },
        }));
      const args = given as Args;
      const { text, labels } = await (operation === 'index'
        ? Promise.resolve(
            reader().index(ctx.space, {
              ...(args.kind === undefined ? {} : { kind: args.kind }),
              ...(args.query === undefined ? {} : { query: args.query }),
            }),
          )
        : operation === 'page'
          ? reader().pageText(ctx.space, args.page ?? '')
          : reader().sourceText(ctx.space, args.source ?? '', args.offset ?? 0, ctx.signal));
      return { content: [{ type: 'text', text }], origin: 'untrusted', labels };
    },
    facts: (_, args) => Promise.resolve(wordsOnly(args)),
    summary: (operation) => SUMMARY[operation] ?? 'Reading the wiki',
  };
}
const SUMMARY: Readonly<Record<string, string>> = {
  source: 'Opening a source of a page',
  start: 'Starting a page in the wiki',
  name: 'Giving a page another name',
  add: 'Adding to the wiki',
};
/** Null: it only reads. */
function orderIn(operation: string, a: OrderArgs): WikiOrder | null {
  if (operation === 'start') return { do: 'start', name: a.name ?? '' };
  if (operation === 'name') return { do: 'name', page: a.page ?? '', name: a.name ?? '' };
  if (operation !== 'add') return null;
  return {
    ...{ do: 'add', what: a.what ?? 'words', pages: a.pages ?? [] },
    ...(a.file === undefined ? {} : { file: a.file }),
    ...(a.address === undefined ? {} : { address: a.address }),
  };
}

/** The addresses on a page or in a source. Whoever wrote the mail behind it wrote them. */
export const linksIn: LinksOf = ({ result }): Link[] =>
  result.content.flatMap((b) =>
    b.type === 'text' ? addressesIn(b.text).map((url) => ({ url, from: 'wiki' })) : [],
  );
