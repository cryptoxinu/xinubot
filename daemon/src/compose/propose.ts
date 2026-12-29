import type { Json, JsonObject, Labels } from '@xinu/proto';
import { stringify } from 'yaml';
import { draftOfFiles } from '../bots/file-proposals.ts';
import type { HomeRepo } from '../bots/home-repo.ts';
import type { Proposals } from '../bots/proposals.ts';
import type { Roster } from '../bots/roster.ts';
import { docFile } from '../documents/files.ts';
import { XinuError } from '../errors.ts';
import { plainName } from '../file-jobs/folder.ts';
import { originOf } from '../file-jobs/job.ts';
import type { JSONSchema } from '../models/types.ts';
import { outsideName } from '../policy/outside-name.ts';
import { joined } from '../tools/files/parts.ts';
import { requireGoing } from '../tools/limits.ts';
import type { ToolContext } from '../tools/types.ts';
import { dense } from './print.ts';
import { type SourceParts, notRead } from './sources.ts';
import { FIELD_TYPES, SLUG, digestOf, templateOf } from './template.ts';
import { type Block, KINDS, TREE, fieldsIn, runsIn, treeOf } from './tree.ts';

export interface ProposeParts extends SourceParts {
  home: () => HomeRepo;
  roster: () => Roster;
  proposals: () => Proposals;
}

/** What a model says of a template. The words of its fixed blocks it copies, and code holds them against the document. */
export const PROPOSE: JSONSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 4096, description: 'the document of the owner' },
    template: { type: 'string', pattern: SLUG, description: 'a short name for it, such as offer' },
    kind: { type: 'string', enum: [...KINDS] },
    fields: {
      ...{ type: 'array', maxItems: 100 },
      items: {
        ...{ type: 'object', required: ['name', 'type'], additionalProperties: false },
        properties: {
          name: { type: 'string', maxLength: 40 },
          type: { type: 'string', enum: [...FIELD_TYPES] },
        },
      },
      description: 'what differs from one document of this kind to the next',
    },
    tree: TREE,
    fixed: {
      ...{ type: 'array', maxItems: 300, items: { type: 'string', maxLength: 40 } },
      description: 'ids of the blocks that never change. Their words stand letter for letter in the document',
    },
  },
  required: ['path', 'template', 'kind', 'fields', 'tree', 'fixed'],
  additionalProperties: false,
};
interface Args {
  path: string;
  template: string;
  kind: string;
  fields: { name: string; type: string }[];
  tree: unknown[];
  fixed: string[];
}

const wrong = (why: string, field: string): never => {
  throw new XinuError('invalid_argument', why, { field });
};

/**
 * A template out of a document that the owner has given, as a proposal with one card (rule 3). It is in force once the owner
 * has said yes, and `start` knows no other.
 */
export async function proposeTemplate(
  p: ProposeParts,
  given: unknown,
  ctx: ToolContext,
): Promise<{ said: JsonObject; labels: Labels }> {
  const { path, template: slug, kind, fields, tree: blocks, fixed } = given as Args;
  const tree = treeOf(blocks);
  const isFixed = new Set(fixed);
  const spare = fixed.find((id) => !tree.some((b) => b.id === id));
  if (spare !== undefined) wrong(`there is no block ${spare}`, 'fixed');
  if (new Set(fields.map((f) => f.name)).size < fields.length) wrong('a field is there twice', 'fields');
  const used = new Set(tree.flatMap(fieldsIn));
  const idle = fields.find((f) => !used.has(f.name));
  if (idle !== undefined) wrong(`no block has the field ${idle.name}`, 'fields');

  const file = await docFile(p.files(), path, ctx);
  const { answer, tags } = await p
    .documents()
    .work({ input: file }, { work: { is: 'texts' }, signal: AbortSignal.any([ctx.signal, ctx.stopping]) })
    .catch(notRead);
  const text = dense((answer['pages'] as string[]).join('\n'));
  const other = tree.find((b) => isFixed.has(b.id) && !stands(text, b));
  if (other !== undefined)
    wrong(`the words of the block ${other.id} do not stand like this in the document`, 'tree');

  const body = stringify(
    {
      kind,
      fields: Object.fromEntries(fields.map((f) => [f.name, f.type])),
      blocks: tree.map((b) => (isFixed.has(b.id) ? { ...b, fixed: true } : b)),
    },
    { lineWidth: 0 },
  );
  templateOf(body);
  const tag = tags.input ?? '';
  const labels = joined([p.files().labels(ctx.threadId), (await file.knownOf(tag)).labels]);
  const target = `spaces/${ctx.space}/templates/${slug}/template.yaml`;
  requireGoing(ctx);
  const said = p.store().tx((t): JsonObject => {
    const home = p.home();
    if (home.view(t)?.read(target) === body) return { template: slug, state: 'in_force' };
    home.check(target, body);
    const proposalId = p.proposals().queue(t, {
      ...draftOfFiles(t, { home, roster: p.roster() }, [{ path: target, text: body }]),
      ...{ kind: 'home_edit', origin: originOf(labels), tainted: labels.untrusted, labels },
      source: { bot: ctx.bot, threadId: ctx.threadId, runId: ctx.runId, document: tag } satisfies Json,
      oneLine: `Use ${outsideName(plainName(file.name, tag))} as the template "${slug}"?`.slice(0, 200),
    });
    return { template: slug, state: 'proposed', proposalId, digest: digestOf(body) };
  });
  return { said, labels };
}

/** Whether the words of a block stand in a text, one after the other, with something only where a field is. */
function stands(text: string, block: Block): boolean {
  let at = 0;
  for (const run of runsIn(block))
    for (const words of wordsBetween(run)) {
      const found = text.indexOf(words, at);
      if (found < 0) return false;
      at = found + words.length;
    }
  return true;
}
function wordsBetween(run: ReturnType<typeof runsIn>[number]): string[] {
  const all = [''];
  for (const piece of run)
    if (typeof piece === 'object' && 'field' in piece) all.push('');
    else all.push((all.pop() ?? '') + (typeof piece === 'string' ? piece : piece.text));
  return all.map(dense).filter((words) => words !== '');
}
