import type { Json, JsonObject, Mode, ModelEffort } from '@xinu/proto';
import { stringify } from 'yaml';
import { XinuError } from '../errors.ts';
import type { ModelRef } from '../models/types.ts';
import { NotPlain, plainDocument } from '../plain-yaml.ts';
import { MODES } from '../policy/settings.ts';
import { type SaidLook, colourIn, shapeIn } from './look.ts';
import { isSlug } from './names.ts';
import type { Rights } from './rights.ts';

/** What `BOT.yaml` says that the owner may change at once: the plain fields. */
export interface BotFile {
  name: string;
  /** Only what the file names. `Roster.look` has the whole of it. */
  look?: SaidLook;
  /** One line on what this bot is for. It stands in the space index of every bot of the space. */
  role: string;
  model: BotModels;
  archived: boolean;
  /** The slug of the voice in which it talks with the owner. */
  voice: string;
  voices: VoiceOverride[];
  /** The most with which something of this bot that nobody asked for may arrive. It only ever lowers (R-437). */
  attention?: { most: Attention };
}
export type Attention = 'row' | 'card' | 'notify';
/** The roles for which a bot can have a model of its own (R-148). `primary` is the one it talks with. */
export const MODEL_ROLES = ['primary', 'background', 'writing', 'vision'] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];
/** The one sign-in of the owner's that a bot is kept to, or one model of it (R-736). */
export interface Only {
  profile: string;
  provider?: string;
  model?: string;
}
/** Which agent a bot works with, whatever is chosen for its roles. */
export interface Routing {
  only?: Only;
  /** The owner lets others stand in while that one cannot answer. Without it nobody does. */
  elsewhere?: true;
  /** Small work goes to a small model, and hard work to the one that the bot talks with. */
  efficient?: true;
}
export interface BotModels extends Routing {
  primary?: ModelRef;
  background?: ModelRef;
  writing?: ModelRef;
  /** For what holds a picture. */
  vision?: ModelRef;
  /** What follows `primary`, in order. */
  fallback: ModelRef[];
  /** What follows the first model of each other role. In the file the role then has a list. */
  then?: Partial<Record<Exclude<ModelRole, 'primary'>, ModelRef[]>>;
  /** The roles whose models take turns by the room they have, and how much of a limit is kept free, in percent. */
  balanced?: Partial<Record<ModelRole, number>>;
  effort?: Partial<Record<ModelRole, ModelEffort>>;
  /** The roles for which the daemon chooses by the task (R-563). The file says `automatic` in the place of a model. */
  automatic?: ModelRole[];
}
/** A role of a bot, whole. */
export interface OwnChoice {
  refs: ModelRef[];
  /** Null: in the order in which they stand. */
  balanced: number | null;
  effort?: ModelEffort;
  /** Then it names no model. */
  automatic?: true;
}
export interface VoiceOverride {
  space: string;
  channel: string;
  audience: string;
  voice: string;
}
/** What the file claims of rights. Only the policy says what the bot has; the file is a copy to read. */
export interface ReadBot {
  file: BotFile;
  says: Rights;
}

export const DEFAULT_VOICE = 'owner-chat';
const ATTENTION = /^(?:row|card|notify)$/;
export const MAX_NAME = 40;
const MAX_ROLE = 100;
const MAX_LIST = 100;

/** Reads one value and refuses what does not fit, by the name of the field. */
class Fields {
  readonly #of: JsonObject;
  readonly #path: string;
  readonly #known: ReadonlySet<string>;

  constructor(of: unknown, path: string, known: readonly string[]) {
    if (typeof of !== 'object' || of === null || Array.isArray(of))
      wrong(path || 'the file', 'is no list of names');
    this.#of = of as JsonObject;
    this.#path = path;
    this.#known = new Set(known);
    for (const key of Object.keys(this.#of))
      if (!this.#known.has(key)) wrong(this.name(shortened(key)), 'is not known here');
  }

  name = (key: string): string => (this.#path === '' ? key : `${this.#path}.${key}`);
  says = (key: string, word: string): boolean => this.#of[key] === word;
  /** A field that stands there without a value counts as missing. */
  has = (key: string): boolean => this.#of[key] !== undefined && this.#of[key] !== null;

  text(key: string, form: RegExp | number, byDefault?: string): string {
    if (!this.has(key) && byDefault !== undefined) return byDefault;
    const v = this.#of[key];
    if (typeof v !== 'string' || !(typeof form === 'number' ? isLine(v, form) : form.test(v)))
      return wrong(
        this.name(key),
        typeof form === 'number' ? `is one line of 1 to ${form} characters` : 'has another form',
      );
    return v;
  }
  flag(key: string): boolean {
    const v = this.#of[key] ?? false;
    return typeof v === 'boolean' ? v : wrong(this.name(key), 'is true or false');
  }
  list<T>(key: string, max: number, read: (v: unknown, name: string) => T): T[] {
    const v = this.#of[key] ?? [];
    if (!Array.isArray(v) || v.length > max) return wrong(this.name(key), `is a list of at most ${max}`);
    const found = v.map((x, i) => read(x, `${this.name(key)}[${i}]`));
    if (new Set(found.map((x) => JSON.stringify(x))).size < found.length)
      return wrong(this.name(key), 'names something twice');
    return found;
  }
  oneOrMore<T>(key: string, max: number, read: (v: unknown, name: string) => T): T[] {
    if (!Array.isArray(this.#of[key])) return [read(this.#of[key], this.name(key))];
    const all = this.list(key, max, read);
    return all.length > 0 ? all : wrong(this.name(key), 'names nothing');
  }
  percent(key: string): number {
    const v = this.#of[key];
    return Number.isInteger(v) && (v as number) >= 0 && (v as number) < 100
      ? (v as number)
      : wrong(this.name(key), 'is a whole number below 100');
  }
  below(key: string, known: readonly string[]): Fields {
    return new Fields(this.#of[key] ?? {}, this.name(key), known);
  }
}
const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};
/** What somebody wrote in the place of a name is not repeated whole. */
const shortened = (key: string): string => (/^[\w.-]{1,40}$/.test(key) ? key : 'a name');
export const isLine = (v: string, max: number): boolean =>
  v !== '' && v === v.trim() && !/\p{C}/u.test(v) && [...v].length <= max;

const slugAt = (v: unknown, name: string): string => (isSlug(v) ? v : wrong(name, 'is no short name'));
/** `provider/model`, and behind a `#` the sign-in, where one is meant. */
const MODEL = /^([a-z0-9][a-z0-9-]{0,63})\/(\S{1,200}?)(?:#(acc_[0-9A-HJKMNP-TV-Z]{26}))?$/;
function modelAt(v: unknown, name: string): ModelRef {
  const [, provider, model, profile] = (typeof v === 'string' && MODEL.exec(v)) || [];
  return provider === undefined || model === undefined
    ? wrong(name, 'is no provider/model')
    : { provider, model, ...(profile === undefined ? {} : { profile }) };
}
const modelText = (m: ModelRef): string =>
  `${m.provider}/${m.model}${m.profile === undefined ? '' : `#${m.profile}`}`;
const ONLY = /^(?:([a-z0-9][a-z0-9-]{0,63})\/(\S{1,200}?)#)?(acc_[0-9A-HJKMNP-TV-Z]{26})$/;
function onlyAt(v: unknown, name: string): Only {
  const [, provider, model, profile] = (typeof v === 'string' && ONLY.exec(v)) || [];
  if (profile === undefined) return wrong(name, 'is no sign-in, and no model of one');
  return { profile, ...(provider === undefined || model === undefined ? {} : { provider, model }) };
}
const onlyText = ({ profile, provider, model }: Only): string =>
  provider === undefined || model === undefined ? profile : `${provider}/${model}#${profile}`;
const ROUTING = ['only', 'elsewhere', 'efficient'] as const;
function routingIn(f: Fields): Routing {
  const routing: Routing = {
    ...(f.has('only') ? { only: onlyAt(f.text('only', /^/), f.name('only')) } : {}),
    ...(f.flag('elsewhere') ? { elsewhere: true } : {}),
    ...(f.flag('efficient') ? { efficient: true } : {}),
  };
  return routing.elsewhere === true && routing.only === undefined
    ? wrong(f.name('elsewhere'), 'says something only of a bot that is kept to a sign-in')
    : routing;
}
/** What the file says of it, and nothing of the models of its roles. */
export const routingOf = ({ only, elsewhere, efficient }: Routing): Routing => ({
  ...(only === undefined ? {} : { only }),
  ...(elsewhere === true ? { elsewhere } : {}),
  ...(efficient === true ? { efficient } : {}),
});
/** The fields of `model` that say it; null takes one away. */
export const routingFields = ({
  only,
  elsewhere,
  efficient,
}: Routing): Record<(typeof ROUTING)[number], Json> => ({
  only: only === undefined ? null : onlyText(only),
  elsewhere: elsewhere ?? null,
  efficient: efficient ?? null,
});
const MAX_MODELS = 10;
const AUTOMATIC = 'automatic';
/** The part `model` of the file. */
function modelsIn(f: Fields): BotModels {
  const automatic = MODEL_ROLES.filter((role) => f.says(role, AUTOMATIC));
  const named = MODEL_ROLES.filter((role) => f.has(role) && !automatic.includes(role));
  const roles = named.filter((role) => role !== 'primary');
  const lists = roles.map((role) => [role, f.oneOrMore(role, MAX_MODELS, modelAt)] as const);
  const longer = lists.filter(([, refs]) => refs.length > 1);
  const balanced = f.below('balanced', MODEL_ROLES);
  const shares = MODEL_ROLES.filter((role) => balanced.has(role));
  const effort = f.below('effort', MODEL_ROLES);
  const levels = MODEL_ROLES.filter((role) => effort.has(role)).map(
    (role) => [role, effort.text(role, /^(low|medium|high|xhigh|max)$/) as ModelEffort] as const,
  );
  return {
    ...(named.includes('primary') ? { primary: modelAt(f.text('primary', /^/), f.name('primary')) } : {}),
    ...Object.fromEntries(lists.map(([role, [first]]) => [role, first])),
    fallback: f.list('fallback', MAX_MODELS, modelAt),
    ...(longer.length === 0
      ? {}
      : { then: Object.fromEntries(longer.map(([role, [, ...rest]]) => [role, rest])) }),
    ...(shares.length === 0
      ? {}
      : { balanced: Object.fromEntries(shares.map((role) => [role, balanced.percent(role)])) }),
    ...(levels.length === 0 ? {} : { effort: Object.fromEntries(levels) }),
    ...(automatic.length === 0 ? {} : { automatic }),
    ...routingIn(f),
  };
}
/** What a bot has of its own for a role. Null: nothing, so what is wider counts. */
export function ownModels(m: BotModels, role: ModelRole): OwnChoice | null {
  if (m.automatic?.includes(role) === true) return { refs: [], balanced: null, automatic: true };
  const first = m[role];
  if (first === undefined) return null;
  const rest = role === 'primary' ? m.fallback : (m.then?.[role] ?? []);
  const effort = m.effort?.[role];
  return {
    refs: [first, ...rest],
    balanced: m.balanced?.[role] ?? null,
    ...(effort === undefined ? {} : { effort }),
  };
}
const TOOL = /^(?:[a-z][a-z0-9_]{0,63}(?:\.[a-z][a-z0-9_]{0,63})?|mcp:[a-z0-9][a-z0-9-]{0,63})$/;
export const isToolName = (v: unknown): v is string => typeof v === 'string' && TOOL.test(v);
const toolAt = (v: unknown, name: string): string =>
  isToolName(v) ? v : wrong(name, 'is no name of a tool');

/** A name that the design does not have is no fault of the file: the bot then looks as its short name says. */
function lookIn(f: Fields): SaidLook {
  const shape = f.has('shape') ? shapeIn(f.text('shape', MAX_NAME)) : undefined;
  const colour = f.has('colour') ? colourIn(f.text('colour', MAX_NAME)) : undefined;
  return {
    ...(shape === undefined ? {} : { shape }),
    ...(colour === undefined ? {} : { colour }),
    ...(f.has('picture') ? { picture: f.text('picture', /^[0-9a-f]{64}$/) } : {}),
  };
}

const KEYS = [
  ...['name', 'look', 'role', 'spaces', 'primary', 'archived', 'model', 'mode', 'tools', 'voice'],
  ...['voices', 'peers_readable', 'attention'],
];

/** Throws `invalid_argument` with the name of the field. */
export function readBot(text: string): ReadBot {
  const f = new Fields(plainIn(text), '', KEYS);
  const model = f.below('model', [...MODEL_ROLES, 'fallback', 'balanced', 'effort', ...ROUTING]);
  const tools = f.below('tools', ['allow', 'pinned']);
  const attention = f.below('attention', ['most']);
  const mode = f.text('mode', /^/, 'ask');
  return {
    file: {
      name: f.text('name', MAX_NAME),
      ...(f.has('look') ? { look: lookIn(f.below('look', ['shape', 'colour', 'picture'])) } : {}),
      role: f.text('role', MAX_ROLE, ''),
      model: modelsIn(model),
      archived: f.flag('archived'),
      voice: f
        .below('voice', ['conversation'])
        .text('conversation', /^[a-z0-9][a-z0-9-]{0,63}$/, DEFAULT_VOICE),
      voices: f.list('voices', MAX_LIST, (v, name) => {
        const o = new Fields(v, name, ['space', 'channel', 'audience', 'voice']);
        const slug = (key: string): string => o.text(key, /^[a-z0-9_][a-z0-9_-]{0,63}$/);
        return {
          space: slug('space'),
          channel: o.text('channel', /^(?:[a-z0-9_][a-z0-9_-]{0,63}|\*)$/),
          audience: slug('audience'),
          voice: slug('voice'),
        };
      }),
      ...(attention.has('most')
        ? { attention: { most: attention.text('most', ATTENTION) as Attention } }
        : {}),
    },
    says: {
      spaces: f.list('spaces', MAX_LIST, slugAt),
      primary: f.flag('primary'),
      mode: (MODES as readonly string[]).includes(mode)
        ? (mode as Mode)
        : wrong('mode', `is ${MODES.join(', ')}`),
      allow: tools.has('allow') ? tools.list('allow', MAX_LIST, toolAt) : null,
      pinned: tools.list('pinned', 2, toolAt),
      peers: f.list('peers_readable', MAX_LIST, slugAt),
    },
  };
}
function plainIn(text: string): unknown {
  try {
    return plainDocument(text).doc.toJS();
  } catch (e) {
    if (e instanceof NotPlain)
      throw new XinuError('invalid_argument', e.message, { field: 'text', line: e.line });
    throw e;
  }
}

/** Whether a file says that its bot is put away. It reads nothing else, as a newer build may have more in it. */
export const saysArchived = (text: string): boolean =>
  (plainIn(text) as { archived?: unknown } | null)?.archived === true;

/** The file of a new bot. What stands at its default is left out, so that a later default counts. */
export function writeBot(file: Omit<Partial<BotFile>, 'name'> & { name: string }, rights: Rights): string {
  const { name, look, role = '', model, voice = DEFAULT_VOICE, voices = [], attention } = file;
  const models = model ?? { fallback: [] };
  const roles = MODEL_ROLES.flatMap((role) =>
    Object.entries(modelFields(role, ownModels(models, role))),
  ).filter(([, v]) => v !== null);
  if (models.primary === undefined && models.fallback.length > 0)
    roles.push(['fallback', models.fallback.map(modelText)]);
  if (models.balanced !== undefined) roles.push(['balanced', { ...models.balanced }]);
  if (models.effort !== undefined) roles.push(['effort', { ...models.effort }]);
  roles.push(...Object.entries(routingFields(models)).filter(([, v]) => v !== null));
  return withRights(
    stringify({
      name,
      ...(look === undefined ? {} : { look }),
      ...(role === '' ? {} : { role }),
      ...(roles.length === 0 ? {} : { model: Object.fromEntries(roles) }),
      ...(voice === DEFAULT_VOICE ? {} : { voice: { conversation: voice } }),
      ...(voices.length === 0 ? {} : { voices }),
      ...(attention === undefined ? {} : { attention }),
    }),
    { rights, archived: false },
  );
}

/** The text with this picture, or with none. Every other line of it stays. */
export function withPicture(text: string, sha: string | null): string {
  const { file } = readBot(text);
  if ((file.look?.picture ?? null) === sha) return text;
  const { doc } = plainDocument(text);
  if (sha !== null) doc.setIn(['look', 'picture'], sha);
  else if (Object.keys(file.look ?? {}).length > 1) doc.deleteIn(['look', 'picture']);
  else doc.deleteIn(['look']);
  return doc.toString({ lineWidth: 0 });
}

/** The fields of `model` that say this of a role; null takes one away. */
export function modelFields(role: ModelRole, choice: OwnChoice | null): Record<string, Json> {
  const texts = choice?.automatic === true ? [AUTOMATIC] : (choice?.refs.map(modelText) ?? []);
  const [first = null, ...rest] = texts;
  if (role === 'primary') return { primary: first, fallback: rest.length === 0 ? null : rest };
  return { [role]: rest.length === 0 ? first : texts };
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** The text with the rights that are in force. Every other byte of it stays when they stand there already. */
export function withRights(text: string, o: { rights: Rights; archived: boolean }): string {
  const { file, says } = readBot(text);
  const { rights } = o;
  const { doc } = plainDocument(text);
  let isChanged = false;
  const set = (path: string[], now: unknown, wanted: unknown, isDefault: boolean): void => {
    if (same(now, wanted)) return;
    isChanged = true;
    if (isDefault) doc.deleteIn(path);
    else doc.setIn(path, doc.createNode(wanted));
  };
  set(['spaces'], says.spaces, rights.spaces, false);
  set(['primary'], says.primary, rights.primary, !rights.primary);
  set(['archived'], file.archived, o.archived, !o.archived);
  set(['mode'], says.mode, rights.mode, rights.mode === 'ask');
  set(['tools', 'allow'], says.allow, rights.allow, rights.allow === null);
  set(['tools', 'pinned'], says.pinned, rights.pinned, rights.pinned.length === 0);
  set(['peers_readable'], says.peers, rights.peers, rights.peers.length === 0);
  return isChanged ? doc.toString({ lineWidth: 0 }) : text;
}
