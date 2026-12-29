import type { DraftCard, DraftOnX, Labels, XAnswered, XPostState, XTarget } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { type Part, partsOf } from '../../outbound/series.ts';
import { seriesOf } from '../../policy/series.ts';
import type { BlobStore } from '../../store/index.ts';
import type { Draft } from '../../voices/types.ts';
import type { Claims } from './claims.ts';
import { X, whoOf, xRow } from './index.ts';
import { LOOK_FIRST, isLooked } from './looked.ts';
import { privateIn } from './private.ts';
import type { XSender } from './send.ts';
import { isLong, looksOf, namesOthers, wouldRefuse } from './text.ts';

/** From here on the card says what it costs. */
const WORTH_SAYING_MICRO = 100_000;
const postUrl = (handle: string, id: string): string => `https://x.com/${handle}/status/${id}`;

const idOf = (source: string): string => source.split('/')[0] ?? '';

/** What the state of its send says of a post. Every other one waits. */
const BECAME: ReadonlyMap<string, XPostState> = new Map([
  ['confirmed', 'stands'],
  ['unconfirmed', 'unknown'],
  ['dispatched', 'going'],
  ['failed', 'refused'],
]);
const KNOWN: Readonly<Record<string, string>> = {
  ...{ memory: 'what Xinu Bot remembers', people: 'your contacts', computer: 'your computer' },
  ...{ tracker: 'a tracker', files: 'your files' },
};
/** What the card of a draft for X shows beside its text: each post as it will stand, and what became of it. */
export function xCardPart(p: { claims: Claims; sender: XSender; blobs: () => Pick<BlobStore, 'readNow'> }) {
  /** What everybody would read of what only the owner knows (rule 6). */
  function drawsOn(r: Reader, d: Draft, text: string, labels: Labels): string[] {
    if (!labels.private) return [];
    // Of the account itself nothing is private that stands there for everybody.
    const others = labels.privateSources.filter((s) => idOf(s) !== d.accountId);
    const names = privateIn(r, p.blobs(), { d, text, sources: others }).map((s) => {
      const id = idOf(s);
      const label = r.prepare('SELECT label FROM accounts WHERE id = ?').get([id])?.['label'];
      return typeof label === 'string' ? label : (KNOWN[id.split(':')[0] ?? ''] ?? 'something private');
    });
    const all = [...new Set(names)].sort();
    if (all.length === 0) return [];
    return [`This draws on what is private: ${all.join(', ')}. Everybody can read a post.`];
  }
  function stateOf(r: Reader, actionId: string | undefined): XPostState {
    if (actionId === undefined) return 'waits';
    const state = r.prepare('SELECT state FROM actions WHERE id = ?').get([actionId])?.['state'];
    return BECAME.get(String(state)) ?? 'waits';
  }
  return (r: Reader, d: Draft, text: string, labels: Labels): Partial<DraftCard> => {
    const target = d.target as unknown as XTarget;
    const row = rowOf(r, d.accountId);
    const handle = row === null ? undefined : whoOf(row)?.handle;
    const parts = partsOf(X, target, text);
    // A draft that a purge has blanked knows nothing of what it was about.
    const { shown = {} } = d.context as { shown?: { answers?: XAnswered; was?: XAnswered } };
    const looks = parts.map((part) => looksOf(part.text));
    const members = d.actionId === null ? [] : seriesOf(r, d.actionId).map((m) => m.actionId);
    const ids = members.length > 0 ? members : d.actionId === null ? [] : [d.actionId];
    const mustLook = row !== null && !isLooked(r, row.id);
    const inIt = [handle, shown.answers?.author, target.replyTo?.author].filter((h) => h !== undefined);
    const isOver = d.state === 'sent' || d.state === 'discarded' || d.state === 'expired';
    const says = isOver
      ? []
      : [
          ...(mustLook ? [LOOK_FIRST] : []),
          ...drawsOn(r, d, text, labels),
          ...(target.replyTo !== undefined && shown.answers === undefined
            ? [`Check the post at https://x.com/i/status/${target.replyTo.postId} before opening X to reply.`]
            : []),
          ...target.attachments.map(({ xPicture }, n) => {
            if (xPicture === undefined) return 'Draft this post again with a description for each picture.';
            const origin = xPicture.madeWithAi ? ' (made with AI)' : '';
            return `Picture ${n + 1}${origin}: ${xPicture.description}`;
          }),
          ...looks.flatMap((one, n) => {
            const no = wouldRefuse(one, n === 0 ? target.attachments.length : 0);
            const which = looks.length === 1 ? '' : `Post ${n + 1}: `;
            const others = namesOthers(one, inIt);
            const long = isLong(one);
            return [
              ...(no === null ? [] : [`${which}${no}.`]),
              ...(long === null ? [] : [`${which}${long}`]),
              ...(others === null ? [] : [`${which}${others}`]),
            ];
          }),
        ];
    // By hand is offered where X lets no program do it, and where nobody has signed in there.
    const isByHand =
      target.byHand !== undefined ||
      d.context.byHand === 'x' ||
      d.context.canSend === 'copy_only' ||
      (handle === undefined && target.edits === undefined && parts.length === 1);
    const cost = isOver || isByHand ? null : costOf(parts, handle);
    const x: DraftOnX = {
      ...(handle === undefined ? {} : { handle: `@${handle}` }),
      posts: looks.map((one, n) => {
        const id = ids[n];
        const postId = id === undefined ? null : p.claims.postOf(r, id);
        return {
          // Anything left to send has its own card. A reported series can stand even with expired actions.
          ...{ ...one, state: d.state === 'sent' && parts.length > 1 ? 'stands' : stateOf(r, id) },
          ...(postId === null || handle === undefined ? {} : { url: postUrl(handle, postId) }),
        };
      }),
      ...(shown.answers === undefined ? {} : { answers: shown.answers }),
      ...(shown.was === undefined ? {} : { was: shown.was }),
      says,
      ...(cost === null || cost < WORTH_SAYING_MICRO ? {} : { priceMicro: cost }),
      ...(mustLook ? { mustLook } : {}),
    };
    return {
      x,
      ...(isByHand ? { byHand: 'x' as const } : {}),
      ...(d.context.byHand === 'x' ? { canSend: 'copy_only' as const } : {}),
    };
  };

  function costOf(parts: readonly Part[], handle: string | undefined): number | null {
    try {
      return parts.reduce((sum, { target, text }) => {
        if (target.channel !== X || target.byHand !== undefined) return sum;
        const mine = target.replyTo === undefined || target.replyTo.author === handle;
        return sum + p.sender.costOf(target, text, mine);
      }, 0);
    } catch (e) {
      // It is said when the owner wants to send it, with what has no price.
      if (e instanceof XinuError) return null;
      throw e;
    }
  }
}
function rowOf(r: Reader, id: string): ReturnType<typeof xRow> | null {
  try {
    return xRow(r, id);
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return null;
    throw e;
  }
}
