import type { Json, JsonObject } from '@xinu/proto';

/**
 * What the owner has signed of a further Mac of theirs: an item of the kind `thing_setting` for each thing that it may
 * help with. Without one it may do nothing (L30).
 */
export const NODE_KEYS = 'node:';
/** `files` is a port for a later lane. Nothing in this version offers it to the owner, and no Mac says that it has it. */
export const NAMESPACES = ['house', 'files'] as const;
export type Namespace = (typeof NAMESPACES)[number];

export const nodeKey = (device: string, namespace: Namespace): string =>
  `${NODE_KEYS}${device}:ns:${namespace}`;
/** Null: it is none of these keys. */
export function nodeIn(key: string): { device: string; namespace: Namespace } | null {
  const [, device, name] = /^node:(dev_[0-9A-Z]{26}):ns:([a-z]+)$/.exec(key) ?? [];
  const namespace = NAMESPACES.find((n) => n === name);
  return device === undefined || namespace === undefined ? null : { device, namespace };
}

/** Raised whenever `houseWords` says something else. What was signed before counts no more then. */
const VERSION = 1;
export const MOST_HOME_NAME = 40;

/** The house in which that Mac stands: its name, and the network that is meant, as a hash which names none. */
export interface SignedHouse {
  name: string;
  mark: string;
}
export const houseValue = ({ name, mark }: SignedHouse): Json => ({ v: VERSION, name, mark });

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Null for whatever is not the value of this version, letter by letter. */
export function houseIn(value: unknown): SignedHouse | null {
  if (!isObject(value) || Object.keys(value).sort().join() !== 'mark,name,v') return null;
  const { v, name, mark } = value;
  if (v !== VERSION || typeof name !== 'string' || typeof mark !== 'string') return null;
  const isName = name.trim() === name && name !== '' && name.length <= MOST_HOME_NAME;
  return isName && !/\p{C}/u.test(name) && /^[\w-]{43}$/.test(mark) ? { name, mark } : null;
}

/** What the owner signs, in sentences. `mac` and `house` as the sheet quotes them. */
export const houseWords = (mac: string, house: string): string[] => [
  `The Mac ${mac} may find and use the things of the house ${house}, for you, your bots and your routines.`,
  'The network that this Mac is in now is that house. In any other network it does nothing there.',
  'It cannot sign or approve anything for you, and it gets no other right. Take it back at any time under Devices.',
];
