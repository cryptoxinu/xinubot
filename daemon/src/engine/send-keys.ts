import { createHmac } from 'node:crypto';
import type { JsonObject, SendTarget, XTarget } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { mailAddress } from '../connectors/shared/mail-address.ts';
import type { Store } from '../store/index.ts';
import { desktopTargetOf } from './registry.ts';
import { meta } from './rows.ts';
import type { DesktopCommit, DesktopDestination, SiteTarget } from './types.ts';

/** The connected services through which a desktop application can send the same message (R-138). */
const SAME_AS_SENT = new Set(['mail', 'apple_messages']);

const sorted = (list: readonly string[]): string[] => [...new Set(list)].sort();

/** One person has one form here, as everywhere: neither capitals nor the way in which a domain is written make another. */
const oneForm = (address: string): string => mailAddress(address) ?? address.trim().toLowerCase();

/** Where a message goes, without what may differ between two copies of it. */
function destination(
  t: SendTarget | DesktopDestination | SiteTarget,
  form: (address: string) => string = oneForm,
): JsonObject {
  if ('kind' in t) return { tag: 'site', origin: t.origin, form: t.formDigest };
  switch (t.channel) {
    case 'mail':
      return { account: t.account, to: sorted([...t.to, ...t.cc, ...t.bcc].map(form)) };
    case 'slack':
      return { account: t.account, to: t.conversation };
    case 'text':
      return { account: t.account, to: t.chat };
    case 'x':
      return { account: t.account, to: placeOnX(t) };
    case 'desktop':
      return { tag: 'desktop', app: t.app, account: t.account ?? null, to: sorted(t.recipients) };
  }
}

/** A post goes to everybody, so what it answers, corrects or follows is all that tells two places apart. */
function placeOnX(t: XTarget): string {
  if (t.byHand !== undefined)
    return t.byHand.follow === undefined ? `like:${t.byHand.like ?? ''}` : `follow:${t.byHand.follow}`;
  if (t.edits !== undefined) return `edit:${t.edits}`;
  if (t.follows !== undefined) return `follows:${t.follows}`;
  return t.replyTo === undefined ? 'public' : `post:${t.replyTo.postId}`;
}

/** Two texts that a reader takes for the same give the same words. */
const sameWords = (text: string): string =>
  text
    .normalize('NFKC')
    .toUpperCase()
    .toLowerCase()
    .normalize('NFKC')
    .replaceAll(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim();

interface SendKeys {
  targetKey: string;
  textDigest: string;
}

const digestOf = (key: string, what: string, words: string): string =>
  createHmac('sha256', Buffer.from(key, 'base64url')).update(`${what}\n${words}`).digest('hex');

/** The two digests by which another copy of a send is found. No other code makes either (R-102). */
export function keysUnder(
  key: string,
  target: SendTarget | DesktopDestination | SiteTarget,
  text: string,
): SendKeys {
  return {
    targetKey: digestOf(key, 'target', canonicalJson(destination(target))),
    textDigest: digestOf(key, 'text', sameWords(text)),
  };
}
/**
 * Every key that a send to this place can have been stored under, the one of today first. An older version kept each address
 * as it was written, and what it has stored goes on to count.
 */
export function placesUnder(key: string, target: SendTarget): string[] {
  const all = [destination(target), destination(target, (address) => address)];
  return [...new Set(all.map((to) => digestOf(key, 'target', canonicalJson(to))))];
}
export const keysFor = (
  store: Store,
  target: SendTarget | DesktopDestination | SiteTarget,
  text: string,
): SendKeys => keysUnder(store.readTx((r) => meta(r, 'digest_key')) ?? '', target, text);

/** The destination of a desktop commit that sends, in the form that a send of the same message has. For keys only. */
export async function destinationOf(
  store: Store,
  c: DesktopCommit,
): Promise<SendTarget | DesktopDestination> {
  const row =
    c.account === undefined
      ? undefined
      : store.readTx((r) =>
          r.prepare('SELECT id, kind, space, binding FROM accounts WHERE id = ?').get([c.account ?? null]),
        );
  const kind = String(row?.['kind']);
  if (row !== undefined && SAME_AS_SENT.has(kind)) {
    const account = {
      id: String(row['id']),
      kind,
      space: String(row['space']),
      binding: Number(row['binding']),
    };
    const found = await desktopTargetOf(kind)?.(account, c.recipients);
    if (found !== undefined && found !== null) return found;
  }
  return {
    ...{ channel: 'desktop', app: c.app, recipients: sorted(c.recipients) },
    ...(c.account === undefined ? {} : { account: c.account }),
  };
}
