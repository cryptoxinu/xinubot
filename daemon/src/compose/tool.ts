import { basename, dirname, extname, join } from 'node:path';
import type { DocumentCard, Json, JsonObject, Labels } from '@xinu/proto';
import type { DocumentEditor, EditAsk } from '../documents/editor.ts';
import { XinuError } from '../errors.ts';
import { originOf } from '../file-jobs/job.ts';
import type { JSONSchema } from '../models/types.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import { effectOf, writeFacts, writeOnce } from '../tools/files/document-writes.ts';
import { facts, joined } from '../tools/files/parts.ts';
import { requireGoing } from '../tools/limits.ts';
import type { MadeBody, Operation, Tool, ToolContext, ToolResult, Unsupported } from '../tools/types.ts';
import { type Checked, build, textsOf } from './build.ts';
import type { Finding } from './checks.ts';
import type { Values } from './print.ts';
import { type DocRow, type DocRows, type Version, requireBase } from './rows.ts';
import {
  type Field,
  type Fields,
  SOURCE,
  type SourceRef,
  UNREAD,
  ownMessages,
  readSource,
  refOf,
  requireMeant,
} from './sources.ts';
import { PROPOSE, type ProposeParts, proposeTemplate } from './propose.ts';
import { SLUG, STYLE_DIGEST, type Template, outlineOf, pinned, printed, requireFixed } from './template.ts';
import { type Block, KINDS, TREE, fieldsIn, isName, treeOf } from './tree.ts';

const MOST_FIELDS = 100;
const BUILD_MS = 120_000;
/** The check and the writing at the place, as for every document. */
const SAVE_MS = 330_000;
const PDF = 'application/pdf';
/** The largest file that a build may give. */
const MOST_BYTES = 50 * 1024 * 1024;

const object = (properties: Record<string, Json>, required: string[]): JSONSchema => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const docId: Json = { type: 'string', pattern: '^doc_[0-9A-Z]{26}$' };
const version: Json = { type: 'integer', minimum: 1 };
const base: Json = { type: 'integer', minimum: 0, description: 'the version that you start from' };
const name: Json = { type: 'string', maxLength: 40 };
/** Made from a file of the owner's own, or filled in: not in this build. */
const LATER = ['deck', 'form'] as const;

const SCHEMAS = {
  start: object(
    {
      kind: { type: 'string', enum: [...KINDS, ...LATER] },
      title: { type: 'string', minLength: 1, maxLength: 200 },
      template: {
        ...{ type: 'string', pattern: SLUG },
        description: 'a form that the owner has confirmed for this space. Left out: none',
      },
    },
    ['kind', 'title'],
  ),
  write: object(
    {
      ...{ docId, base, tree: TREE },
      fields: {
        ...{
          type: 'array',
          maxItems: MOST_FIELDS,
          items: object({ name, source: SOURCE }, ['name', 'source']),
        },
        description: 'where the values of fields come from. A field that has one already keeps it',
      },
    },
    ['docId', 'base', 'tree'],
  ),
  set_field: object({ docId, base, field: name, source: SOURCE }, ['docId', 'base', 'field', 'source']),
  render: object({ docId, version }, ['docId', 'version']),
  versions: object({ docId }, []),
  compare: object({ docId, a: version, b: version }, ['docId', 'a', 'b']),
  restore: object({ docId, version }, ['docId', 'version']),
  deliver: object(
    {
      ...{ docId, version },
      to: { type: 'string', minLength: 1, maxLength: 4096, description: 'a new file, ending in .pdf' },
    },
    ['docId', 'version', 'to'],
  ),
  propose_template: PROPOSE,
};

const NOT_YET = {
  deck: {
    ...{ kind: 'not_built', lane: 'L51b' },
    what: 'A deck made in versions, with a source for each value, is not built yet.',
    nearest: 'I can make a plain deck of slides, or a report as a PDF.',
  },
  form: {
    ...{ kind: 'not_built', lane: 'L51b' },
    what: 'Filling in a form in versions, with a source for each field, is not built yet.',
    nearest: 'I can fill in the fields of a PDF form directly.',
  },
  [UNREAD]: {
    kind: 'needs_you',
    what: 'The file that a value should come from is locked or of a kind that cannot be read here.',
    nearest: 'Send it without its password, or write the value in this chat.',
  },
} as const satisfies Readonly<Record<string, Unsupported>>;

const DESCRIPTION =
  'Letters, reports, one-pagers and contracts as a PDF, kept in versions. `start`, then `write` the whole tree of blocks. Each date, amount, percentage and other figure is a {field}, whose value code reads from its `source`: never type one yourself. A change of one value is `set_field`, never a new tree. `render` shows the version to the owner on a card and tells what the checks found; repair that with `write` until `finished`. Only a finished version that was shown can be given out with `deliver`, when the owner asks for the file. You never sign: `sign_here` leaves an empty place. `versions` gives the current tree, and without a docId the documents of this conversation. `propose_template`: when the owner gives a document to use as a form for others of its kind; read it with `doc` first. The owner confirms it on a card, and `start` takes it then. An existing file is changed with `doc`.';

export interface ComposeParts extends ProposeParts {
  rows: () => DocRows;
  newId: () => string;
}
type Args = {
  docId: string;
  base: number;
  version: number;
};

/** Documents from blocks and sources to a checked file, in versions (L51a). */
export function documentTool(p: ComposeParts): Tool {
  const operation = (schema: JSONSchema, effect: Operation['effect'], timeoutMs: number): Operation => ({
    ...{ schema, effect, reach: 'own', labels: 'per_result', timeoutMs },
  });
  const editor = (): DocumentEditor => p.documents().editor;
  const read = (args: unknown, ctx: Pick<ToolContext, 'threadId'>): DocRow =>
    p.rows().doc((args as Args).docId, ctx.threadId);

  function start(args: unknown, ctx: ToolContext): ToolResult {
    const { kind, title, template: slug } = args as { kind: string; title: string; template?: string };
    if (kind === 'deck' || kind === 'form')
      return { content: [], origin: 'system', labels: joined([]), isError: true, notYet: kind };
    const own = KINDS.find((k) => k === kind) ?? 'report';
    const { threadId, runId, bot, space } = ctx;
    const template = slug === undefined ? null : p.store().readTx((r) => pinned(r, p.home(), space, slug));
    if (template !== null && template.body.kind !== own)
      throw new XinuError('invalid_argument', `this template is for a ${template.body.kind}`, {
        field: 'kind',
      });
    const id = p.newId();
    const at = ctx.clock.now();
    p.rows().add({
      ...{ id, threadId, runId, bot, space, kind: own, title: title.trim(), template, at },
      style: STYLE_DIGEST,
    });
    const outline =
      template === null
        ? {}
        : { fields: template.body.fields, tree: outlineOf(template.body) as unknown as Json };
    return answer({ docId: id, version: 0, ...outline }, p.files().labels(threadId));
  }

  /** Builds the file of a tree with its values, checks it, and keeps both as the next version. */
  async function made(
    doc: DocRow,
    from: { base: number; tree: Block[]; fields: Fields; labels: Labels },
    ctx: ToolContext,
    may: (findings: readonly Finding[]) => void = () => undefined,
  ): Promise<{ n: number; checked: Checked }> {
    const labels = joined([p.files().labels(ctx.threadId), from.labels]);
    const [tree, fields] = p.rows().clean([from.tree, from.fields] as const, ctx.threadId);
    const said = p
      .store()
      .readTx((r) => ownMessages(r, ctx.threadId, ctx.space).map((m) => m.words))
      .join('\n');
    const signal = AbortSignal.any([ctx.signal, ctx.stopping]);
    const checked = await build(
      p.documents(),
      { kind: doc.kind, printed: printed(tree, doc.template?.body ?? null), values: valuesOf(fields), said },
      { isUntrusted: labels.untrusted, signal },
    );
    const { bytes, findings } = checked;
    may(findings);
    requireGoing(ctx);
    // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
    const stream = (async function* () {
      yield bytes;
    })();
    const about = { maxBytes: MOST_BYTES, mediaType: PDF, origin: originOf(labels), labels };
    const { sha256 } = await ctx.blobs.put(stream, about);
    const n = p.rows().next(
      doc,
      from.base,
      {
        ...{ parent: from.base === 0 ? null : from.base, sha256, finished: findings.length === 0 },
        ...{ labels, tree, fields, findings },
      },
      { runId: ctx.runId, at: ctx.clock.now() },
    );
    return { n, checked };
  }

  async function write(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const {
      base: from,
      tree: given,
      fields: asked = [],
    } = args as Args & {
      tree: unknown[];
      fields?: { name: string; source: unknown }[];
    };
    const doc = read(args, ctx);
    requireBase(doc, from);
    const tree = treeOf(given);
    const template = doc.template?.body ?? null;
    requireFixed(tree, template);
    const old = from === 0 ? null : p.rows().version(doc.id, from);
    const used = usedIn(tree, template);
    if (used.length > MOST_FIELDS)
      throw new XinuError('invalid_argument', `a document has ${MOST_FIELDS} fields at most`);
    const types = template?.fields;
    const unknown = types === undefined ? undefined : used.find((f) => !(f in types));
    if (unknown !== undefined)
      throw new XinuError('invalid_argument', `the template has no field ${unknown}`, { field: 'tree' });
    // A literal in the place of a value would have no source any more (rule 17).
    const lost = Object.keys(old?.fields ?? {}).find((f) => !used.includes(f));
    if (lost !== undefined)
      throw new XinuError(
        'invalid_argument',
        `the field ${lost} is missing. Keep it where its value stands`,
        {
          field: 'tree',
        },
      );
    const values = new Map<string, { field: Field; labels: Labels }>();
    for (const { name: field, source } of asked) {
      if (!isName(field) || !used.includes(field))
        throw new XinuError('invalid_argument', `no block of the tree has the field ${field}`);
      if (values.has(field)) throw new XinuError('invalid_argument', `the field ${field} has two sources`);
      values.set(field, await valueOf(refOf(source), ctx, { field, used, types, fields: old?.fields ?? {} }));
    }
    const fields: Fields = {
      ...old?.fields,
      ...Object.fromEntries([...values].map(([k, v]) => [k, v.field])),
    };
    const labels = joined([
      ...(old === null ? [] : [old.labels]),
      ...[...values.values()].map((v) => v.labels),
    ]);
    const { n, checked } = await made(doc, { base: from, tree, fields, labels }, ctx);
    return written(doc, n, checked);
  }

  /** The value of a field from its source. Words of the owner that change one have to mean this field (rule 15). */
  async function valueOf(
    ref: SourceRef,
    ctx: ToolContext,
    o: {
      field: string;
      used: readonly string[];
      types: Template['fields'] | undefined;
      fields: Fields;
      /** The call is for this field alone, so its value is always held against the others. */
      isAlone?: true;
    },
  ): Promise<{ field: Field; labels: Labels }> {
    const [type, before] = [o.types?.[o.field], o.fields[o.field]];
    const { field, labels, message } = await readSource(p, ref, ctx, {
      ...(type === undefined ? {} : { type }),
      ...(before === undefined ? {} : { before }),
    });
    const isChange = o.isAlone === true || (before !== undefined && before.value !== field.value);
    if (isChange && message !== undefined && 'ownerWords' in ref) {
      const typeOf = (f: string): Field['type'] => o.types?.[f] ?? o.fields[f]?.type ?? field.type;
      const others = o.used.filter((f) => f !== o.field && typeOf(f) === field.type);
      requireMeant(message, ref.ownerWords.quote, o.field, others);
    }
    return { field, labels };
  }

  /** One value from another source, and nothing else (rules 15 and 16). */
  async function setField(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const { base: from, field, source } = args as Args & { field: string; source: unknown };
    const doc = read(args, ctx);
    requireBase(doc, from);
    if (from === 0) throw new XinuError('invalid_argument', 'write the document first');
    const old = p.rows().version(doc.id, from);
    const used = usedIn(old.tree, doc.template?.body ?? null);
    if (!used.includes(field))
      throw new XinuError(
        'invalid_argument',
        `the document has no field ${field}. It has: ${used.join(', ')}`,
      );
    const types = doc.template?.body.fields;
    const { field: value, labels } = await valueOf(refOf(source), ctx, {
      ...{ field, used, types, fields: old.fields, isAlone: true },
    });
    const fields = { ...old.fields, [field]: value };
    const spills = new Set<Finding['check']>(['fixed_text', 'field_place', 'text_cut']);
    const had = new Set(old.findings.map((f) => f.check));
    const { n, checked } = await made(
      doc,
      { base: from, tree: old.tree, fields, labels: joined([old.labels, labels]) },
      ctx,
      (findings) => {
        const spill = findings.find((f) => spills.has(f.check) && !had.has(f.check));
        if (spill !== undefined)
          throw new XinuError('conflict', `edit_spill: more than this field would change. ${spill.detail}`);
      },
    );
    const texts = await textsAt(old, ctx);
    return written(doc, n, checked, { changed: [field], pagesChanged: unlike(texts, checked.pages) });
  }

  function written(doc: DocRow, n: number, { pages, findings }: Checked, more: JsonObject = {}): ToolResult {
    const { labels, sha256 } = p.rows().version(doc.id, n);
    return answer(
      {
        ...{ docId: doc.id, version: n, finished: findings.length === 0, pages: pages.length, sha256 },
        ...{ findings: findings.map((f) => ({ ...f })), ...more },
      },
      labels,
    );
  }
  async function textsAt({ sha256 }: Version, ctx: ToolContext): Promise<string[]> {
    const bytes = Buffer.concat(await Array.fromAsync(ctx.blobs.open(sha256)));
    return textsOf(p.documents(), bytes, AbortSignal.any([ctx.signal, ctx.stopping]));
  }

  /** What stands in a version. The owner sees it on a card, once for each. */
  async function render(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const doc = read(args, ctx);
    const v = p.rows().version(doc.id, (args as Args).version);
    const pages = await textsAt(v, ctx);
    if (!p.rows().isShown(doc, v.n)) {
      const body = cardOf(doc, v);
      const make = (): MadeBody => ({ body: body as unknown as Json, fallback: cardWords(body) });
      ctx.cards.create('document', make, v.labels);
    }
    return answer(
      {
        ...{ docId: doc.id, version: v.n, finished: v.finished, pages: pages.length, sha256: v.sha256 },
        findings: v.findings.map((f) => ({ ...f })),
        fields: fieldsOf(v.fields),
      },
      v.labels,
      [v.sha256],
    );
  }

  /** For a model that no longer sees the id: a conversation goes on in a new session after a pause. */
  function documentsHere(ctx: ToolContext): ToolResult {
    const all = p.rows().all(ctx.threadId);
    const newest = all.flatMap((d) => (d.current === 0 ? [] : [p.rows().version(d.id, d.current).labels]));
    return answer(
      {
        documents: all.map(({ id, title, kind, current, state }) => ({
          docId: id,
          title,
          kind,
          current,
          state,
        })),
      },
      joined([p.files().labels(ctx.threadId), ...newest]),
    );
  }
  function versions(args: unknown, ctx: ToolContext): ToolResult {
    if ((args as Partial<Args>).docId === undefined) return documentsHere(ctx);
    const doc = read(args, ctx);
    const all = p.rows().versions(doc.id);
    const newest = all.at(-1);
    return answer(
      {
        ...{ docId: doc.id, title: doc.title, kind: doc.kind, current: doc.current, state: doc.state },
        versions: all.map((v) => ({
          ...{ version: v.n, finished: v.finished, findings: v.findings.length },
          ...(v.parent === null ? {} : { madeFrom: v.parent }),
        })),
        ...(newest === undefined ? {} : { tree: newest.tree }),
      },
      joined([p.files().labels(ctx.threadId), ...all.map((v) => v.labels)]),
    );
  }

  async function compare(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const { a, b } = args as { a: number; b: number };
    const doc = read(args, ctx);
    const [one, two] = [p.rows().version(doc.id, a), p.rows().version(doc.id, b)];
    const names = [...new Set([...Object.keys(one.fields), ...Object.keys(two.fields)])];
    const texts = [await textsAt(one, ctx), await textsAt(two, ctx)] as const;
    return answer(
      {
        ...{ docId: doc.id, a, b },
        fields: names.flatMap((f) => {
          const [was, is] = [one.fields[f]?.value ?? null, two.fields[f]?.value ?? null];
          return was === is ? [] : [{ name: f, was, is }];
        }),
        ...{ blocks: changedBlocks(one.tree, two.tree), pages: unlike(...texts) },
      },
      joined([one.labels, two.labels]),
    );
  }

  /** An earlier version is the current one again, as a new one with the same file (rule 18). */
  function restore(args: unknown, ctx: ToolContext): ToolResult {
    const doc = read(args, ctx);
    const v = p.rows().version(doc.id, (args as Args).version);
    requireGoing(ctx);
    const by = { runId: ctx.runId, at: ctx.clock.now() };
    const n = p.rows().next(doc, doc.current, { ...v, parent: v.n }, by);
    return answer({ docId: doc.id, version: n, finished: v.finished, sameAs: v.n }, v.labels);
  }

  /** Exactly the file of a finished version that the owner has seen (rules 20 and 21). */
  function askOf(args: unknown, ctx: Pick<ToolContext, 'threadId'>): EditAsk {
    const doc = read(args, ctx);
    const { to } = args as { to: string };
    const v = p.rows().version(doc.id, (args as Args).version);
    if (!v.finished)
      throw new XinuError('conflict', 'this version is not finished: its checks have found something');
    if (!p.rows().isShown(doc, v.n))
      throw new XinuError('conflict', 'the owner has not seen this version. Show it with render first');
    return {
      ...{ op: 'given', to: withVersion(to, v.n), tag: v.sha256, kind: 'pdf', labels: v.labels },
      ...{ origin: originOf(v.labels), isAltered: false },
      says: [
        `"${insideQuotes(doc.title)}", version ${v.n}, as its card showed it`,
        ...Object.entries(v.fields).map(([k, f]) => `- ${k}: ${f.value} (${f.from})`),
      ],
    };
  }
  async function deliver(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const given = await writeOnce(editor(), askOf(args, ctx), ctx);
    if (given.isError !== true) p.rows().delivered(read(args, ctx), (args as Args).version);
    return given;
  }

  return {
    ...{ name: 'document', description: DESCRIPTION, load: 'deferred', notYet: NOT_YET },
    operations: {
      start: operation(SCHEMAS.start, 'internal_write', BUILD_MS),
      write: operation(SCHEMAS.write, 'internal_write', BUILD_MS),
      set_field: operation(SCHEMAS.set_field, 'internal_write', BUILD_MS),
      render: operation(SCHEMAS.render, 'read', BUILD_MS),
      versions: operation(SCHEMAS.versions, 'read', BUILD_MS),
      compare: operation(SCHEMAS.compare, 'read', BUILD_MS),
      restore: operation(SCHEMAS.restore, 'internal_write', BUILD_MS),
      propose_template: operation(SCHEMAS.propose_template, 'internal_write', BUILD_MS),
      deliver: operation(
        SCHEMAS.deliver,
        (args, ctx) => {
          try {
            return effectOf(editor(), askOf(args, ctx), ctx);
          } catch {
            return 'external_effect'; // the facts say what is wrong with it, and nobody is asked
          }
        },
        SAVE_MS,
      ),
    },
    async run(op, args, ctx) {
      switch (op) {
        case 'start':
          return start(args, ctx);
        case 'write':
          return write(args, ctx);
        case 'set_field':
          return setField(args, ctx);
        case 'render':
          return render(args, ctx);
        case 'versions':
          return versions(args, ctx);
        case 'compare':
          return compare(args, ctx);
        case 'restore':
          return restore(args, ctx);
        case 'propose_template': {
          const { said, labels } = await proposeTemplate(p, args, ctx);
          return answer(said, labels);
        }
        default:
          return deliver(args, ctx);
      }
    },
    about: 'your files',
    lookup: (_, action) => editor().outcome(action.id),
    facts: (op, args, ctx) =>
      op === 'deliver'
        ? writeFacts({ files: p.files(), editor: editor() }, askOf(args, ctx), ctx)
        : Promise.resolve({
            ...{ subject: null, risks: [], account: null, machine: 'host', target: {} },
            payload: new TextEncoder().encode(JSON.stringify(args)),
          }),
    summary: (op) => SUMMARIES[op] ?? 'Working on a document',
  };
}

const SUMMARIES: Readonly<Record<string, string>> = {
  ...{ start: 'Starting a document', write: 'Writing a document', set_field: 'Changing a document' },
  ...{
    render: 'Looking at a document',
    versions: 'Looking at a document',
    compare: 'Comparing two versions',
  },
  ...{ restore: 'Going back to an earlier version', deliver: 'Saving a document' },
  propose_template: 'Making a template of a document',
};
const answer = (value: JsonObject, labels: Labels, files: string[] = []): ToolResult => ({
  ...{ content: facts(value), origin: originOf(labels), labels },
  ...(files.length === 0 ? {} : { files }),
});
const usedIn = (tree: readonly Block[], template: Template | null): string[] => [
  ...new Set(printed(tree, template).flatMap(({ block }) => fieldsIn(block))),
];
const valuesOf = (fields: Fields): Values =>
  Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.value]));
/** The longest value that a card takes. A longer one is cut there with a mark, and stands whole in the document. */
const MOST_SHOWN = 500;
const cut = (value: string): string =>
  value.length <= MOST_SHOWN ? value : `${value.slice(0, MOST_SHOWN - 1).replace(/[\ud800-\udbff]$/, '')}…`;
const fieldsOf = (fields: Fields): { name: string; value: string; from: string }[] =>
  Object.entries(fields).map(([k, { value, from }]) => ({ name: k, value, from }));
/** From 1. */
const unlike = (a: readonly string[], b: readonly string[]): number[] =>
  Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i).flatMap((i) =>
    a[i] === b[i] ? [] : [i + 1],
  );
/** The blocks that are new, gone, moved or say something else. */
function changedBlocks(a: readonly Block[], b: readonly Block[]): string[] {
  const placed = (tree: readonly Block[]): Map<string, string> =>
    new Map(tree.map((block, i) => [block.id, `${tree[i - 1]?.id ?? ''} ${JSON.stringify(block)}`]));
  const [one, two] = [placed(a), placed(b)];
  return [...new Set([...one.keys(), ...two.keys()])].filter((id) => one.get(id) !== two.get(id));
}
/** `Offer.pdf` as `Offer v3.pdf`: nothing is replaced by a later version. */
function withVersion(to: string, n: number): string {
  const end = extname(to);
  const stem = basename(to, end);
  const named = stem.endsWith(` v${n}`) ? stem : `${stem} v${n}`;
  return join(dirname(to), `${named}${end === '' ? '.pdf' : end}`);
}

const MOST_FINDINGS = 50;
function cardOf(doc: DocRow, v: Version): DocumentCard {
  return {
    ...{ docId: doc.id, version: v.n, title: doc.title.slice(0, 200), finished: v.finished },
    ...{ digest: v.sha256, pages: [] },
    findings: v.findings.slice(0, MOST_FINDINGS).map(({ check, page, detail }) => ({
      ...{ check, detail: detail.slice(0, 300) },
      ...(page === undefined ? {} : { page }),
    })),
    fields: fieldsOf(v.fields)
      .slice(0, MOST_FIELDS)
      .map((f) => ({ ...f, value: cut(f.value) })),
  };
}
/** For an app that does not know the card. */
const cardWords = ({ title, version: n, finished, findings, fields }: DocumentCard): string =>
  [
    `${title}, version ${n}: ${finished ? 'finished' : 'not finished'}`,
    ...findings.map((f) => `- ${f.detail}`),
    ...fields.map((f) => `${f.name}: ${f.value} (${f.from})`),
  ].join('\n');
