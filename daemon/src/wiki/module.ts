import { SPACES, SPACE_NAMES, isSpace } from '../bots/names.ts';
import { ADDED, Adding } from './add.ts';
import { eventFeed, nextEvent, peopleOn } from './feeds/event.ts';
import { mailFeed } from './feeds/mail.ts';
import { slackFeed } from './feeds/slack.ts';
import { telegramFeed } from './feeds/telegram.ts';
import type { CalendarEvent } from '../connectors/calendar/index.ts';
import { sameHandle } from '../connectors/shared/handles.ts';
import { type MaskSecrets, masker } from '../connectors/shared/mask.ts';
import { HealthReports } from '../engine/health.ts';
import { registerSystemJob } from '../engine/registry.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { registerTodayPart } from '../attention/today-parts.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { mountWiki } from '../gateway/routes/wiki.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts } from '../policy/index.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../policy/registries.ts';
import { WIKI_KEYS, wikiIn, wikiKinds } from '../policy/wiki-items.ts';
import { registerLinks } from '../web/address-record.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import { modelPicker, modelResolver } from '../runtime/resolve-models.ts';
import type { Store, Tx } from '../store/index.ts';
import { WIKI_TOOL, linksIn, wikiTool } from '../tools/wiki/index.ts';
import type { WikiFeed } from './feeds/types.ts';
import { foldInto } from './joined.ts';
import { pieceAt, storedText } from './own.ts';
import { keepSaid } from './said.ts';
import { NAMED, STARTED, WikiTalk, takeBack } from './talk.ts';
import { type NightParts, type NightReport, giveBack, night } from './night.ts';
import { type There, offerIn, offerRows } from './offer.ts';
import { wikiPlace } from './purge.ts';
import { WikiReader } from './read.ts';
import { shippedConventions } from './recipes.ts';
import { isNamed, lookBack } from './scan.ts';
import { type FeedKind, OWN_KINDS, type Page, type Reader, isFeedKind } from './types.ts';

const conventionsAt = (space: string): string => `spaces/${space}/wiki/WIKI.md`;
const COMPONENT = 'wiki';

/** Pages on the people, companies and projects of a space, each line with its source (L38). Off until it is signed for. */
export function wikiModule(): DaemonModule {
  const stop = new AbortController();
  const health = new HealthReports();
  let begin: (() => void) | null = null;
  let adding: Adding | null = null;
  let working: Promise<void> = Promise.resolve();
  return {
    name: 'wiki',
    core: false,
    requires: ['homeRepo', 'budget', 'toolRegistry', 'redactor', 'policy'],
    wants: [
      ...(['memoryService', 'purger', 'people', 'modelClient', 'promptSources', 'fetchPage'] as const),
      ...(['mail', 'slack', 'telegram', 'calendar'] as const),
    ],
    wire(h) {
      begin = wire(h, {
        ...{ health, signal: stop.signal },
        runs: (work) => {
          working = work;
        },
        adds: (a) => {
          adding = a;
        },
      });
    },
    work() {
      begin?.();
      return Promise.resolve();
    },
    async stop() {
      stop.abort();
      adding?.stop();
      await working.catch(() => undefined);
    },
  };
}

interface Around {
  health: HealthReports;
  signal: AbortSignal;
  /** The night that is under way, which a stop waits for. */
  runs: (work: Promise<void>) => void;
  adds: (adding: Adding) => void;
}

function wire(h: Host, { health, signal, runs, adds }: Around): () => void {
  const { clock } = h;
  const store = (): Store => h.store;
  const newId = idMaker(clock);
  const now = (): number => clock.now();
  const redactor = () => h.port('redactor');
  const people = () => h.port('people');
  const feeds = feedsOf(h);
  const there: There = (r, space) => accountsThere(r, space, feeds());

  const start = {
    ...{ people, redactor, newId, now },
    lookBack: (t: Tx, space: string) => {
      lookBack(t, space, ownerZone(t), now());
    },
  };
  const chain = modelResolver(
    modelPicker({
      ...{ store, sources: () => h.port('promptSources') },
      ...{ control: () => h.optional('modelControl'), choice: () => h.optional('modelChoice') },
    }),
  );
  const parts: NightParts = {
    ...{ ...start, clock, store, log: () => h.log, feeds, zone: ownerZone },
    ...{ client: () => h.port('modelClient'), allowed: () => h.port('allowedChain') },
    ...{ budget: () => h.port('budget'), chain: (of) => chain('background', of) },
    conventions: (r, space) => h.port('homeRepo').view(r)?.read(conventionsAt(space)) ?? shippedConventions(),
    own(s, readTo) {
      const text = storedText(h.port('blobs'), s);
      return text === null
        ? 'gone'
        : { ...pieceAt(text, readTo), ...(s.title === null ? {} : { title: s.title }) };
    },
  };
  const reader = new WikiReader({
    ...{ clock, store, people, redactor, feeds, zone: ownerZone },
    stored: (s) => storedText(h.port('blobs'), s),
    offer: (r, space) => offerIn(r, space, there, now()),
    next: nextOn(h, signal),
  });

  h.extend('toolRegistry', (r) => r.register(wikiTool({ reader: () => reader })));
  registerFacts(WIKI_TOOL, '*', []);
  registerLinks(WIKI_TOOL, linksIn, { opens: false });
  const own = { people, redactor, blobs: () => h.port('blobs'), newId, now };
  const adding = new Adding({
    ...{ ...own, clock, store, log: () => h.log },
    fetchPage: () => h.port('fetchPage'),
  });
  adds(adding);
  mountWiki({ ...{ clock, store, start, adding, own, newId }, reader: () => reader });
  registerTurnHandler('wiki', 14, new WikiTalk({ own, start, adding }).answer, { files: true });
  for (const code of [ADDED, STARTED, NAMED])
    onNoticeAction(code, (t, card, action) => {
      const { opens } = card.body as { opens?: { values?: Record<string, unknown> } };
      if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
      takeBack(t, h.port('blobs'), opens?.values ?? {});
      return 'final';
    });
  h.extend('memoryService', (m) => {
    m.onOwnerWords((t, x) => {
      keepSaid(own, t, x);
    });
  });
  registerTodayPart('wiki.offer', 'prepared', (r, space, at) => offerRows(r, space, there, at));
  h.extend('purger', (p) => {
    p.place(wikiPlace({ ...{ store, newId, now }, blobs: () => h.port('blobs') }));
  });
  h.extend('people', (p) => {
    p.onJoined((t, { space }, id) => {
      foldInto(t, p, space, id, now());
    });
  });
  registerSwitch(h, feeds);

  const report = (all: ReadonlyMap<string, NightReport>): void => {
    const troubles = [...all].flatMap(([space, x]) => troublesOf(space, x));
    store().tx((t) => {
      health.report(t, COMPONENT, troubles.length === 0 ? 'ok' : 'degraded', troubles.join('. '));
    });
    const sum = (of: (x: NightReport) => number): number => [...all.values()].reduce((n, x) => n + of(x), 0);
    h.log.info('wiki.night', { written: sum((x) => x.written), refused: sum((x) => x.refused) });
  };
  registerSystemJob('wiki-write', 'daily@02:30', () => {
    const work = night(parts, SPACES, signal).then(report);
    runs(work);
    return work;
  });
  let follows = false;
  return () => {
    store().tx((t) => {
      giveBack(t);
      adding.interrupted(t);
    });
    if (follows) return;
    follows = true;
    store().onCommit((events) => {
      health.saw(events);
    });
  };
}

/** Of a night, in words for the owner. That it was the turn of no page is none. */
function troublesOf(space: string, x: NightReport): string[] {
  const name = SPACE_NAMES[space] ?? space;
  return [
    ...(x.unread.length === 0
      ? []
      : [`${x.unread.length} accounts of ${name} could not be read for the wiki`]),
    ...(x.cut.length === 0 ? [] : [`${x.cut.length} busy days of ${name} may not have been read whole`]),
    ...(x.held === undefined ? [] : [`${name}: ${x.held}`]),
  ];
}

/** A feed is there when the part of the daemon that reads its service is. */
function feedsOf(h: Host): () => readonly WikiFeed[] {
  const mask: MaskSecrets = (text) => masker(h.port('redactor'))(text);
  const all = {
    mail: mailFeed(() => h.port('mail').connector, mask),
    slack: slackFeed(() => h.port('slack').connector, h.clock),
    telegram: telegramFeed(() => h.port('telegram').connector, mask),
    calendar: eventFeed(() => h.port('calendar').connector),
  };
  return () =>
    (Object.keys(all) as (keyof typeof all)[]).filter((k) => h.optional(k) !== null).map((k) => all[k]);
}
/** The page is shown without it when the calendars take longer. */
const NEXT_MS = 3_000;
/** The next event with the person of a page, or with the name of a project in its title (rule 49). */
function nextOn(h: Host, stop: AbortSignal): (space: string, page: Page) => Promise<string | null> {
  return async (space, page) => {
    const calendar = h.optional('calendar');
    if (calendar === null || page.kind === 'company') return null;
    const person =
      page.anchor === null
        ? null
        : h.store.readTx((r) => h.port('people').get(r, { space }, page.anchor ?? ''));
    const isAbout = (e: CalendarEvent): boolean =>
      page.kind === 'project'
        ? isNamed(page, e.title)
        : peopleOn(e).some((x) => person?.handles.some((k) => sameHandle(k, x.handle)) === true);
    const over = new AbortController();
    const timer = h.clock.setTimer(NEXT_MS, () => {
      over.abort();
    });
    const signal = AbortSignal.any([stop, over.signal]);
    try {
      return await nextEvent(calendar.connector, space, h.clock.now(), isAbout, { signal });
    } finally {
      timer.cancel();
    }
  };
}
function accountsThere(r: Reader, space: string, feeds: readonly WikiFeed[]): ReadonlyMap<FeedKind, number> {
  return new Map(
    feeds.flatMap((f): [FeedKind, number][] => {
      const [first] = f
        .accounts(space)
        .map((a) =>
          Number(r.prepare('SELECT created_at FROM accounts WHERE id = ?').get([a.id])?.['created_at']),
        )
        .sort((a, b) => a - b);
      return first === undefined ? [] : [[f.kind, first]];
    }),
  );
}

/** One signature for a space. With the first one the conventions of its pages come into `home/`, for the owner to change. */
function registerSwitch(h: Host, feeds: () => readonly WikiFeed[]): void {
  const check = (_: Reader, { key, value }: ChangedItem): void => {
    if (wikiIn(key) === null) throw new XinuError('invalid_argument', 'there is no such setting');
    if (value === null) return;
    const kinds = wikiKinds(value);
    if (kinds === null)
      throw new XinuError('invalid_argument', 'this does not say what the wiki is kept from');
    const known = new Set(feeds().map((f) => f.kind));
    const missing = kinds.find((k) => !OWN_KINDS.includes(k) && !(isFeedKind(k) && known.has(k)));
    if (missing !== undefined)
      throw new XinuError('invalid_argument', `the wiki cannot be kept from this yet: ${missing}`);
  };
  onPolicyChange('thing_setting', { check }, WIKI_KEYS);
  onPolicyConfirm('thing_setting', WIKI_KEYS, (t, item) => {
    const { key, value } = item as unknown as ChangedItem;
    const space = wikiIn(key);
    if (space === null || !isSpace(space) || value === null) return;
    const path = conventionsAt(space);
    const home = h.port('homeRepo');
    if (home.view(t)?.read(path) !== null && home.view(t) !== null) return;
    home.commitIn(t, {
      ...{ verb: 'create', actor: { kind: 'system', job: 'wiki' }, origin: 'system' },
      files: [{ path, text: shippedConventions() }],
    });
  });
}
