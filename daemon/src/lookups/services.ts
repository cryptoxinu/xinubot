import { identityOfOpen } from '../connections/open-services.ts';
import type { ConnectionDescriptor } from '../connections/types.ts';

/** The public services that a bot asks for the weather, places and rates (R-590), each with a switch under Connections. */
export type Service = 'weather' | 'places' | 'rates';

/** Their rows in `accounts` are sites without an address of a login: nobody signed in there. */
export const OPEN_KIND = 'site';

interface Words {
  name: string;
  /** Who is asked, for the owner. */
  asks: string;
  origin: string;
  aliases: string[];
  reads: string[];
  note: string;
  /** How it wants to be named wherever its data is shown, and where that leads. */
  credit: string;
  creditUrl: string;
}
export const SERVICES: Readonly<Record<Service, Words>> = {
  weather: {
    ...{ name: 'Weather', asks: 'Open-Meteo', origin: 'https://api.open-meteo.com' },
    aliases: ['forecast', 'open-meteo', 'rain'],
    reads: ['the weather forecast'],
    note: 'Open-Meteo, free and without an account. It gets the name of a town, or a place rounded to about 11 kilometres, and never your name.',
    credit: 'Weather data by Open-Meteo.com',
    creditUrl: 'https://open-meteo.com/',
  },
  places: {
    ...{ name: 'Places', asks: 'OpenStreetMap', origin: 'https://nominatim.openstreetmap.org' },
    aliases: ['openstreetmap', 'opening hours', 'map'],
    reads: ['places, addresses and opening hours'],
    note: 'The public search of OpenStreetMap, free and without an account. It gets what is looked for and the area, rounded to about 1 kilometre, and never your name.',
    credit: '© OpenStreetMap contributors',
    creditUrl: 'https://www.openstreetmap.org/copyright',
  },
  rates: {
    ...{ name: 'Daily exchange rate', asks: 'Europe’s central bank', origin: 'https://www.ecb.europa.eu' },
    aliases: ['currency', 'exchange rates', 'ecb'],
    reads: ['the exchange rates of the day'],
    note: 'Europe’s central bank (ECB), free and without an account. It gives everybody the same list of the day, and never hears your amounts, your currencies or your name.',
    credit: 'the European Central Bank',
    creditUrl:
      'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html',
  },
};

const descriptorFor = (id: Service): ConnectionDescriptor => {
  const { name, asks, aliases, reads, note } = SERVICES[id];
  return {
    ...{ id, name, aliases, note, group: 'other', accountKind: OPEN_KIND, route: 'built_in', signIn: 'none' },
    ...{ isOpen: true, can: { reads, asks: [] } },
    identity: () => Promise.resolve(identityOfOpen({ id, name })),
    // To switch it on asks nobody anything: the first request is that of the owner's first question.
    proof: () => Promise.resolve({ account: asks, item: 'It needs no account' }),
    health: () => Promise.resolve(null),
    // It gave nothing, so nothing has to be ended there.
    revoke: () => Promise.resolve(),
    removeBy: 'Nothing is left there: it has no account of yours.',
    line: (a) => {
      const { town } = a.config as { town?: { name?: unknown } };
      return typeof town?.name === 'string' ? `${asks} · ${town.name}` : asks;
    },
  };
};
export const openDescriptors = (): ConnectionDescriptor[] => [
  descriptorFor('weather'),
  descriptorFor('places'),
  descriptorFor('rates'),
];
