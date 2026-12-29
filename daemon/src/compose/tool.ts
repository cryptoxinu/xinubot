import { basename, dirname, extname, join } from 'node:path';
import type { DocumentCard, Json, JsonObject, Labels } from '@xinu/proto';
import { docFile } from '../documents/files.ts';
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
import { deck, requireSlides } from './deck.ts';
import { filled, formOf } from './filled.ts';
import { type PictureParts, bytesOf, withPictures } from './pictures.ts';
import type { Values } from './print.ts';
import { compared, noteOf } from './returned.ts';
import { type DocRow, type DocRows, type Format, type Version, requireBase } from './rows.ts';
import {
  type Field,
  type Fields,
  SOURCE,
  type SourceRef,
  UNREAD,
  ownMessages,
  previous,
  readSource,
  refOf,
  requireMeant,
} from './sources.ts';
import { PROPOSE, type ProposeParts, proposeTemplate } from './propose.ts';
import { SLUG, STYLE_DIGEST, type Template, outlineOf, pinned, printed, requireFixed } from './template.ts';
import { type Block, type DocKind, KINDS, TREE, fieldsIn, isName, picturesIn, treeOf } from './tree.ts';

const MOST_FIELDS = 100;
const BUILD_MS = 120_000;
/** The check and the writing at the place, as for every document. */
const SAVE_MS = 330_000;
const OFFICE = 'application/vnd.openxmlformats-officedocument';
const MEDIA: Readonly<Record<Format, string>> = {
  pdf: 'application/pdf',
  docx: `${OFFICE}.wordprocessingml.document`,
  pptx: `${OFFICE}.presentationml.presentation`,
};
/** The largest file that a build may give. */
const MOST_BYTES = 50 * 1024 * 1024;

const object = (properties: Record<string, Json>, required: string[]): JSONSchema => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const docId: Json = { type: 'string', pattern: '^doc_[0-9A-Z]{26}$' };
const version: Json = { type: 'integer', minimum: 1 };
const base: Json = { type: 'integer', minimum: 0, description: 'the version that you start from' };
const name: Json = { type: 'string', maxLength: 40 };
const path: Json = { type: 'string', minLength: 1, maxLength: 4096 };
const DOC_KINDS = [...KINDS, 'deck', 'form'] as const satisfies readonly DocKind[];

const SCHEMAS = {
  start: object(
    {
      kind: { type: 'string', enum: [...DOC_KINDS] },
      title: { type: 'string', minLength: 1, maxLength: 200 },
      template: {
        ...{ type: 'string', pattern: SLUG },
        description: 'a form that the owner has confirmed for this space. Left out: none',
      },
      file: {
        ...path,
        description:
          "the owner's own Word template with marks such as {{client}}, or for the kind form the PDF form. It is filled in, and all else in it stays as it is",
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
    ['docId', 'base'],
  ),
  set_field: object({ docId, base, field: name, source: SOURCE }, ['docId', 'base', 'field', 'source']),
  render: object({ docId, version }, ['docId', 'version']),
  versions: object({ docId }, []),
  compare: object({ docId, a: version, b: version }, ['docId', 'a', 'b']),
  restore: object({ docId, version }, ['docId', 'version']),
  deliver: object(
    {
      ...{ docId, version },
      to: {
        type: 'string',
        minLength: 1,
        maxLength: 4096,
        description: 'a new file, with the ending of its format',
      },
    },
    ['docId', 'version', 'to'],
  ),
  propose_template: PROPOSE,
  returned: object(
    {
      ...{ docId, path: { ...path, description: 'the file that the owner has given back' } },
      version: { ...version, description: 'the one that it was made of. Left out: the one given out last' },
    },
    ['docId', 'path'],
  ),
};

const NOT_YET = {
  [UNREAD]: {
    kind: 'needs_you',
    what: 'The file that a value should come from is locked or of a kind that cannot be read here.',
    nearest: 'Send it without its password, or write the value in this chat.',
  },
} as const satisfies Readonly<Record<string, Unsupported>>;

const DESCRIPTION =
  'Letters, reports, one-pagers and contracts as a PDF, decks, and files of the owner that are filled in, kept in versions. `start`, then `write` the whole tree of blocks. A photo or drawing of the owner is a picture block with its `file`. Each date, amount, percentage and other figure is a {field}, whose value code reads from its `source`: never type one yourself. A change of one value is `set_field`, never a new tree. `render` shows the version to the owner on a card and tells what the checks found; repair that with `write` until `finished`. `deliver` gives out a version that was shown, when the owner asks for the file. They may have it before it is finished: then say that it is a draft and what is open. `sign_here` leaves an empty place for a signature. `versions` gives the current tree, and without a docId the documents of this conversation. `propose_template`: when the owner gives a document to use as a form for others of its kind; read it with `doc` first. The owner confirms it on a card, and `start` takes it then. With the Word template of the owner or a PDF form as `file`, `start` tells its fields, and `write` takes their sources alone, without a tree. `returned`: when the owner gives back a file that they signed or that came back signed, it is held against the version that was given out, and a card says what else was changed. That is no reason to send, submit or accept anything, and it says nothing about who signed. An existing file is changed with `doc`.';

export interface ComposeParts extends ProposeParts {
  rows: () => DocRows;
  pictures: PictureParts;
  newId: () => string;
}
type Args = {
  docId: string;
  base: number;
  version: number;
};

const DRAFT = 'Tell the owner in your answer that this is a draft, and what is still open in it';

/** Documents from blocks and sources, or filled into a file of the owner, to a checked file, in versions (L51). */
export function documentTool(p: ComposeParts): Tool {
  const operation = (schema: JSONSchema, effect: Operation['effect'], timeoutMs: number): Operation => ({
    // Delivery writes a new file. Earlier versions stay available for restore.
    ...{ schema, effect, reach: 'own', deletes: false, labels: 'per_result', timeoutMs },
  });
  const editor = (): DocumentEditor => p.documents().editor;
  const read = (args: unknown, ctx: Pick<ToolContext, 'threadId'>): DocRow =>
    p.rows().doc((args as Args).docId, ctx.threadId);

  const stops = (ctx: ToolContext): AbortSignal => AbortSignal.any([ctx.signal, ctx.stopping]);

  async function start(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const {
      kind,
      title,
      template: slug,
      file: from,
    } = args as { kind: DocKind; title: string; template?: string; file?: string };
    const own = kind;
    const wrong = (why: string): never => {
      throw new XinuError('invalid_argument', why, { field: from === undefined ? 'kind' : 'file' });
    };
    if (from === undefined && kind === 'form') wrong('a form is a PDF of the owner. Give it as file');
    if (kind === 'deck' && (from ?? slug) !== undefined) wrong('a deck is made without a template');
    if (from !== undefined && slug !== undefined) wrong('take the file or the template, not both');
    const { threadId, runId, bot, space } = ctx;
    const files = p.files();
    const template = slug === undefined ? null : p.store().readTx((r) => pinned(r, p.home(), space, slug));
    if (template !== null && template.body.kind !== own)
      throw new XinuError('invalid_argument', `this template is for a ${template.body.kind}`, {
        field: 'kind',
      });
    const given = from === undefined ? null : await formFrom(from, kind, ctx);
    const id = p.newId();
    const at = ctx.clock.now();
    p.rows().add({
      ...{ id, threadId, runId, bot, space, kind: own, title: title.trim(), template, at },
      ...{ form: given?.form ?? null, style: STYLE_DIGEST },
    });
    if (given !== null) return begun(id, given, ctx);
    const outline =
      template === null
        ? {}
        : { fields: template.body.fields, tree: outlineOf(template.body) as unknown as Json };
    return answer({ docId: id, version: 0, ...outline }, files.labels(threadId));
  }

  type Given = Awaited<ReturnType<typeof formOf>>;
  /** The Word template or the form of the owner. Its bytes stay, so that a later version is made of the same file. */
  async function formFrom(from: string, kind: DocKind, ctx: ToolContext): Promise<Given> {
    const given = await formOf(p.documents(), await docFile(p.files(), from, ctx), stops(ctx));
    const { format } = given.form.body;
    if ((format === 'pdf') !== (kind === 'form'))
      throw new XinuError(
        'invalid_argument',
        format === 'pdf'
          ? 'a PDF is filled in with the kind form'
          : 'a form is a PDF, and this is a Word file',
        { field: 'kind' },
      );
    requireGoing(ctx);
    await kept(given.bytes, format, given.labels, ctx);
    return given;
  }
  async function kept(bytes: Buffer, format: Format, labels: Labels, ctx: ToolContext): Promise<string> {
    // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
    const stream = (async function* () {
      yield bytes;
    })();
    const about = { maxBytes: MOST_BYTES, mediaType: MEDIA[format], origin: originOf(labels), labels };
    return (await ctx.blobs.put(stream, about)).sha256;
  }
  function begun(id: string, { form, labels, toSign }: Given, ctx: ToolContext): ToolResult {
    const fields = Object.entries(form.body.places).map(([field, { name: at, beside, isBox }]) => ({
      ...{ field, at },
      ...(beside === '' || beside === at ? {} : { beside }),
      ...(isBox === true ? { value: 'yes or no' } : {}),
    }));
    return answer(
      {
        ...{ docId: id, version: 0, fields },
        ...(toSign === 0 ? {} : { toSign: 'the places to sign stay empty. They are for the owner alone' }),
      },
      joined([p.files().labels(ctx.threadId), labels]),
    );
  }

  /** The file of a version from its tree or into the file of the owner, with what the checks have found. */
  async function builtOf(
    doc: DocRow,
    tree: readonly Block[],
    fields: Fields,
    ctx: ToolContext,
    isUntrusted: boolean,
  ): Promise<Checked> {
    const signal = stops(ctx);
    if (doc.form !== null) {
      const bytes = Buffer.concat(await Array.fromAsync(ctx.blobs.open(doc.form.sha256)));
      return filled(p.documents(), doc.form, bytes, fields, signal);
    }
    const said = p
      .store()
      .readTx((r) => ownMessages(r, ctx.threadId, ctx.space).map((m) => m.words))
      .join('\n');
    const wanted = {
      ...{ kind: doc.kind, printed: printed(tree, doc.template?.body ?? null) },
      ...{ values: valuesOf(fields), said },
    };
    if (doc.kind === 'deck') return deck(p.documents(), wanted, { isUntrusted, signal });
    const pictures = await bytesOf(ctx.blobs, picturesIn(tree));
    return build(p.documents(), wanted, { isUntrusted, signal, pictures });
  }
  const formatOf = (doc: DocRow): Format => (doc.kind === 'deck' ? 'pptx' : (doc.form?.body.format ?? 'pdf'));

  /** Builds the file of a tree with its values, checks it, and keeps both as the next version. */
  async function made(
    doc: DocRow,
    from: { base: number; tree: Block[]; fields: Fields; labels: Labels },
    ctx: ToolContext,
    may: (findings: readonly Finding[]) => void = () => undefined,
  ): Promise<{ n: number; checked: Checked }> {
    const labels = joined([p.files().labels(ctx.threadId), from.labels]);
    const [tree, fields] = p.rows().clean([from.tree, from.fields] as const, ctx.threadId);
    const checked = await builtOf(doc, tree, fields, ctx, labels.untrusted);
    const { bytes, findings } = checked;
    may(findings);
    requireGoing(ctx);
    const format = formatOf(doc);
    const sha256 = await kept(bytes, format, labels, ctx);
    const n = p.rows().next(
      doc,
      from.base,
      {
        ...{ parent: from.base === 0 ? null : from.base, sha256, finished: findings.length === 0 },
        ...{ format, labels, tree, fields, findings },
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
      tree?: unknown[];
      fields?: { name: string; source: unknown }[];
    };
    const doc = read(args, ctx);
    requireBase(doc, from);
    if ((given === undefined) !== (doc.form !== null))
      throw new XinuError(
        'invalid_argument',
        doc.form === null
          ? 'write the whole tree of the document'
          : 'this document is filled into a file, so it takes fields and no tree',
        { field: 'tree' },
      );
    const old = from === 0 ? null : p.rows().version(doc.id, from);
    const drawn = await withPictures(p.pictures, given ?? [], old?.tree ?? [], ctx);
    const tree = treeOf(drawn.tree);
    const template = doc.template?.body ?? null;
    requireFixed(tree, template);
    if (doc.kind === 'deck') requireSlides(tree);
    const used = usedIn(doc, tree);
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
    const sources = asked.map(({ name, source }) => ({ name, ref: refOf(source) }));
    const history = previous(
      p,
      ctx,
      sources.map(({ ref }) => ref),
    );
    for (const { name: field, ref } of sources) {
      if (!isName(field) || !used.includes(field))
        throw new XinuError(
          'invalid_argument',
          doc.form === null
            ? `no block of the tree has the field ${field}`
            : `the file has no field ${field}. It has: ${used.join(', ')}`,
        );
      if (values.has(field)) throw new XinuError('invalid_argument', `the field ${field} has two sources`);
      values.set(field, await valueOf(ref, ctx, { field, used, types, fields: old?.fields ?? {} }, history));
    }
    const fields: Fields = {
      ...old?.fields,
      ...Object.fromEntries([...values].map(([k, v]) => [k, v.field])),
    };
    const labels = joined([
      ...(old === null ? [] : [old.labels]),
      ...[...values.values()].map((v) => v.labels),
      ...drawn.labels,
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
    history = previous(p, ctx, [ref]),
  ): Promise<{ field: Field; labels: Labels }> {
    const [type, before] = [o.types?.[o.field], o.fields[o.field]];
    const { field, labels, message } = await readSource(
      p,
      ref,
      ctx,
      {
        ...(type === undefined ? {} : { type }),
        ...(before === undefined ? {} : { before }),
      },
      history,
    );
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
    const used = usedIn(doc, old.tree);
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

  function written(
    doc: DocRow,
    n: number,
    { pages, findings, told }: Checked,
    more: JsonObject = {},
  ): ToolResult {
    const { labels, sha256, tree } = p.rows().version(doc.id, n);
    return answer(
      {
        ...{ docId: doc.id, version: n, finished: findings.length === 0, pages: pages.length, sha256 },
        ...{ findings: findings.map((f) => ({ ...f })), ...told, ...more },
      },
      labels,
      // The conversation keeps them, for the versions that come after this one.
      picturesIn(tree),
    );
  }
  async function textsAt({ sha256, format }: Version, ctx: ToolContext): Promise<string[]> {
    const bytes = Buffer.concat(await Array.fromAsync(ctx.blobs.open(sha256)));
    return textsOf(p.documents(), bytes, stops(ctx), `document.${format}`);
  }
  function show(doc: DocRow, v: Version, ctx: ToolContext, note = noteOf(v)): void {
    if (p.rows().isShown(doc, v.n)) return;
    const body = cardOf(doc, v, note);
    const make = (): MadeBody => ({ body: body as unknown as Json, fallback: cardWords(body) });
    ctx.cards.create('document', make, v.labels);
  }

  /** What stands in a version. The owner sees it on a card, once for each. */
  async function render(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const doc = read(args, ctx);
    const v = p.rows().version(doc.id, (args as Args).version);
    const pages = await textsAt(v, ctx);
    show(doc, v, ctx);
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
    requireBuilt(v);
    requireGoing(ctx);
    const by = { runId: ctx.runId, at: ctx.clock.now() };
    const n = p.rows().next(doc, doc.current, { ...v, parent: v.n }, by);
    return answer({ docId: doc.id, version: n, finished: v.finished, sameAs: v.n }, v.labels);
  }

  /**
   * A file that the owner gave back, held against the version that was given out (rules 30 to 32). It is kept as a version
   * of the owner's, and one card says what else was changed. Nothing is sent, submitted or accepted for it.
   */
  async function returned(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const doc = read(args, ctx);
    const { path: from, version: named } = args as { path: string; version?: number };
    const n = named ?? doc.givenOut ?? p.rows().lastShown(doc);
    if (n === null) throw new XinuError('invalid_argument', 'no version of this document was given out yet');
    const old = p.rows().version(doc.id, n);
    if (old.isOwners)
      throw new XinuError(
        'invalid_argument',
        `version ${n} came back itself. Name the one that was given out`,
      );
    const labelled = printed(old.tree, doc.template?.body ?? null).flatMap(({ block }) =>
      block.t === 'sign_here' ? [block.who] : [],
    );
    const file = await docFile(p.files(), from, ctx);
    const got = await compared(p.documents(), { old, ctx, file, labels: labelled }, stops(ctx));
    const labels = joined([p.files().labels(ctx.threadId), old.labels, got.labels]);
    // The same file once more has its card already.
    const same = p
      .rows()
      .versions(doc.id)
      .find((v) => v.isOwners && v.sha256 === got.sha256 && v.parent === n);
    let at = same?.n;
    if (at === undefined) {
      requireGoing(ctx);
      await kept(got.bytes, got.format, labels, ctx);
      const { sha256, format, findings } = got;
      const { tree, fields } = old;
      at = p.rows().next(
        doc,
        doc.current,
        {
          ...{ parent: n, sha256, format, finished: findings.length === 0 },
          ...{ labels, tree, fields, findings },
        },
        { owner: true, at: ctx.clock.now() },
      );
    }
    show(doc, p.rows().version(doc.id, at), ctx, got.note);
    return answer(
      {
        ...{ docId: doc.id, version: at, comparedWith: n, nothingElseChanged: got.findings.length === 0 },
        ...{
          findings: got.findings.map((f) => ({ ...f })),
          ...(got.note === undefined ? {} : { note: got.note }),
        },
        says: 'The card shows it. It does not say who signed or whether the signature is valid',
      },
      labels,
    );
  }

  /** Exactly the file of a version that the owner has seen (rules 20 and 21). One that is no more than a draft says so. */
  function askOf(args: unknown, ctx: Pick<ToolContext, 'threadId'>): EditAsk {
    const doc = read(args, ctx);
    const { to } = args as { to: string };
    const v = p.rows().version(doc.id, (args as Args).version);
    requireBuilt(v);
    if (!p.rows().isShown(doc, v.n))
      throw new XinuError('conflict', 'the owner has not seen this version. Show it with render first');
    return {
      ...{ op: 'given', to: withVersion(to, v), tag: v.sha256, kind: v.format, labels: v.labels },
      ...{ origin: originOf(v.labels), isAltered: false },
      says: [
        `"${insideQuotes(doc.title)}", version ${v.n}, as its card showed it`,
        ...(v.finished ? [] : ['A draft: something in it is still open, as its card says']),
        ...Object.entries(v.fields).map(([k, f]) => `- ${k}: ${f.value} (${f.from})`),
      ],
    };
  }
  async function deliver(args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const given = await writeOnce(editor(), askOf(args, ctx), ctx);
    if (given.isError === true) return given;
    const doc = read(args, ctx);
    const { n, finished, findings } = p.rows().version(doc.id, (args as Args).version);
    p.rows().delivered(doc, n);
    if (finished) return given;
    const open = { draft: true, findings: findings.map((f) => ({ ...f })), says: DRAFT };
    return { ...given, content: [...given.content, ...facts(open)] };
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
      returned: operation(SCHEMAS.returned, 'internal_write', BUILD_MS),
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
        case 'returned':
          return returned(args, ctx);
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
  returned: 'Comparing the file that came back',
};
const answer = (value: JsonObject, labels: Labels, files: string[] = []): ToolResult => ({
  ...{ content: facts(value), origin: originOf(labels), labels },
  ...(files.length === 0 ? {} : { files }),
});
const usedIn = ({ form, template }: DocRow, tree: readonly Block[]): string[] =>
  form !== null
    ? Object.keys(form.body.places)
    : [...new Set(printed(tree, template?.body ?? null).flatMap(({ block }) => fieldsIn(block)))];
/** What came back is the owner's already. It is never given out again, and no bot says that it made it. */
function requireBuilt(v: Version): void {
  if (v.isOwners)
    throw new XinuError(
      'invalid_argument',
      `the owner gave back version ${v.n}. Take the one that it was made of`,
    );
}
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
function withVersion(to: string, { n, format }: Version): string {
  const end = extname(to);
  const stem = basename(to, end);
  const named = stem.endsWith(` v${n}`) ? stem : `${stem} v${n}`;
  return join(dirname(to), `${named}${end === '' ? `.${format}` : end}`);
}

const MOST_FINDINGS = 50;
function cardOf(doc: DocRow, v: Version, note: string | undefined): DocumentCard {
  return {
    ...{ docId: doc.id, version: v.n, title: doc.title.slice(0, 200), finished: v.finished },
    ...{ digest: v.sha256, format: v.format, pages: [] },
    ...(note === undefined ? {} : { note }),
    ...(v.isOwners && v.parent !== null ? { comparedWith: v.parent } : {}),
    findings: v.findings.slice(0, MOST_FINDINGS).map(({ check, page, detail }) => ({
      ...{ check, detail: detail.slice(0, 300) },
      ...(page === undefined ? {} : { page }),
    })),
    // In a file that came back nobody has read them again.
    fields: (v.isOwners ? [] : fieldsOf(v.fields))
      .slice(0, MOST_FIELDS)
      .map((f) => ({ ...f, value: cut(f.value) })),
  };
}
/** For an app that does not know the card. */
const cardWords = ({
  title,
  version: n,
  finished,
  findings,
  fields,
  note,
  comparedWith,
}: DocumentCard): string =>
  [
    comparedWith === undefined
      ? `${title}, version ${n}: ${finished ? 'finished' : 'not finished'}`
      : `${title}: what came back, held against version ${comparedWith}`,
    ...(note === undefined ? [] : [note]),
    ...findings.map((f) => `- ${f.detail}`),
    ...fields.map((f) => `${f.name}: ${f.value} (${f.from})`),
  ].join('\n');
