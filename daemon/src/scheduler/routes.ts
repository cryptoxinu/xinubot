import type {
  AutomationPutAnswer,
  AutomationPutRequest,
  AutomationStateRequest,
  AutomationsAnswer,
  HeldRequest,
  Json,
  Operation,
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
import type { OwnerAuthority } from '../policy/index.ts';
import { spacesOf } from '../policy/settings.ts';
import type { CallContext } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { type AutomationId, addressesOf, readAutomation } from './automation.ts';
import { type StoredHolds, holdWords, inForce, waitingForOwner } from './holds.ts';
import { fire } from './occurrences.ts';
import type { Parts } from './parts.ts';
import type { ReminderEdit, Reminders } from './reminders.ts';
import { isOurs } from './right.ts';
import { type Stored, findAutomation } from './rows.ts';
import { keepHeld, upcoming } from './upcoming.ts';
import type { Asked, Versions } from './versions.ts';
import { restingOf, viewsOf, whyNotNow } from './view.ts';
import type { WhenAsked } from './when.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
/** Fields of a reminder that L91a builds. Their names are taken, and nothing keeps them in silence. */
const LATER = ['unless', 'nag', 'doneWhen', 'last'] as const;

interface RouteParts {
  p: Parts;
  versions: Versions;
  reminders: Reminders;
  holds: StoredHolds;
  authority: () => Pick<OwnerAuthority, 'require'>;
  pulse: () => void;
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
  const { p, versions, reminders, holds, pulse } = o;
  const after = (): void => pulse();

  function named(r: Reader, params: RouteInput['params'], c: CallContext): Stored {
    const s = findAutomation(r, idOf(params));
    return s === null || !isShown(new Visibility(r, c.deviceId), s) ? hidden('automation') : s;
  }
  const asked = (bot: string, c: CallContext): Asked => ({
    ...{ bot, by: 'owner', provenance: 'user', labels: NONE, given: [], deviceId: c.deviceId },
  });

  mount<RouteInput, AutomationsAnswer>('GET /automations', {
    handle(t, _, c) {
      const seen = new Visibility(t, c.deviceId);
      const shows = (s: Stored): boolean => isShown(seen, s);
      const resting = restingOf(t, versions, shows);
      return ok({
        automations: viewsOf(p, t, versions, { shows }),
        ...(resting.length === 0 ? {} : { resting }),
      });
    },
  });

  mount<RouteInput<AutomationPutRequest>, AutomationPutAnswer>('PUT /automations/{bot}/{slug}', {
    handle(t, { params, body }, c) {
      const id = idOf(params);
      const a = readAutomation(body.automation);
      if (a.slug !== id.slug)
        throw new XinuError('invalid_argument', 'the short name is another', { field: 'automation.slug' });
      if (findAutomation(t, id) !== null) named(t, params, c);
      if (a.job?.runner === 'reminder')
        throw new XinuError('invalid_argument', 'a reminder has a route of its own', {
          field: 'automation.job',
        });
      // What the owner writes themself is given by them.
      const given = addressesOf(a).map((url) => ({ url, from: 'owner' }));
      const done = versions.propose(t, a, { ...asked(id.bot, c), given });
      const { free, ref, proposalId } = done;
      return ok({ free, ref, ...(proposalId === undefined ? {} : { proposalId }) });
    },
    after,
  });

  mount<RouteInput<AutomationStateRequest>, Json>('POST /automations/{bot}/{slug}/state', {
    handle(t, { params, body }, c) {
      const s = named(t, params, c);
      if (body.state === 'pause') holds.add(t, s, 'owner');
      else versions.disable(t, s, 'disabled');
      return ok({ bot: s.bot, slug: s.slug, state: body.state });
    },
    after,
  });

  mount<RouteInput<Operation>, Json>('POST /automations/{bot}/{slug}/run', {
    handle(t, { params, body }, c) {
      const s = named(t, params, c);
      const why = whyNotNow(p, t, s);
      if (why !== null) throw new XinuError('conflict', why, { reason: 'not_now' });
      return ok({ fired: fire(p, t, s, { key: `n:${body.clientOpId}`, labels: s.labels }) });
    },
    after,
  });

  mount<RouteInput<SignedOperation>, Json>('POST /automations/enable', {
    handle(t, { body }, c) {
      const { items, purpose } = o.authority().require(c, 'automation', {});
      if (items.length === 0)
        throw new XinuError('invalid_argument', 'nothing was named', { field: 'items' });
      const { keyId } = body.authority;
      versions.enable(t, items, purpose, { deviceId: c.deviceId, keyId });
      ownerActed(t, c.deviceId, p.clock.now());
      return ok({ enabled: items.map(({ bot, slug, version }) => ({ bot, slug, version })) });
    },
    after,
  });

  // -- Reminders

  mount<RouteInput<ReminderRequest>, ReminderAnswer>('POST /reminders', {
    handle(t, { body }, c) {
      notLater(body);
      const { bot, text } = body;
      const space = body.space ?? usualSpace(t, bot);
      const made = reminders.make(t, { space, text, when: whenIn(body) }, asked(bot, c));
      ownerActed(t, c.deviceId, p.clock.now());
      return ok(made);
    },
    after,
  });

  mount<RouteInput<ReminderStateRequest>, ReminderAnswer>('POST /reminders/{bot}/{slug}/state', {
    handle(t, { params, body }, c) {
      const s = named(t, params, c);
      const { deviceId } = c;
      ownerActed(t, deviceId, p.clock.now());
      switch (body.state) {
        case 'done':
          return ok(reminders.done(t, s, body.firingId, deviceId));
        case 'snooze': {
          const { until, firingId } = body;
          if (until === undefined)
            throw new XinuError('invalid_argument', 'say until when', { field: 'until' });
          return ok(
            reminders.snooze(t, s, {
              ...{ until, deviceId },
              ...(firingId === undefined ? {} : { firingId }),
            }),
          );
        }
        case 'edit': {
          const change: ReminderEdit = {
            ...whenIn(body),
            ...(body.text === undefined ? {} : { text: body.text }),
          };
          return ok(reminders.edit(t, s, change, asked(s.bot, c)));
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
      return ok({ firings: upcoming(p, t, { ...query, sees: (id) => seen.thread(id) }) });
    },
  });

  mount<RouteInput<HeldRequest>, Json>('POST /reminders/held', {
    handle(t, { body }, c) {
      if (body.deviceId !== c.deviceId)
        throw new XinuError('invalid_argument', 'a device speaks for itself alone', { field: 'deviceId' });
      keepHeld(t, c.deviceId, body.held, p.clock.now());
      return ok({ held: body.held.length });
    },
  });
}

const idOf = (params: RouteInput['params']): AutomationId => ({
  ...{ bot: params['bot'] ?? '', slug: params['slug'] ?? '' },
});
function whenIn(b: WhenAsked): WhenAsked {
  const { at, every, tz, until } = b;
  return {
    ...(at === undefined ? {} : { at }),
    ...(every === undefined ? {} : { every }),
    ...(tz === undefined ? {} : { tz }),
    ...(until === undefined ? {} : { until }),
  };
}
function notLater(body: ReminderRequest): void {
  const field = LATER.find((x) => body[x] !== undefined);
  if (field !== undefined)
    throw new XinuError('unsupported', 'a reminder cannot do this yet', {
      ...{ kind: 'not_built', field, lane: 'L91a' },
    });
}
/** Of a bot with several, the private one. */
function usualSpace(t: Tx, bot: string): string {
  const all = spacesOf(t, bot);
  return all.includes('personal') ? 'personal' : (all[0] ?? 'personal');
}
