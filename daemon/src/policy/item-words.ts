import type { Json } from '@xinu/proto';

const money = (micro: unknown): string =>
  typeof micro === 'number' ? `$${(micro / 1_000_000).toFixed(2)}` : 'an amount that cannot be read';
const named = (slug: string): string => slug.replaceAll(/[-_]/g, ' ');
const list = (v: Json): string =>
  Array.isArray(v)
    ? v
        .filter((x) => typeof x === 'string')
        .map(named)
        .join(', ')
    : '';

const SETTINGS: Readonly<Record<string, string>> = {
  ...{ allow: 'allowed', always_ask: 'always asks you', block: 'never' },
};
const LIMITS: Readonly<Record<string, string>> = {
  day: 'In a day, all together',
  month: 'In a month, all together',
  unattended_day: 'In a day, while you are not there',
};
const MODES: Readonly<Record<string, string>> = {
  read_only: 'only looks things up',
  ask: 'asks before it does something',
  run_everything: 'does things without asking',
};

function said(v: Json): string {
  if (v === true || v === 'allow') return 'yes';
  if (v === false || v === null || v === 'block') return 'no';
  return typeof v === 'string' || typeof v === 'number' ? named(String(v)) : 'set';
}

function setting(key: string, value: Json): string {
  if (key === 'mac_approval_on_host')
    return value === 'allow' ? 'This Mac may approve too' : 'Only your other devices approve';
  if (key.startsWith('skill:')) return `Skill ${named(key.slice('skill:'.length))}: ${said(value)}`;
  const [bot = '', space = '', name = ''] = key.split('/');
  const who = bot === '*' ? 'Every bot' : named(bot);
  const where = space === '*' || space === '' ? '' : ` in ${named(space)}`;
  const answer = typeof value === 'string' ? SETTINGS[value] : undefined;
  return `${who}${where}, ${effectWords(name)}: ${answer ?? said(value)}`;
}

function limit(key: string, value: Json): string {
  const amount = money((value as { ceilingMicro?: unknown } | null)?.ceilingMicro);
  const [kind = '', of = ''] = key.split(':');
  const what =
    LIMITS[key] ??
    { bot_day: `In a day, ${named(of)}`, automation: `In a day, ${named(of.split('/')[1] ?? of)}` }[kind] ??
    'For one piece of work';
  return `${what}: at most ${amount}`;
}

function permission(key: string, value: Json): string {
  const at = key.indexOf('.');
  const [bot, right] = [named(key.slice(0, at)), key.slice(at + 1)];
  if (right === 'mode')
    return `${bot} ${(typeof value === 'string' ? MODES[value] : undefined) ?? said(value)}`;
  if (right === 'spaces') return `${bot} works in ${list(value) || 'no space'}`;
  if (right === 'tools.allow') return `${bot} may use ${list(value) || 'no tool'}`;
  if (right === 'primary') return `${bot} is the bot you talk to first`;
  return `${bot}, ${named(right.replaceAll('.', ' '))}: ${said(value)}`;
}

function provider(key: string, value: Json): string {
  const [space = '', slug = ''] = key.split('/');
  const { trains, models } = (value ?? {}) as { trains?: unknown; models?: unknown };
  const names = Array.isArray(models)
    ? (models as { model?: unknown }[]).flatMap((m) => (typeof m.model === 'string' ? [m.model] : []))
    : [];
  const which = names.length === 0 ? '' : ` (${names.join(', ')})`;
  return `${named(space)} may use ${slug}${which}${trains === 'no' ? '' : '. Nothing private goes there'}`;
}

const KINDS: Readonly<Record<string, (key: string, value: Json) => string>> = {
  ...{ limit, provider_entry: provider, bot_permission: permission, thing_setting: setting },
};

/**
 * A rule in a plain sentence, for a list that somebody reads. What the owner signs is the exact line beside it: this
 * sentence is never signed, and never the only thing that is shown at a signature.
 */
export function itemWords(kind: string, key: string, value: Json): string {
  const words = KINDS[kind]?.(key, value) ?? (typeof value === 'string' ? value : named(key));
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `mail.send`: "mail, send". */
export function effectWords(name: string): string {
  const [tool = '', operation = ''] = name.split('.');
  return operation === '' || operation === '*' ? named(tool) : `${named(tool)}, ${named(operation)}`;
}
