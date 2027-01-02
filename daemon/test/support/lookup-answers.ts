import type { JsonObject } from '@xinu/proto';
import type { FixtureWeb } from './fixture-web.ts';

/** Answers of the public services in the form of their documentation, with made-up places in them. */

export const FORECAST = 'api.open-meteo.com/v1/forecast';
export const TOWNS = 'geocoding-api.open-meteo.com/v1/search';
export const PLACES = 'nominatim.openstreetmap.org/search';
export const RATES = 'www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';

/** Made-up rates in the form in which the bank gives them. */
export const ratesAnswer = (
  day: string,
  rates: Record<string, string> = { USD: '1.0800', JPY: '162.00', GBP: '0.80000' },
): string => {
  const others = Object.fromEntries(
    ['CZK', 'DKK', 'HUF', 'PLN', 'SEK', 'NOK', 'TRY', 'AUD'].map((c) => [c, '10.5']),
  );
  const lines = Object.entries({ ...others, ...rates }).map(
    ([currency, rate]) => `\t\t\t<Cube currency='${currency}' rate='${rate}'/>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
\t<gesmes:subject>Reference rates</gesmes:subject>
\t<Cube>
\t\t<Cube time='${day}'>
${lines.join('\n')}
\t\t</Cube>
\t</Cube>
</gesmes:Envelope>`;
};

/** Ten days there from that moment on. `wet`: on this day, counted from 0, it rains from 14:00 to 18:00. */
export function forecastAnswer(o: { zone: string; now: number; wet?: number }): JsonObject {
  const first = Temporal.Instant.fromEpochMilliseconds(o.now).toZonedDateTimeISO(o.zone).toPlainDate();
  const dates = Array.from({ length: 10 }, (_, n) => first.add({ days: n }).toString());
  const hours = dates.flatMap((date, n) =>
    Array.from({ length: 24 }, (_, h) => ({
      at: `${date}T${String(h).padStart(2, '0')}:00`,
      isWet: n === o.wet && h >= 14 && h < 18,
    })),
  );
  const daily = (value: (wet: boolean, date: string) => number | string) =>
    dates.map((d, n) => value(n === o.wet, d));
  return {
    ...{ latitude: 38.7, longitude: -9.1, generationtime_ms: 0.1, utc_offset_seconds: 0, timezone: o.zone },
    current: {
      ...{ time: `${dates[0] ?? ''}T12:00`, interval: 900, temperature_2m: 13.6, apparent_temperature: 12.1 },
      ...{ precipitation: 0, weather_code: 2, wind_speed_10m: 11.2 },
    },
    hourly: {
      time: hours.map((h) => h.at),
      temperature_2m: hours.map(() => 12.4),
      precipitation_probability: hours.map((h) => (h.isWet ? 80 : 5)),
      precipitation: hours.map((h) => (h.isWet ? 1.2 : 0)),
      weather_code: hours.map((h) => (h.isWet ? 63 : 2)),
      wind_speed_10m: hours.map(() => 14.5),
    },
    daily: {
      time: dates,
      weather_code: daily((wet) => (wet ? 63 : 2)),
      temperature_2m_max: daily(() => 15.2),
      temperature_2m_min: daily(() => 8.7),
      precipitation_sum: daily((wet) => (wet ? 4.8 : 0)),
      precipitation_probability_max: daily((wet) => (wet ? 80 : 5)),
      wind_speed_10m_max: daily(() => 22.4),
      uv_index_max: daily(() => 2.1),
      sunrise: daily((_, d) => `${d}T07:51`),
      sunset: daily((_, d) => `${d}T17:20`),
    },
  };
}

export const town = (
  name: string,
  o: { country?: string; admin1?: string; lat?: number; lon?: number } = {},
) => ({
  ...{ id: 1, name, latitude: o.lat ?? 38.71667, longitude: o.lon ?? -9.13333, timezone: 'Europe/Lisbon' },
  ...{ country: o.country ?? 'Portugal', admin1: o.admin1 ?? 'Lisbon District' },
});

export const place = (
  name: string,
  o: {
    lat?: number;
    lon?: number;
    tag?: [string, string];
    extra?: JsonObject;
    address?: JsonObject;
    id?: number;
  } = {},
): JsonObject => ({
  ...{ place_id: 1, licence: 'Data © OpenStreetMap contributors', osm_type: 'node', osm_id: o.id ?? 7 },
  ...{
    lat: String(o.lat ?? 51.541),
    lon: String(o.lon ?? -0.142),
    name,
    display_name: `${name}, High Street, London`,
  },
  ...{ category: o.tag?.[0] ?? 'amenity', type: o.tag?.[1] ?? 'pharmacy' },
  address: {
    ...{
      house_number: '12',
      road: 'High Street',
      city: 'London',
      country: 'United Kingdom',
      country_code: 'gb',
    },
    ...{ 'ISO3166-2-lvl4': 'GB-ENG' },
    ...o.address,
  },
  extratags: o.extra ?? {},
});

const answers = (body: unknown) => ({ type: 'application/json', body: JSON.stringify(body) });
/** Puts the services on the internet of a test. */
export function openServices(
  web: FixtureWeb,
  o: { wet?: number; places?: (query: URLSearchParams) => unknown } = {},
): void {
  web.set(TOWNS, answers({ results: [town('Lisbon')], generationtime_ms: 0.5 }));
  web.set(FORECAST, () =>
    answers(forecastAnswer({ zone: 'Europe/Lisbon', now: Date.now(), wet: o.wet ?? 1 })),
  );
  web.set(RATES, () => ({ type: 'text/xml', body: ratesAnswer(new Date().toISOString().slice(0, 10)) }));
  web.set(PLACES, (_, asked) =>
    answers(o.places?.(new URL(asked.path, 'https://nominatim.openstreetmap.org').searchParams) ?? []),
  );
}
