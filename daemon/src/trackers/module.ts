import type { CardRecord, Labels } from '@xinu/proto';
import type { Actor } from '../bots/home-repo.ts';
import { trackerBehind } from '../capture/behind.ts';
import { ENTRY } from '../capture/mark.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { masker } from '../connectors/shared/mask.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { onSent } from '../outbound/senders.ts';
import { registerFacts } from '../policy/index.ts';
import { registerSystemJob } from '../engine/registry.ts';
import { switchedOff } from '../routes.ts';
import { registerBriefSection } from '../scheduler/brief.ts';
import { registerGate, registerJob } from '../scheduler/registries.ts';
import { registerBehindKey, registerTriggerSource } from '../scheduler/triggers/port.ts';
import type { EventRow, Tx } from '../store/index.ts';
import { callParts } from '../tasks/teach/call-parts.ts';
import { FILLED, trackerTool } from '../tools/tracker/index.ts';
import { registerReadyView } from '../views/ready.ts';
import { AIM_DROPPED, AIM_SET, Aims } from './aims/aims.ts';
import { AIMS_VIEW, aimsView } from './aims/view.ts';
import { type Answers, answersOf } from './answers.ts';
import { BOOKING_GATE, bookingGate } from './booking-gate.ts';
import { metricClaimsOf } from './claims.ts';
import { PIPELINE, settleContacts } from './contact.ts';
import { DEADLINES, deadlinesOf } from './deadlines.ts';
import { TRACKER_PRIVATE, guardFirst, setPrivate } from './define.ts';
import { takeBackRows } from './disowned.ts';
import { TRIPS } from './domains.ts';
import { TrackerFiles } from './files.ts';
import { FRIDAY_JOB, fridayJob, fridayParts } from './friday.ts';
import { type Keeper, Keepers } from './keeper.ts';
import { LIST_JOB, listJob, listParts } from './list-job.ts';
import { purgeFigures } from './metric-document.ts';
import { PARTICIPANT_GATE, participantGate } from './participant.ts';
import { applierOfFields } from './proposals.ts';
import { query, viewIn } from './query.ts';
import { REMINDERS, REMIND_JOB, remindJob, remindParts, reminderSource } from './reminders.ts';
import { collectionsIn, findCollection } from './rows.ts';
import { mountTrackers } from './routes.ts';
import { askedBy, givenOn, saidOn, wordsOf } from './said.ts';
import { readSchema } from './schema.ts';
import { type SheetWriter, sheetWriter } from './sheet.ts';
import { type By, RecordStore, requireRight, requireSight } from './store.ts';
import { shippedTemplates } from './templates.ts';
import { ROW_KEY, runBehindRow, trackerSource } from './trigger.ts';
import { onWhichTrip } from './trip-rows.ts';
import type { Condition, RowOf, SortBy, Template, WriteRequest, WriteResult } from './types.ts';
import { Undo, type UndoneChange, type UndoneHearer, whatStayed } from './undo.ts';

/** The rows of the trackers for the other parts of the daemon. */
export interface Trackers {
  /** The only way to write a row. It throws `policy_blocked` for whoever may not. */
  writeRecord(t: Tx, w: WriteRequest): WriteResult;
  /**
   * For work that has no run: throws as a write of this bot would. Then `writeRecord` can go without one. Gives the fields
   * that tell one row from another.
   */
  requireWriter(r: Reader, q: { space: string; collection: string; bot: string }): readonly string[];
  /** Takes back all that one change wrote. Only a hand on a device of the owner does. */
  undoChange(t: Tx, changeId: string, deviceId: string): UndoneChange;
  /** The same for the notice that offers it, which goes by the name of the change. It then says what stayed. */
  undoCard(t: Tx, card: CardRecord, deviceId: string): void;
  /** One id for all that one change writes. */
  newChange(): string;
  /** Lets a change go by the name of the card that offers its Undo. */
  rename(t: Tx, from: string, to: string): void;
  /** Those that ship and are made with their first row. */
  templates(): readonly Template[];
  /** Told in the transaction that has taken back all that one change wrote. */
  onUndone(fn: UndoneHearer): void;
  /** For the part that keeps trackers in step with sheets of the owner (L94), and the one that joins two rows of a payment. */
  sheet: SheetWriter;
  /** Another part of the daemon checks the rows of the trackers whose template names it. */
  keep(name: string, keeper: Keeper): void;
  /**
   * The rows as they are now, for a trigger, a view or a card. `bot`: for whom, as a private tracker is `not_found` for
   * most. What was missed since the last time is in them, since a row is there or is not.
   */
  rows(
    r: Reader,
    q: {
      space: string;
      collection: string;
      bot: string;
      view?: string;
      where?: Condition[];
      sort?: SortBy[];
      limit: number;
      after?: string;
      /** For whoever adds the rows up: an amount that another row may have already is not there. */
      forSums?: true;
    },
  ): { rows: RowOf[]; total: number; next?: string; labels: Labels };
}
declare module '../host.ts' {
  interface PortMap {
    trackers: Trackers;
    answers: Answers;
  }
}

export interface TrackersOptions {
  /** For tests: the templates of another lane. */
  templates?: readonly Template[];
}

/** Typed tables that the owner sees, corrects and undoes (L24). */
export function trackersModule(o: TrackersOptions = {}): DaemonModule {
  let parts: { begin: () => void; stop: () => void } | null = null;
  return {
    name: 'trackers',
    core: false,
    requires: ['toolRegistry', 'homeRepo', 'roster', 'proposals', 'labels', 'blobs'],
    wire(h) {
      parts = build(h, o.templates ?? shippedTemplates());
    },
    work() {
      parts?.begin();
      return Promise.resolve();
    },
    stop() {
      parts?.stop();
      return Promise.resolve();
    },
  };
}

function build(h: Host, templates: readonly Template[]): { begin: () => void; stop: () => void } {
  const { clock } = h;
  const [home, proposals] = [() => h.port('homeRepo'), () => h.port('proposals')];
  const files = new TrackerFiles({ home, clock, log: () => h.log, templates });
  const keepers = new Keepers((slug) => files.template(slug)?.keptBy);
  const actorOf = (t: Tx, { runId, deviceId }: By): Actor => {
    const bot = runId === undefined ? null : botOf(t, runId);
    if (deviceId !== undefined) return { kind: 'owner', deviceId };
    return bot !== null && runId !== undefined
      ? { kind: 'bot', bot, runId }
      : { kind: 'system', job: 'trackers' };
  };
  const store: RecordStore = new RecordStore({
    blobs: () => h.port('blobs'),
    ...{ clock, newId: idMaker(clock), saidOn, givenOn, keeperOf: (slug, by) => keepers.of(slug, by) },
    fromTemplate(t, { space, slug, changeId, runId, deviceId }) {
      const bot = runId === undefined ? null : botOf(t, runId);
      const schema = files.schemaFrom(t, slug, bot);
      if (schema === null) return null;
      files.put(t, {
        ...{ space, slug, schema, origin: 'system', madeBy: changeId },
        actor: actorOf(t, {
          ...(runId === undefined ? {} : { runId }),
          ...(deviceId === undefined ? {} : { deviceId }),
        }),
      });
      return findCollection(t, space, slug);
    },
    guarded(t, c, { row, changeId, said, ...by }) {
      if (c.schema.private) return c;
      const { runId } = by;
      const words = [
        ...Object.values(row).filter((v) => typeof v === 'string'),
        ...(said === undefined ? [] : [wordsOf(t, said)]),
        ...(runId === undefined
          ? []
          : askedBy(t, runId).flatMap((m) => (m.isTheirs ? [wordsOf(t, m.id)] : []))),
      ];
      return guardFirst(t, files, c, { words, changeId, actor: actorOf(t, by) });
    },
    proposals,
  });
  const aims = new Aims({ clock, keepers });
  const undo = new Undo(store, (t, { space, slug }, { deviceId }) =>
    files.put(t, {
      ...{ space, slug, schema: null, origin: 'owner' },
      actor: deviceId === undefined ? { kind: 'system', job: 'trackers' } : { kind: 'owner', deviceId },
    }),
  );

  const undoCard: Trackers['undoCard'] = (t, card, deviceId) => {
    const stayed = whatStayed(undo.change(t, card.id, deviceId));
    if (stayed !== null && card.kind === 'notice')
      t.updateCard(card.id, { body: { ...card.body, text: `${card.body.text} ${stayed}` } });
  };

  h.provide('trackers', {
    writeRecord: (t, w) => store.write(t, w),
    requireWriter(r, { space, collection, bot }) {
      const c = requireSight(r, findCollection(r, space, collection), collection, bot);
      requireRight(r, c, bot);
      return c.schema.key;
    },
    undoChange: (t, changeId, deviceId) => undo.change(t, changeId, deviceId),
    undoCard,
    newChange: () => store.newChange(),
    rename: (t, from, to) => store.rename(t, from, to),
    templates: () => templates,
    onUndone: (fn) => undo.onChange(fn),
    sheet: sheetWriter(
      () => store,
      proposals,
      () => clock.now(),
    ),
    keep: (name, keeper) => keepers.add(name, keeper),
    rows(r, { space, collection, bot, view: name, where = [], sort, limit, after, forSums }) {
      const c = requireSight(r, findCollection(r, space, collection), collection, bot);
      const view = viewIn(c, name, clock.now());
      const got = query(r, c, {
        ...{ where: [...(view?.where ?? []), ...where], sort: sort ?? view?.sort ?? [], limit },
        ...{ includeDraft: true, ...(after === undefined ? {} : { after }) },
      });
      const keeper = forSums === true ? keepers.ifThere(collection) : null;
      const rows = keeper === null ? got.rows : got.rows.map((x) => ({ ...x, data: keeper.counted(x.data) }));
      return {
        ...{ rows, total: got.total, labels: got.labels },
        ...(got.next === undefined ? {} : { next: got.next }),
      };
    },
  });
  h.provide('answers', answersOf({ store, clock }));
  h.provide(
    'metricClaims',
    metricClaimsOf({ read: (fn) => h.store.readTx(fn), log: () => h.log, now: () => clock.now() }),
  );

  const settle = (t: Tx, space: string): void => settleContacts(t, { store, now: clock.now() }, space);
  onSent((t, d) => settle(t, d.space));
  // Somebody has one more address now, and what came from there before is theirs.
  h.extend('people', (p) => p.onJoined((t, { space }) => settle(t, space)));
  /** A contact that is written down later has the messages that went to them before. */
  const contacts = (): void =>
    h.store.tx((t) => {
      for (const c of collectionsIn(t)) if (c.slug === PIPELINE) settle(t, c.space);
    });
  const saw = (events: readonly EventRow[]): void => {
    if (events.some((e) => e.type === 'record.changed')) h.optional('sourceChanged')?.('tracker');
    // The hours before a car follow its row, and what waits for the owner about a journey of tomorrow is told at once.
    if (events.some(isOfTrips)) h.optional('sourceChanged')?.(`registered:${REMINDERS}`);
    if (events.some((e) => e.type === 'record.changed'))
      try {
        h.store.tx((t) => aims.came(t, events));
      } catch (e) {
        // The daily look finds what was missed.
        h.log.error('trackers.aims', e);
      }
    if (!events.some(isOfContacts)) return;
    try {
      contacts();
    } catch (e) {
      h.log.error('trackers.contacts', e);
    }
  };
  let unfollow: (() => void) | null = null;

  h.extend('homeRepo', (repo) => {
    repo.addCheck('spaces/*/trackers/*.yaml', (_, text) => {
      try {
        readSchema(text);
        return { ok: true };
      } catch (e) {
        if (e instanceof XinuError) return { ok: false, reason: e.message };
        throw e;
      }
    });
    repo.onChange((t, c, { paths }) => files.changed(t, paths, c.origin));
  });
  h.extend('proposals', (q) =>
    q.addApplier(
      applierOfFields(
        () => store,
        () => clock.now(),
        proposals,
      ),
    ),
  );
  h.extend('devices', (d) => d.onDisowned(takeBackRows));
  // The words of a file may have gone with a purge, so what stands in it now is read again.
  h.extend('purger', (p) => {
    p.onDone((t) => files.loadAll(t));
    p.onRecord((t, refs) => {
      purgeFigures(t, proposals(), refs);
    });
  });

  h.extend('toolRegistry', (r) =>
    r.register(
      trackerTool({
        ...{ files, home, proposals, clock, roster: () => h.port('roster') },
        ...{ store: () => h.store, records: () => store, blobs: () => h.port('blobs') },
        labels: () => h.port('labels'),
        ...{ keepers, aims },
        links: () => h.optional('sheetLinks'),
        pictures: () => h.optional('pictures'),
        rates: () => h.optional('dayRates'),
        extracting: {
          call: callParts(h, 'background'),
          mail: () => h.optional('mail')?.connector ?? null,
          calendar: () => h.optional('calendar')?.connector ?? null,
          enclosed: {
            mask: (text) => masker(h.port('redactor'))(text),
            documents: async () => ((await h.need('documents')) === 'off' ? null : h.port('documentWork')),
            pictures: () => h.optional('pictures'),
            blobs: () => h.port('blobs'),
            room: () => h.port('quotas').assertRoom('files'),
          },
        },
        // The rows need no reader of files. Without one, a list from a file has to wait.
        workbooks: async () => {
          if ((await h.need('documents')) === 'off') throw switchedOff('documents');
          return h.port('workbooks');
        },
      }),
    ),
  );
  registerFacts('tracker', '*', []);
  const gates = { store: () => h.store, home, records: () => store };
  registerGate(PARTICIPANT_GATE, participantGate(gates));
  registerGate(BOOKING_GATE, bookingGate(gates));
  onWhichTrip(() => store, clock);
  registerTriggerSource('tracker', trackerSource({ store: () => h.store }));
  registerBehindKey(ROW_KEY, runBehindRow);
  registerTriggerSource(`registered:${REMINDERS}`, reminderSource({ clock, store: () => h.store }));
  registerJob(REMIND_JOB, remindJob, remindParts);
  registerBriefSection(DEADLINES, (space, now, since) =>
    Promise.try(() => h.store.readTx((r) => deadlinesOf(r, space, now, since))),
  );
  registerJob(
    FRIDAY_JOB,
    fridayJob(() => h.store),
    fridayParts,
  );
  registerJob(
    LIST_JOB,
    listJob(() => h.store),
    listParts(() => clock.now()),
  );
  registerReadyView(
    AIMS_VIEW,
    aimsView(() => aims),
  );
  registerSystemJob('trackers.aims', 'daily@09:00', () => Promise.try(() => h.store.tx((t) => aims.look(t))));
  for (const code of [AIM_SET, AIM_DROPPED])
    onNoticeAction(
      code,
      (t, card, action) => {
        if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
        aims.undo(t, card.id, code);
        return 'final';
      },
      { alsoSettled: true },
    );
  mountTrackers({ store: () => store, undo: () => undo, clock, proposals });
  onNoticeAction(FILLED, (t, card, action, c) => {
    if (action === 'follow') {
      const links = h.optional('sheetLinks');
      if (links === null) throw switchedOff('sheet-links');
      links.followFill(t, card.id, c.deviceId);
      return 'stays';
    }
    if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
    undoCard(t, card, c.deviceId);
    return 'final';
  });
  onNoticeAction(
    ENTRY,
    (t, card, action, c) => {
      if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
      undoCard(t, card, c.deviceId);
      return 'final';
    },
    { alsoSettled: true },
  );
  onNoticeAction(
    TRACKER_PRIVATE,
    (t, card, action, { deviceId }) => {
      const c = action === 'undo' ? trackerBehind(t, card.id) : null;
      if (c === null) throw new XinuError('unsupported', 'this notice has no such button');
      if (c.schema.private) setPrivate(t, files, c, { isPrivate: false, actor: { kind: 'owner', deviceId } });
      return 'final';
    },
    { alsoSettled: true },
  );
  return {
    begin() {
      h.store.tx((t) => files.loadAll(t));
      unfollow ??= h.store.onCommit(saw);
      // The triggers may have looked already, and of what was written between that look and now nobody has told them.
      h.optional('sourceChanged')?.('tracker');
      contacts();
    },
    stop() {
      unfollow?.();
      unfollow = null;
    },
  };
}
/** What can change who was written to last: a row of the pipeline, or a send of which the outcome is known now. */
const isOfContacts = ({ type, payload }: EventRow): boolean => {
  const { collection, state } = payload as { collection?: string; state?: string };
  return type === 'action.state' ? state === 'failed' : type === 'record.changed' && collection === PIPELINE;
};

const isOfTrips = ({ type, payload }: EventRow): boolean =>
  type === 'proposal.created' ||
  (type === 'record.changed' && (payload as { collection?: string }).collection === TRIPS);

const botOf = (r: Reader, runId: string): string | null => {
  const row = r.prepare('SELECT bot FROM runs WHERE id = ?').get([runId]);
  return row === undefined ? null : String(row['bot']);
};
