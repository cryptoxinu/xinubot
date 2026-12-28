import type { Json, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { inWords } from '../file-jobs/rows.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import type { Finding } from './checks.ts';
import type { FormFile, PinnedForm } from './filled.ts';
import type { Fields } from './sources.ts';
import type { Pinned, Template } from './template.ts';
import type { Block, DocKind } from './tree.ts';

export interface DocRow {
  id: string;
  threadId: string;
  space: string;
  kind: DocKind;
  title: string;
  /** The form that it was begun with. A later change of that does not reach it (rule 2). */
  template: Pinned | null;
  /** The file of the owner that it is filled into. Its bytes lie in the store (L51b). */
  form: PinnedForm | null;
  /** 0: nothing was written yet. */
  current: number;
  state: 'draft' | 'finished' | 'delivered';
  /** The version that was given out last. */
  givenOut: number | null;
}
export type Format = 'pdf' | 'docx' | 'pptx';
export interface Version {
  n: number;
  parent: number | null;
  sha256: string;
  format: Format;
  /** The owner gave it back. No bot has built it. */
  isOwners: boolean;
  finished: boolean;
  labels: Labels;
  tree: Block[];
  fields: Fields;
  findings: Finding[];
}
export const MOST_VERSIONS = 50;
/** Who has made a version that came back. */
const OWNER = 'owner';
/** Of a conversation, the newest. */
const MOST_LISTED = 20;

const json = (v: unknown): string => JSON.stringify(v);
/** The same value as it may be stored: every word has gone through the filter, as one of this conversation. */
const cleaned = <T>(t: Tx, v: T, threadId: string): T => inWords(v, (text) => t.clean(text, threadId)) as T;
const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;

function docOf(r: Record<string, unknown>): DocRow {
  return {
    ...{ id: String(r['id']), threadId: String(r['thread_id']), space: String(r['space']) },
    ...{ kind: String(r['kind']) as DocKind, title: String(r['title']), current: Number(r['current']) },
    state: String(r['state']) as DocRow['state'],
    givenOut: r['given_out'] === null ? null : Number(r['given_out']),
    form:
      typeof r['form_sha'] === 'string'
        ? { sha256: r['form_sha'], body: parsed<FormFile>(r['form_body']) }
        : null,
    template:
      r['template'] === null
        ? null
        : {
            ...{ slug: r['template'] as string, digest: String(r['template_digest']) },
            body: parsed<Template>(r['template_body']),
          },
  };
}
function versionOf(r: Record<string, unknown>): Version {
  return {
    ...{ n: Number(r['n']), parent: r['parent'] === null ? null : Number(r['parent']) },
    ...{ format: String(r['format']) as Format, isOwners: r['made_by'] === OWNER },
    ...{ sha256: String(r['sha256']), finished: r['finished'] === 1, labels: parsed<Labels>(r['labels']) },
    ...{ tree: parsed<Block[]>(r['tree']), fields: parsed<Fields>(r['fields']) },
    findings: parsed<Finding[]>(r['findings']),
  };
}

/** The rows of `documents` and `doc_versions`. A version is written once and never changed. */
export class DocRows {
  readonly #store: () => Store;
  readonly #blobs: () => BlobStore;
  constructor(store: () => Store, blobs: () => BlobStore) {
    this.#store = store;
    this.#blobs = blobs;
  }

  /** What a file is built of is what the store keeps, so that a later version says the same. */
  clean<T>(v: T, threadId: string): T {
    return this.#store().tx((t) => cleaned(t, v, threadId));
  }

  add(
    row: Omit<DocRow, 'current' | 'state' | 'givenOut'> & {
      runId: string;
      bot: string;
      style: string;
      at: number;
    },
  ): void {
    const { id, threadId, runId, bot, space, kind, title, template, form, style, at } = row;
    this.#store().tx((t) => {
      t.prepare(
        `INSERT INTO documents (id, thread_id, run_id, bot, space, kind, title, template, template_digest,
           template_body, form_sha, form_body, style_digest, current, state, rounds, spent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'draft', 0, 0, ?)`,
      ).run([
        ...[id, threadId, runId, bot, space, kind, t.clean(title, threadId)],
        ...[template?.slug ?? null, template?.digest ?? null],
        ...[template === null ? null : json(cleaned(t, template.body, threadId))],
        ...[form?.sha256 ?? null, form === null ? null : json(cleaned(t, form.body, threadId)), style, at],
      ]);
      if (form !== null) this.#blobs().addRef(t, form.sha256);
      said(t, threadId, id, 0, 'draft');
    });
  }

  /** Of this conversation alone: what a document says holds words of its sources. */
  doc(id: string, threadId: string): DocRow {
    const row = this.#store().readTx((r) => docIn(r, id));
    if (row === null || row.threadId !== threadId)
      throw new XinuError('not_found', 'there is no such document in this conversation');
    return row;
  }
  all(threadId: string): DocRow[] {
    const newest = 'SELECT * FROM documents WHERE thread_id = ? ORDER BY rowid DESC LIMIT ?';
    return this.#store().readTx((r) => r.prepare(newest).all([threadId, MOST_LISTED]).map(docOf));
  }
  version(id: string, n: number): Version {
    const row = this.#store().readTx((r) =>
      r.prepare('SELECT * FROM doc_versions WHERE doc_id = ? AND n = ?').get([id, n]),
    );
    if (row === undefined) throw new XinuError('not_found', `this document has no version ${n}`);
    return versionOf(row);
  }
  versions(id: string): Version[] {
    return this.#store().readTx((r) =>
      r.prepare('SELECT * FROM doc_versions WHERE doc_id = ? ORDER BY n').all([id]).map(versionOf),
    );
  }

  /** Writes the next version. `base`: the one that it was made from, which has to be the newest still. */
  next(
    doc: DocRow,
    base: number,
    v: Omit<Version, 'n' | 'isOwners'>,
    by: { runId: string; at: number } | { owner: true; at: number },
  ): number {
    return this.#store().tx((t) => {
      const now = docIn(t, doc.id);
      if (now === null) throw new XinuError('not_found', 'this document is gone');
      requireBase(now, base);
      const n = base + 1;
      const isOwners = 'owner' in by;
      // What came back says nothing about the state of the document.
      const state = isOwners ? now.state : v.finished ? 'finished' : 'draft';
      t.prepare(
        `INSERT INTO doc_versions (doc_id, n, parent, made_by, sha256, format, finished, labels, tree, fields,
           findings, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run([
        ...[doc.id, n, v.parent, isOwners ? OWNER : by.runId, v.sha256, v.format, v.finished ? 1 : 0],
        json(v.labels),
        ...[v.tree, v.fields, v.findings].map((x) => json(cleaned(t, x, doc.threadId))),
        by.at,
      ]);
      this.#blobs().addRef(t, v.sha256);
      t.prepare('UPDATE documents SET current = ?, state = ? WHERE id = ?').run([n, state, doc.id]);
      said(t, doc.threadId, doc.id, n, state);
      return n;
    });
  }

  /** Whether the owner has a card of exactly this version. */
  isShown(doc: DocRow, n: number): boolean {
    return this.#store().readTx(
      (r) =>
        r
          .prepare(
            `SELECT 1 FROM cards WHERE kind = 'document' AND thread_id = ? AND body ->> 'docId' = ?
               AND body ->> 'version' = ?`,
          )
          .get([doc.threadId, doc.id, n]) !== undefined,
    );
  }
  /** The newest version that the owner has a card of and that a bot has built. */
  lastShown(doc: DocRow): number | null {
    const all = this.versions(doc.id).filter((v) => !v.isOwners && this.isShown(doc, v.n));
    return all.at(-1)?.n ?? null;
  }
  /** The file of this version has been given out. */
  delivered(doc: DocRow, n: number): void {
    this.#store().tx((t) => {
      t.prepare('UPDATE documents SET given_out = ? WHERE id = ?').run([n, doc.id]);
      const change = "UPDATE documents SET state = 'delivered' WHERE id = ? AND current = ?";
      if (t.prepare(change).run([doc.id, n]).changes > 0) said(t, doc.threadId, doc.id, n, 'delivered');
    });
  }
}

/** A change names the version that it starts from (rule 14). */
export function requireBase({ current }: Pick<DocRow, 'current'>, base: number): void {
  if (current !== base)
    throw new XinuError('conflict', `the document is at version ${current}. Look at that one first`, {
      version: current,
    });
  if (current >= MOST_VERSIONS)
    throw new XinuError('too_large', `a document has ${MOST_VERSIONS} versions at most. Start a new one`);
}
function docIn(r: Reader, id: string): DocRow | null {
  const row = r.prepare('SELECT * FROM documents WHERE id = ?').get([id]);
  return row === undefined ? null : docOf(row);
}
const said = (t: Tx, threadId: string, docId: string, version: number, state: DocRow['state']): void =>
  void t.append({ type: 'document.changed', threadId, payload: { docId, version, state } satisfies Json });
