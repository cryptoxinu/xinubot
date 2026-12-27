import type { JsonObject } from '@xinu/proto';
import type { PressGate } from '../../browser/press-gate.ts';
import { intentOrNone } from '../../engine/intent.ts';
import { readRun } from '../../engine/rows.ts';
import type { Store } from '../../store/index.ts';
import { type Claims, digestOfPost } from './claims.ts';
import { mustBeLookedEverywhere } from './looked.ts';

/** The class of an act that puts nothing anywhere, as the browser judged it. */
const HARMLESS: ReadonlySet<unknown> = new Set(['read', 'lookup']);
const HOSTS = /^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$/;
const STATUS = /^https:\/\/(?:[a-z]+\.)?(?:x|twitter)\.com\/[^/]+\/status\/(\d{1,20})/;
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
  /** What was typed into a tab since the last post. The page of X tells nobody reliably what stands in its editor. */
  const written = new Map<string, string>();
  const note = (tab: string, text: string): void => {
    written.delete(tab);
    written.set(tab, text);
    const [oldest] = written.keys();
    if (written.size > MOST_TABS && oldest !== undefined) written.delete(oldest);
  };
  const tabOf = new Map<string, string>();
  return {
    watches: (host) => HOSTS.test(host),
    before({ runId, tab, actionId, url, typed, isHarmless, fields }) {
      if (typed !== undefined) {
        note(tab, typed.replace ? typed.text : `${written.get(tab) ?? ''}${typed.text}`);
        return;
      }
      if (isHarmless || actionId === undefined) return;
      const inFields = fields.filter((f) => f.trim() !== '').join('\n');
      const text = (written.get(tab) ?? inFields).trim();
      // A press with nothing written, such as Follow, puts no post there.
      if (text === '') return;
      p.store().tx((t) => {
        try {
          mustBeLookedEverywhere(t);
        } catch (e) {
          p.mustLook();
          throw e;
        }
        const answers = (POSTS_INTO.exec(url) ?? STATUS.exec(url))?.[1];
        const intentId = intentOrNone(t, readRun(t, runId)) ?? `run:${runId}`;
        const like = { intentId, textDigest: digestOfPost(t, text), answers };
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
        const [now, before] = [STATUS.exec(done.url)?.[1], STATUS.exec(was)?.[1]];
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
