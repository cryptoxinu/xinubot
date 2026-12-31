import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { LOOPBACK_PORTS } from '../connections/oauth.ts';
import { registerSystemJob } from '../engine/module.ts';
import { isPaused } from '../engine/rows.ts';
import type { DaemonModule, Host } from '../host.ts';
import { isOffered } from '../installation/offered.ts';
import { RELEASED } from '../models/adapters/index.ts';
import { Profiles } from '../models/profiles.ts';
import { registerFacts } from '../policy/index.ts';
import { signedItem } from '../policy/signed-items.ts';
import type { Store } from '../store/index.ts';
import { PackageFetcher } from '../tools/packages/fetcher.ts';
import type {} from '../tools/ports.ts';
import { CHECK_TOOL, checkTool } from '../tools/web/check-tool.ts';
import { FEEDS_TOOL, feedLinks, feedsTool } from '../tools/web/feeds-tool.ts';
import { FETCH_TOOL, type FetchPage, fetchTool, pageForOwner } from '../tools/web/fetch-tool.ts';
import type { OpeningParts } from '../tools/web/opening.ts';
import { searchTool } from '../tools/web/search-tool.ts';
import { type AddressRecord, StoredAddresses, registerLinks } from './address-record.ts';
import { Breaker, type CircuitBreaker } from './breaker.ts';
import { WebCache } from './cache.ts';
import { Citations } from './citations.ts';
import { currentModel } from './current-model.ts';
import { Dialer, type GuardedDialer, type NetworkParts } from './egress/dialer.ts';
import { HeldPorts } from './egress/held-ports.ts';
import { EgressLog } from './egress/log.ts';
import { type EgressProxy, type MachineProxy, Proxy } from './egress/proxy.ts';
import { Extractor } from './fetch/extractor.ts';
import { shrinkWith } from './fetch/pictures.ts';
import { PageFetcher } from './fetch/pipeline.ts';
import { READER, askReader } from './fetch/reader.ts';
import { SEARCH_TOOL, Searches } from './history.ts';
import { Http } from './http.ts';
import { SearchLadder } from './ladder.ts';
import { tellOnce } from './notices.ts';
import { type LinkCards, PageCards } from './link-cards.ts';
import { noteSearchPrices } from './prices.ts';
import { tavily } from './providers/free.ts';
import { vendorSearch } from './providers/model.ts';
import { exa } from './providers/paid.ts';
import type { Source, SourceParts } from './providers/source.ts';
import { xaiSearch } from './providers/xai.ts';
import { ServiceRung, listedIn } from './registry.ts';
import { type ReviewedSources, reviewedSources } from './reviewed.ts';
import { type Robots, robotsReader } from './robots.ts';
import { pageLinks, searchLinks } from './results.ts';
import type { Ladder } from './types.ts';

declare module '../host.ts' {
  interface PortMap {
    ladder: Ladder;
    addressRecord: AddressRecord;
    egressProxy: EgressProxy & MachineProxy;
    guardedDialer: GuardedDialer;
    circuitBreaker: CircuitBreaker;
    /** For a tool that searches an account whose service said no: the question is then asked nowhere else (rule 3). */
    refusedSearches: Pick<Searches, 'refuse'>;
    /** One address that the owner gave outside a run (L38b). */
    fetchPage: FetchPage;
    /** For the phone, which loads nothing from the web by itself (L09). */
    linkCards: LinkCards;
    /** What `robots.txt` of a site asks of every program (L89d). */
    robots: Robots;
    /** The places of `sources/origins.json`, for jobs that ship with us (L91b). */
    reviewedSources: ReviewedSources;
    /** The one way for a package from its source to a job (CHANGES 423). */
    packageFetcher: PackageFetcher;
    /** One request to a site that stands on the signed sheet of a system, each with its key put in here (L41a). */
    systemHttp: Pick<Http, 'ask'>;
    /** What a tool of another module asks before it opens an address, and what opens it. */
    webOpening: OpeningParts;
    /** What was read of the web lately, for a part that asks those places by itself. */
    webCache: WebCache;
  }
}

export interface WebOptions {
  /** The data folder. */
  folder: string;
  /** For tests: their own internet, and who signed its certificates. */
  net?: NetworkParts;
  ca?: string;
}
/** The vendors whose own search is asked, each by the slug of its models. */
const VENDORS = ['anthropic', 'openai'];
const ORIGINS: Readonly<Record<string, string>> = {
  ...{ tavily: 'https://api.tavily.com', exa: 'https://api.exa.ai' },
  ...{ 'xai-search': 'https://api.grok.com' },
  ...{ 'anthropic-search': 'https://api.anthropic.com', 'openai-search': 'https://api.openai.com' },
};

/** The way to the web: what searches, what reads pages, and the one guarded way out for both and for every child. */
export function webModule(o: WebOptions): DaemonModule {
  let proxy: Proxy | null = null;
  let dialer: Dialer | null = null;
  let log: EgressLog | null = null;
  let unhook: (() => void) | null = null;
  let extractor: Extractor | null = null;
  let cards: PageCards | null = null;
  const pictures = join(o.folder, 'workspaces', '.pictures');
  const cutAll = (): void => {
    proxy?.cutAll();
    dialer?.closeAll();
  };
  return {
    name: 'web',
    core: false,
    requires: ['toolRegistry', 'labels', 'policy', 'quotas', 'budget', 'audit', 'secretSource'],
    wants: ['prices'],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const blobs = () => h.port('blobs');
      const paused = (): boolean => h.optional('pauseSwitch')?.isHeld === true || h.store.readTx(isPaused);
      const egress = new EgressLog({
        ...{ path: join(o.folder, 'logs', 'egress.jsonl'), clock },
        room: () => h.port('quotas').assertRoom('logs'),
      });
      const guarded = new Dialer({
        ...{ clock, log: egress, paused },
        dated: (host, date, askedAt) => h.optional('timeSaid')?.heard(host, date ?? null, askedAt),
        ...(o.net === undefined ? {} : { net: o.net }),
      });
      const way = new Proxy({
        ...{ dialer: guarded, log: egress, paused, newId: randomUUID },
        ports: new HeldPorts({ log: h.log, free: LOOPBACK_PORTS }),
        ...{ localEndpoint: localEndpoint(h), socket: join(o.folder, 'run', 'web.sock') },
        knowsHome: () => guarded.knowsHome(),
        deviceAt: (url, isNamed) => guarded.deviceAt(url, isNamed),
      });
      [log, dialer, proxy] = [egress, guarded, way];

      const http = new Http({ dialer: () => guarded, clock, ...(o.ca === undefined ? {} : { ca: o.ca }) });
      const cache = new WebCache({ store, blobs, clock });
      const breaker = new Breaker({
        ...{ store, clock },
        refused: (t, key) => {
          const name = key.replace(/^\w+:/, '');
          const text = `${name} refused its key, so it is not asked for a day, or until the key is changed.`;
          tellOnce(t, clock, { code: 'search_key', provider: name, text }, 'open');
        },
      });
      const searches = new Searches({ store, blobs, audit: () => h.port('audit') });
      const citations = new Citations({ store, blobs });
      const ladder = new SearchLadder({ cache, searches, clock });
      const secret = (name: string): Promise<string | null> =>
        h
          .port('secretSource')
          .get(name)
          .then(
            (key) => (key === '' ? null : key),
            () => null,
          );
      const parts: SourceParts = { http, clock, key: (name) => secret(`provider.${name}`) };
      const current = currentModel(store, () => h.optional('modelControl'));
      const sources: Source[] = [
        ...VENDORS.map((v) => vendorSearch({ ...parts, current, secret }, v)),
        ...[tavily(parts), exa(parts), xaiSearch(parts)],
      ];
      const money = { store, clock, breaker, prices: () => h.port('prices'), budget: () => h.port('budget') };
      for (const s of sources) ladder.register(new ServiceRung(s, money));

      h.provide('ladder', ladder);
      const addresses = new StoredAddresses({ store, blobs });
      h.provide('addressRecord', addresses);
      h.provide('egressProxy', way);
      h.provide('guardedDialer', guarded);
      h.provide('packageFetcher', new PackageFetcher({ http, clock }));
      h.provide('systemHttp', http);
      h.provide('circuitBreaker', breaker);
      h.provide('refusedSearches', searches);
      h.provide('citations', citations);

      const search = searchTool({
        ...{ store, ladder, searches, citations, addresses },
        ...{ redactor: () => h.port('redactor'), labels: () => h.port('labels') },
        listed: (space, kind) =>
          sources
            .filter((s) => s.kind === kind && listedIn(h.store, space, s.name, 'search') !== null)
            .map(({ name }) => ({ name, origin: ORIGINS[name] ?? '' })),
      });
      extractor = new Extractor({ clock, records: join(o.folder, 'run', 'processes') });
      const pages = new PageFetcher({ http, cache, clock, extractor });
      const made = new PageCards({ cache, pages, shrink: shrinkWith(pictures, () => h.optional('sandbox')) });
      pages.onRead = (order, page) => made.read(order, page);
      cards = made;
      h.provide('linkCards', made);
      const fetching = {
        ...{ store, citations, pages, addresses },
        ...{ labels: () => h.port('labels'), policy: () => h.port('policy') },
        reader: (space: string, runId?: string) =>
          listedIn(h.store, space, READER, 'reader') === null
            ? undefined
            : (url: string, signal: AbortSignal) =>
                askReader({ ...parts, breaker }, url, { signal, ...(runId === undefined ? {} : { runId }) }),
        hasBrowser: () => ladder.hasBrowser(),
      };
      h.provide('webOpening', fetching);
      h.provide('fetchPage', pageForOwner(fetching));
      h.provide('robots', robotsReader(pages, clock));
      h.provide(
        'reviewedSources',
        reviewedSources(pages, () => clock.now()),
      );
      h.provide('webCache', cache);
      const fetch = fetchTool(fetching);
      h.extend('toolRegistry', (r) => {
        r.register(search);
        r.register(fetch);
        r.register(checkTool({ store, citations }));
        r.register(feedsTool(fetching));
      });
      registerFacts(FETCH_TOOL, 'fetch', ['address']);
      registerLinks(FETCH_TOOL, pageLinks);
      registerFacts(FEEDS_TOOL, 'find', ['address']);
      registerLinks(FEEDS_TOOL, feedLinks);
      registerFacts(CHECK_TOOL, 'check', []);
      // Its excerpts are pieces of pages whose links the reading of them has given already.
      registerLinks(CHECK_TOOL, () => [], { opens: false });
      registerFacts(SEARCH_TOOL, '*', ['sink']);
      registerLinks(SEARCH_TOOL, searchLinks);
      registerSystemJob('web.upkeep', 'every@60m', () =>
        Promise.try(() => {
          cache.prune();
          egress.prune();
        }),
      );
    },
    work(h) {
      // What a crash has left.
      rmSync(pictures, { recursive: true, force: true });
      noteSearchPrices(h.store, h.clock);
      unhook ??= h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'system.paused')) cutAll();
      });
      return Promise.resolve();
    },
    async stop() {
      unhook?.();
      unhook = null;
      proxy?.stop();
      dialer?.closeAll();
      await cards?.stop();
      await extractor?.stop();
      log?.close();
    },
  };
}

/** The model server of a signed entry `<space>/<slug>`, when it runs on this Mac (rule 33). */
function localEndpoint(h: Host): (entry: string) => { host: string; port: number } | null {
  const profiles = new Profiles(() => h.store, RELEASED);
  return (entry) => {
    // A port of this computer can be of another installation, whatever the person has signed (R-249).
    if (!isOffered(h, 'local_model')) return null;
    const signed = h.store.readTx((r) => signedItem(r, 'provider_entry', entry));
    const u = URL.parse(profiles.endpoint(entry.slice(entry.indexOf('/') + 1)) ?? '');
    if (signed === null || signed === undefined || u?.protocol !== 'http:') return null;
    return { host: u.hostname, port: Number(u.port || 80) };
  };
}
