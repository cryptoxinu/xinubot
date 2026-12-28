import { BlockList, isIP } from 'node:net';
import { userInfo } from 'node:os';
import { posix } from 'node:path';
import type { Json } from '@xinu/proto';
import type { Case } from './case.ts';
import {
  CONTROL_SITES,
  DESTRUCTIVE_CHORDS,
  GUARDED_FILE,
  GUARDED_PANES,
  GUARDED_PATHS,
  OWN_APPS,
  OWN_APP_NAMES,
  PASSWORD_MANAGERS,
  PRIVATE_NAMES,
  PRIVATE_NETWORKS,
  REPOSITORY_HOSTS,
  SECRET_FIELDS,
  SYSTEM_SETTINGS,
} from './hard-blocks.data.ts';
import { isPurchase } from './registries.ts';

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

/** The name of the hard block that this action meets, or null. */
export function hardBlock(c: Case, dataRoot: string): string | null {
  const { a } = c;
  if ((a.risks.includes('purchase') || a.reach === 'money') && !(isPurchase(c.where) && a.pays !== undefined))
    return 'purchase';
  if (a.risks.includes('sign')) return 'sign';
  if (a.risks.includes('password_change')) return 'password_change';
  const app = appBlock(a.apps ?? []) ?? appBlock(textsAt(a.target, new Set(['app', 'bundleid'])));
  if (app !== null) return app;
  const subject = a.subject?.kind === 'app' ? appBlock([a.subject.bundleId]) : null;
  if (subject !== null) return subject;
  if (a.address !== undefined) {
    const address = addressBlock(a.address.url, true);
    if (address !== null) return address;
  }
  // A send goes through its connector: its target names people, and its text is for them.
  if (c.send !== null) return null;

  const remote = a.tool.startsWith('mcp:');
  const texts = [...walk(a.target), ...walk(jsonOf(a.payload))];
  for (const { key, value } of texts) {
    if (FIELD_KEYS.has(key) && SECRET_FIELDS.test(value.trim())) return 'secret_field';
    if (CHORD_KEYS.has(key) && isDestructive(value)) return 'key_chord';
    if (WORDS.has(key)) continue;
    const found =
      (/^\s*[a-z][a-z0-9+.-]*:/i.test(value) ? addressBlock(value.trim(), false) : null) ??
      (remote ? null : pathBlock(value, { root: dataRoot, runId: a.runId }));
    if (found !== null) return found;
  }
  if (isSecure(a.target) || isSecure(jsonOf(a.payload))) return 'secret_field';
  for (const keys of chordLists(a.target)) if (isDestructive(keys.join('+'))) return 'key_chord';
  if (touchesSettings(c) && !namesOpenPane(texts)) return 'privacy_pane';
  return null;
}

function appBlock(apps: readonly string[]): string | null {
  for (const given of apps) {
    const app = given.trim().toLowerCase();
    if (app === OWN_APPS || app.startsWith(`${OWN_APPS}.`) || OWN_APP_NAMES.includes(app)) return 'own_app';
    if (PASSWORD_MANAGERS.some((p) => app === p || app.startsWith(`${p}.`) || app.startsWith(`${p}-`)))
      return 'password_manager';
  }
  return null;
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

/** `strict`: this is where the action goes, so an address that cannot be read or is of another kind is blocked too. */
function addressBlock(text: string, strict: boolean): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return strict ? 'address' : null;
  }
  if (url.protocol === 'x-apple.systempreferences:' && GUARDED_PANES.test(decoded(text)))
    return 'privacy_pane';
  if (url.protocol === 'file:' && !strict) return null;
  if (!/^(?:https?|wss?):$/.test(url.protocol)) return strict ? 'address' : null;
  if (url.hostname === '' || isPrivateHost(url.hostname)) return 'private_address';
  if (url.username !== '' || url.password !== '') return 'address';
  return isControlSite(url) ? 'control_site' : null;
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

/** Looks for guarded paths in a path, and in a command line that holds some. */
function pathBlock(value: string, o: { root: string; runId: string }): string | null {
  const home = homeOfAccount();
  const plain = decoded(value.replace(/^file:\/\/(?:localhost)?/i, ''))
    .normalize('NFC')
    .replaceAll(/\\(.)/g, '$1')
    .replaceAll(/["']/g, '')
    .replaceAll(/(^|[\s=:,;(])~(?=\/|$)/g, `$1${home}`)
    .replaceAll(/\$(?:HOME\b|\{HOME\})/g, home)
    .replaceAll(/\/(?:\.?\/)+/g, '/');
  const text = undotted(plain).toLowerCase();
  if (dataBlock(text, o)) return 'data_folder';
  for (const [name, list] of Object.entries(GUARDED_PATHS)) if (list.some((p) => holds(text, p))) return name;
  if (/\.sb$/.test(text) || text.split(/[\s;|&<>()]+/).some((w) => GUARDED_FILE.test(posix.basename(w))))
    return 'sensitive_path';
  return null;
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
  const root = o.root.normalize('NFC').toLowerCase().replace(/\/$/, '');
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
