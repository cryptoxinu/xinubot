import type { Json, JsonObject } from '@xinu/proto';

/**
 * All that this program can ask of the Bot API (rule 18). Nothing here marks a chat as read, shows that somebody types, sets
 * a webhook or deletes anything, and `tg.methods_closed` holds the list against the rule.
 */
export const METHODS = [
  ...(['getMe', 'getWebhookInfo', 'getUpdates', 'getBusinessConnection'] as const),
  ...(['sendMessage', 'getFile', 'leaveChat'] as const),
] as const;
export type Method = (typeof METHODS)[number];

/** What the bot asks for once it is connected: its connection, the messages of it, and where somebody put the bot. */
export const WANTED = [
  ...(['business_connection', 'business_message', 'edited_business_message'] as const),
  ...(['deleted_business_messages', 'my_chat_member'] as const),
] as const;
/** While the link of the set-up is open: also what is written to the bot itself. */
export const WANTED_AT_SETUP = [
  ...(['message', 'business_connection', 'business_message', 'my_chat_member'] as const),
] as const;
/** The one right that the bot needs (rule 16). */
export const REPLY = 'can_reply';

export interface Me {
  id: string;
  username: string;
  mayBeConnected: boolean;
  mayJoinGroups: boolean;
}
export interface Person {
  id: string;
  name: string;
}
export interface Connection {
  id: string;
  user: Person;
  isEnabled: boolean;
  /** The names of all rights that were given. */
  rights: string[];
}
/** `fileId` is missing where the service lets nobody save it. */
export interface Attached {
  kind: 'photo' | 'document' | 'other';
  name?: string;
  bytes?: number;
  mediaType?: string;
  fileId?: string;
}
export interface BotMessage {
  id: string;
  connectionId: string;
  chat: { id: string; type: string; title: string };
  from: Person;
  /** It was sent by the bot, for the owner. */
  isByBot: boolean;
  at: number;
  editedAt?: number;
  text: string;
  replyTo?: string;
  attachment?: Attached;
}
type What =
  | { kind: 'connection'; connection: Connection }
  | { kind: 'message' | 'edited'; message: BotMessage }
  | { kind: 'deleted'; connectionId: string; chat: string; messageIds: string[] }
  | { kind: 'membership'; chat: { id: string; title: string }; isIn: boolean }
  /** Somebody wrote to the bot itself. */
  | { kind: 'to_bot'; from: Person; text: string }
  /** Nothing that is asked for, or in a form that nobody here knows. */
  | { kind: 'other' };
export type Update = { id: number } & What;

// -- What came, read field by field: all of it is from outside.

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const objectIn = (v: unknown): JsonObject => (isObject(v) ? v : {});
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
/** Ids have at most 52 bits, so a number holds each of them. Empty where there is none. */
const idIn = (v: unknown): string => (isId(v) ? String(v) : '');
const nameOf = (v: JsonObject): string =>
  [v['first_name'], v['last_name']]
    .map(text)
    .filter((s) => s !== '')
    .join(' ') || text(v['title']);

export function meIn(v: Json): Me | null {
  const me = objectIn(v);
  const [id, username] = [idIn(me['id']), text(me['username'])];
  if (id === '' || !/^\w{3,64}$/.test(username)) return null;
  return {
    ...{ id, username },
    ...{
      mayBeConnected: me['can_connect_to_business'] === true,
      mayJoinGroups: me['can_join_groups'] === true,
    },
  };
}
export function connectionIn(v: unknown): Connection | null {
  const c = objectIn(v);
  const user = objectIn(c['user']);
  const [id, userId] = [text(c['id']), idIn(user['id'])];
  if (id === '' || userId === '') return null;
  const rights = Object.entries(objectIn(c['rights'])).flatMap(([name, is]) => (is === true ? [name] : []));
  return { id, user: { id: userId, name: nameOf(user) }, isEnabled: c['is_enabled'] === true, rights };
}

/** Kinds that are named and never fetched (rule 12). */
const NEVER_FETCHED = [
  ...['animation', 'audio', 'sticker', 'story', 'video', 'video_note', 'voice', 'paid_media', 'contact'],
  ...['location', 'venue', 'poll', 'dice', 'checklist', 'game', 'invoice'],
];
function attachedIn(m: JsonObject): Attached | undefined {
  const mayBeSaved = m['has_protected_content'] !== true;
  const about = (f: JsonObject): Pick<Attached, 'bytes' | 'fileId'> => ({
    ...(isId(f['file_size']) ? { bytes: f['file_size'] } : {}),
    ...(mayBeSaved && text(f['file_id']) !== '' ? { fileId: text(f['file_id']) } : {}),
  });
  if (Array.isArray(m['photo'])) {
    // The same picture in several sizes, the largest last.
    const largest = objectIn(m['photo'].at(-1));
    return { kind: 'photo', ...about(largest), mediaType: 'image/jpeg' };
  }
  // A moving picture comes with a document of the same file, and is none that is fetched.
  const other = NEVER_FETCHED.find((k) => m[k] !== undefined);
  if (other !== undefined) return { kind: 'other', name: other.replaceAll('_', ' ') };
  if (!isObject(m['document'])) return undefined;
  const d = m['document'];
  return {
    ...{ kind: 'document', ...about(d) },
    ...(text(d['file_name']) === '' ? {} : { name: text(d['file_name']) }),
    ...(text(d['mime_type']) === '' ? {} : { mediaType: text(d['mime_type']) }),
  };
}
function messageIn(v: unknown): BotMessage | null {
  const m = objectIn(v);
  const [chat, from] = [objectIn(m['chat']), objectIn(m['from'])];
  const [id, chatId, connectionId] = [
    idIn(m['message_id']),
    idIn(chat['id']),
    text(m['business_connection_id']),
  ];
  if (id === '' || chatId === '' || connectionId === '' || !isId(m['date'])) return null;
  const replyTo = idIn(objectIn(m['reply_to_message'])['message_id']);
  const attachment = attachedIn(m);
  return {
    ...{ id, connectionId, chat: { id: chatId, type: text(chat['type']), title: nameOf(chat) } },
    ...{
      from: { id: idIn(from['id']), name: nameOf(from) },
      isByBot: m['sender_business_bot'] !== undefined,
    },
    at: m['date'] * 1000,
    ...(isId(m['edit_date']) ? { editedAt: m['edit_date'] * 1000 } : {}),
    text: text(m['text']) || text(m['caption']),
    ...(replyTo === '' ? {} : { replyTo }),
    ...(attachment === undefined ? {} : { attachment }),
  };
}

/** Whether the bot is in that chat now, by the word of the service for it. */
const isInside = (member: JsonObject): boolean =>
  ['member', 'administrator', 'creator'].includes(text(member['status'])) ||
  (member['status'] === 'restricted' && member['is_member'] === true);

function whatOf(u: JsonObject): What {
  const connection = connectionIn(u['business_connection']);
  if (connection !== null) return { kind: 'connection', connection };
  for (const [name, kind] of [
    ['business_message', 'message'],
    ['edited_business_message', 'edited'],
  ] as const) {
    const message = messageIn(u[name]);
    if (message !== null) return { kind, message };
  }
  if (isObject(u['deleted_business_messages'])) {
    const d = u['deleted_business_messages'];
    const ids = Array.isArray(d['message_ids']) ? d['message_ids'].map(idIn).filter((x) => x !== '') : [];
    return {
      ...{ kind: 'deleted', connectionId: text(d['business_connection_id']) },
      ...{ chat: idIn(objectIn(d['chat'])['id']), messageIds: ids },
    };
  }
  if (isObject(u['my_chat_member'])) {
    const m = u['my_chat_member'];
    const chat = objectIn(m['chat']);
    // In a chat with one person this says that they have opened or blocked the bot.
    if (chat['type'] === 'private' || idIn(chat['id']) === '') return { kind: 'other' };
    return {
      ...{ kind: 'membership', chat: { id: idIn(chat['id']), title: nameOf(chat) } },
      isIn: isInside(objectIn(m['new_chat_member'])),
    };
  }
  if (isObject(u['message'])) {
    const m = u['message'];
    const from = objectIn(m['from']);
    const isPerson = objectIn(m['chat'])['type'] === 'private' && from['is_bot'] !== true;
    if (isPerson && idIn(from['id']) !== '')
      return { kind: 'to_bot', from: { id: idIn(from['id']), name: nameOf(from) }, text: text(m['text']) };
  }
  return { kind: 'other' };
}
/** Null for an answer that is no list of updates. One update in an unknown form is passed over, and holds up no other. */
export function updatesIn(v: Json): Update[] | null {
  if (!Array.isArray(v)) return null;
  return v
    .flatMap((x): Update[] =>
      isObject(x) && isId(x['update_id']) ? [{ id: x['update_id'], ...whatOf(x) }] : [],
    )
    .sort((a, b) => a.id - b.id);
}
