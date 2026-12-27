import type { MessageBlock, MessageLinkCard, MessageLinksAnswer } from '@xinu/proto';
import { type RouteInput, mount } from '../../routes.ts';
import type { Reader } from '../../engine/rows.ts';
import { addressesIn, plainAddress } from '../../web/address-record.ts';
import { DAY_MS } from '../../web/cache.ts';
import type { LinkCard } from '../../web/link-cards.ts';
import { noteLinkPicture } from '../files.ts';
import type { Parts } from '../parts.ts';
import { Visibility, hidden } from '../private.ts';

/** Beside each other. More of them are a list, and that is what the words are for. */
const MOST_CARDS = 6;
/** So many addresses of one message are looked up. */
const MOST_ASKED = 48;
/** A card lives a day from when it was made, which is a little after the step that opened its page. */
const CARD_MS = DAY_MS + 60 * 60 * 1000;

interface Said {
  space: string;
  urls: string[];
}

/**
 * The addresses in what a bot said, for a device that sees the talk. A page that only a talk of another device opened is
 * not told of: a card does not say who opened its page, so there is none in that space while it could be such a one.
 */
function linksIn(r: Reader, id: string, deviceId: string, now: number): Said {
  const row = r
    .prepare(
      `SELECT m.thread_id, m.role, m.blocks, t.space FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE m.id = ?`,
    )
    .get([id]);
  const seen = new Visibility(r, deviceId);
  if (row === undefined || !seen.thread(String(row['thread_id']))) return hidden('message');
  const space = String(row['space']);
  if (row['role'] !== 'bot' && row['role'] !== 'peer') return { space, urls: [] };
  if (!seen.all && isReadElsewhere(r, space, deviceId, now)) return { space, urls: [] };
  const text = (JSON.parse(String(row['blocks'])) as MessageBlock[])
    .flatMap((b) => (b.type === 'text' && b.checkpoint !== true ? [b.text] : []))
    .join('\n');
  const urls = addressesIn(text).flatMap((url) => plainAddress(url)?.href ?? []);
  return { space, urls: [...new Set(urls)].slice(0, MOST_ASKED) };
}

/**
 * Whether a talk that is private to another device used a tool in this space while a card of it can still be there. Of
 * any tool, as more than one opens pages.
 */
const isReadElsewhere = (r: Reader, space: string, deviceId: string, now: number): boolean =>
  r
    .prepare(
      `SELECT 1 FROM threads h JOIN runs g ON g.thread_id = h.id JOIN steps s ON s.run_id = g.id
       WHERE h.private_to IS NOT NULL AND h.private_to <> ? AND g.space = ? AND s.kind = 'tool'
         AND ifnull(s.ended_at, ?) > ? LIMIT 1`,
    )
    .get([deviceId, space, now, now - CARD_MS]) !== undefined;

const cardOf = ({ url, title, site, icon, picture }: LinkCard): MessageLinkCard => ({
  ...{ url, title, site },
  ...(icon === undefined ? {} : { icon: icon.sha256 }),
  ...(picture === undefined ? {} : { picture: picture.sha256 }),
});

/**
 * The cards of the pages that the host has read and that a message names. The app sends the id of the message and no
 * address, and whatever has no card stays a link: nothing is fetched for it (L09 rule 29, L16 rule 24a).
 */
export function mountLinks(p: Parts): void {
  mount<RouteInput, MessageLinksAnswer>('GET /messages/{id}/links', {
    async prepare({ params }, c): Promise<Map<string, LinkCard>> {
      const { store, clock } = p.host();
      const { space, urls } = store.readTx((r) => linksIn(r, params['id'] ?? '', c.deviceId, clock.now()));
      const found = new Map<string, LinkCard>();
      const cards = urls.length === 0 ? null : await p.owners.toRead('linkCards');
      if (cards === null) return found;
      for (const url of urls) {
        const card = await cards.of(space, url);
        if (card !== null) found.set(url, card);
      }
      return found;
    },
    handle(t, { params }, c, prepared) {
      const now = p.host().clock.now();
      const found = prepared as Map<string, LinkCard>;
      // Looked at again, as the message can have gone meanwhile. Two addresses can lead to one page.
      const { urls } = linksIn(t, params['id'] ?? '', c.deviceId, now);
      const pages = new Map(
        urls.flatMap((url) => found.get(url) ?? []).map((card) => [card.url, cardOf(card)]),
      );
      const cards = [...pages.values()].slice(0, MOST_CARDS);
      for (const { icon, picture } of cards)
        for (const sha of [icon, picture]) if (sha !== undefined) noteLinkPicture(t, c.deviceId, sha, now);
      return { status: 200, response: { cards } };
    },
  });
}
