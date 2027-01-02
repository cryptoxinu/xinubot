import type {
  AlarmOrders,
  AlarmSettings,
  AlarmSettingsRequest,
  AlarmStateRequest,
  AlarmsAnswer,
  AutomationPutAnswer,
  AutomationPutRequest,
  AutomationRunAnswer,
  AutomationRunRequest,
  AutomationStateRequest,
  AutomationsAnswer,
  HeldAnswer,
  HeldRequest,
  Json,
  ReminderAnswer,
  ReminderRequest,
  ReminderStateRequest,
  SignedOperation,
  UpcomingAnswer,
  UpcomingQuery,
} from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import type { InboxItems } from '../gateway/ports.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import { changedSince, requireSeen } from '../gateway/seen.ts';
import type { OwnerAuthority } from '../policy/index.ts';
import { spacesOf } from '../policy/settings.ts';
import type { CallContext } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { alarmed } from './alarm-rows.ts';
import type { AlarmDesk } from './alarms.ts';
import { type AutomationId, addressesOf, readAutomation } from './automation.ts';
import type { Held } from './held.ts';
import { type StoredHolds, holdWords, inForce, waitingForOwner } from './holds.ts';
import { fire } from './occurrences.ts';
import type { Parts } from './parts.ts';
import type { ReminderRows } from './reminder-form.ts';
import { type ReminderWords, reminderParams } from './reminder-job.ts';
import type { MoreAsked, ReminderEdit, Reminders } from './reminders.ts';
import { isOurs } from './right.ts';
import { type Stored, findAutomation, placeFor, readStored } from './rows.ts';
import { tagOf } from './tag.ts';
import { upcoming } from './upcoming.ts';
import type { Asked, Versions } from './versions.ts';
import { type PreparedAutomation, prepared } from './triggers/prepare.ts';
import { restingOf, viewsOf, whyNotNow } from './view.ts';
import type { WhenAsked } from './when.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
/** What a device said longer ago than this is said now: its clock is wrong, or it was away for a very long time. */
const SAID_MS = 30 * 24 * 60 * 60_000;

/** What may stand beside `words` in a new reminder. */
const WITH_WORDS: readonly string[] = ['clientOpId', 'bot', 'space', 'words', 'said'];

interface RouteParts {
  p: Parts;
  versions: Versions;
  reminders: Reminders;
  holds: StoredHolds;
  held: Held;
  alarms: AlarmDesk;
  authority: () => Pick<OwnerAuthority, 'require'>;
  pulse: () => void;
  /** What became of a firing by hand, in the transaction that made it. */
  byHand: (t: Tx, id: AutomationId, key: string) => Omit<AutomationRunAnswer, 'fired'>;
  rows: () => ReminderRows | null;
  words: () => ReminderWords | null;
}

/** An automation that was asked for, or that works, in a thread of another device is nobody else's to see. */
export const isShown = (seen: Visibility, s: Stored): boolean =>
  [s.threadId, s.originThread].every((x) => x === null || seen.thread(x));
/** The automations among what waits for the owner. */
export const waitingItems =
  (p: Parts): InboxItems =>
  (r, seen) =>
    waitingForOwner(r)
      .filter((s) => isShown(seen, s) && !isOurs(inForce(p, r, s)))
      .map((s) => ({
        ...{ kind: 'automation', bot: s.bot, slug: s.slug, name: inForce(p, r, s)?.name ?? s.slug },
        text: s.holds.map((h) => holdWords(h.cause)).join(' '),
        since: Math.min(...s.holds.map((h) => h.since)),
      }));

/** What the owner sees and does in an app. Only a version that asks needs a key; everything else needs the device. */
export function mountScheduler(o: RouteParts): void {
  const { p, versions, reminders, holds, alarms, pulse } = o;
  const after = (): void => pulse();

  function named(r: Reader, params: RouteInput['params'], c: CallContext): Stored {
    const s = findAutomation(r, idOf(params));
    return s === null || !isShown(new Visibility(r, c.deviceId), s) ? hidden('automation') : s;
  }
  /**
   * The tag, which names one routine as it stands. An app that sends none is held to both numbers: a version that waited
   * can be approved elsewhere without being another one.
   */
  const seenBy = (t: Tx, { seen }: Pick<AutomationRunRequest, 'seen'>, s: Stored): Stored => {
    const now = { version: s.version, approvedVersion: s.approvedVersion ?? undefined };
    if (seen?.tag !== undefined && seen.tag !== tagOf(p, t, s)) throw changedSince(now);
    requireSeen(seen, now);
    return s;
  };
  const asked = (bot: string, c: CallContext): Asked => ({
    ...{ bot, by: 'owner', provenance: 'user', labels: NONE, given: [], deviceId: c.deviceId },
  });

  const saidIn = ({ said }: { said?: number }): { said?: number } => {
    const now = p.clock.now();
    return said === undefined || said >= now || said < now - SAID_MS ? {} : { said };
  };
  function reader(): ReminderWords {
    const found = o.words();
    if (found === null)
      throw new XinuError('unsupported', 'nothing here reads words now', { reason: 'not_ready' });
    return found;
  }

  mount<RouteInput, AutomationsAnswer>('GET /automations', {
    handle(t, _, c) {
      const seen = new Visibility(t, c.deviceId);
      const shows = (s: Stored): boolean => isShown(seen, s);
      const resting = restingOf(t, versions, shows);
      return ok({
        automations: viewsOf(p, t, versions, { shows, sees: (id) => seen.thread(id) }),
        ...(resting.length === 0 ? {} : { resting }),
      });
    },
  });

  mount<RouteInput<AutomationPutRequest>, AutomationPutAnswer>('PUT /automations/{bot}/{slug}', {
    prepare: ({ body }) => prepared(p.clock, readAutomation(body.automation)),
    handle(t, { params, body }, c, found) {
      const { a: given, recheck } = found as PreparedAutomation;
      recheck(t);
      if (given.slug !== idOf(params).slug)
        throw new XinuError('invalid_argument', 'the short name is another', { field: 'automation.slug' });
      const seen = new Visibility(t, c.deviceId);
      const id = placeFor(t, idOf(params), (s) => isShown(seen, s));
      // What was there when the change began is not this device's to see any more.
      if (id.slug !== given.slug && (body.baseVersion ?? 0) > 0) return hidden('automation');
      const a = { ...given, slug: id.slug };
      const there = findAutomation(t, id);
      const { baseTag, baseVersion } = body;
      const now = { version: there?.version ?? 0 };
      // Another device was faster. Its version stands, and the owner decides with both before them.
      if (baseTag !== undefined && (there === null || baseTag !== tagOf(p, t, there)))
        throw changedSince(now);
      requireSeen(baseVersion === undefined ? undefined : { version: baseVersion }, now);
      if (a.job?.runner === 'reminder')
        throw new XinuError('invalid_argument', 'a reminder has a route of its own', {
          field: 'automation.job',
        });
      // What the owner writes themself is given by them.
      const addresses = addressesOf(a).map((url) => ({ url, from: 'owner' }));
      const done = versions.propose(t, a, { ...asked(id.bot, c), given: addresses, isSave: true });
      const { free, ref, proposalId } = done;
      const tag = tagOf(p, t, readStored(t, id));
      return ok({ free, ref, tag, ...(proposalId === undefined ? {} : { proposalId }) });
    },
    after,
  });

  mount<RouteInput<AutomationStateRequest>, Json>('POST /automations/{bot}/{slug}/state', {
    handle(t, { params, body }, c) {
      const s = seenBy(t, body, named(t, params, c));
      if (body.state === 'ask_first') versions.askFirst(t, s);
      else if (body.state === 'pause') holds.add(t, s, 'owner');
      else versions.disable(t, s, 'disabled');
      return ok({ bot: s.bot, slug: s.slug, state: body.state });
    },
    after,
  });

  mount<RouteInput<AutomationRunRequest>, AutomationRunAnswer>('POST /automations/{bot}/{slug}/run', {
    handle(t, { params, body }, c) {
      const s = seenBy(t, body, named(t, params, c));
      const why = whyNotNow(p, t, s);
      if (why !== null) throw new XinuError('conflict', why, { reason: 'not_now' });
      const key = `n:${body.clientOpId}`;
      const fired = fire(p, t, s, { key, labels: s.labels });
      return ok({ fired, ...o.byHand(t, s, key) });
    },
    after,
  });

  mount<RouteInput<SignedOperation>, Json>('POST /automations/enable', {
    handle(t, { body }, c) {
      const { items, purpose } = o.authority().require(c, 'automation', {});
      if (items.length === 0)
        throw new XinuError('invalid_argument', 'nothing was named', { field: 'items' });
      const { keyId } = body.authority;
      const waits = versions.enable(t, items, purpose, { deviceId: c.deviceId, keyId });
      ownerActed(t, c.deviceId, p.clock.now());
      const enabled = items
        .filter((x) => !waits.some((w) => w.bot === x.bot && w.slug === x.slug))
        .map(({ bot, slug, version }) => ({ bot, slug, version }));
      return ok({ enabled, ...(waits.length === 0 ? {} : { waits: waits.map((w) => ({ ...w })) }) });
    },
    after,
  });

  // -- Reminders

  mount<RouteInput<ReminderRequest>, ReminderAnswer>('POST /reminders', {
    handle(t, { body }, c) {
      const { bot, text, words } = body;
      const space = body.space ?? usualSpace(t, bot);
      const from = asked(bot, c);
      ownerActed(t, c.deviceId, p.clock.now());
      if (words !== undefined) {
        const fields = Object.keys(body).filter((k) => !WITH_WORDS.includes(k));
        if (fields.length > 0)
          throw new XinuError('invalid_argument', 'words say all of it', { field: fields[0] ?? '' });
        return ok(reader().make(t, { space, words, ...saidIn(body) }, from));
      }
      if (text === undefined) throw new XinuError('invalid_argument', 'give a text', { field: 'text' });
      const wanted = { space, text, when: whenIn(body), ...moreIn(body), ...saidIn(body) };
      return ok(reminders.make(t, wanted, from));
    },
    after,
  });

  mount<RouteInput<ReminderStateRequest>, ReminderAnswer>('POST /reminders/{bot}/{slug}/state', {
    handle(t, { params, body }, c) {
      const s = named(t, params, c);
      const { deviceId } = c;
      ownerActed(t, deviceId, p.clock.now());
      const of = { ...(body.firingId === undefined ? {} : { firingId: body.firingId }), ...saidIn(body) };
      const { words, change: typed } = body;
      switch (body.state) {
        case 'done':
          return ok(reminders.done(t, s, body.firingId, deviceId));
        case 'snooze': {
          const { until } = body;
          if (words !== undefined && until === undefined)
            return ok(reader().snooze(t, s, { ...of, words }, asked(s.bot, c)));
          if (until === undefined)
            throw new XinuError('invalid_argument', 'say until when', { field: 'until' });
          return ok(reminders.snooze(t, s, { ...of, until, deviceId }));
        }
        case 'change': {
          if ((words === undefined) === (typed === undefined))
            throw new XinuError('invalid_argument', 'say the change, in words or typed', { field: 'change' });
          const said = { ...of, ...(words === undefined ? {} : { words }) };
          return ok(
            reader().change(
              t,
              s,
              { ...said, ...(typed === undefined ? {} : { change: typed }) },
              asked(s.bot, c),
            ),
          );
        }
        case 'edit': {
          const change: ReminderEdit = {
            ...{ ...whenIn(body), ...moreIn(body), ...saidIn(body) },
            ...(body.text === undefined ? {} : { text: body.text }),
            ...(body.without === undefined ? {} : { without: body.without }),
          };
          const { readAs } = reminderParams(inForce(p, t, s)?.job?.params ?? {});
          const from = asked(s.bot, c);
          const answer = reminders.edit(t, s, change, from);
          // Another time than code had read is a correction, and three alike teach (rule 64).
          if (body.at !== undefined || body.every !== undefined) o.words()?.corrected(t, s, readAs, from);
          return ok(answer);
        }
        case 'remove':
          return ok(reminders.remove(t, s, deviceId));
        case 'undo':
          return ok(reminders.undo(t, s, asked(s.bot, c)));
      }
    },
    after,
  });

  mount<RouteInput<null, UpcomingQuery>, UpcomingAnswer>('GET /reminders/upcoming', {
    handle(t, { query }, c) {
      const seen = new Visibility(t, c.deviceId);
      const seq = Number(t.prepare('SELECT ifnull(max(seq), 0) AS n FROM events').get()?.['n']);
      const firings = upcoming(p, t, {
        ...{ ...query, sees: (id) => seen.thread(id), rows: o.rows() },
        // Another phone sounds it as an alarm, and has said so.
        but: alarmed(t, c.deviceId),
      });
      o.held.given(t, c.deviceId, seq, firings);
      return ok({ seq, firings });
    },
  });

  mount<RouteInput<HeldRequest>, HeldAnswer>('POST /reminders/held', {
    handle(t, { body }, c) {
      if (body.deviceId !== c.deviceId)
        throw new XinuError('invalid_argument', 'a device speaks for itself alone', { field: 'deviceId' });
      const gone = o.held.keep(t, c.deviceId, body);
      return ok(gone === null ? { gone: [], stale: true as const } : { gone });
    },
  });

  // -- Reminders that sound as a real alarm (R-641)

  mount<RouteInput, AlarmsAnswer>('GET /alarms', {
    handle: (t, _, c) =>
      ok({
        ...alarms.settings(t, c.deviceId),
        phones: alarms.phones(t),
        alarms: alarms.views(t, c.deviceId),
      }),
  });

  mount<RouteInput<AlarmSettingsRequest>, AlarmSettings>('POST /alarms', {
    handle(t, { body }, c) {
      ownerActed(t, c.deviceId, p.clock.now());
      return ok(alarms.change(t, body, c.deviceId));
    },
  });

  mount<RouteInput<AlarmStateRequest>, AlarmOrders>('POST /alarms/state', {
    handle(t, { body }, c) {
      if (body.deviceId !== c.deviceId)
        throw new XinuError('invalid_argument', 'a device speaks for itself alone', { field: 'deviceId' });
      return ok(alarms.said(t, c.deviceId, body));
    },
  });
}

const idOf = (params: RouteInput['params']): AutomationId => ({
  ...{ bot: params['bot'] ?? '', slug: params['slug'] ?? '' },
});
function whenIn(b: WhenAsked): WhenAsked {
  const { at, every, tz, until, except } = b;
  return {
    ...(except === undefined ? {} : { except }),
    ...(at === undefined ? {} : { at }),
    ...(every === undefined ? {} : { every }),
    ...(tz === undefined ? {} : { tz }),
    ...(until === undefined ? {} : { until }),
  };
}
/** Everything about a reminder that is beside its text and its time. */
function moreIn(b: Pick<ReminderRequest, 'nag' | 'doneWhen' | 'unless' | 'last' | 'alarm'>): MoreAsked {
  const { nag, doneWhen, unless, last, alarm } = b;
  return {
    ...(nag === undefined ? {} : { nag }),
    ...(doneWhen === undefined ? {} : { doneWhen }),
    ...(unless === undefined ? {} : { unless }),
    ...(last === undefined ? {} : { last }),
    ...(alarm === undefined ? {} : { alarm }),
  };
}
/** Of a bot with several, the private one. */
function usualSpace(t: Tx, bot: string): string {
  const all = spacesOf(t, bot);
  return all.includes('personal') ? 'personal' : (all[0] ?? 'personal');
}
