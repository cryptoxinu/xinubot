import { randomUUID } from 'node:crypto';
import type { BrowserAct, Sent } from '../browser/types.ts';
import { EffectNotApplied } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { outsideName } from '../policy/outside-name.ts';
import { requireGoing } from '../tools/limits.ts';
import type { ToolContext } from '../tools/types.ts';
import { isEmptyValue } from './canonical.ts';
import { type ErrandParts, keyOf } from './parts.ts';
import { givenBy, passwordFor } from './password.ts';
import type { ErrandTabs, FileGiven, Look } from './tab.ts';
import { MADE_HERE, click, refOf } from './tab.ts';
import { type LineRow, endRelease, markLines, planRelease, releasesOf } from './store.ts';
import { signedLines } from './typed.ts';
import type { Errand, ErrandRecord, Field, PageMap, Plan } from './types.ts';
import { sizeInWords } from './file-limit.ts';
import { isOpenStatus } from './outcome.ts';
import { insisted } from './sources.ts';
import { type FieldNow, requireSamePlace, stateOf } from './verify.ts';

/** A choice can bring further fields, so the page is read again after each round. */
const ROUNDS = 4;
export interface Filled {
  look: Look;
  fields: FieldNow[];
  problems: { field: string; why: string }[];
  touched: boolean;
  /** Why nothing more was typed. */
  stopped?: string;
  /** The page wants to send what stands in it before anybody has said so: the rest is the owner's. */
  sendsItself?: true;
  /** The site has said no to a file. Nothing more goes out under this signature. */
  refused?: string;
}

/** What was typed was to be sent at once, and was not let. */
export const isSentByItself = (e: unknown): e is XinuError & { details: { sendsItself: true } } =>
  e instanceof XinuError && e.details?.['sendsItself'] === true;

/** The page was given nothing at all. */
export const isProvedUndone = (e: unknown): boolean =>
  e instanceof EffectNotApplied || (e instanceof XinuError && e.details?.['applied'] === false);

/** How code puts this line into its field. Null: it is one that a page draws itself, for `operate`. */
function actFor(look: Look, f: Field, l: LineRow): BrowserAct | null {
  const ref = refOf(look.map, f.id, l.value);
  switch (f.kind) {
    case 'unknown':
    case 'multi_choice':
    case 'password':
    case 'code':
      return null;
    case 'check':
      return click(ref);
    case 'file':
      return { kind: 'upload', ref, files: [l.value] };
    case 'choice':
      if (f.refs !== undefined) return isEmptyValue(f.kind, l.value) ? null : click(ref);
      return { kind: 'select', ref, values: [l.value] };
    case 'text':
    case 'long_text':
    case 'email':
    case 'phone':
    case 'url':
    case 'number':
    case 'date':
      return { kind: 'type', ref, text: l.value, replace: true };
  }
}
async function newPassword(
  p: ErrandParts,
  tabs: ErrandTabs,
  { e, lines, look, f }: { e: Errand; lines: readonly LineRow[]; look: Look; f: Field },
): Promise<BrowserAct> {
  const text = await passwordFor(p, tabs, { e, lines, map: look.map });
  return { kind: 'type', ref: f.ref, text, replace: true };
}
async function bytesOf(ctx: ToolContext, l: LineRow): Promise<{ name: string; data: Uint8Array }> {
  const parts: Uint8Array[] = [];
  for await (const piece of ctx.blobs.open(l.value)) parts.push(piece);
  return { name: l.source.kind === 'file' ? l.source.name : randomUUID(), data: Buffer.concat(parts) };
}

/** Puts every line of this page into its field and reads it back (rules 15 to 17). It presses nothing that sends. */
export async function fillPage(
  p: ErrandParts,
  tabs: ErrandTabs,
  o: { e: Errand; lines: readonly LineRow[]; ctx: ToolContext; started: () => void },
): Promise<Filled> {
  const { e, lines, ctx } = o;
  const problems = new Map<string, string>();
  const done = new Set<string>();
  /** Fields that the page was too quick for. Each is tried once more by a new look at it. */
  const again = new Set<string>();
  let touched = false;
  let stopped: string | undefined;
  let sendsItself = false;
  let refused: string | undefined;
  const given = givenBy(tabs, e, lines);
  let look = await tabs.look(e);
  const { record } = e;
  if (record === undefined) throw new XinuError('approval_mismatch', 'there is no sheet');
  for (let round = 0; round < ROUNDS + again.size; round++) {
    stopped = otherPlace(e, record, look) ?? undefined;
    if (stopped !== undefined) break;
    const open = look.map.fields.filter((f) => {
      const l = lines.find((x) => x.field === f.id);
      return (
        l !== undefined &&
        !done.has(f.id) &&
        stateOf({ ...look.map, fields: [f] }, [l], given).some((x) => x.now !== 'matches')
      );
    });
    if (open.length === 0) break;
    for (const f of open) {
      const l = lines.find((x) => x.field === f.id);
      if (l === undefined) continue;
      done.add(f.id);
      // A file can bring the page another shape, which the next round sees.
      if (!look.map.fields.some((x) => x.id === f.id)) continue;
      if (!record.receives.includes(f.origin)) {
        problems.set(f.id, 'it stands in a document of a site that is not on the sheet');
        continue;
      }
      if (f.kind === 'file' && isGone(p, tabs, { e, f, l })) {
        problems.set(f.id, 'the site has this file already and does not show it: it is not sent once more');
        continue;
      }
      const isNew = f.isNew === true && l.source.kind === 'new_password';
      const known = isNew ? undefined : actFor(look, f, l);
      if (known === null) {
        problems.set(f.id, 'the page draws this field itself: use `operate`');
        continue;
      }
      try {
        const act = known ?? (await newPassword(p, tabs, { e, lines, look, f }));
        const sent = await put(p, tabs, { ...o, look, act, f, l });
        touched = true;
        if (isNew) tabs.gave(e, f.id, { digest: MADE_HERE, is: 'stands' });
        if (f.kind === 'file') {
          look = await tabs.look(e);
          const { file, why } = afterFile(sent, look, l.value);
          tabs.gave(e, f.id, file);
          if (why !== undefined) problems.set(f.id, why);
          if (file.is === 'refused') {
            refused = `the site refused the file for “${outsideName(f.label, 100)}”`;
            break;
          }
          stopped = otherPlace(e, record, look) ?? undefined;
          if (stopped !== undefined) break;
        }
      } catch (error) {
        if (!(error instanceof XinuError) || ctx.signal.aborted || ctx.stopping.aborted) throw error;
        if (isSentByItself(error)) {
          [stopped, sendsItself, touched] = [error.message, true, true];
          break;
        }
        // Nothing more is typed for a sheet that is not in force.
        if (error.code === 'approval_mismatch') {
          stopped = error.message;
          break;
        }
        if (error.details?.['applied'] !== false) touched = true;
        // Whether a file has reached the site is for the ledger, and nobody knows it now.
        if (f.kind === 'file' && error.details?.['applied'] !== false) throw error;
        const isStale = error.code === 'stale_reference';
        if (isStale && error.details?.['applied'] === false && !again.has(f.id)) {
          again.add(f.id);
          done.delete(f.id);
          break;
        }
        problems.set(f.id, error.message);
        if (isStale) break;
      }
    }
    look = await tabs.look(e);
    if (stopped !== undefined || refused !== undefined) break;
  }
  const fields = stateOf(look.map, lines, given);
  const [typed, read] = [fields.map((x) => x.field), fields.filter((x) => x.now === 'matches')];
  p.store().tx((t) => {
    markLines(t, { id: e.id, rev: e.rev, fields: typed, state: 'typed' });
    markLines(t, { id: e.id, rev: e.rev, fields: read.map((x) => x.field), state: 'read_back' });
  });
  return {
    ...{ look, fields, touched, problems: [...problems].map(([field, why]) => ({ field, why })) },
    ...(stopped === undefined ? {} : { stopped }),
    ...(sendsItself ? { sendsItself } : {}),
    ...(refused === undefined ? {} : { refused }),
  };
}

/** A page that has become another one since the signature gets nothing more typed into it. */
function otherPlace(e: Errand, record: ErrandRecord, look: Look): string | null {
  try {
    requireSamePlace(e, record, look.map);
    return null;
  } catch (error) {
    if (error instanceof XinuError) return error.message;
    throw error;
  }
}
/**
 * The file went out from this very field before, or nobody knows whether it did, for whichever sheet that was and whatever
 * the field was given since. Many a page sends one at once and empties its field. One that only stood there went with the
 * form, and goes in anew after a refusal.
 */
function isGone(p: ErrandParts, tabs: ErrandTabs, { e, f, l }: Pick<Put, 'e' | 'f' | 'l'>): boolean {
  const is = tabs.fateOf(e, f.id, l.value);
  if (is !== undefined) return is === 'up' || is === 'unknown';
  // Of what an earlier look at this form has given it only the ledger knows, and not what became of it.
  return p
    .store()
    .readTx((r) => releasesOf(r, e.id).some((x) => x.kind === 'file' && x.fields[f.id] === l.value));
}
/** What an upload has come to, by the answer of the site to it (rule 18). */
function fileAfter(sent: Sent | undefined): FileGiven['is'] {
  switch (sent?.is) {
    case 'taken':
      return 'up';
    case 'refused':
      return isOpenStatus(sent.status ?? 0) ? 'unknown' : 'refused';
    // Whoever is not on the sheet gets no file, so what went to another site was something else.
    case 'nothing':
    case 'asked':
    case 'unseen':
      return 'stands';
    case 'waiting':
    case 'lost':
    case undefined:
      return 'unknown';
  }
}
/** The same, once it is seen whether the page wanted to give the file to somebody who is not on the sheet. */
function afterFile(sent: Sent | undefined, look: Look, digest: string): { file: FileGiven; why?: string } {
  const is = fileAfter(sent);
  if (look.facts.strayed === undefined || is === 'refused') return { file: { digest, is } };
  return {
    file: { digest, is: 'held' },
    why: 'the page wanted to give the file to somebody who is not on the sheet, and was not let',
  };
}

interface Put {
  e: Errand;
  ctx: ToolContext;
  look: Look;
  act: BrowserAct;
  f: Field;
  l: LineRow;
  started: () => void;
}
/**
 * The page can take less now than it did when the owner signed. A file over that is not given to it, unless the owner has
 * read this very limit and wants it there all the same.
 */
function requireFits(
  map: PageMap,
  o: { f: Field; l: LineRow; file: { data: Uint8Array }; plan: Plan },
): void {
  const { maxBytes } = map.fields.find((x) => x.id === o.f.id) ?? {};
  if (maxBytes === undefined || o.file.data.length <= maxBytes) return;
  if (o.plan.insists?.includes(insisted(o.f.id, o.l.value, maxBytes)) === true) return;
  throw new XinuError(
    'approval_mismatch',
    `the page takes at most ${sizeInWords(maxBytes)} for this file now, so the owner sees that first`,
  );
}
async function put(p: ErrandParts, tabs: ErrandTabs, o: Put): Promise<Sent | undefined> {
  const { e, ctx, look, act, f, l } = o;
  const isFile = act.kind === 'upload';
  const file = isFile ? await bytesOf(ctx, l) : undefined;
  // Attaching a file is a release of its own: many a page sends it at once (rule 18).
  const n = isFile
    ? p.store().tx((t) =>
        planRelease(t, e.id, {
          ...{ rev: e.rev, kind: 'file', page: e.plan.at, fields: { [f.id]: l.value }, at: p.clock.now() },
          // It ends with the act that it is a part of, also when that is cut off.
          actionId: `${keyOf(ctx)}/${f.id}`,
        }),
      )
    : null;
  const end = (as: 'done' | 'unknown' | 'gone'): void => {
    if (n !== null) p.store().tx((t) => endRelease(t, e.id, n, as));
  };
  let sent: Sent | undefined;
  try {
    ({ sent } = await p.browser().press(tabs.lease(e), look.map.snapshotId, act, {
      ...(file === undefined ? {} : { files: [file] }),
      async check(now) {
        requireGoing(ctx);
        const signed = () => p.store().readTx((r) => signedLines(p, r, e.id, ctx.approved?.target ?? {}));
        if (file !== undefined) requireFits(await tabs.again(e, now), { f, l, file, plan: signed().e.plan });
        // The owner can have stopped the sheet since the field before this one.
        if (signed().lines.find((x) => x.field === f.id)?.value !== l.value)
          throw new XinuError('approval_mismatch', 'this line is not what the owner has signed any more');
        o.started();
      },
      to: e.record?.receives ?? [],
      ...(f.isNew === true ? { makesAccount: true } : {}),
      signal: ctx.signal,
    }));
  } catch (error) {
    end(isProvedUndone(error) ? 'gone' : 'unknown');
    throw error;
  }
  if (!isFile || fileAfter(sent) !== 'unknown') {
    end('done');
    return sent;
  }
  // No answer, or one that says nothing for good: the site may have it, and only the owner can find out.
  tabs.gave(e, f.id, { digest: l.value, is: 'unknown' });
  end('unknown');
  const why = 'nobody knows whether the site has taken the file';
  throw new XinuError('tool_failed', why, { applied: 'unknown', because: why });
}
