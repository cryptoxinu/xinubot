import type { JsonObject } from '@xinu/proto';
import type { PressGate } from '../../browser/press-gate.ts';
import { intentOrNone } from '../../engine/intent.ts';
import { readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import { type Claims, UNKNOWN_TEXT, digestOfPost } from './claims.ts';
import { mustBeLookedEverywhere } from './looked.ts';

/** The class of an act that puts nothing anywhere, as the browser judged it. */
const HARMLESS: ReadonlySet<unknown> = new Set(['read', 'lookup']);
const HOSTS = /(?:^|\.)(?:x|twitter)\.com\.?$/;
const COMPOSE = /^\/(?:compose|intent\/(?:tweet|post|reply))(?:\/|$)/i;
const statusOf = (url: string): string | undefined => {
  const at = URL.parse(url);
  return at !== null && at.protocol === 'https:' && HOSTS.test(at.hostname)
    ? /^\/[^/]+\/status\/(\d{1,20})(?:\/|$)/.exec(at.pathname)?.[1]
    : undefined;
};
const POSTS_INTO = /[?&]in_reply_to(?:_status_id)?=(\d{1,20})/;
const MOST_TABS = 100;

/** Whether this act in the browser may put something on X. Nothing but the owner's yes to that one press lets it go. */
export function pressesOnX({ origin, class: is }: JsonObject): boolean {
  const host = typeof origin === 'string' ? URL.parse(origin)?.hostname : undefined;
  return host !== undefined && HOSTS.test(host) && !HARMLESS.has(is);
}

/**
 * X's website, worked in the browser because the owner said so. A press that may put a post there is claimed like any other
 * way out, right before the page is touched, and it ends only when the new post or X's clear no was seen.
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
  const tabOf = new Map<string, string>();
  return {
    watches: (host) => HOSTS.test(host),
    before({ runId, tab, actionId, url, typed, isHarmless, fields, control }) {
      if (written.get(tab)?.url !== url) written.delete(tab);
      const previous = written.get(tab);
      const page = URL.parse(url);
      const compose = COMPOSE.test(page?.pathname ?? '');
      const initial = compose ? (page?.searchParams.get('text') ?? '') : '';
      if (typed !== undefined) {
        if (typed.search === true || previous?.stepId === typed.stepId) return;
        const { field, stepId } = typed;
        const prefix = previous?.field === field ? previous.text : initial;
        note(tab, { url, field, stepId, text: typed.replace ? typed.text : prefix + typed.text });
        return;
      }
      if (isHarmless || actionId === undefined) return;
      if (!compose && /^(?:follow|unfollow|like|unlike)$/i.test(control ?? '')) return;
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
        const answers = POSTS_INTO.exec(url)?.[1] ?? statusOf(url);
        const intentId = intentOrNone(t, readRun(t, runId)) ?? `run:${runId}`;
        const textDigest = text.trim() === '' ? UNKNOWN_TEXT : digestOfPost(t, text);
        const like = { intentId, textDigest, answers };
        p.claims.claim(t, { from: 'browser', ref: actionId }, null, like);
      });
      tabOf.set(actionId, tab);
    },
    after(actionId, was, done) {
      const self = { from: 'browser', ref: actionId } as const;
      const tab = tabOf.get(actionId);
      tabOf.delete(actionId);
      return p.store().tx((t) => {
        if (p.claims.of(t, self)?.state !== 'claimed') return null;
        const { status } = done.sent ?? {};
        if (done.sent?.is === 'refused' && status !== undefined && status >= 400 && status < 500) {
          p.claims.end(t, self, 'refused');
          return 'refused';
        }
        const [now, before] = [statusOf(done.url), statusOf(was)];
        if (done.outcome === 'navigated' && now !== undefined && now !== before) {
          p.claims.end(t, self, 'posted', now);
          if (tab !== undefined) written.delete(tab);
          return 'done';
        }
        p.claims.doubt(t, self);
        return 'unknown';
      });
    },
    follow(t, actionId, from, state) {
      const self = { from: 'browser', ref: actionId } as const;
      if (state === 'unconfirmed') p.claims.doubt(t, self);
      else if (from === 'unconfirmed' && state === 'confirmed') p.claims.end(t, self, 'there');
      else if (from === 'unconfirmed' && state === 'failed') p.claims.end(t, self, 'not_there');
      // The page was proved untouched.
      else if (state === 'failed') p.claims.end(t, self, 'refused');
    },
  };
}
