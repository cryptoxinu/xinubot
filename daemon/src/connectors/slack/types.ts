import type { JsonObject } from '@xinu/proto';
import type { DigestInput } from '../shared/message-source.ts';

/** `accounts.config` of a workspace. The list holds exceptions alone: whatever is not in it is read and not written to. */
export interface SlackConfig {
  workspaceId?: string;
  ownerUserId?: string;
  /** `https://<workspace>.slack.com`, for the links that the owner opens. */
  url?: string;
  reopened?: Record<string, number>;
  /** `at`: when posting there was allowed. */
  conversations?: { id: string; access: 'none' | 'write'; epoch?: number; at?: number }[];
}
export type Access = 'none' | 'read' | 'write';

export interface SlackChannel {
  id: string;
  name: string;
  kind: 'public' | 'private' | 'dm' | 'group_dm';
  /** Null in a list: Slack says it of one conversation at a time. */
  memberCount: number | null;
  /** Somebody of another company reads it. */
  external: boolean;
  access: Access;
}
/** What a reply answers, and what a digest or a tool gives to the writer of drafts. */
export type SlackRef = {
  channel: 'slack';
  account: string;
  conversation: string;
  threadTs: string;
  ts: string;
};
export interface SlackFile {
  name: string;
  mediaType: string;
  size: number;
}
export interface SlackMessage {
  ref: SlackRef;
  channelId: string;
  ts: string;
  /** The first message of its thread; null when it stands in the conversation itself. */
  threadTs: string | null;
  authorId: string;
  authorName: string;
  text: string;
  at: number;
  replyCount: number;
  edited: boolean;
  /** By the owner's own id, and never by `@here` or a group. */
  mentionsOwner: boolean;
  permalink: string;
  files: SlackFile[];
}
/** One message with what code alone knows of it. */
export interface Read extends SlackMessage {
  isOwn: boolean;
  /** Everybody or a group was called: `@here`, `@channel`, `@everyone`, `@team`. */
  callsMany: boolean;
  /** The newest reply that Slack names, for a message that began a thread. */
  latestReply: string | null;
}

/** What is after `afterTs`, up to `untilTs` and with it. */
export type Range = {
  afterTs: string;
  untilTs: string;
};
export type GapWhy = 'offline' | 'old_thread' | 'limit' | 'no_access';
export interface Coverage {
  covered: Range[];
  gaps: (Range & { why: GapWhy })[];
}
export type Rank = 1 | 2 | 3 | 4;
export interface DigestThread {
  /** `<account id>/<conversation>/<ts>`, of its newest unread message. */
  ref: string;
  rank: Rank;
  channelId: string;
  channelName: string;
  permalink: string;
  /** How the thread began, for whoever reads the rest. */
  seen: SlackMessage[];
  unread: SlackMessage[];
}
export interface SlackDigest extends DigestInput {
  incomplete?: boolean;
  ranges: Record<string, Coverage>;
  threads: DigestThread[];
  /** So many messages of this conversation did not fit in. */
  omittedBy: Record<string, number>;
  /** The conversations that could not be read. */
  unreadable: string[];
}

/** A conversation as Slack describes it, as far as code reads it. */
export interface Conversation {
  id: string;
  name: string;
  kind: SlackChannel['kind'];
  /** Of a direct message: the other person. */
  user: string | null;
  isMember: boolean;
  isArchived: boolean;
  external: boolean;
  memberCount: number | null;
  /** The other companies of a shared conversation. */
  teams: string[];
}
export interface Person {
  id: string;
  name: string;
  /** A guest of the workspace. */
  isGuest: boolean;
  /** Of another company. */
  isOutsider: boolean;
  team: string;
}
/** Who reads a conversation, as it is at this moment. `isWhole`: false when Slack did not say all of it. */
export interface Audience {
  name: string;
  members: string[];
  guests: string[];
  outsiders: string[];
  organisations: string[];
  isArchived: boolean;
}
export type RawMessage = JsonObject;

/** The time in the id of a message, which is also its place in the order. */
export const atOf = (ts: string): number => Math.floor(Number(ts) * 1000);
/** Slack compares them as numbers with six places. As text two of the same length compare the same. */
export function compareTs(a: string, b: string): number {
  const [[as = '', af = ''], [bs = '', bf = '']] = [a.split('.'), b.split('.')];
  const seconds = as.length - bs.length || (as < bs ? -1 : as > bs ? 1 : 0);
  if (seconds !== 0) return seconds;
  const [x, y] = [af.padEnd(6, '0'), bf.padEnd(6, '0')];
  return x < y ? -1 : x > y ? 1 : 0;
}
export const newestOf = (a: string, b: string): string => (compareTs(a, b) >= 0 ? a : b);
export const oldestOf = (a: string, b: string): string => (compareTs(a, b) <= 0 ? a : b);
export const tsAt = (ms: number): string =>
  `${Math.floor(ms / 1000)}.${String(Math.floor(ms % 1000) * 1000).padStart(6, '0')}`;
/** What a message or a thread is named by. Anything else names none. */
export const isTs = (s: string): boolean => /^\d{1,12}\.\d{6}$/.test(s);
export const isConversation = (s: string): boolean => /^[CDG][A-Z0-9]{1,30}$/.test(s);
export const isUser = (s: string): boolean => /^[UW][A-Z0-9]{1,30}$/.test(s);
