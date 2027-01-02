import { registerConnection } from '../connections/registry.ts';
import type { DaemonModule } from '../host.ts';
import { registerFacts } from '../policy/index.ts';
import type { Store } from '../store/index.ts';
import { registerLinks } from '../web/address-record.ts';
import { factsIn } from '../web/results.ts';
import { LookupDesk } from './desk.ts';
import type { LookupParts } from './parts.ts';
import { PlaceFinder } from './places/finder.ts';
import { PLACES_TOOL, placesTool, streetsIn, websitesIn } from './places/tool.ts';
import { ratesPort } from './rates.ts';
import { type Service, openDescriptors } from './services.ts';
import { forecastPort } from './weather/forecast.ts';
import { WEATHER_TOOL, weatherTool } from './weather/tool.ts';

/** The public search of OpenStreetMap asks for at most one question a second. */
const GAPS = { places: 1100 };

/** The weather, places with their opening hours, and the exchange rates of the day: public services that ask for no account (R-590). */
export function lookupsModule(): DaemonModule {
  return {
    name: 'lookups',
    core: false,
    requires: ['toolRegistry', 'labels', 'redactor'],
    wants: ['reviewedSources', 'webCache', 'circuitBreaker', 'citations', 'openServices'],
    wire(h) {
      const store = (): Store => h.store;
      const services = () => h.port('openServices');
      const isOn = (id: Service): boolean => h.store.readTx((r) => services().state(r, id)) === 'on';
      for (const d of openDescriptors()) registerConnection(d);
      const desk = new LookupDesk({
        ...{ clock: h.clock, isOn, gaps: GAPS },
        sources: () => h.port('reviewedSources'),
        cache: () => h.port('webCache'),
        breaker: () => h.port('circuitBreaker'),
      });
      const forecast = forecastPort(desk, () => isOn('weather'));
      h.provide('forecast', forecast);
      h.provide('dayRates', ratesPort({ store, services, desk }));
      const parts: LookupParts = {
        ...{ store, services },
        labels: () => h.port('labels'),
        redactor: () => h.port('redactor'),
        citations: () => h.port('citations'),
        views: () => h.optional('codeViews'),
        ownerPlace: () => h.optional('ownerPlace'),
      };
      h.extend('toolRegistry', (r) => {
        r.register(weatherTool({ ...parts, forecast }));
        r.register(placesTool({ ...parts, finder: new PlaceFinder(desk) }));
      });
      registerFacts(WEATHER_TOOL, '*', ['sink']);
      registerFacts(PLACES_TOOL, '*', ['sink']);
      registerLinks(WEATHER_TOOL, () => [], { opens: false });
      registerLinks(
        PLACES_TOOL,
        ({ result }) => websitesIn(factsIn(result)).map((url) => ({ url, from: 'search' })),
        { streetsOf: ({ result }) => streetsIn(factsIn(result)) },
      );
    },
  };
}
