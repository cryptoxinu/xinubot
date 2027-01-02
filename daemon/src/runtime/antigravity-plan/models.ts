/**
 * The models of the plan, as the program itself lists them (`models`, version 1.6.4): one line for each, with its id, a
 * tab and its name. It has a model of its own for every level of effort, whose id ends with that level. The owner chooses
 * the model and optionally the level, so those of one model are one here.
 */
import type { PlanModel } from '../../models/plan-door.ts';
import { EFFORTS, type Effort } from '../../models/types.ts';

const MOST = 60;
const LINE = /^([a-z0-9][a-z0-9._-]{0,63})\t(.{1,200})$/;
/**
 * Google's own alone. For those of other makers the plan wants the owner's words to be kept and used (the terms, read
 * 2026-12-28), and that is what the owner has said is off.
 */
const GOOGLES = /^gemini-/;
/** For work that is worth a plan. A model without it is asked at the highest that it has. */
const LEVEL = 'high';

interface Listed {
  id: string;
  name: string;
  efforts: PlanModel['efforts'];
}

export function modelsIn(said: string): PlanModel[] {
  const found = new Map<string, Listed>();
  for (const line of said.split(/\r?\n/)) {
    const [, full = '', title = ''] = LINE.exec(line) ?? [];
    if (!GOOGLES.test(full)) continue;
    const { id, effort } = apart(full);
    const one = found.get(id) ?? { id, name: plain(title), efforts: [] };
    if (effort !== null) {
      one.efforts = EFFORTS.filter((e) => e === effort || one.efforts.includes(e));
      // The name ends with the level too, in brackets.
      one.name = one.name.replace(/ \([^()]*\)$/, '');
    }
    found.set(id, one);
  }
  // No model of this plan is said to see pictures, so another one describes them to it.
  return [...found.values()].slice(0, MOST).map((m) => ({ ...m, takesImages: false }));
}

/** How the program calls a model that the owner has chosen. */
export function programName(id: string, listed: readonly PlanModel[], wanted: Effort = LEVEL): string {
  const efforts = listed.find((m) => m.id === id)?.efforts ?? [];
  const level = efforts.find((e) => e === wanted) ?? efforts.at(-1);
  return level === undefined ? id : `${id}-${level}`;
}

function apart(full: string): { id: string; effort: PlanModel['efforts'][number] | null } {
  const effort = EFFORTS.find((e) => full.endsWith(`-${e}`)) ?? null;
  return { id: effort === null ? full : full.slice(0, -effort.length - 1), effort };
}

/** Text from outside, for one line of a page. */
const plain = (text: string): string =>
  text
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, 80);
