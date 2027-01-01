import type { ModelRef } from '../models/types.ts';
import type { BotModel } from '../prompt/types.ts';
import type { Reader } from '../engine/rows.ts';
import { type BotModels, type Only, type Routing, routingOf } from './bot-file.ts';
import type { Roster } from './roster.ts';

/**
 * The model of each role: the one that the owner wrote into the file of the bot, else the one that the entries of the
 * space give that role, else the one it talks with (R-117). Null: none at all.
 */
export function botModel(file: BotModels, space: BotModel | null): BotModel | null {
  const primary = file.primary ?? space?.primary;
  if (primary === undefined) return null;
  const same = (a: ModelRef, b: ModelRef): boolean =>
    a.provider === b.provider && a.model === b.model && a.profile === b.profile;
  const others = file.fallback.length > 0 ? file.fallback : (space?.fallback ?? []);
  return {
    primary,
    fallback: others.filter((m) => !same(m, primary)),
    background: file.background ?? space?.background ?? primary,
    writing: file.writing ?? space?.writing ?? primary,
  };
}

/** The agent that a bot is kept to with nobody standing in for it. Null: it has the choice, or its stand-ins do. */
function strictlyOf(r: Reader, roster: Pick<Roster, 'find'>, bot: string): Only | null {
  const file = roster.find(r, bot)?.file;
  const { only, elsewhere }: Routing = file == null ? {} : routingOf(file.model);
  return only === undefined || elsewhere === true ? null : only;
}
/**
 * What a bot splits off is its own work, so it does not leave the one agent that the owner keeps it to (R-736): another
 * bot takes a part of it only when that one is kept to the same agent, or to the same model of it.
 */
export function mayTakePart(r: Reader, roster: Pick<Roster, 'find'>, from: string, to: string): boolean {
  const own = from === to ? null : strictlyOf(r, roster, from);
  if (own === null) return true;
  const other = strictlyOf(r, roster, to);
  return (
    other?.profile === own.profile &&
    (own.model === undefined || (other.provider === own.provider && other.model === own.model))
  );
}
