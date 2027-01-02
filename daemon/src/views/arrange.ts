import type { Block, BoardBlock, DrawingBlock, Json, JsonObject, Lane, TreeBlock, View } from '@xinu/proto';
import { type State, omit } from './rows.ts';

/**
 * Where the things of a board, a plan and a tree stand after a finger has moved them. The order lies in the state as
 * one list of ids, and `Rules/Arrange.swift` in XinuKit reads it in the same way.
 *
 * A thing that the order does not name stays where the bot put it, and an id that is gone is passed over.
 */

const MARK = ':';
/** The entry after which the things stand in this lane, until the next one. */
const markOf = (lane: Lane, index: number): string => `${MARK}${lane.id ?? index}`;

/** The places of each id, first to last: two things may have one name. */
function placesOf(ids: readonly string[]): (id: string) => number | undefined {
  const places = new Map<string, number[]>();
  for (const [i, id] of ids.entries()) places.set(id, [...(places.get(id) ?? []), i]);
  return (id) => places.get(id)?.shift();
}

/** For each place the one that stands there now. Those that are named share the places that they had. */
function refilled(ids: readonly string[], order: readonly string[]): number[] {
  const place = placesOf(ids);
  const named = order.map(place).filter((i) => i !== undefined);
  const free = named.toSorted((a, b) => a - b);
  const now = ids.map((_, i) => i);
  for (const [n, at] of free.entries()) now[at] = named[n] ?? at;
  return now;
}

function boardIn(b: BoardBlock, order: readonly string[]): BoardBlock {
  const all = b.lanes.flatMap((lane, home) => lane.tokens.map((token) => ({ token, home })));
  const ids = all.map(({ token }) => token.id ?? token.title);
  const marks = new Map(b.lanes.map((lane, i) => [markOf(lane, i), i] as const).toReversed());
  if (!order.some((id) => marks.has(id))) {
    // Shuffled: every lane keeps as many as it had.
    const now = refilled(ids, order);
    let at = 0;
    const lanes = b.lanes.map((lane) => ({
      ...lane,
      tokens: lane.tokens.map((token) => all[now[at++] ?? 0]?.token ?? token),
    }));
    return { ...b, lanes };
  }
  const place = placesOf(ids);
  const lanes: Lane['tokens'][] = b.lanes.map(() => []);
  const put = new Set<number>();
  // What stands after a lane that is gone goes home.
  let lane: number | undefined;
  for (const id of order) {
    if (marks.has(id)) {
      lane = marks.get(id);
      continue;
    }
    const at = place(id);
    const found = at === undefined ? undefined : all[at];
    if (at === undefined || found === undefined) {
      if (id.startsWith(MARK)) lane = undefined;
      continue;
    }
    put.add(at);
    lanes[lane ?? found.home]?.push(found.token);
  }
  for (const [i, { token, home }] of all.entries()) if (!put.has(i)) lanes[home]?.push(token);
  return { ...b, lanes: b.lanes.map((l, i) => ({ ...l, tokens: lanes[i] ?? [] })) };
}

/** The seats stay, and who sits on them changes. */
function drawingIn(b: DrawingBlock, order: readonly string[]): DrawingBlock {
  const seats = b.shapes.filter((s) => s.kind === 'seat');
  const now = refilled(
    seats.map((s) => s.id ?? s.title ?? ''),
    order,
  );
  let seat = 0;
  const shapes = b.shapes.map((shape) => {
    if (shape.kind !== 'seat') return shape;
    const { id, title, pick } = seats[now[seat++] ?? 0] ?? shape;
    return {
      ...omit(shape, 'id', 'title', 'pick'),
      ...(id === undefined ? {} : { id }),
      ...(title === undefined ? {} : { title }),
      ...(pick === undefined ? {} : { pick }),
    };
  });
  return { ...b, shapes };
}

/** The lines of the tree stay, and what stands in its boxes changes. Who won a match is a fact and not moved. */
function treeIn(b: TreeBlock, order: readonly string[]): TreeBlock {
  if (b.kind === 'cup') return b;
  const ids = b.nodes.map((n) => n.id);
  const now = refilled(ids, order);
  const nameAt = new Map(ids.map((id, i) => [id, ids[now[i] ?? i] ?? id] as const).toReversed());
  const nodes = b.nodes.map((place, i) => {
    const { to, round } = place;
    return {
      ...omit(b.nodes[now[i] ?? i] ?? place, 'to', 'round'),
      ...(to === undefined ? {} : { to: nameAt.get(to) ?? to }),
      ...(round === undefined ? {} : { round }),
    };
  });
  return { ...b, nodes };
}

const orderIn = (state: State, id: string): string[] | undefined => {
  const order: Json | undefined = state[`${id}:order`];
  return Array.isArray(order) ? order.filter((x) => typeof x === 'string') : undefined;
};

/** The view as a finger has arranged it. Lists and tables have their order from `standing`. */
export function arranged(view: View, state: State): View {
  const blocks = view.blocks.map((b): Block => {
    const order = orderIn(state, b.id);
    if (order === undefined) return b;
    if (b.type === 'board') return boardIn(b, order);
    if (b.type === 'drawing') return drawingIn(b, order);
    return b.type === 'tree' ? treeIn(b, order) : b;
  });
  return blocks.some((b, i) => b !== view.blocks[i]) ? { ...view, blocks } : view;
}

/** What the bot is told of the parts that were moved: what stands where now, by the names that the owner reads. */
export function movedIn(view: View, state: State): JsonObject {
  const told: [string, Json][] = [];
  for (const b of arranged(view, state).blocks) {
    if (orderIn(state, b.id) === undefined) continue;
    if (b.type === 'board')
      told.push([b.id, b.lanes.map((l) => ({ lane: l.title, holds: l.tokens.map((t) => t.title) }))]);
    if (b.type === 'drawing') {
      const seats = b.shapes.filter((s) => s.kind === 'seat');
      told.push([b.id, seats.map((s) => ({ x: s.x, y: s.y, sits: s.title ?? null }))]);
    }
    if (b.type === 'tree' && b.kind !== 'cup')
      told.push([b.id, b.nodes.map((n) => ({ title: n.title ?? n.id, ...(n.to ? { to: n.to } : {}) }))]);
  }
  // A tap has room for no more, and has to go out all the same.
  return Object.fromEntries(
    told.map(([id, now]) => [
      id,
      JSON.stringify(now).length > MOST_TOLD ? 'the owner moved things in it' : now,
    ]),
  );
}
const MOST_TOLD = 6000;
