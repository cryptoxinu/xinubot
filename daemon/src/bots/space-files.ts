import type { Json, JsonObject } from '@xinu/proto';
import { stringify } from 'yaml';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { NotPlain, plainDocument } from '../plain-yaml.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import { isSlug } from './names.ts';

/** The kinds of sensitive things for which a space has a rule (R-293). */
export const SENSITIVE = ['health', 'money', 'identity', 'address', 'other_people'] as const;
/** `told`: such a thing stays with the bot that was told. `all`: every bot of the space knows it. */
export type Sharing = Readonly<Record<(typeof SENSITIVE)[number], 'told' | 'all'>>;

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};
function plainIn(text: string): unknown {
  try {
    return plainDocument(text).doc.toJS();
  } catch (e) {
    if (e instanceof NotPlain) return wrong('text', `is no plain YAML: ${e.message}`);
    throw e;
  }
}

/** `sharing.yaml`. A file that is not there says `told` of everything. */
export function readSharing(text: string | null): Sharing {
  const top = (text === null ? null : plainIn(text)) ?? {};
  if (!isObject(top) || Object.keys(top).some((k) => k !== 'kinds'))
    return wrong('sharing.yaml', 'holds only "kinds"');
  const kinds = top['kinds'] ?? {};
  if (!isObject(kinds)) return wrong('kinds', 'is a list of names with told or all');
  for (const [kind, who] of Object.entries(kinds)) {
    if (!(SENSITIVE as readonly string[]).includes(kind)) wrong('kinds', 'names something unknown');
    if (who !== 'told' && who !== 'all') wrong(`kinds.${kind}`, 'is told or all');
  }
  return Object.fromEntries(SENSITIVE.map((k) => [k, kinds[k] ?? 'told'])) as Sharing;
}

export const COPY =
  '# A copy to read. What counts is what you signed: a change made here waits until you confirm it in the app.\n';

export interface Entry {
  slug: string;
  value: Json;
}
/** The provider entries of `providers.yaml`, each as the policy keeps it. */
export function readProviders(text: string): Entry[] {
  const top = plainIn(text) ?? {};
  if (!isObject(top) || Object.keys(top).some((k) => k !== 'providers'))
    return wrong('providers.yaml', 'holds only the list "providers"');
  const list = top['providers'] ?? [];
  if (!Array.isArray(list)) return wrong('providers', 'is no list');
  const entries = list.map((value, i): Entry => {
    if (!isObject(value) || !isSlug(value['slug'])) return wrong(`providers[${i}]`, 'has no slug');
    return { slug: value['slug'], value };
  });
  if (new Set(entries.map((e) => e.slug)).size < entries.length) wrong('providers', 'names one twice');
  return entries;
}

export const providersOf = (r: Reader, space: string): Entry[] =>
  itemsInForce(r, 'provider_entry').flatMap(({ key, value }) => {
    const [of, slug] = key.split('/');
    return of === space && slug !== undefined ? [{ slug, value }] : [];
  });
export const writeProviders = (entries: readonly Entry[]): string =>
  COPY +
  stringify({ providers: entries.map((e) => (isObject(e.value) ? { ...e.value, slug: e.slug } : e.value)) });

/** What the owner may see of the accounts of a space in a file: no address of a service and no setting. */
export function writeAccounts(r: Reader, space: string): string {
  const accounts = r
    .prepare("SELECT id, kind, label FROM accounts WHERE space = ? AND state <> 'removing' ORDER BY id")
    .all([space])
    .map((a) => ({ id: a['id'], kind: a['kind'], label: a['label'] }));
  return '# A copy to read. Accounts are added and removed in the app.\n' + stringify({ accounts });
}
