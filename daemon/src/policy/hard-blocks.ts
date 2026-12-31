import { BlockList, isIP } from 'node:net';
import { userInfo } from 'node:os';
import { posix } from 'node:path';
import type { Json, JsonObject, Subject } from '@xinu/proto';
import { folded, kindsOf } from '../tools/paths/sensitive.ts';
import type { Case } from './case.ts';
import type { JudgedPath } from './types.ts';
import {
  CONTROL_SITES,
  DESTRUCTIVE_CHORDS,
  GUARDED_FILE,
  GUARDED_PANES,
  GUARDED_PATHS,
  HOME_NETWORKS,
  OWN_APPS,
  OWN_APP_NAMES,
  PASSWORD_MANAGERS,
  PRIVATE_NAMES,
  PRIVATE_NETWORKS,
  REPOSITORY_HOSTS,
  SECRET_FIELDS,
  SYSTEM_SETTINGS,
} from './hard-blocks.data.ts';
import { isPurchase as isPurchaseTool } from './registries.ts';

/** Fields that hold words for a reader. They say nothing about where an action goes. */
const WORDS = new Set([
  'content',
  'text',
  'body',
  'old',
  'new',
  'diff',
  'message',
  'title',
  'subject',
  'query',
]);
const FIELD_KEYS = new Set(['field', 'inputtype', 'autocomplete', 'role', 'fieldtype']);
const CHORD_KEYS = new Set(['key', 'keys', 'chord', 'shortcut']);
/** Fields that say where in System Settings something is. The name of a button does not. */
const PANE_KEYS = new Set(['pane', 'window', 'url', 'anchor', 'section']);
const PANE_WORDS = new Set([...PANE_KEYS, 'control', 'title']);

/**
 * The names of the hard blocks that this action meets. All of them: an order can turn some into a question (R-711), and
 * that must not hide another one behind the first.
 */
export const hardBlocks = (c: Case, dataRoot: string): string[] => [...new Set(blocksOf(c, dataRoot))];

/** A device in the owner's home that a page may be opened from (R-732): the name or number in the address, and where it is. */
export interface HomeDevice extends JsonObject {
  host: string;
  address: string;
  port: number;
}
const homeNumbers = new BlockList();
for (const [net, prefix] of HOME_NETWORKS) homeNumbers.addSubnet(net, prefix, 'ipv4');
/** A number that homes give their devices. Whether one is there beside this Mac the way out says, before each connection. */
export const isHomeNumber = (address: string): boolean =>
  isIP(address) === 4 && homeNumbers.check(address, 'ipv4');

/** The device that an act of the browser is at, as code found it. No other tool can reach one, and none is believed. */
export function homeDeviceOf({ tool, target }: Pick<Case['a'], 'tool' | 'target'>): HomeDevice | null {
  const { home } = target;
  if (tool !== 'browser' || !isRecord(home)) return null;
  const { host, address, port } = home;
  const isWhole = typeof host === 'string' && typeof address === 'string' && typeof port === 'number';
  return isWhole && isHomeNumber(address) ? { host, address, port } : null;
}
/** Whether this address is of that device, at that very port. */
export function isAtDevice(url: URL, { host, port }: HomeDevice): boolean {
  const usual = url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80;
  const name = url.hostname.toLowerCase().replace(/\.$/, '');
  return name === host && (url.port === '' ? usual : Number(url.port)) === port;
}
/** What "always" on its sheet names: the number and the port, so a name that leads elsewhere later is asked about anew. */
export function siteOfDevice(target: JsonObject): Subject[] {
  const home = homeDeviceOf({ tool: 'browser', target });
  const scheme = typeof target['url'] === 'string' ? URL.parse(target['url'])?.protocol : undefined;
  if (home === null || (scheme !== 'http:' && scheme !== 'https:')) return [];
  return [{ kind: 'site', origin: `${scheme}//${home.address}:${home.port}` }];
}

export const isPurchase = ({ risks, reach }: Case['a']): boolean =>
  risks.includes('purchase') || reach === 'money';

function* blocksOf(c: Case, dataRoot: string): Generator<string> {
  const { a } = c;
  if (isPurchase(a) && !(isPurchaseTool(c.where) && a.pays !== undefined)) yield 'purchase';
  if (a.risks.includes('sign')) yield 'sign';
  if (a.risks.includes('password_change')) yield 'password_change';
  yield* appBlocks(a.apps ?? []);
  yield* appBlocks(textsAt(a.target, new Set(['app', 'bundleid'])));
  if (a.subject?.kind === 'app') yield* appBlocks([a.subject.bundleId]);
  const home = homeDeviceOf(a);
  if (home !== null && a.operation === 'open') yield 'home_device';
  if (a.address !== undefined) yield* addressBlocks(a.address.url, { strict: true, home });
  // A send goes through its connector: its target names people, and its text is for them.
  if (c.send !== null) return;

  const remote = a.tool.startsWith('mcp:');
  const o = { root: dataRoot, runId: a.runId };
  for (const path of a.paths ?? []) yield* judgedBlocks(path, o);
  const aims = [...walk(a.target)];
  const texts = [...aims, ...walk(jsonOf(a.payload))];
  for (const [n, { key, value }] of texts.entries()) {
    if (FIELD_KEYS.has(key) && SECRET_FIELDS.test(value.trim())) yield 'secret_field';
    if (CHORD_KEYS.has(key) && isDestructive(value)) yield 'key_chord';
    if (WORDS.has(key)) continue;
    if (/^\s*[a-z][a-z0-9+.-]*:/i.test(value)) yield* addressBlocks(value.trim(), { strict: false, home });
    // The target of a file tool holds paths alone, and the guard has judged them. Any other text can be a command.
    const isJudged = a.paths !== undefined && n < aims.length;
    if (!remote && !isJudged) yield* pathBlocks(value, o);
  }
  if (isSecure(a.target) || isSecure(jsonOf(a.payload))) yield 'secret_field';
  for (const keys of chordLists(a.target)) if (isDestructive(keys.join('+'))) yield 'key_chord';
  if (touchesSettings(c) && !namesOpenPane(texts)) yield 'privacy_pane';
}

function* appBlocks(apps: readonly string[]): Generator<string> {
  for (const given of apps) {
    const app = given.trim().toLowerCase();
    if (app === OWN_APPS || app.startsWith(`${OWN_APPS}.`) || OWN_APP_NAMES.includes(app)) yield 'own_app';
    if (PASSWORD_MANAGERS.some((p) => app === p || app.startsWith(`${p}.`) || app.startsWith(`${p}-`)))
      yield 'password_manager';
  }
}

const touchesSettings = (c: Case): boolean =>
  c.a.effect !== 'read' &&
  [...(c.a.apps ?? []), ...textsAt(c.a.target, new Set(['app', 'bundleid']))].some((x) =>
    x.toLowerCase().startsWith(SYSTEM_SETTINGS),
  );
/** True only when the action says where in System Settings it is, and that is no guarded pane. */
function namesOpenPane(texts: readonly { key: string; value: string }[]): boolean {
  const isGuarded = texts.some((t) => PANE_WORDS.has(t.key) && GUARDED_PANES.test(t.value));
  return !isGuarded && texts.some((t) => PANE_KEYS.has(t.key) && t.value.trim() !== '');
}

/** One list for each kind of address: in a common one the range of IPv4 inside IPv6 would hold every IPv4 address. */
const networks = { ipv4: new BlockList(), ipv6: new BlockList() };
for (const [net, prefix, family] of PRIVATE_NETWORKS) networks[family].addSubnet(net, prefix, family);

export function isPrivateHost(name: string): boolean {
  const host = name
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  const family = isIP(host);
  if (family === 4) return networks.ipv4.check(host, 'ipv4');
  if (family === 6) return networks.ipv6.check(host, 'ipv6');
  // A name with an empty part is none of the public ones.
  return !host.includes('.') || host.split('.').includes('') || PRIVATE_NAMES.test(host);
}

/**
 * `strict`: this is where the action goes, so an address that cannot be read or is of another kind is blocked too. `home`:
 * the one device at home that it is at.
 */
function* addressBlocks(
  text: string,
  { strict, home }: { strict: boolean; home: HomeDevice | null },
): Generator<string> {
  const url = URL.parse(text);
  if (url === null) {
    if (strict) yield 'address';
    return;
  }
  if (url.protocol === 'x-apple.systempreferences:' && GUARDED_PANES.test(decoded(text)))
    yield 'privacy_pane';
  if (url.protocol === 'file:' && !strict) return;
  if (!/^(?:https?|wss?):$/.test(url.protocol)) {
    if (strict) yield 'address';
    return;
  }
  const isInside = url.hostname === '' || isPrivateHost(url.hostname);
  if (isInside && (home === null || !isAtDevice(url, home))) yield 'private_address';
  if (url.username !== '' || url.password !== '') yield 'address';
  if (isControlSite(url)) yield 'control_site';
}

export function isControlSite(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  const path = posix.normalize(decoded(url.pathname)).toLowerCase();
  for (const site of CONTROL_SITES) {
    if (host !== site.host && !host.endsWith(`.${site.host}`)) continue;
    if (site.path === undefined || site.path.some((p) => path === p || path.startsWith(`${p}/`))) return true;
  }
  return Object.entries(REPOSITORY_HOSTS).some(
    ([name, control]) => (host === name || host === `www.${name}`) && control.test(path),
  );
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The account's own. `HOME` of the daemon lies in the data folder, which would block every path under `~`. */
function homeOfAccount(): string {
  try {
    return userInfo().homedir;
  } catch {
    // In the walls of a try-out no service names it. What lies below it is known by the rest of its path all the same.
    return '/~';
  }
}

/**
 * A path that the guard of the file tools has judged. It is a name on the disk: `%2e%2e` in it is a folder of that name and
 * leads nowhere up, so nothing is decoded or taken out of it.
 */
function* judgedBlocks(
  { path, isGuarded }: JudgedPath,
  o: { root: string; runId: string },
): Generator<string> {
  const text = folded(path);
  if (dataBlock(text, o)) yield 'data_folder';
  const kinds = kindsOf(path);
  yield* kinds;
  if ((isGuarded && kinds.length === 0) || text.endsWith('.sb')) yield 'sensitive_path';
}

/** Looks for guarded paths in a path, and in a command line that holds some. */
function* pathBlocks(value: string, o: { root: string; runId: string }): Generator<string> {
  const home = homeOfAccount();
  const plain = decoded(value.replace(/^file:\/\/(?:localhost)?/i, ''))
    .normalize('NFC')
    .replaceAll(/\\(.)/g, '$1')
    .replaceAll(/["']/g, '')
    .replaceAll(/(^|[\s=:,;(])~(?=\/|$)/g, `$1${home}`)
    .replaceAll(/\$(?:HOME\b|\{HOME\})/g, home)
    .replaceAll(/\/(?:\.?\/)+/g, '/');
  // As the guard of the file tools compares: the same letters, and every folder on the way and not the last name alone.
  const text = folded(undotted(plain));
  if (dataBlock(text, o)) yield 'data_folder';
  for (const [name, list] of Object.entries(GUARDED_PATHS)) if (list.some((p) => holds(text, p))) yield name;
  if (/\.sb$/.test(text) || text.split(/[\s;|&<>()/]+/).some((part) => GUARDED_FILE.test(part)))
    yield 'sensitive_path';
}

/** Takes `folder/..` out, wherever it stands in the text. */
function undotted(text: string): string {
  for (let now = text; ;) {
    const next = now.replace(/\/(?!\.\.(?:\/|\s|$))[^/\s]+\/\.\.(?=\/|\s|$)/, '');
    if (next === now) return now;
    now = next;
  }
}

/** `segments` between two borders of a path, so that `.ssh` is found in `/a/.ssh/b` and not in `/a/my.sshfile`. */
function holds(text: string, segments: string): boolean {
  for (let at = text.indexOf(segments); at !== -1; at = text.indexOf(segments, at + 1)) {
    const before = at === 0 ? '/' : (text[at - 1] ?? '');
    const after = text[at + segments.length] ?? '/';
    // A bundle id goes on with a dot.
    if (
      /[/\s=:(<>;|&]/.test(before) &&
      (/[/\s;|&)<>*]/.test(after) || (segments.includes('xinubot') && after === '.'))
    )
      return true;
  }
  return false;
}

/** The data folder, but for the run's own workspace. */
function dataBlock(text: string, o: { root: string; runId: string }): boolean {
  const root = folded(o.root).replace(/\/$/, '');
  const names = [root, root.replace(/^\/private\//, '/'), 'library/application support/xinubot'];
  const own = `/workspaces/${o.runId.toLowerCase()}/`;
  return names.some((name) => {
    for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
      const rest = text.slice(at + name.length);
      if (/^[a-z0-9_.-]/.test(rest)) continue;
      const inside = `${/^[^\s;|&<>()]*/.exec(rest)?.[0] ?? ''}/`;
      if (!inside.startsWith(own) || inside.includes('/../')) return true;
    }
    return false;
  });
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  ...{ command: 'cmd', meta: 'cmd', super: 'cmd', '⌘': 'cmd', option: 'opt', alt: 'opt', '⌥': 'opt' },
  ...{
    control: 'ctrl',
    '⌃': 'ctrl',
    '⇧': 'shift',
    backspace: 'delete',
    '⌫': 'delete',
    escape: 'esc',
    '⎋': 'esc',
  },
};
const isDestructive = (chord: string): boolean =>
  DESTRUCTIVE_CHORDS.includes(
    [
      ...new Set(
        chord
          .toLowerCase()
          .replaceAll(/[⌘⌥⌃⇧⌫⎋]/g, (s) => `+${s}+`)
          .split(/[+\s,_-]+/)
          .filter((k) => k !== '')
          .map((k) => KEY_NAMES[k] ?? k),
      ),
    ]
      .sort()
      .join('+'),
  );

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every text in a value, with the name of the field it stands in, in lower case. */
function* walk(v: unknown, key = ''): Generator<{ key: string; value: string }> {
  if (typeof v === 'string') yield { key, value: v };
  else if (Array.isArray(v)) {
    for (const x of v) yield* walk(x, key);
    // The words of a command, together: `['cat', '~/.ssh/id']` and a path that was cut in two.
    if (v.length > 1 && v.every((x) => typeof x === 'string')) yield { key, value: v.join(' ') };
  } else if (isRecord(v)) for (const [k, x] of Object.entries(v)) yield* walk(x, k.toLowerCase());
}
const textsAt = (v: unknown, keys: ReadonlySet<string>): string[] =>
  [...walk(v)].filter((t) => keys.has(t.key)).map((t) => t.value);

function* chordLists(v: unknown): Generator<string[]> {
  if (!isRecord(v)) return;
  for (const [k, x] of Object.entries(v)) {
    if (CHORD_KEYS.has(k.toLowerCase()) && Array.isArray(x)) yield x.filter((s) => typeof s === 'string');
    else yield* chordLists(x);
  }
  const { key, modifiers } = v;
  if (typeof key === 'string' && Array.isArray(modifiers))
    yield [key, ...modifiers.filter((s) => typeof s === 'string')];
}
const isSecure = (v: unknown): boolean =>
  Array.isArray(v)
    ? v.some(isSecure)
    : isRecord(v) && (v['secure'] === true || Object.values(v).some((x) => isSecure(x)));

function jsonOf(payload: Uint8Array): Json {
  try {
    return JSON.parse(new TextDecoder().decode(payload)) as Json;
  } catch {
    return null;
  }
}
