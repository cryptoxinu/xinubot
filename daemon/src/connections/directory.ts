import type { Json, JsonObject } from '@xinu/proto';
import type { DirectoryEntry as Known, Listed } from '../mcp/entry.ts';
import { addressOf } from '../mcp/address.ts';
import { isHeaderName, isRefusedHeader } from '../mcp/env-policy.ts';
import { isSummary, readTools } from '../mcp/tools.ts';
import { refusedHost } from '../web/egress/addresses.ts';
import type { Group, SetupGuide, SetupStep, SignInLasts } from './types.ts';
import withheld from './directory-left-out.json' with { type: 'json' };
import shipped from './directory.json' with { type: 'json' };

/**
 * One service of our own list, as `directory.json` holds it (rule 31). The list is a part of the signed build: it is
 * read at a start, and nothing fetches or changes it while Xinu Bot runs.
 */
export interface DirectoryEntry extends Known {
  aliases: string[];
  group: Exclude<Group, 'models'>;
  /** `closed`: it is found and cannot be connected, and `note` says why. */
  kind: 'oauth' | 'key' | 'closed';
  /** Of `oauth`: how this program becomes known there, and whether the issuer names itself in its answers. */
  registration?: 'metadata_document' | 'dynamic' | 'own_app';
  issAdvertised?: boolean;
  /** Of `own_app`: how the owner makes that app. */
  guide?: SetupGuide;
  /** Of `key`: the header that takes the key, and the page where the owner makes one. */
  key?: { header: string; page: string };
  can?: { reads: string[]; asks: string[] };
  removeBy?: string;
  signInLasts?: SignInLasts;
  /** The page of the service from which this was taken. */
  source: string;
  note?: string;
}

class Unfit extends Error {}
const unfit = (why: string): never => {
  throw new Unfit(why);
};
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** With `directory_` before it, it is the id of a guide too, which has at most 64 letters. */
const ID = /^[a-z][a-z0-9_]{0,49}$/;
/** The id under which the page offers any address (`mcp.address`). */
const TAKEN = 'address';
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const DIGEST = /^[0-9a-f]{64}$/;
const GROUPS: readonly string[] = ['mail', 'calendar', 'chat', 'files', 'apple', 'other'];
const REGISTRATIONS: readonly string[] = ['metadata_document', 'dynamic', 'own_app'];
const NAME_CHARS = 60;
const LINE_CHARS = 200;
const MAX_TOOLS = 200;
const MAX_STEPS = 20;

const FIELDS = {
  every: ['id', 'name', 'aliases', 'group', 'origin', 'path', 'kind', 'source'],
  oauth: ['issuer', 'issAdvertised', 'registration', 'guide', 'signInLasts', 'note'],
  key: ['key', 'note'],
  closed: ['tools', 'recorded', 'note'],
  /** Only somebody who has signed in there can say these. Without both, nobody of ours has tried it (R-587). */
  tried: ['tools', 'recorded', 'can', 'removeBy'],
} as const;

/** What it does not know could mean anything, a program to run among it, so it is no entry. */
function only(o: JsonObject, names: readonly string[], what: string): void {
  const other = Object.keys(o).find((k) => !names.includes(k));
  if (other !== undefined) unfit(`${what} has the field ${other.slice(0, NAME_CHARS)}, which nobody reads`);
}
/** One line of plain words. */
function words(v: Json | undefined, what: string, most = LINE_CHARS): string {
  const isPlain = typeof v === 'string' && v !== '' && v.length <= most && v.trim() === v;
  if (!isPlain || /[\p{C}\p{Zl}\p{Zp}]/u.test(v)) return unfit(`${what} is no plain line`);
  return v;
}
function list(v: Json | undefined, what: string, most: number): Json[] {
  if (!Array.isArray(v) || v.length > most) return unfit(`${what} is no list of at most ${String(most)}`);
  return v;
}
/** A page or an origin on the public internet, by its name and over HTTPS. */
function address(v: Json | undefined, what: string): URL {
  const at = typeof v === 'string' ? URL.parse(v) : null;
  const isPlain =
    at?.protocol === 'https:' && at.port === '' && at.username === '' && at.password === '' && at.hash === '';
  if (
    at === null ||
    !isPlain ||
    at.search !== '' ||
    !HOST.test(at.hostname) ||
    refusedHost(at.hostname) !== null
  )
    return unfit(`${what} is no public address with https`);
  return at;
}
/** Two names of one owner, as far as the names say: the last two parts, or three below a short one as in `co.uk`. */
function siteOf(host: string): string {
  const parts = host.split('.');
  const isShort = (parts.at(-1) ?? '').length === 2 && (parts.at(-2) ?? '').length <= 3;
  return parts.slice(isShort ? -3 : -2).join('.');
}

/** What a page says that the owner is sent to: only one of the service itself, or of whoever signs people in for it. */
type Within = (v: Json | undefined, what: string) => string;

function toolsOf(v: Json | undefined, isDraft: boolean): Known['tools'] {
  const given = list(v, 'tools', MAX_TOOLS);
  if (given.length === 0 && !isDraft) unfit('it has no tool');
  const names = new Set<string>();
  return given.map((t) => {
    if (!isObject(t)) return unfit('a tool is no object');
    only(t, ['name', 'toolDigest', 'summary', 'description', 'schema', 'effect', 'readsPrivate'], 'a tool');
    const { name, toolDigest, summary, description, schema, effect, readsPrivate } = t;
    const what = `the tool ${words(name, 'the name of a tool', 128)}`;
    // Held against what a server may offer, so that nothing here is wider than that.
    const read = isObject(schema)
      ? readTools([{ name: name ?? '', description: '', inputSchema: schema }], {
          ...{ isRemote: true, clean: (text) => text },
        })
      : unfit(`${what} has no schema`);
    const [fit] = read.list;
    if (fit === undefined) return unfit(`${what} cannot be used: ${read.leftOut[0]?.why ?? ''}`);
    if (
      fit.isCut === true ||
      fit.headers !== undefined ||
      JSON.stringify(fit.schema) !== JSON.stringify(schema)
    )
      unfit(`the schema of ${what} is not in the plain form in which a bot reads it`);
    if (names.has(fit.name.toLowerCase())) unfit(`${what} is there twice`);
    names.add(fit.name.toLowerCase());
    if (typeof toolDigest !== 'string' || !DIGEST.test(toolDigest)) return unfit(`${what} has no digest`);
    if (!isSummary(summary)) return unfit(`${what} has no summary of at most 100 letters, digits and spaces`);
    if (effect !== 'read' && effect !== 'external_effect') return unfit(`${what} does not say its effect`);
    if (typeof readsPrivate !== 'boolean')
      return unfit(`${what} does not say whether it reads private things`);
    return {
      ...{
        name: fit.name,
        toolDigest,
        summary,
        description: words(description, `the description of ${what}`),
      },
      ...{ schema: fit.schema, effect, readsPrivate },
    };
  });
}

function stepOf(v: Json, within: Within): SetupStep {
  if (!isObject(v)) return unfit('a step of the guide is no object');
  const say = words(v['say'], 'a step of the guide', 400);
  const kind = typeof v['kind'] === 'string' ? v['kind'] : '';
  switch (kind) {
    case 'open':
      only(v, ['say', 'kind', 'url'], 'a step');
      return v['url'] === undefined
        ? { kind: 'open', say }
        : { kind: 'open', say, url: within(v['url'], 'a page of the guide') };
    case 'copy': {
      only(v, ['say', 'kind', 'value'], 'a step');
      const { value } = v;
      if (
        typeof value !== 'string' ||
        value === '' ||
        value.length > LINE_CHARS ||
        /[^\x20-\x7e\n]/.test(value)
      )
        return unfit('a step gives nothing plain to copy');
      return { kind: 'copy', say, value };
    }
    case 'enter': {
      only(v, ['say', 'kind', 'entry'], 'a step');
      const { entry } = v;
      if (entry !== 'client_id' && entry !== 'client_secret')
        return unfit('a guide asks for a client ID and a client secret, and for nothing else');
      return { kind: 'enter', say, entry, secret: entry === 'client_secret' };
    }
    case 'check':
      only(v, ['say', 'kind'], 'a step');
      return { kind: 'check', run: 'registration', say };
    default:
      return unfit('a step of the guide is of no known kind');
  }
}
export const guideId = (entry: string): string => `directory_${entry}`;
/** What the owner has typed there is looked at by the sign-in itself; here only whether it can be such an ID. */
const checkId = (entered: Readonly<Record<string, string>>): Promise<string | null> =>
  Promise.resolve(
    /^[\x21-\x7e]{1,512}$/.test(entered['client_id'] ?? '')
      ? null
      : 'This is not a client ID. Copy it once more.',
  );
function guideOf(v: Json | undefined, id: string, name: string, within: Within): SetupGuide {
  if (!isObject(v)) return unfit('an app of the owner needs a guide');
  only(v, ['ownedBy', 'serves', 'minutes', 'place', 'steps'], 'the guide');
  const { ownedBy, serves, minutes, place } = v;
  if (ownedBy !== 'personal_account' && ownedBy !== 'organisation')
    return unfit('the guide does not say who owns the app');
  if (serves !== 'several_accounts' && serves !== 'one_account')
    return unfit('the guide does not say for how many accounts it is');
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 120)
    return unfit('the guide does not say how long it takes');
  const steps = list(v['steps'], 'the guide', MAX_STEPS).map((s) => stepOf(s, within));
  if (!steps.some((s) => s.kind === 'enter' && s.entry === 'client_id'))
    unfit('the guide does not ask for the client ID');
  if (steps.at(-1)?.kind !== 'check' || steps.filter((s) => s.kind === 'check').length !== 1)
    unfit('the guide does not end with its one check');
  return {
    ...{ id: guideId(id), name, ownedBy, serves, minutes, steps, check: checkId },
    place: words(place, 'the place of the guide', NAME_CHARS),
  };
}

function lastsOf(v: Json | undefined): SignInLasts {
  if (!isObject(v)) return unfit('signInLasts is a number of days');
  only(v, ['days', 'counted'], 'signInLasts');
  const { days, counted } = v;
  const isDays = typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 3650;
  if (!isDays || (counted !== 'from_sign_in' && counted !== 'from_last_renewal'))
    return unfit('signInLasts is a number of days, counted from the sign-in or from the last renewal');
  return { days, counted };
}
function canOf(v: Json | undefined): NonNullable<DirectoryEntry['can']> {
  if (!isObject(v)) return unfit('can says what it reads and what it asks for');
  only(v, ['reads', 'asks'], 'can');
  const lines = (x: Json | undefined): string[] => list(x, 'can', 10).map((w) => words(w, 'can', NAME_CHARS));
  const can = { reads: lines(v['reads']), asks: lines(v['asks']) };
  return can.reads.length + can.asks.length === 0 ? unfit('can says nothing') : can;
}
function dayOf(v: Json | undefined): string {
  const day = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
  const at = Date.parse(`${day}T00:00:00Z`);
  // A day that no month has is another day when it is read.
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day
    ? unfit('recorded is no day')
    : day;
}

/** Throws with one sentence when this is no entry. `isDraft`: its tools have not been looked at yet. */
export function readEntry(v: unknown, o: { isDraft?: boolean } = {}): DirectoryEntry {
  if (!isObject(v)) return unfit('it is no object');
  const { kind } = v;
  if (kind !== 'oauth' && kind !== 'key' && kind !== 'closed') return unfit('it is of no known kind');
  const isUntried = kind !== 'closed' && v['recorded'] === undefined && v['tools'] === undefined;
  only(v, [...FIELDS.every, ...FIELDS[kind], ...(isUntried || kind === 'closed' ? [] : FIELDS.tried)], 'it');
  const id =
    typeof v['id'] === 'string' && ID.test(v['id']) && v['id'] !== TAKEN ? v['id'] : unfit('it has no id');
  const name = words(v['name'], 'its name', NAME_CHARS);
  const origin = address(v['origin'], 'origin');
  if (v['origin'] !== origin.origin) unfit('origin is more than an origin');
  const { path, group } = v;
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    // It stands for an address of another host wherever it is not put behind the origin.
    path.startsWith('//') ||
    address(`${origin.origin}${path}`, 'path').pathname !== path
  )
    return unfit('path is no plain path');
  // A part of it that may be a key would leave the address, and every owner would have the same one.
  if (addressOf(`${origin.origin}${path}`, () => false).names.length > 0)
    unfit('path holds what may be a key');
  if (typeof group !== 'string' || !GROUPS.includes(group)) return unfit('it stands in no known group');
  const source = address(v['source'], 'source');
  const base: Omit<DirectoryEntry, 'tools'> = {
    ...{ id, name, kind, origin: origin.origin, path, source: source.href },
    ...(isUntried ? {} : { recorded: dayOf(v['recorded']) }),
    aliases: list(v['aliases'], 'aliases', 20).map((a) => words(a, 'another name', NAME_CHARS)),
    group: group as DirectoryEntry['group'],
  };
  const note = v['note'] === undefined ? {} : { note: words(v['note'], 'its note') };
  if (kind === 'closed') {
    if (!('note' in note)) unfit('it is closed and does not say why');
    if (list(v['tools'], 'tools', 0).length > 0) unfit('it is closed and has tools');
    return { ...base, ...note, tools: [] };
  }
  const issuer = kind === 'oauth' ? address(v['issuer'], 'issuer') : null;
  const sites = [origin, source, ...(issuer === null ? [] : [issuer])].map((u) => siteOf(u.hostname));
  const within: Within = (x, what) => {
    const at = address(x, what);
    return sites.includes(siteOf(at.hostname)) ? at.href : unfit(`${what} is at another site`);
  };
  const entry: DirectoryEntry = {
    ...{ ...base, ...note, tools: isUntried ? [] : toolsOf(v['tools'], o.isDraft === true) },
    ...(v['can'] === undefined ? {} : { can: canOf(v['can']) }),
    ...(v['removeBy'] === undefined ? {} : { removeBy: words(v['removeBy'], 'removeBy') }),
  };
  if (issuer === null) {
    const { key } = v;
    if (!isObject(key)) return unfit('it takes a key and does not say how');
    only(key, ['header', 'page'], 'key');
    const { header, page } = key;
    if (typeof header !== 'string' || !isHeaderName(header) || isRefusedHeader(header))
      return unfit('the key goes into no known header');
    return { ...entry, key: { header, page: within(page, 'the page of the key') } };
  }
  const { registration, issAdvertised, issuer: written } = v;
  if (typeof registration !== 'string' || !REGISTRATIONS.includes(registration))
    return unfit('it does not say how this program becomes known there');
  if (typeof issAdvertised !== 'boolean') return unfit('it does not say whether the issuer names itself');
  if (registration !== 'own_app' && v['guide'] !== undefined) unfit('its guide is for nothing');
  return {
    ...{ ...entry, issAdvertised, registration: registration as NonNullable<DirectoryEntry['registration']> },
    // As the issuer writes itself, for it is compared letter by letter.
    ...(typeof written === 'string' ? { issuer: written } : {}),
    ...(registration === 'own_app' ? { guide: guideOf(v['guide'], id, name, within) } : {}),
    ...(v['signInLasts'] === undefined ? {} : { signInLasts: lastsOf(v['signInLasts']) }),
  };
}

export interface Directory {
  entries: DirectoryEntry[];
  /** What was dropped, one sentence each (rule 31). */
  faults: string[];
  /** What this build does not offer, though the list has it: a service that is not as recorded today (rule 32). */
  leftOut: LeftOut[];
}
export interface LeftOut {
  id: string;
  reason: string;
}
/**
 * Every good entry. One that is wrong is dropped and named, and the others stay. `directory-left-out.json` takes an entry out
 * of a release by its name and with the reason, and its words stay in the list for the day on which it is well again.
 */
export function readDirectory(
  given: unknown = shipped,
  without: unknown = given === shipped ? withheld : [],
): Directory {
  if (!Array.isArray(given)) return { entries: [], faults: ['the directory is no list'], leftOut: [] };
  const entries = new Map<string, DirectoryEntry>();
  const faults: string[] = [];
  for (const [i, v] of (given as unknown[]).entries()) {
    const id =
      isObject(v) && typeof v['id'] === 'string' && ID.test(v['id']) ? v['id'] : `number ${String(i + 1)}`;
    try {
      const entry = readEntry(v);
      if (entries.has(entry.id)) unfit('it is there twice');
      entries.set(entry.id, entry);
    } catch (e) {
      if (!(e instanceof Unfit)) throw e;
      faults.push(`the entry ${id} of the directory is dropped: ${e.message}`);
    }
  }
  const leftOut: LeftOut[] = [];
  for (const v of Array.isArray(without) ? (without as unknown[]) : [null]) {
    try {
      if (!isObject(v)) throw new Unfit('it is no object');
      only(v, ['id', 'reason'], 'it');
      const [id, reason] = [words(v['id'], 'its id', NAME_CHARS), words(v['reason'], 'its reason')];
      if (!entries.delete(id)) unfit(`the directory has no entry ${id}`);
      leftOut.push({ id, reason });
    } catch (e) {
      if (!(e instanceof Unfit)) throw e;
      faults.push(`what is left out of the directory is not right: ${e.message}`);
    }
  }
  return { entries: [...entries.values()], faults, leftOut };
}

/** An entry as the hub of the servers takes it. */
export function listedOf(e: DirectoryEntry): Listed {
  const { id, name, origin, path, issuer, tools, recorded } = e;
  return {
    entry: {
      ...{ id, name, origin, path, tools },
      ...(recorded === undefined ? {} : { recorded }),
      ...(issuer === undefined ? {} : { issuer }),
    },
    ...{ group: e.group, aliases: e.aliases, signIn: e.kind === 'key' ? 'key' : 'oauth' },
    server: {
      url: `${origin}${path}`,
      ...(e.key === undefined ? {} : { headerSecretKeys: [e.key.header] }),
    },
    ...(e.registration === undefined ? {} : { registration: e.registration }),
    ...(e.issAdvertised === undefined ? {} : { issAdvertised: e.issAdvertised }),
    ...(e.kind === 'closed' ? { isClosed: true } : {}),
    ...(e.guide === undefined ? {} : { guide: e.guide.id }),
    ...(e.can === undefined ? {} : { can: e.can }),
    ...(e.key === undefined ? {} : { keyPage: e.key.page }),
    ...(e.removeBy === undefined ? {} : { removeBy: e.removeBy }),
    ...(e.signInLasts === undefined ? {} : { signInLasts: e.signInLasts }),
    ...(e.note === undefined ? {} : { note: e.note }),
  };
}
