import type { HouseActOutcome, HouseBefore } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Cause, Started, Step, Target } from './acts.ts';
import { type CardParts, type Says, UNDO_MS, houseCard, outcomeLine } from './cards.ts';
import { classOf } from './classes.ts';
import type { House } from './house.ts';
import { LIGHT, asActs, isWhatWasAsked, stateOf } from './model.ts';
import { type CutOff, askedIn } from './results.ts';
import { type PartRow, readPart } from './rows.ts';
import { volumeIn } from './volume.ts';
import { asLoudAs, cutOff, isOffNow, replaced, together } from './words.ts';

/** Things that are done by one wish. `says`: of a scene, or of what is set back, which is no one value for all. */
export interface Group {
  targets: readonly Target[];
  says?: Says;
  /** The scene that it sets, for the rules that wait for one. */
  scene?: string;
  /** They seem to be so already. The card speaks of them only when they do not do it. */
  isBeside?: true;
}
/** What is done, for its card. `also`: a sentence that stands behind it, as what "everything" left out. */
export interface Doing {
  groups: readonly Group[];
  cause: Cause;
  also?: string;
  /** Undo is not itself undone. A speaker may still have to get its volume back. */
  undo?: { volumes: ReadonlyMap<string, Target> };
  taintSource?: string;
}
interface Followed extends Doing {
  started: Started;
  until: number;
}
/** Cards whose act may still be told of. */
const MOST = 200;

/** What was done, and the card that says so for as long as something more of it can be heard. */
export class Doings {
  readonly #p: { house: House; clock: Clock; log: () => Logger; store: () => Store };
  /** The last act of each card, which alone writes what came of it. */
  readonly #last = new Map<string, Followed>();

  constructor(p: { house: House; clock: Clock; log: () => Logger; store: () => Store }) {
    this.#p = p;
    p.house.acts.onLate((t, row) => {
      for (const [card, f] of this.#last)
        if (f.started.steps.some((s) => s.row === row)) this.#write(t, card, f);
    });
  }

  /** Does it. `put` makes the card, or writes on the one that is there, with what is known at once. */
  begin(t: Tx, d: Doing, put: (c: CardParts) => string): { started: Started; cardId: string } {
    const targets = d.groups.flatMap((g) => g.targets);
    const started = this.#p.house.start(t, targets, d.cause);
    for (const { scene } of d.groups) if (scene !== undefined) this.#p.house.sceneRan(t, scene, d.cause);
    const f = { ...d, started, until: this.#p.clock.now() + UNDO_MS };
    const cardId = put(this.#bodyOf(t, f));
    noteCard(t, cardId, started);
    this.#follow(cardId, f);
    return { started, cardId };
  }

  #bodyOf(t: Tx, f: Followed): CardParts {
    const { steps, before } = f.started;
    const [first] = steps;
    const also = f.also ?? '';
    if (first === undefined) return { line: `Nothing to do.${also}`, parts: [] };
    const all = steps.map(({ target, outcome, row, ...of }) => ({
      ...of,
      target,
      part: readPart(t, target.part),
      outcome: outcome ?? (row === null ? null : this.#p.house.acts.outcomeOf(row, t)),
    }));
    const isMoved = (o: HouseActOutcome | null): boolean => o === null || o.result === 'confirmed';
    let from = 0;
    const groups = f.groups.map((g) => {
      const mine = all.slice(from, (from += g.targets.length));
      return { says: g.says, mine: g.isBeside === true ? mine.filter((s) => !isMoved(s.outcome)) : mine };
    });
    const lines = groups.map(({ says, mine }) =>
      outcomeLine(
        mine.flatMap(({ target: { ability, value }, part, outcome }) =>
          part === null ? [] : [{ part, ability, value: reached(value, part, outcome), outcome }],
        ),
        says,
      ),
    );
    const shown = groups.flatMap((g) => g.mine);
    const moved = new Set(shown.filter((s) => isMoved(s.outcome)).map((s) => s.target.part));
    // What was off and was switched off is as it was. A lamp that was on and is on may be darker than it was.
    for (const part of moved) {
      const done = shown.filter((s) => s.target.part === part && isMoved(s.outcome)).map((s) => s.target);
      if (done.some((d) => d.ability === 'power') && done.every((d) => wasSo(before, d))) moved.delete(part);
    }
    const parts = [...new Set(shown.map((s) => s.target.part))];
    return {
      line: `${[...new Set(lines)].filter((l) => l !== '').join(' ')}${darkOf(all, f.undo !== undefined)}${loudOf(all)}${also}`,
      parts,
      ...(groups.filter((g) => g.mine.length > 0).length > 1 ? {} : { ability: first.target.ability }),
      ...(f.undo !== undefined || f.until <= this.#p.clock.now()
        ? {}
        : { undo: { until: f.until, before: before.filter((b) => moved.has(b.part)) } }),
      ...(f.taintSource === undefined ? {} : { taintSource: f.taintSource }),
    };
  }

  #follow(cardId: string, f: Followed): void {
    this.#last.delete(cardId);
    if (f.started.rows.length === 0) return;
    this.#last.set(cardId, f);
    if (this.#last.size > MOST) this.#last.delete(this.#last.keys().next().value as string);
    void Promise.all(f.started.steps.map((step, index) => this.#finish(cardId, f, step, index)))
      .then(() => this.#p.store().tx((t) => this.#write(t, cardId, f)))
      .catch((e: unknown) => this.#p.log().error('house.card', e));
  }
  /** No request for the old volume exists until this speaker has confirmed the first part of Undo. */
  async #finish(cardId: string, f: Followed, step: Step, index: number): Promise<void> {
    const { row, target } = step;
    if (row === null) return;
    const end = await this.#p.house.acts.ended(row);
    const volume = target.ability === 'media' ? f.undo?.volumes.get(target.part) : undefined;
    if (volume === undefined) return;
    if (end?.result !== 'confirmed') {
      // A late word may correct the log, but cannot complete an Undo whose volume was never sent.
      step.outcome = end;
      return;
    }
    const next = this.#p.store().tx((t) => {
      if (this.#last.get(cardId) !== f || spaceOf(t, cardId) === null) return;
      const part = readPart(t, target.part);
      if (part === null) return;
      // A newer command for this speaker wins, including a volume set while the first answer was on its way.
      const latest = t
        .prepare(
          `SELECT id FROM house_log WHERE part_id = ? AND ability = 'media' AND t_in IS NOT NULL
           ORDER BY id DESC LIMIT 1`,
        )
        .get([target.part]);
      if (latest?.['id'] !== row) {
        step.outcome = { ...end, result: 'replaced', words: replaced(part.name) };
        return;
      }
      // A room can move between the first answer and this transaction, or while the volume waits.
      const { value } = target;
      const other =
        typeof value === 'object' && value !== null && !Array.isArray(value) ? value['with'] : undefined;
      let restore = volume;
      if (value === 'alone' || typeof other === 'string') {
        const via = typeof other === 'string' ? readPart(t, other)?.via : undefined;
        const media = stateOf(part.state, 'media')?.value;
        if (
          !isWhatWasAsked('media', value, media ?? null) ||
          (value !== 'alone' && (via === undefined || via.account !== part.via?.account))
        ) {
          const words =
            value === 'alone'
              ? 'I could not confirm the room was still separate.'
              : 'I could not confirm the rooms were still together.';
          step.outcome = { ...end, result: 'no_answer', words };
          return;
        }
        restore = { ...volume, requireGroup: via?.ref ?? null };
      }
      const started = this.#p.house.start(t, [restore], f.cause);
      noteCard(t, cardId, started);
      return started;
    });
    if (next === undefined) return;
    // One place on the card for the two acts. It is the second one's answer that now settles it.
    const [last] = next.steps;
    if (last !== undefined) f.started.steps[index] = last;
    await this.#p.house.ended(next);
  }
  #write(t: Tx, cardId: string, f: Followed): void {
    // Another act of this card has begun meanwhile, or the change that put it there was taken back.
    if (this.#last.get(cardId) !== f) return;
    const space = spaceOf(t, cardId);
    if (space === null) return void this.#last.delete(cardId);
    t.updateCard(cardId, houseCard(t, { ...this.#bodyOf(t, f), space }));
  }
}

function noteCard(t: Tx, cardId: string, started: Started): void {
  const of = t.prepare('UPDATE house_log SET card_id = ? WHERE id = ? AND card_id IS NULL');
  for (const { id } of started.rows) of.run([cardId, id]);
}

const wasSo = (before: readonly HouseBefore[], { part, ability, value }: Target): boolean =>
  before.some((b) => b.part === part && b.ability === ability && isWhatWasAsked(ability, value, b.value));

/** "Louder" ends somewhere, and once it is known where, the card says that. */
function reached(value: Target['value'], part: PartRow, outcome: HouseActOutcome | null): Target['value'] {
  if (stepIn(value) === 0 || outcome?.result !== 'confirmed') return value;
  const now = volumeIn(stateOf(part.state, 'media')?.value);
  return now === undefined ? value : { volume: now };
}
const stepIn = (v: Target['value']): number =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? Number(v['step'] ?? 0) : 0;
/** Whoever asked for more hears why it is not louder. */
function loudOf(
  all: readonly (Pick<Step, 'target' | 'outcome' | 'ceiling' | 'isCut'> & { part: PartRow | null })[],
): string {
  const lines = all.flatMap(({ target, part, outcome, ceiling, isCut }) => {
    if (ceiling === undefined || part === null || (outcome !== null && outcome.result !== 'confirmed'))
      return [];
    const now = volumeIn(stateOf(part.state, 'media')?.value) ?? 0;
    const isAtTop = stepIn(target.value) > 0 && outcome !== null && now >= ceiling.volume;
    return isCut === true || isAtTop ? [asLoudAs(ceiling.volume, ceiling.isNight)] : [];
  });
  return [...new Set(lines)].map((l) => ` ${l}`).join('');
}

/** The space of the talk that a card is in, or null when there is no such card. */
export function spaceOf(r: Reader, cardId: string): string | null {
  const row = r
    .prepare('SELECT t.space FROM cards c JOIN threads t ON t.id = c.thread_id WHERE c.id = ?')
    .get([cardId]);
  return row === undefined ? null : String(row['space']);
}

/** A lamp that is off takes a colour and stays dark, and he would look for the light. */
function darkOf(
  all: readonly { target: Target; part: PartRow | null; outcome: HouseActOutcome | null }[],
  isUndo: boolean,
): string {
  const dark = all.flatMap(({ target: { ability }, part, outcome }) => {
    if (isUndo || part === null || outcome?.result !== 'confirmed') return [];
    if (ability !== 'colour' && ability !== 'white') return [];
    return stateOf(part.state, 'power')?.value === 'off' ? [part] : [];
  });
  return dark.length === 0 ? '' : ` ${isOffNow(together(dark), dark.length)}`;
}

/**
 * What has to be asked to have the parts as they could be seen before, in an order in which nothing lights up on the
 * way: what was off is switched off first and takes the rest in the dark, and what was on gets its light last. Nothing
 * that needs a signature is among it (rule 28).
 */
export function setBack(r: Reader, before: readonly HouseBefore[]) {
  const volumes = new Map<string, Target>();
  const targets = [...new Set(before.map((b) => String(b.part)))].flatMap((id): Target[] => {
    const part = readPart(r, id);
    if (part === null) return [];
    const mine = before.filter((b) => b.part === id);
    const wanted = mine.flatMap(({ ability, value }) =>
      asActs(ability, value).flatMap((v, index): Target[] => {
        if (classOf(part.kind, ability, v, part.limits) === 'guarded') return [];
        const target = { part: id, ability, value: v };
        // When a pause or a change of group comes first, the volume waits for its answer.
        if (ability !== 'media' || index === 0 || volumeIn(v) === undefined) return [target];
        volumes.set(id, target);
        return [];
      }),
    );
    const power = wanted.filter((w) => w.ability === 'power');
    const rest = wanted.filter((w) => w.ability !== 'power');
    const wasOff = power.some((w) => w.value === 'off');
    // The speed of a fan is its switch as well.
    if (part.kind === 'fan') return wasOff || rest.length === 0 ? power : rest;
    const quietly = rest.map((w) =>
      power.length > 0 && LIGHT.includes(w.ability) ? { ...w, quiet: true as const } : w,
    );
    return wasOff ? [...power, ...quietly] : [...quietly, ...power];
  });
  return { targets, volumes };
}

/** The cards of acts that a restart cut off: what is known, and that the rest is not. Nothing unknown is taken back. */
export function mendCards(t: Tx, cut: readonly CutOff[]): void {
  for (const card of new Set(cut.flatMap((c) => c.card ?? []))) {
    const space = spaceOf(t, card);
    if (space === null) continue;
    const at = Math.max(...cut.filter((c) => c.card === card).map((c) => c.at));
    const rows = t
      .prepare('SELECT * FROM house_log WHERE card_id = ? AND at = ? ORDER BY id')
      .all([card, at]);
    const all = rows.flatMap((row) => {
      const part = readPart(t, String(row['part_id']));
      const { ability, asked } = askedIn(row);
      const isCut = cut.some((c) => c.row === Number(row['id']));
      return part === null ? [] : [{ part, ability, value: asked, isCut, result: String(row['result']) }];
    });
    const known = all
      .filter((a) => !a.isCut && a.result === 'confirmed')
      .map((a) => ({ ...a, outcome: { part: a.part.id, result: 'confirmed' as const, at } }));
    const open = [...new Map(all.filter((a) => a.isCut).map((a) => [a.part.id, a.part])).values()];
    const line = [outcomeLine(known), cutOff(together(open))].filter((l) => l !== '').join(' ');
    t.updateCard(card, houseCard(t, { line, parts: [...new Set(all.map((a) => a.part.id))], space }));
  }
}
