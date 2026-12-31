import type { PressGate, WatchedPress } from '../../browser/press-gate.ts';
import { intentOrNone } from '../../engine/intent.ts';
import { type Reader, actionOf, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import {
  type BrowserContent,
  type Claims,
  type OtherWords,
  UNKNOWN_TEXT,
  digestOfPoll,
  digestOfPost,
  partOf,
  permissionFor,
} from './claims.ts';
import { mustBeLookedEverywhere } from './looked.ts';
import type { LostPosts } from './lost.ts';
import { hasLink } from './text.ts';
import { isOnX, isScheduled, newOwnPost, statusIn } from './own-post.ts';

const contentOf = (text: string, media: boolean): BrowserContent => {
  if (hasLink(text)) return media ? 'media_link' : 'link';
  return media ? 'media' : 'text';
};

/** Pages that are nothing but the editor of a post. */
const COMPOSE = /^\/(?:compose|(?:compose\/(?:post|tweet)|intent\/(?:tweet|post|reply))(?:\/.*)?)\/?$/i;
/** Pages of posts, with an editor among them. A message, a profile and a setting are written elsewhere. */
const AMONG_POSTS = /^\/(?:home\/?|[^/]+\/status\/\d+.*|i\/(?:communities|decks)\/.*)?$/i;
/** What X calls the editor of a post, wherever it stands. */
const EDITOR = /^(?:post|tweet) ?text/i;
const CHOICE = /^(?:poll )?(?:choice|option)\s*\d+\b/i;
/**
 * What X calls the button that sends it, or a button without a name. "Schedule" is the last press of a post that goes out
 * later. A picture, a poll, one more post and "Schedule post", which only asks for the time, send nothing.
 */
const SENDS = /^(?:(?:post|tweet)(?: all)?|reply|schedule)?$/i;
const LATER = /^schedule$/i;
/** What it calls the one that sends a whole thread. */
const SENDS_ALL = /^(?:post|tweet) all$/i;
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
  clock: Clock;
  lost: Pick<LostPosts, 'look'>;
  /** The accounts of X in this space: any of them can be the one that is signed in there. */
  accounts: (r: Reader, space: string) => string[];
  /** Nothing goes out there yet, and the owner has to hear of it. */
  mustLook: () => void;
}): PressGate {
  // Keep just the last editor of each tab. The browser checks a step twice, even when typing appends.
  type Editor = { url: string; field: string; stepId: string; text: string };
  const written = new Map<string, Editor>();
  // Uploads can precede typing. The website need not leave the file name in a field.
  const uploads = new Set<string>();
  const note = (tab: string, editor: Editor): void => {
    written.delete(tab);
    written.set(tab, editor);
    const [oldest] = written.keys();
    if (written.size > MOST_TABS && oldest !== undefined) written.delete(oldest);
  };
  const pressed = new Map<string, { tab: string; texts: string[]; isLater: boolean }>();
  const addressIn = (url: string) => {
    const page = URL.parse(url);
    const compose = COMPOSE.test(page?.pathname ?? '');
    return {
      ...{
        path: page?.pathname ?? '',
        compose,
        initial: compose ? (page?.searchParams.get('text') ?? '') : '',
      },
      answers: POSTS_INTO.exec(url)?.[1] ?? statusIn(url)?.id,
    };
  };
  /** The posts that this press sends: several of a thread, `['']` when nobody can read it. Null: it sends none. */
  function postsOf({ tab, url, isHarmless, fields, labels = [], ...press }: WatchedPress) {
    if (isHarmless || !isSending(press)) return null;
    const { path, compose, initial } = addressIn(url);
    const last = written.get(tab);
    const previous = last?.url === url ? last : undefined;
    if (!compose && !AMONG_POSTS.test(path) && !EDITOR.test(previous?.field ?? '')) return null;
    // An empty editor can hold a picture. Keep its position, but never count a poll choice as a post.
    const editors: string[] = [];
    const other: string[] = [];
    const polls = new Map<number, string[]>();
    for (const [i, text] of fields.entries()) {
      const label = labels[i] ?? '';
      if (EDITOR.test(label)) editors.push(text);
      else if (CHOICE.test(label)) {
        const n = Math.max(0, editors.length - 1);
        const choices = polls.get(n) ?? [];
        choices.push(text);
        polls.set(n, choices);
      } else if (text.trim() !== '') other.push(text);
    }
    const isThread =
      editors.length > 1 && (press.kind === 'key' || SENDS_ALL.test(press.control?.trim() ?? ''));
    const visible = editors.length > 0 ? editors : other;
    // With several populated fields we cannot identify the editor. Earlier typing may have changed.
    if (visible.length > 1 && !isThread) {
      written.delete(tab);
      throw new XinuError('ambiguous_target', 'Show just the post editor and review its text before posting');
    }
    const texts = visible.length > 0 ? visible : [previous?.text ?? initial];
    if (
      !compose &&
      visible.length === 0 &&
      polls.size === 0 &&
      !uploads.has(tab) &&
      texts.every((text) => text.trim() === '')
    )
      return null;
    return { texts, polls };
  }
  const askedBy = (r: Reader, runId: string, texts: readonly string[]): OtherWords => ({
    intentId: intentOrNone(r, readRun(r, runId)) ?? `run:${runId}`,
    texts: texts.map((text) => (text.trim() === '' ? UNKNOWN_TEXT : digestOfPost(r, text))),
    writtenAt: p.clock.now(),
  });
  function allowed(r: Reader, runId: string, actionId: string, asked: OtherWords) {
    const row = r
      .prepare(
        "SELECT * FROM actions WHERE id = ? AND run_id = ? AND tool = 'browser' AND state = 'dispatched'",
      )
      .get([actionId, runId]);
    if (row === undefined) return {};
    const sent = actionOf(row);
    const judged = sent.facts.xPosts;
    if (judged === undefined) return {};
    if (
      (sent.intentId ?? `run:${runId}`) !== asked.intentId ||
      judged.length !== asked.texts.length ||
      judged.some((text, n) => text !== asked.texts[n])
    )
      throw new XinuError('conflict', 'the post changed before it was sent');
    return permissionFor(r, sent);
  }
  return {
    watches: isOnX,
    xPosts(press) {
      if (press.typed !== undefined || addressIn(press.url).answers !== undefined) return undefined;
      const posts = postsOf(press);
      if (posts === null) return undefined;
      return p.store().readTx((r) => [...askedBy(r, press.runId, posts.texts).texts]);
    },
    async look(press) {
      const { runId, actionId, url, typed } = press;
      if (typed !== undefined || actionId === undefined || addressIn(url).answers !== undefined) return;
      const posts = postsOf(press);
      if (posts === null) return;
      const { texts } = posts;
      const { asked, accounts } = p.store().readTx((r) => {
        const q = askedBy(r, runId, texts);
        return {
          asked: { ...q, ...allowed(r, runId, actionId, q) },
          accounts: p.accounts(r, readRun(r, runId).space),
        };
      });
      await p.lost.look(asked, accounts, { runId, stepId: actionId });
    },
    before(press) {
      const { runId, tab, actionId, url, typed } = press;
      if (press.kind === 'upload' || press.opensFileChooser === true) uploads.add(tab);
      if (written.get(tab)?.url !== url) written.delete(tab);
      if (typed !== undefined) {
        const previous = written.get(tab);
        if (typed.search === true || previous?.stepId === typed.stepId) return;
        const { field, stepId } = typed;
        const prefix = previous?.field === field ? previous.text : addressIn(url).initial;
        note(tab, { url, field, stepId, text: typed.replace ? typed.text : prefix + typed.text });
        return;
      }
      const posts = postsOf(press);
      if (posts === null || actionId === undefined) return;
      const { texts, polls } = posts;
      p.store().tx((t) => {
        try {
          mustBeLookedEverywhere(t);
        } catch (e) {
          p.mustLook();
          throw e;
        }
        const { answers } = addressIn(url);
        const asked = askedBy(t, runId, texts);
        const permission = allowed(t, runId, actionId, asked);
        const held = p.claims.ofPress(t, actionId);
        if (held.length > 0 && held.length !== texts.length)
          throw new XinuError('conflict', 'the number of posts changed before they were sent');
        for (const [n, textDigest] of asked.texts.entries()) {
          const choices = polls.get(n);
          const text = texts[n] ?? '';
          p.claims.claim(t, { from: 'browser', ref: partOf(actionId, n) }, null, {
            ...{ intentId: asked.intentId, textDigest },
            ...permission,
            browserContent: contentOf(text, uploads.has(tab) || textDigest === UNKNOWN_TEXT),
            ...(choices === undefined ? {} : { pollDigest: digestOfPoll(t, choices) }),
            ...(n === 0 ? { answers } : {}),
          });
        }
      });
      pressed.set(actionId, { tab, texts, isLater: LATER.test(press.control?.trim() ?? '') });
    },
    waits: (actionId) => pressed.has(actionId),
    after(actionId, was, done, outline) {
      const { tab, texts = [''], isLater = false } = pressed.get(actionId) ?? {};
      pressed.delete(actionId);
      return p.store().tx((t) => {
        const holds = p.claims.ofPress(t, actionId).filter((h) => h.state === 'claimed');
        const [first] = holds;
        if (first === undefined) return null;
        const { status } = done.sent ?? {};
        const isNo = done.sent?.is === 'refused' && status !== undefined && status >= 400 && status < 500;
        // Of a thread X can have taken the first posts by then.
        if (isNo && holds.length === 1) {
          p.claims.end(t, first, 'refused');
          return 'refused';
        }
        const at = { url: done.url, was, outline, handles: handlesIn(t), since: first.at };
        const isDue = isLater && isScheduled(outline) && holds.length === 1 && first.pollDigest === null;
        // An article in a feed gives no proof of a reply to its predecessor. Only X's reply ids can join the rest.
        const thread = holds.length > 1;
        for (const [n, hold] of holds.entries()) {
          const text = texts[n] ?? '';
          const id =
            isNo || n !== 0 || hold.pollDigest !== null
              ? null
              : newOwnPost({ ...at, text, allowArticle: !thread && hold.textOnly });
          if (id === null && !isDue) p.claims.doubt(t, hold);
          else p.claims.end(t, hold, 'posted', id ?? undefined);
        }
        if (p.claims.ofPress(t, actionId).some((h) => h.state !== 'ended')) return 'unknown';
        if (tab !== undefined) {
          written.delete(tab);
          uploads.delete(tab);
        }
        return 'done';
      });
    },
    follow(t, actionId, from, state) {
      if (['confirmed', 'unconfirmed', 'failed'].includes(state)) pressed.delete(actionId);
      for (const self of p.claims.ofPress(t, actionId)) {
        if (state === 'unconfirmed') p.claims.doubt(t, self);
        else if (from === 'unconfirmed' && state === 'confirmed') p.claims.end(t, self, 'there');
        else if (from === 'unconfirmed' && state === 'failed') p.claims.end(t, self, 'not_there');
        // The page was proved untouched.
        else if (state === 'failed') p.claims.end(t, self, 'refused');
      }
    },
  };
}
