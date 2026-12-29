import type { PressGate, WatchedPress } from '../../browser/press-gate.ts';
import { intentOrNone } from '../../engine/intent.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import { type Claims, UNKNOWN_TEXT, digestOfPost } from './claims.ts';
import { mustBeLookedEverywhere } from './looked.ts';
import { isOnX, newOwnPost, statusIn } from './own-post.ts';

/** Pages that are nothing but the editor of a post. */
const COMPOSE = /^\/(?:compose|(?:compose\/(?:post|tweet)|intent\/(?:tweet|post|reply))(?:\/.*)?)\/?$/i;
/** Pages of posts, with an editor among them. A message, a profile and a setting are written elsewhere. */
const AMONG_POSTS = /^\/(?:home\/?|[^/]+\/status\/\d+.*|i\/(?:communities|decks)\/.*)?$/i;
/** What X calls the editor of a post, wherever it stands. */
const EDITOR = /^(?:post|tweet) ?text/i;
/** What X calls the button that sends it, or a button without a name. A picture, a poll, a time and one more post send nothing. */
const SENDS = /^(?:(?:post|tweet)(?: all)?|reply)?$/i;
const POSTS_INTO = /[?&]in_reply_to(?:_status_id)?=(\d{1,20})/;
const MOST_TABS = 100;
/** A key in the editor itself can send as well. */
const isSending = ({
  kind = 'click',
  control = '',
  opensFileChooser,
}: Pick<WatchedPress, 'kind' | 'control' | 'opensFileChooser'>): boolean =>
  opensFileChooser !== true &&
  ((kind === 'key' && EDITOR.test(control)) ||
    (['click', 'key'].includes(kind) && SENDS.test(control.trim())));
const handlesIn = (r: Reader): string[] =>
  r
    .prepare("SELECT config ->> '$.x.handle' AS handle FROM accounts WHERE kind = 'x'")
    .all([])
    .flatMap(({ handle }) => (typeof handle === 'string' ? [handle] : []));

/**
 * X's website, worked in the browser because the owner said so. A press that may put a post there is claimed like any other
 * way out, right before the page is touched, and it ends only when the new post or X's clear no was seen. Whatever else is
 * written there, as a message or a profile, is no post and goes by the rules of any other site.
 */
export function xPressGate(p: {
  store: () => Store;
  claims: Claims;
  /** Nothing goes out there yet, and the owner has to hear of it. */
  mustLook: () => void;
}): PressGate {
  // Keep just the last editor of each tab. The browser checks a step twice, even when typing appends.
  type Editor = { url: string; field: string; stepId: string; text: string };
  const written = new Map<string, Editor>();
  const note = (tab: string, editor: Editor): void => {
    written.delete(tab);
    written.set(tab, editor);
    const [oldest] = written.keys();
    if (written.size > MOST_TABS && oldest !== undefined) written.delete(oldest);
  };
  const pressed = new Map<string, { tab: string; text: string }>();
  return {
    watches: isOnX,
    before({ runId, tab, actionId, url, typed, isHarmless, fields, ...press }) {
      if (written.get(tab)?.url !== url) written.delete(tab);
      const previous = written.get(tab);
      const page = URL.parse(url);
      const path = page?.pathname ?? '';
      const compose = COMPOSE.test(path);
      const initial = compose ? (page?.searchParams.get('text') ?? '') : '';
      if (typed !== undefined) {
        if (typed.search === true || previous?.stepId === typed.stepId) return;
        const { field, stepId } = typed;
        const prefix = previous?.field === field ? previous.text : initial;
        note(tab, { url, field, stepId, text: typed.replace ? typed.text : prefix + typed.text });
        return;
      }
      if (isHarmless || actionId === undefined || !isSending(press)) return;
      const isAmongPosts = AMONG_POSTS.test(path) || EDITOR.test(previous?.field ?? '');
      if (!compose && !isAmongPosts) return;
      const visible = fields.filter((f) => f.trim() !== '');
      // With several populated fields we cannot identify the editor. Earlier typing may have changed.
      if (visible.length > 1) {
        written.delete(tab);
        throw new XinuError(
          'ambiguous_target',
          'Show just the post editor and review its text before posting',
        );
      }
      const text = visible[0] ?? previous?.text ?? initial;
      if (!compose && text.trim() === '' && visible.length === 0) return;
      p.store().tx((t) => {
        try {
          mustBeLookedEverywhere(t);
        } catch (e) {
          p.mustLook();
          throw e;
        }
        const answers = POSTS_INTO.exec(url)?.[1] ?? statusIn(url)?.id;
        const intentId = intentOrNone(t, readRun(t, runId)) ?? `run:${runId}`;
        const textDigest = text.trim() === '' ? UNKNOWN_TEXT : digestOfPost(t, text);
        const like = { intentId, textDigest, answers };
        p.claims.claim(t, { from: 'browser', ref: actionId }, null, like);
      });
      pressed.set(actionId, { tab, text });
    },
    waits: (actionId) => pressed.has(actionId),
    after(actionId, was, done, outline) {
      const self = { from: 'browser', ref: actionId } as const;
      const { tab, text = '' } = pressed.get(actionId) ?? {};
      pressed.delete(actionId);
      return p.store().tx((t) => {
        const hold = p.claims.of(t, self);
        if (hold?.state !== 'claimed') return null;
        const { status } = done.sent ?? {};
        if (done.sent?.is === 'refused' && status !== undefined && status >= 400 && status < 500) {
          p.claims.end(t, self, 'refused');
          return 'refused';
        }
        const at = { url: done.url, was, outline, handles: handlesIn(t), since: hold.at, text };
        const made = newOwnPost(at);
        if (made !== null) {
          p.claims.end(t, self, 'posted', made);
          if (tab !== undefined) written.delete(tab);
          return 'done';
        }
        p.claims.doubt(t, self);
        return 'unknown';
      });
    },
    follow(t, actionId, from, state) {
      const self = { from: 'browser', ref: actionId } as const;
      if (['confirmed', 'unconfirmed', 'failed'].includes(state)) pressed.delete(actionId);
      if (state === 'unconfirmed') p.claims.doubt(t, self);
      else if (from === 'unconfirmed' && state === 'confirmed') p.claims.end(t, self, 'there');
      else if (from === 'unconfirmed' && state === 'failed') p.claims.end(t, self, 'not_there');
      // The page was proved untouched.
      else if (state === 'failed') p.claims.end(t, self, 'refused');
    },
  };
}
