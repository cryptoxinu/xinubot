import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import { isLocalOnly } from '../policy/settings.ts';
import type { OrderAnswer } from '../policy/types.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { appKeyOf, canonicalAddress, formDigestOf } from './app-key.ts';
import { drawCard } from './card.ts';
import { orderedBy } from './instruction.ts';
import type { ErrandParts } from './parts.ts';
import { errandsWhere, putErrand, readErrand } from './store.ts';
import { CHAT } from './talk.ts';
import type { Errand } from './types.ts';
import { LONGEST_MS, MOST_MICRO, OVER } from './types.ts';

/** As long as a sheet has room for. */
const MOST_PURPOSE = 200;

export interface Asked {
  address: string;
  purpose: string;
  for?: string;
  /** The run of the comparison whose row gave the address. */
  fromRun?: string;
  /** It is a chat with a support desk. */
  chat?: true;
}
export interface Instruction {
  from?: string;
  order?: OrderAnswer;
}
export interface Who {
  runId: string;
  threadId: string;
  bot: string;
  space: string;
}

function requireRow(r: Reader, space: string, id: string): void {
  const row = r
    .prepare('SELECT 1 AS n FROM records WHERE id = ? AND space = ? AND deleted_at IS NULL')
    .get([...[id, space]]);
  if (row === undefined) throw new XinuError('not_found', 'there is no such row in this space');
}

/**
 * Writes down whom the owner has asked for what, before any page is read (rule 1). What a run wants that began by itself
 * stays a proposal: nothing is opened before they press "Start".
 */
export function begin(p: ErrandParts, t: Tx, a: Asked, who: Who, { from, order }: Instruction): Errand {
  if (isLocalOnly(t, who.space))
    throw new XinuError('policy_blocked', 'this space stays on this Mac, and a form sends to others');
  const canonical = canonicalAddress(a.address);
  const url = URL.parse(a.address);
  if (canonical === null || url?.protocol !== 'https:')
    throw new XinuError('invalid_argument', 'give the address of the form as https://…');
  if (a.for !== undefined) requireRow(t, who.space, a.for);
  const isChat = a.chat === true;
  if (!isChat && a.purpose.startsWith(CHAT))
    throw new XinuError('invalid_argument', 'say with `chat` that this is a support chat');
  const purpose = isChat ? `${CHAT}${a.purpose}`.slice(0, MOST_PURPOSE) : a.purpose;
  const key = p.key.now();
  const formDigest = formDigestOf(key, canonical);
  const appKey = appKeyOf(key, { space: who.space, formDigest });
  const mine = errandsWhere(t, 'run_id = ? AND form_digest = ? AND for_id IS ? ORDER BY created_at DESC', [
    ...[who.runId, formDigest, a.for ?? null],
  ]);
  const there = mine.find(
    (e) => !OVER.has(e.state) && e.state !== 'interrupted' && (e.plan.chat !== undefined) === isChat,
  );
  if (there !== undefined) return there;
  const now = p.clock.now();
  const by = orderedBy(t, who.runId, order);
  const id = p.newId('ern');
  putErrand(t, {
    ...{ id, ...who, appKey, formDigest, address: a.address, origin: url.origin, purpose, by },
    ...(a.for === undefined ? {} : { forId: a.for }),
    ...(by === null ? { proposedBy: from ?? 'the bot itself' } : {}),
    ...{ state: by === null ? 'proposed' : 'planning', step: by === null ? 'proposed' : 'working' },
    rev: 0,
    plan: {
      ...{ pages: [], isWhole: false, lines: [], submit: false, classed: [], files: [], more: [], at: 1 },
      limit: { microUsd: MOST_MICRO, until: now + LONGEST_MS },
      ...(a.fromRun === undefined ? {} : { fromRun: a.fromRun }),
      ...(isChat ? { chat: { seen: {}, mine: [], log: [], unread: [] } } : {}),
    },
    ...{
      proof: {},
      labels: { ...NONE, spaces: [who.space], untrusted: true },
      createdAt: now,
      updatedAt: now,
    },
  });
  const e = readErrand(t, id);
  return by === null ? drawCard(p, t, e) : e;
}
