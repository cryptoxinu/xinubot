import type { DraftCard, Json, NoticeCard, XLookedAnswer, XLookedRequest } from '@xinu/proto';
import { putNotice } from '../../engine/health.ts';
import { type Reader, epochOf } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { RouteInput } from '../../routes.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { TransientHandler } from '../../gateway/ports.ts';
import type { Drafts } from '../../voices/drafts.ts';
import { without } from '../../voices/without.ts';
import type { Payer } from './meter.ts';
import { X, type XConnector, whoOf, xRow } from './index.ts';

// After a restore, and after an update that was taken back, the data can be older than the newest post. So nothing goes out
// on X by any way until the owner has looked at the newest posts once (07-contracts, section 13.27).

/** The number that every data begins with. A restore and a way back raise it. */
const FIRST_EPOCH = 1;
const BROWSER = 'browser';
export const MUST_LOOK = 'x_must_look';
export const MUST_LOOK_THERE = 'x_must_look_browser';
const NEWEST = 10;
const MOST_DRAFTS = 200;
/** What the owner can change so that the posts are read. After a restore their limits wait for them, too. */
const OWNERS: ReadonlySet<string> = new Set(['price_unknown', 'out_of_budget', 'paused']);

const isLookedBy = (r: Reader, who: string): boolean => {
  const epoch = epochOf(r);
  if (epoch <= FIRST_EPOCH) return true;
  const row = r.prepare('SELECT epoch FROM x_looks WHERE who = ?').get([who]);
  return row !== undefined && Number(row['epoch']) >= epoch;
};
export const isLooked = (r: Reader, account: string): boolean => isLookedBy(r, account);
const accountsIn = (r: Reader): string[] =>
  r
    .prepare("SELECT id FROM accounts WHERE kind = ? AND state <> 'removing' ORDER BY id")
    .all([X])
    .map((a) => String(a['id']));
/** A browser may be signed in as anybody, so it waits for every account here, and for a word of its own where there is none. */
export function mustBeLookedEverywhere(r: Reader): void {
  const all = accountsIn(r);
  if (!(all.length === 0 ? [BROWSER] : all).every((who) => isLookedBy(r, who))) notLooked();
}
export function mustBeLooked(r: Reader, account: string): void {
  if (!isLooked(r, account)) notLooked();
}
export const LOOK_FIRST = 'Review your recent posts on X after the restore. Other pauses still apply.';
function notLooked(): never {
  throw new XinuError('policy_blocked', LOOK_FIRST, { why: MUST_LOOK });
}
export function setLooked(t: Tx, who: string, deviceId: string | null, now: number): void {
  t.prepare(
    `INSERT INTO x_looks (who, epoch, device_id, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (who) DO UPDATE SET epoch = excluded.epoch, device_id = excluded.device_id, created_at = excluded.created_at`,
  ).run([who, epochOf(t), deviceId, now]);
}
/** For the one button of the notice, where no account of X is connected and only the browser is concerned. */
export const lookedInBrowser = (t: Tx, deviceId: string | null, now: number): void =>
  setLooked(t, BROWSER, deviceId, now);

/** Where the browser alone was stopped by it, the owner can say it with one press: they have X open there. */
export function askInBrowser(t: Tx): void {
  const row = t
    .prepare("SELECT 1 AS n FROM cards WHERE kind = 'notice' AND state = 'open' AND body ->> 'code' = ?")
    .get([MUST_LOOK_THERE]);
  if (accountsIn(t).length > 0 || row !== undefined) return;
  putNotice(t, {
    ...{ code: MUST_LOOK_THERE, text: LOOK_FIRST, actions: ['other', 'ack'] },
    other: { label: 'My newest posts are right' },
  });
}
/** One notice leads to the next account, even if that account has no draft of its own. */
export function askToLook(t: Tx, deviceId: string | null = null): void {
  const first = accountsIn(t).find((id) => !isLooked(t, id));
  const notices = t
    .prepare(
      `SELECT id, body ->> '$.opens.values.account' AS account FROM cards
       WHERE kind = 'notice' AND state = 'open' AND body ->> 'code' = ? ORDER BY rowid`,
    )
    .all([MUST_LOOK]);
  const current = first === undefined ? undefined : notices.shift();
  for (const row of notices) {
    t.updateCard(String(row['id']), { state: 'resolved', resolvedBy: deviceId });
  }
  if (first === undefined || current?.['account'] === first) return;
  const body: NoticeCard = {
    code: MUST_LOOK,
    text: LOOK_FIRST,
    actions: ['open', 'ack'],
    opens: { place: 'connection_sheet', values: { service: X, space: xRow(t, first).space, account: first } },
  };
  if (current === undefined) putNotice(t, body);
  else t.updateCard(String(current['id']), { body });
}

/** Reopening can leave the pause on the card. Keep the draft, its other warnings and its revision intact. */
function refreshCards(t: Tx, account: string): void {
  const cards = t
    .prepare(
      `SELECT c.id, c.body FROM drafts d JOIN cards c ON c.id = d.card_id
       WHERE d.account_id = ? AND d.state IN ('open', 'prepared') AND c.state = 'open'
         AND c.kind = 'draft' AND c.body ->> '$.x.mustLook' = 1`,
    )
    .all([account]);
  for (const row of cards) {
    const body = JSON.parse(String(row['body'])) as DraftCard;
    if (body.x === undefined) continue;
    const x = { ...without(body.x, 'mustLook'), says: body.x.says.filter((line) => line !== LOOK_FIRST) };
    t.updateCard(String(row['id']), { body: { ...body, x } });
  }
}

export interface LookParts {
  clock: Clock;
  store: () => Store;
  log: () => Logger;
  x: XConnector;
  drafts: () => Drafts | null;
  /** The owner has said that this draft stands at X already. */
  stands: (t: Tx, draftId: string, deviceId: string) => void;
}
type Asked = RouteInput<XLookedRequest>;

/** `POST /accounts/{id}/x-looked`: what is to be looked at, and with `right` the owner's one word that it is so. */
export function lookedRoute(p: LookParts): TransientHandler<Asked> {
  const drafts = (r: Reader, account: string): XLookedAnswer['drafts'] => {
    const book = p.drafts();
    if (book === null) return [];
    return r
      .prepare(
        // A restore ends what was open, and says of each such draft that it may have gone.
        `SELECT id FROM drafts WHERE account_id = ? AND (state IN ('open', 'prepared', 'handed_off', 'sending')
             OR (state = 'expired' AND context ->> 'mayHaveGone' = 1))
           AND text_blob NOT LIKE 'purged:%' ORDER BY edited_at DESC, id LIMIT ?`,
      )
      .all([account, MOST_DRAFTS])
      .map((row) => {
        const d = book.read(r, String(row['id']));
        return { draftId: d.id, rev: d.rev, text: book.textOf(r, d), at: d.editedAt };
      });
  };
  const page = (r: Reader, account: string): XLookedAnswer => {
    const me = whoOf(xRow(r, account));
    return {
      ...{ epoch: epochOf(r), looked: isLooked(r, account), drafts: drafts(r, account) },
      url: me === null ? 'https://x.com' : `https://x.com/${me.handle}`,
    };
  };
  /** A reading counts under the work for which a post was last written there. */
  const payerOf = (r: Reader, account: string): Payer | null => {
    const row = r
      .prepare('SELECT id, run_id FROM drafts WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
      .get([account]);
    return row === undefined ? null : { runId: String(row['run_id']), stepId: String(row['id']) };
  };
  async function newest(account: string): Promise<Pick<XLookedAnswer, 'posts' | 'why'>> {
    const { row, by } = p.store().readTx((r) => ({ row: xRow(r, account), by: payerOf(r, account) }));
    const me = whoOf(row);
    if (me === null || by === null) return { why: 'Open X and look at your newest posts there.' };
    try {
      const posts = await p.x.mine(row, NEWEST, { by, beside: true });
      return {
        posts: posts.map(({ id, text, at }) => ({
          ...{ postId: id, text, url: `https://x.com/${me.handle}/status/${id}` },
          ...(at === null ? {} : { at }),
        })),
      };
    } catch (e) {
      p.log().error('x.look', e, { account });
      const why = e instanceof XinuError && OWNERS.has(e.code) ? `${e.message}. ` : '';
      return { why: `${why}Your posts could not be read. Open X and look at them there.` };
    }
  }

  return {
    async run({ params, body }, c) {
      const account = params['id'] ?? '';
      const { right } = body;
      if (right === undefined) {
        const seen = p.store().readTx((r) => page(r, account));
        return { status: 200, response: { ...seen, ...(await newest(account)) } as unknown as Json };
      }
      const said = p.store().tx((t) => {
        xRow(t, account);
        if (right.epoch !== epochOf(t))
          throw new XinuError('stale_epoch', 'the data was restored once more since you looked');
        // Older apps can still confirm without marking anything. Never infer a revision from the current draft.
        const { there, revs = [] } = right;
        const open = new Map(drafts(t, account).map((d) => [d.draftId, d.rev]));
        if (
          revs.length !== there.length ||
          new Set(there).size !== there.length ||
          there.some((id, index) => open.get(id) !== revs[index])
        )
          throw new XinuError('conflict', 'Review the latest drafts before marking them as posted.');
        setLooked(t, account, c.deviceId, p.clock.now());
        for (const id of there) p.stands(t, id, c.deviceId);
        refreshCards(t, account);
        askToLook(t, c.deviceId);
        return page(t, account);
      });
      return { status: 200, response: said as unknown as Json };
    },
    /** It can have been done or not: what stands now says it. */
    present: (_op, _c, { params }) => ({
      status: 200,
      response: p.store().readTx((r) => page(r, params['id'] ?? '')) as unknown as Json,
    }),
  };
}
