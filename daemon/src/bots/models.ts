import type { ModelRef } from '../models/types.ts';
import type { BotModel } from '../prompt/types.ts';
import type { BotModels } from './bot-file.ts';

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
