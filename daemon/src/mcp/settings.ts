import type { BotRecord, Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import {
  type ChangedItem,
  onPolicyChange,
  onPolicyConfirm,
  registerServerTools,
} from '../policy/registries.ts';
import { visible } from '../policy/odd-characters.ts';
import { toolsOf } from '../policy/settings.ts';
import type { Setting } from '../policy/types.ts';
import type { Tx } from '../store/index.ts';
import { mayBeKeyInHost } from './address.ts';
import {
  type Definition,
  type LocalServer,
  type Place,
  type RemoteServer,
  STARTUP_SEC,
  TOOL_SEC,
} from './config.ts';
import { movesMoney } from './financial.ts';
import { fetches } from './guest-start.ts';
import { isScript } from './launch.ts';
import {
  type Server,
  type SignedServer,
  type SignedTool,
  findServer,
  isInForce,
  isSame,
  mayUse,
  openTool,
  partsOfKey,
  signedTool,
  serverById,
  sourceOf,
  wordsOf,
} from './rows.ts';
import { type OfferedTool, RESOURCES, isSummary } from './tools.ts';
import { insideQuotes, outsideName } from '../policy/outside-name.ts';

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};
const changed = (why: string): never => {
  throw new XinuError('conflict', why);
};

/** What the owner has signed of one server in one change. */
export interface SignedNow {
  server: string;
  tools: string[];
  /** Those of them that are not what was signed under their names until then. */
  others: string[];
}
const digestIn = (v: Json | undefined): Json | undefined => (isObject(v) ? v['toolDigest'] : undefined);

/** In `wire`. `after`: once the owner has signed something of these servers. */
export function registerSettings(o: {
  bots: (r: Reader) => Pick<BotRecord, 'slug' | 'name' | 'state' | 'spaces'>[];
  after: (t: Tx, servers: SignedNow[], deviceId: string) => void;
  /** Why nothing of this server can be signed now, or null. */
  refuses: (r: Reader, s: Server) => string | null;
}): void {
  onPolicyChange(
    'thing_setting',
    {
      check(t, item, all) {
        check(t, item, all);
        const s = item.value === null ? null : findServer(t, partsOfKey(item.key)?.server ?? '');
        const why = s === null ? null : o.refuses(t, s);
        if (why !== null) changed(why);
      },
      words: (r, item, all) => words(r, item, all, o.bots(r)),
      after(t, items, deviceId, before) {
        const servers = new Map<string, SignedNow>();
        for (const { key, value } of items) {
          const at = partsOfKey(key);
          if (at === null) continue;
          const its = servers.get(at.server) ?? { server: at.server, tools: [], others: [] };
          servers.set(at.server, its);
          if (at.tool === null) continue;
          its.tools.push(at.tool);
          if (digestIn(before.get(key)) !== digestIn(value)) its.others.push(at.tool);
        }
        o.after(t, [...servers.values()], deviceId);
      },
    },
    'mcp:',
  );
  // What is stored is all there is to it: whoever reads a tool looks at the item each time.
  onPolicyConfirm('thing_setting', 'mcp:', () => undefined);
  registerServerTools({
    settingOf,
    digestOf(r, name) {
      const at = partsOfKey(name);
      const s = at === null ? null : findServer(r, at.server);
      if (at === null || at.tool === null || s === null || !isInForce(r, s)) return null;
      // What a server publishes changes at any time. Signed is that the server may be read.
      return at.tool === RESOURCES ? s.digest : (openTool(r, s, at.tool)?.offered.digest ?? null);
    },
    schemaOf(r, name) {
      const at = partsOfKey(name);
      const s = at === null ? null : findServer(r, at.server);
      if (at === null || at.tool === null || s === null) return null;
      return openTool(r, s, at.tool)?.offered.schema ?? null;
    },
    movesMoney(r, name) {
      const at = partsOfKey(name);
      const s = at === null ? null : findServer(r, at.server);
      // What a server publishes is only ever read. A server that is gone has no tool that could be called.
      if (at === null || at.tool === null || at.tool === RESOURCES || s === null) return false;
      return movesMoney(s, at.tool);
    },
    sourceOf(r, name) {
      const at = partsOfKey(name);
      const s = at === null ? null : findServer(r, at.server);
      return s === null ? null : sourceOf(s);
    },
    wordsOf(r, ref) {
      const at = partsOfKey(ref);
      const s = at === null ? serverById(r, ref.slice(0, ref.indexOf('/'))) : findServer(r, at.server);
      return s === null ? null : wordsOf(s);
    },
    loosens(key, value) {
      if (value === null) return false;
      const v = value as Partial<SignedServer & SignedTool>;
      return partsOfKey(key)?.tool === null ? v.enabled !== false : v.setting !== 'block';
    },
  });
}

/** Of a tool, or of what its server publishes. What is not signed exactly as it is now is for nobody. */
function settingOf(r: Reader, name: string): Setting {
  const at = partsOfKey(name);
  const s = at === null ? null : findServer(r, at.server);
  if (at === null || at.tool === null || s === null || !isInForce(r, s)) return 'block';
  // With its tools the owner signs that what it publishes may be read.
  if (at.tool === RESOURCES)
    return s.tools?.hasResources === true && s.toolsBinding !== undefined ? 'allow' : 'block';
  const open = openTool(r, s, at.tool);
  if (open === null) return 'block';
  const { setting = 'allow' } = open.signed;
  // It may be another account since, so what was let go for the one before is asked about (rule 32).
  const isOther = s.toolsBinding !== undefined && s.toolsBinding !== s.account.binding;
  return setting === 'allow' && open.signed.setting !== undefined && isOther ? 'always_ask' : setting;
}

const SERVER_FIELDS = new Set(['digest', 'issuer', 'resource', 'enabled', 'localSummary']);
const TOOL_FIELDS = new Set([
  ...['toolDigest', 'localSummary', 'description', 'effect', 'setting', 'readsPrivate'],
]);

/** An item stands for what is there now. The app can change the words of ours, the effect, the setting and the bots. */
function check(t: Tx, { key, value }: ChangedItem, all: readonly ChangedItem[]): void {
  const at = partsOfKey(key) ?? wrong('this names no connector');
  // To take something away is always possible, also when the server is gone.
  if (value === null) return;
  if (!isObject(value)) return wrong('this says nothing of a connector');
  const s = findServer(t, at.server) ?? changed('this connector is gone');
  if (s.account.state === 'removing') changed('this connector is being removed');
  if (at.tool === null) {
    if (Object.keys(value).some((k) => !SERVER_FIELDS.has(k))) wrong('this field is unknown');
    if (typeof value['enabled'] !== 'boolean') wrong('a connector is on or off');
    if (!isSummary(value['localSummary'])) wrong('its line has letters, digits and spaces, at most 100');
    if (!isSame(s, value as unknown as SignedServer)) changed('the connector is not what it was any more');
    return;
  }
  if (Object.keys(value).some((k) => !TOOL_FIELDS.has(k))) wrong('this field is unknown');
  const { toolDigest, localSummary, description, effect, setting, readsPrivate } = value;
  if (!isSummary(localSummary)) wrong('the line of a tool has letters, digits and spaces, at most 100');
  if (effect !== undefined && effect !== 'read' && effect !== 'external_effect')
    wrong('a tool reads, or it does something outside');
  if (setting !== undefined && setting !== 'allow' && setting !== 'always_ask' && setting !== 'block')
    wrong('a setting is allow, always_ask or block');
  if (setting === 'allow' && effect !== 'read')
    wrong('"Always" on the question of a call lets a tool act without asking, and no setting does');
  if (typeof readsPrivate !== 'boolean') wrong('it says whether the tool reads something private');
  const offered = s.tools?.list.find((x) => x.name === at.tool);
  if (offered === undefined || offered.digest !== toolDigest)
    return changed('this tool is not what it was any more');
  if (description !== offered.description && description !== ownWords(s, offered))
    wrong('these are not the words of the tool');
  const server = all.find((i) => i.key === `mcp:${at.server}`)?.value;
  const isOn = isObject(server) ? server['enabled'] === true : server === undefined && isInForce(t, s);
  if (!isOn) changed('the connector itself is signed first');
}
/** Of a service of our own list: what we wrote of exactly this tool. */
const ownWords = (s: Server, tool: OfferedTool): string | undefined =>
  s.entry?.tools.find((x) => x.name === tool.name && x.toolDigest === tool.digest)?.description;

/** Said wherever a new tool is not "Off" only because its name told nothing (`tellsOthers`). */
const GUESSED =
  'New tools: only by their names was guessed which of them send, post or share something. Those begin as "Off". ' +
  'The guess can miss one, so read what each does before you sign';
/** Neither our own list nor the owner has looked at this tool before, and it is to be on. */
function isGuessed(r: Reader, s: Server, { key, value }: ChangedItem): boolean {
  const at = partsOfKey(key);
  if (at === null || at.tool === null || at.server !== s.server || !isObject(value)) return false;
  if (value['setting'] === 'block' || value['setting'] === 'always_ask') return false;
  const offered = s.tools?.list.find((x) => x.name === at.tool);
  return (
    offered !== undefined && ownWords(s, offered) === undefined && signedTool(r, s.server, at.tool) === null
  );
}

/** What the owner signs beside the values themselves. */
function words(
  r: Reader,
  { key, value }: ChangedItem,
  all: readonly ChangedItem[],
  bots: readonly Pick<BotRecord, 'slug' | 'name' | 'state' | 'spaces'>[],
): string[] {
  const at = partsOfKey(key);
  const s = at === null ? null : findServer(r, at.server);
  if (at === null || s === null || value === null) return [];
  if (at.tool === null)
    return [
      `For: ${whoGets(r, s, all, bots)}`,
      ...(s.definition.kind === 'local' ? localWords(r, s.definition) : remoteWords(s, s.definition)),
      ...plainWordsOf(s),
      ...limitsOf(s.definition),
      ...(s.tools?.hasResources === true ? ['It publishes things that a bot can read'] : []),
      ...(s.tools?.leftOut ?? []).map((x) => `Left out: ${x.name}, because ${x.why}`),
      ...(all.some((item) => isGuessed(r, s, item)) ? [GUESSED] : []),
    ];
  const tool = s.tools?.list.find((x) => x.name === at.tool);
  if (tool === undefined) return [];
  const was = signedTool(r, s.server, tool.name);
  const isLost = was !== null && was.toolDigest !== tool.digest && tool.before === undefined;
  return [...toolWords(tool), ...(isLost ? ['Before: more than its description is not known any more'] : [])];
}
/** The bots of the space that will have it: the first one unless it has a list of its own, and whoever has it on one (rule 3). */
function whoGets(
  r: Reader,
  s: Server,
  all: readonly ChangedItem[],
  bots: readonly Pick<BotRecord, 'slug' | 'name' | 'state' | 'spaces'>[],
): string {
  const names = bots.flatMap((b) => {
    const here = all.find((i) => i.key === `${b.slug}.tools.allow`)?.value;
    const allowed = Array.isArray(here) ? here.map(String) : toolsOf(r, b.slug);
    return b.state === 'active' && b.spaces.includes(s.space) && mayUse(allowed, s.server)
      ? [visible(b.name)]
      : [];
  });
  if (names.length <= NAMED) return list(names, 'no bot yet');
  return `${names.slice(0, NAMED - 1).join(', ')} and ${String(names.length - NAMED + 1)} more`;
}
/** A bot may read it where the server says it, and where it is taken out it is missing in every sentence. */
const plainWordsOf = ({ plain = [] }: Server): string[] =>
  plain.length === 0
    ? []
    : [
        `The value of ${plain.map((name) => name.replace(/^(?:env|headers|url)\./, '')).join(', ')} is a plain word: ` +
          'a short one stays in what bots read, a long one is missing there wherever it stands',
      ];
/** As many bots are named. */
const NAMED = 3;
/** What the configuration says beside the rest, only when it says it. */
const limitsOf = (d: Definition): string[] => [
  ...(d.disabledTools.length === 0 ? [] : [`Never offered: ${d.disabledTools.join(', ')}`]),
  ...(d.startupTimeoutSec === STARTUP_SEC
    ? []
    : [`Time for its start: ${String(d.startupTimeoutSec)} seconds`]),
  ...(d.toolTimeoutSec === TOOL_SEC ? [] : [`Time for an answer: ${String(d.toolTimeoutSec)} seconds`]),
];
const list = (all: readonly string[], none: string): string => (all.length === 0 ? none : all.join(', '));

function localWords(r: Reader, d: LocalServer): string[] {
  const place = ({ folderId, relPath }: Place): string => {
    const row = r.prepare('SELECT label FROM folders WHERE id = ?').get([folderId]);
    return `${row === undefined ? 'a folder that is gone' : String(row['label'])}/${relPath}`;
  };
  const { plugIn, folder } = d;
  const line = [d.command, ...d.args].map((w) => (/^[\w./:=@-]+$/.test(w) ? w : JSON.stringify(w))).join(' ');
  const secrets =
    d.envSecretKeys.length === 0 ? [] : [`Gets these secrets of its own: ${d.envSecretKeys.join(', ')}`];
  if (plugIn !== undefined)
    return [
      `Runs in the bot's own Mac, and never on this one: ${line}`,
      `Came with the plug-in ${outsideName(plugIn.name)}, which calls it ${outsideName(plugIn.server)}`,
      `Network: ${[list(d.networkHosts, 'none'), ...(fetches(d) ? ['the usual sources of packages'] : [])].join(', and ')}`,
      'Gets no file and no folder of yours',
      ...pairs('Set', d.env),
      ...secrets,
    ];
  return [
    `Runs on this Mac: ${line}`,
    ...(folder === undefined ? [] : [`Copied from: ${place(folder)}`]),
    `Network: ${list(d.networkHosts, 'none')}`,
    ...(d.readPaths.length === 0 ? [] : [`Reads: ${d.readPaths.map(place).join(', ')}`]),
    ...(d.writePaths.length === 0 ? [] : [`Writes: ${d.writePaths.map(place).join(', ')}`]),
    ...pairs('Set', d.env),
    ...secrets,
    ...(d.envSecretKeys.length === 0 || isScript(d)
      ? []
      : [
          `Finds each only in a file: ${d.envSecretKeys.map((name) => `${name}_FILE`).join(', ')}. ` +
            'A program that does not know this will say that its key is missing',
        ]),
  ];
}
function remoteWords(s: Server, d: RemoteServer): string[] {
  return [
    `Address: ${d.url}`,
    ...(d.urlSecretKeys === undefined
      ? []
      : [
          `Kept in your Keychain, and not shown here: ${d.urlSecretKeys.map((name) => `<${name}>`).join(', ')}`,
        ]),
    ...(mayBeKeyInHost(new URL(d.url).host)
      ? ['The name of this host may be a key itself. It cannot be taken out, so it stays readable here']
      : []),
    s.signIn === undefined ? 'Sign-in: none' : `Sign-in at: ${s.signIn.issuer}`,
    ...(d.oauth?.clientId === undefined ? [] : [`Signs in through the app: ${d.oauth.clientId}`]),
    ...(s.signIn === undefined ? [] : [`Asks there for: ${list(s.signIn.scopes, 'nothing by name')}`]),
    ...pairs('Header', d.headers),
    ...(d.headerSecretKeys.length === 0 ? [] : [`Gets your key as: ${d.headerSecretKeys.join(', ')}`]),
  ];
}
const pairs = (what: string, all: Record<string, string>): string[] =>
  Object.entries(all).map(([k, v]) => `${what}: ${k} = ${JSON.stringify(v)}`);

const CLAIMS = {
  read_only: 'it only reads',
  destructive: 'it can destroy something',
  idempotent: 'twice is the same as once',
  closed_world: 'it stays inside the service',
};
/** All that a bot will read of it, a line for each argument, so that nothing new hides behind the same names. */
export function toolWords(tool: OfferedTool): string[] {
  const { before, ...now } = tool;
  const lines = linesOf(now);
  if (before === undefined) return lines;
  const old = linesOf(before);
  const heads = new Set(old.map(headOfLine));
  const was = [
    ...old.filter((x) => !lines.includes(x)).map((x) => `Before: ${x}`),
    ...lines.flatMap((x) =>
      heads.has(headOfLine(x)) ? [] : [`Before: nothing of "${insideQuotes(headOfLine(x))}"`],
    ),
  ];
  const isShown = was.length > 0 || now.description !== before.description;
  return [...lines, ...was, ...(isShown ? [] : ['Something changed that cannot be shown here.'])];
}
const headOfLine = (line: string): string => line.split(': ', 1)[0] ?? line;
function linesOf(tool: OfferedTool): string[] {
  const { properties, required, ...rest } = tool.schema;
  delete rest['type'];
  const fields = isObject(properties) ? properties : {};
  const needed = (Array.isArray(required) ? required : []).map(String);
  const unknown = needed.filter((name) => !Object.hasOwn(fields, name));
  const nameOf = (name: string): string => `${plainName(name)}${needed.includes(name) ? '' : '?'}`;
  return [
    ...(tool.title === undefined ? [] : [`Calls itself: ${tool.title}`]),
    `Takes: ${list(
      Object.entries(fields).map(([name, v]) => `${nameOf(name)} (${shapeOf(v)})`),
      'nothing',
    )}`,
    ...(unknown.length === 0
      ? []
      : [`Needs too, and does not say what it is: ${unknown.map(plainName).join(', ')}`]),
    ...Object.entries(fields).flatMap(([name, v]) => argumentLines(plainName(name), v)),
    ...(Object.keys(rest).length === 0 ? [] : [`Of its arguments: ${JSON.stringify(rest)}`]),
    ...(tool.claims === undefined
      ? []
      : [`It says of itself: ${tool.claims.map((c) => CLAIMS[c]).join(', ')}`]),
    ...(tool.isCut === true ? ['It says more than is shown here. No bot sees the rest.'] : []),
  ];
}
const plainName = (name: string): string => (/^[\w-]+$/.test(name) ? name : JSON.stringify(name));
function shapeOf(v: Json): string {
  const type = isObject(v) ? v['type'] : undefined;
  const all = (Array.isArray(type) ? type : [type]).filter((x) => typeof x === 'string');
  return all.length === 0 ? 'anything' : all.join(' or ');
}
/** What the server says of one argument and of those inside it. An argument with a name and a type alone has no line. */
function argumentLines(path: string, v: Json, isInner = false): string[] {
  if (v === true) return isInner ? [`Argument ${path}: anything`] : [];
  if (!isObject(v)) return [`Argument ${path}: ${JSON.stringify(v)}`];
  const { description, title, enum: choices, default: standard, properties, items, ...rest } = v;
  delete rest['type'];
  const said = [
    ...(title === undefined ? [] : [JSON.stringify(title)]),
    ...(description === undefined ? [] : [JSON.stringify(description)]),
    ...(choices === undefined ? [] : [`one of ${JSON.stringify(choices)}`]),
    ...(standard === undefined ? [] : [`${JSON.stringify(standard)} when nothing is given`]),
    ...(Object.keys(rest).length === 0 ? [] : [JSON.stringify(rest)]),
  ];
  const inside = [
    ...(isObject(properties)
      ? Object.entries(properties).map(([k, x]) => [`${path}.${plainName(k)}`, x] as const)
      : []),
    ...(items === undefined ? [] : [[`${path}[]`, items] as const]),
  ];
  // The type of an argument itself stands in the line before, and that of an inner one stands here.
  const its = isInner ? [shapeOf(v)] : [];
  return [
    ...([...its, ...said].length === 0 ? [] : [`Argument ${path}: ${[...its, ...said].join(', ')}`]),
    ...inside.flatMap(([k, x]) => argumentLines(k, x, true)),
  ];
}
