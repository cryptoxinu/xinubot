import type { Block, Json, JsonObject, View } from '@xinu/proto';
import { MAX_RESULT_CHARS } from '../tools/cut.ts';
import { DRAWN } from './compose.ts';
import { ROWS_IN, rowsIn } from './one-row.ts';
import { leansOn } from './rows.ts';

/** A stored view for the bot that made it, once its own words have left its context (rule 20). */

/** What the frame of the answer takes of a result, with room to spare. */
const MOST = MAX_RESULT_CHARS - 2_000;
const sizeOf = (v: unknown): number => JSON.stringify(v).length + 1;

export interface Asked {
  /** Only these blocks. */
  blocks?: readonly string[];
  /** The first row of the block that was too long for one answer. */
  from?: number;
}

/** As much of the blocks as one answer holds, in their order, and the names of those that it does not. */
export function blocksFor(blocks: readonly Block[], from = 0): JsonObject {
  const here: JsonObject[] = [];
  const notHere: string[] = [];
  let left = MOST;
  for (const b of blocks) {
    const size = sizeOf(b);
    if (notHere.length === 0 && size <= left && from === 0) {
      here.push(b as unknown as JsonObject);
      left -= size;
    } else if (here.length === 0 && notHere.length === 0) {
      const part = partly(b, from, left);
      here.push(part);
      left = 0;
    } else notHere.push(b.id);
  }
  const cut = here.some((b) => 'rowsHere' in b);
  if (notHere.length === 0 && !cut) return { blocks: here };
  const rest = cut ? ' `rowsHere` says which rows are here; the next come with `from`.' : '';
  return {
    blocks: here,
    ...(notHere.length === 0 ? {} : { notHere }),
    says: `Not all of it fits in one answer. Ask with \`blocks\`, a list of ids, for the others.${rest}`,
  };
}

function partly(b: Block, from: number, room: number): JsonObject {
  const key = ROWS_IN[b.type];
  const rows = rowsIn(b);
  // Every other kind is small enough by the limits of its fields, but for a long chart: its two ends are of no use.
  if (key === undefined) return { id: b.id, type: b.type, says: 'it is too long to be read again' };
  const frame = { ...b, [key]: [] };
  let left = room - sizeOf(frame) - 100;
  const some: JsonObject[] = [];
  for (const row of rows.slice(from)) {
    left -= sizeOf(row);
    if (left < 0) break;
    some.push(row);
  }
  const rowsHere = `${from} to ${from + some.length} of ${rows.length}`;
  return { ...(frame as unknown as JsonObject), [key]: some, rowsHere };
}

/**
 * The view without all that was read or worked out from these sources, also by way of another block. `left`: the blocks
 * that this has taken out.
 */
export function withoutSources(
  view: View,
  sources: ReadonlySet<string>,
): { view: View; left: Pick<Block, 'id' | 'type'>[] } {
  if (sources.size === 0) return { view, left: [] };
  const gone = new Set<string>();
  for (let n = -1; n < gone.size;) {
    n = gone.size;
    for (const b of view.blocks) if (leansOn(b, sources, gone)) gone.add(b.id);
  }
  const isFree = (part: unknown): boolean => !leansOn(part, sources, gone);
  const { aside, actions, ...rest } = view;
  return {
    view: {
      ...{ ...rest, blocks: view.blocks.filter((b) => !gone.has(b.id)) },
      ...(aside === undefined || !isFree(aside) ? {} : { aside }),
      ...(actions === undefined ? {} : { actions: actions.filter(isFree) }),
    },
    left: view.blocks.filter((b) => gone.has(b.id)).map(({ id, type }) => ({ id, type })),
  };
}

const MAY_NOT =
  'The blocks in `mayNotShow` have rows that you may not read here, so they are left out. The owner sees them. Say so in your answer if they were asked for, and guess none of it.';
/** Says which blocks are left out for want of a right. */
export const saysLeft = (left: readonly Pick<Block, 'id' | 'type'>[]): JsonObject =>
  left.length === 0 ? {} : { mayNotShow: left.map((b) => ({ ...b })), mayNotSays: MAY_NOT };

/** The whole view as it stands, for `change` without operations. */
export function readBack(view: View, asked: Asked): JsonObject {
  const wanted = asked.blocks;
  const blocks = wanted === undefined ? view.blocks : view.blocks.filter((b) => wanted.includes(b.id));
  const { title, lead, actions, aside } = view;
  const head = { title, lead, aside, ...(wanted === undefined ? { actions } : {}) };
  const said = Object.fromEntries(Object.entries(head).filter(([, v]) => v !== undefined)) as JsonObject;
  return { viewId: view.id, rev: view.rev, ...said, ...keptBlocks(blocks, asked.from) };
}

const AS_WORDS =
  'The owner reads the blocks in `asWords` as words until the app can draw them. They are kept whole, as they stand here: change them in their own type.';

/** The blocks as they are stored, never as the poorer form in which they are shown for now (K90-41). */
export function keptBlocks(blocks: readonly Block[], from = 0): JsonObject {
  const found = blocksFor(blocks, from);
  const asWords = blocks.flatMap((b) => (DRAWN.has(b.type) ? [] : [b.id]));
  if (asWords.length === 0) return found;
  const { says } = found;
  return { ...found, asWords, says: typeof says === 'string' ? `${says} ${AS_WORDS}` : AS_WORDS };
}

/** What a change asks to read, if it changes nothing. */
export function askedToRead(change: JsonObject): Asked {
  const { blocks, block, from } = change;
  const names = [blocks, block].flat().filter((b): b is string => typeof b === 'string');
  const at = typeof from === 'number' && Number.isInteger(from) && from > 0 ? from : 0;
  return { ...(names.length === 0 ? {} : { blocks: names }), from: at };
}

/** The names of all blocks, so that a next change can point at them. */
export const namesOf = (view: View): Json => view.blocks.map(({ id, type }) => ({ id, type }));
