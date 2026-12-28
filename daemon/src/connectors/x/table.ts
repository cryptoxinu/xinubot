import type { XUnit } from '../../models/types.ts';

/** How X's own interface stands in the price book. */
export const X_PRICE = { provider: 'x', model: 'api' } as const;
export type Units = Partial<Record<XUnit, number>>;

/** What one request to X is for. */
export interface XRequest {
  op: XOperation;
  /** The most posts that a read may bring. */
  limit?: number;
  /** The authors are asked for by name. X counts each as a person that was read. */
  names?: boolean;
  /** The text holds a link. */
  link?: boolean;
  /** The app at X is registered by this very account. Only then are its own data cheap. */
  ownApp?: boolean;
}

const own = ({ ownApp = false, limit = 1 }: XRequest): Units => ({
  [ownApp ? 'x_own_read' : 'x_read']: limit,
});
const named = ({ names = false, limit = 1 }: XRequest): Units => (names ? { x_user_read: limit } : {});
const post = ({ link = false }: XRequest): Units => ({ [link ? 'x_post_create_link' : 'x_post_create']: 1 });

/** The most that each request can cost (07-contracts, section 13.27). What has no row here is never asked for. */
const TABLE = {
  who: () => ({ x_user_read: 1 }),
  mine: own,
  replies: (q) => ({ ...own(q), ...named(q) }),
  conversation: (q) => ({ x_read: q.limit ?? 1, ...named(q) }),
  post,
  answer: ({ link = false }) => ({ [link ? 'x_post_create_link' : 'x_reply_called']: 1 }),
  look: () => ({ x_read: 1 }),
  correction: post,
  media: () => ({ x_media: 1 }),
  media_note: () => ({ x_media_note: 1 }),
  delete_own: () => ({ x_delete: 1 }),
} satisfies Record<string, (q: XRequest) => Units>;
export type XOperation = keyof typeof TABLE;

/** Null: nobody has said what this costs. */
export function unitsOf(q: XRequest): Units | null {
  if (!Object.hasOwn(TABLE, q.op)) return null;
  const row: (q: XRequest) => Units = TABLE[q.op];
  return row(q);
}
