import { randomUUID } from 'node:crypto';
import type { BrowserAct } from '../browser/types.ts';
import { EffectNotApplied } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { requireGoing } from '../tools/limits.ts';
import type { ToolContext } from '../tools/types.ts';
import { isEmptyValue } from './canonical.ts';
import { type ErrandParts, keyOf } from './parts.ts';
import type { ErrandTabs, Look } from './tab.ts';
import { click, refOf } from './tab.ts';
import { type LineRow, endRelease, markLines, planRelease, releasesOf } from './store.ts';
import { signedLines } from './typed.ts';
import type { Errand, ErrandRecord, Field } from './types.ts';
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
}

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
  let touched = false;
  let stopped: string | undefined;
  let look = await tabs.look(e);
  const { record } = e;
  if (record === undefined) throw new XinuError('approval_mismatch', 'there is no sheet');
  for (let round = 0; round < ROUNDS; round++) {
    stopped = otherPlace(e, record, look) ?? undefined;
    if (stopped !== undefined) break;
    const open = look.map.fields.filter((f) => {
      const l = lines.find((x) => x.field === f.id);
      return (
        l !== undefined &&
        !done.has(f.id) &&
        stateOf({ ...look.map, fields: [f] }, [l]).some((x) => x.now !== 'matches')
      );
    });
    if (open.length === 0) break;
    for (const f of open) {
      const l = lines.find((x) => x.field === f.id);
      if (l === undefined) continue;
      done.add(f.id);
      if (!record.receives.includes(f.origin)) {
        problems.set(f.id, 'it stands in a document of a site that is not on the sheet');
        continue;
      }
      if (f.kind === 'file' && isGone(p, e, f, l)) {
        problems.set(f.id, 'the site has this file already and does not show it: it is not sent once more');
        continue;
      }
      const act = actFor(look, f, l);
      if (act === null) {
        problems.set(f.id, 'the page draws this field itself: use `operate`');
        continue;
      }
      try {
        await put(p, tabs, { ...o, look, act, f, l });
        touched = true;
      } catch (error) {
        if (!(error instanceof XinuError) || ctx.signal.aborted || ctx.stopping.aborted) throw error;
        // Nothing more is typed for a sheet that is not in force.
        if (error.code === 'approval_mismatch') {
          stopped = error.message;
          break;
        }
        if (error.details?.['applied'] !== false) touched = true;
        // Whether a file has reached the site is for the ledger, and nobody knows it now.
        if (f.kind === 'file' && error.details?.['applied'] !== false) throw error;
        problems.set(f.id, error.message);
        if (error.code === 'stale_reference') break;
      }
    }
    look = await tabs.look(e);
    if (stopped !== undefined) break;
  }
  const fields = stateOf(look.map, lines);
  const [typed, read] = [fields.map((x) => x.field), fields.filter((x) => x.now === 'matches')];
  p.store().tx((t) => {
    markLines(t, { id: e.id, rev: e.rev, fields: typed, state: 'typed' });
    markLines(t, { id: e.id, rev: e.rev, fields: read.map((x) => x.field), state: 'read_back' });
  });
  return {
    ...{ look, fields, touched, problems: [...problems].map(([field, why]) => ({ field, why })) },
    ...(stopped === undefined ? {} : { stopped }),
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
/** The file went out for this very sheet, or nobody knows whether it did. Many a page sends one at once and empties its field. */
const isGone = (p: ErrandParts, e: Errand, f: Field, l: LineRow): boolean =>
  p
    .store()
    .readTx((r) =>
      releasesOf(r, e.id).some((x) => x.kind === 'file' && x.rev === e.rev && x.fields[f.id] === l.value),
    );

interface Put {
  e: Errand;
  ctx: ToolContext;
  look: Look;
  act: BrowserAct;
  f: Field;
  l: LineRow;
  started: () => void;
}
async function put(p: ErrandParts, tabs: ErrandTabs, o: Put): Promise<void> {
  const { e, ctx, look, act, f, l } = o;
  const isFile = act.kind === 'upload';
  const files = isFile ? [await bytesOf(ctx, l)] : undefined;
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
  try {
    await p.browser().press(tabs.lease(e), look.map.snapshotId, act, {
      ...(files === undefined ? {} : { files }),
      check() {
        requireGoing(ctx);
        // The owner can have stopped the sheet since the field before this one.
        const { lines } = p.store().readTx((r) => signedLines(p, r, e.id, ctx.approved?.target ?? {}));
        if (lines.find((x) => x.field === f.id)?.value !== l.value)
          throw new XinuError('approval_mismatch', 'this line is not what the owner has signed any more');
        o.started();
        return Promise.resolve();
      },
      to: e.record?.receives ?? [],
      signal: ctx.signal,
    });
  } catch (error) {
    end(isProvedUndone(error) ? 'gone' : 'unknown');
    throw error;
  }
  end('done');
}
