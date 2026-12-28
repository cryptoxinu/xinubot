import type { JsonObject, WikiPageKind } from '@xinu/proto';
import type { WikiReader } from '../../wiki/read.ts';
import { type Link, type LinksOf, addressesIn } from '../../web/address-record.ts';
import { wordsOnly } from '../files/parts.ts';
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

/** It only reads: no bot writes on a page, adds a source or has one fetched (R-145). */
export function wikiTool({ reader }: { reader: () => WikiReader }): Tool {
  return {
    name: WIKI_TOOL,
    description:
      'Pages on people, companies and projects of this space, each line with its source. Read one before you answer where things stand.',
    load: 'deferred',
    localSummary: 'Read the pages on people, companies and projects',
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
    },
    async run(operation, given, ctx): Promise<ToolResult> {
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
    summary: (operation) => (operation === 'source' ? 'Opening a source of a page' : 'Reading the wiki'),
  };
}

/** The addresses on a page or in a source. Whoever wrote the mail behind it wrote them. */
export const linksIn: LinksOf = ({ result }): Link[] =>
  result.content.flatMap((b) =>
    b.type === 'text' ? addressesIn(b.text).map((url) => ({ url, from: 'wiki' })) : [],
  );
