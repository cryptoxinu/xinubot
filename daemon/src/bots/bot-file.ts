import type { JsonObject, Mode } from '@xinu/proto';
import { stringify } from 'yaml';
import { XinuError } from '../errors.ts';
import type { ModelRef } from '../models/types.ts';
import { NotPlain, plainDocument } from '../plain-yaml.ts';
import { MODES } from '../policy/settings.ts';
import { isSlug } from './names.ts';
import type { Rights } from './rights.ts';

/** What `BOT.yaml` says that the owner may change at once: the plain fields. */
export interface BotFile {
  name: string;
  look?: Look;
  avatar?: Look | { picture: string };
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
export interface Look {
  colour: string;
  symbol: string;
}
export interface BotModels {
  primary?: ModelRef;
  background?: ModelRef;
  writing?: ModelRef;
  fallback: ModelRef[];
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
const MAX_NAME = 40;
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
const MODEL = /^([a-z0-9][a-z0-9-]{0,63})\/(\S{1,200})$/;
function modelAt(v: unknown, name: string): ModelRef {
  const [, provider, model] = (typeof v === 'string' && MODEL.exec(v)) || [];
  return provider === undefined || model === undefined
    ? wrong(name, 'is no provider/model')
    : { provider, model };
}
const TOOL = /^(?:[a-z][a-z0-9_]{0,63}(?:\.[a-z][a-z0-9_]{0,63})?|mcp:[a-z0-9][a-z0-9-]{0,63})$/;
export const isToolName = (v: unknown): v is string => typeof v === 'string' && TOOL.test(v);
const toolAt = (v: unknown, name: string): string =>
  isToolName(v) ? v : wrong(name, 'is no name of a tool');

function lookIn(f: Fields): Look {
  return {
    colour: f.text('colour', /^#[0-9a-f]{6}$/i),
    symbol: f.text('symbol', /^[a-z0-9][a-z0-9.]{0,63}$/),
  };
}

const KEYS = [
  ...['name', 'look', 'avatar', 'role', 'spaces', 'primary', 'archived', 'model', 'mode', 'tools', 'voice'],
  ...['voices', 'peers_readable', 'attention'],
];

/** Throws `invalid_argument` with the name of the field. */
export function readBot(text: string): ReadBot {
  const f = new Fields(plainIn(text), '', KEYS);
  const model = f.below('model', ['primary', 'background', 'writing', 'fallback']);
  const roles = (['primary', 'background', 'writing'] as const).filter((role) => model.has(role));
  const tools = f.below('tools', ['allow', 'pinned']);
  const avatar = f.has('avatar') ? f.below('avatar', ['symbol', 'colour', 'picture']) : null;
  const picture = avatar?.has('picture') === true;
  if (picture && (avatar.has('symbol') || avatar.has('colour')))
    wrong('avatar', 'is a picture, or a symbol with its colour');
  const attention = f.below('attention', ['most']);
  const mode = f.text('mode', /^/, 'ask');
  return {
    file: {
      name: f.text('name', MAX_NAME),
      ...(f.has('look') ? { look: lookIn(f.below('look', ['colour', 'symbol'])) } : {}),
      ...(avatar === null
        ? {}
        : { avatar: picture ? { picture: avatar.text('picture', /^[0-9a-f]{64}$/) } : lookIn(avatar) }),
      role: f.text('role', MAX_ROLE, ''),
      model: {
        ...Object.fromEntries(roles.map((role) => [role, modelAt(model.text(role, /^/), model.name(role))])),
        fallback: model.list('fallback', 10, modelAt),
      },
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

/** The file of a new bot. What stands at its default is left out, so that a later default counts. */
export function writeBot(file: Omit<Partial<BotFile>, 'name'> & { name: string }, rights: Rights): string {
  const { name, look, avatar, role = '', model, voice = DEFAULT_VOICE, voices = [], attention } = file;
  const ref = (m: ModelRef): string => `${m.provider}/${m.model}`;
  const { fallback = [], ...named } = model ?? {};
  const roles = Object.entries(named).map(([role, m]): [string, string | string[]] => [role, ref(m)]);
  if (fallback.length > 0) roles.push(['fallback', fallback.map(ref)]);
  return withRights(
    stringify({
      name,
      ...(look === undefined ? {} : { look }),
      ...(avatar === undefined ? {} : { avatar }),
      ...(role === '' ? {} : { role }),
      ...(roles.length === 0 ? {} : { model: Object.fromEntries(roles) }),
      ...(voice === DEFAULT_VOICE ? {} : { voice: { conversation: voice } }),
      ...(voices.length === 0 ? {} : { voices }),
      ...(attention === undefined ? {} : { attention }),
    }),
    { rights, archived: false },
  );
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
