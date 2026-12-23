import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { AuditSink, Clock } from '../ports.ts';
import { mount } from '../routes.ts';
import type { Catalogue } from './catalogue.ts';
import { type PriceBook, type PriceRow, type PriceSet, readPriceEntry } from './prices.ts';
import type { Profiles } from './profiles.ts';
import { suggestEntry } from './suggest.ts';
import type { ModelInfo } from './types.ts';

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

interface Parts {
  clock: Clock;
  profiles: Profiles;
  catalogue: Catalogue;
  prices: PriceBook;
  audit: () => AuditSink | null;
}

const shown = (r: PriceRow): JsonObject => ({
  ...{ provider: r.provider, model: r.model, source: r.source, version: r.version, validFrom: r.validFrom },
  ...{
    input: r.input,
    cachedRead: r.cached,
    cacheWrite: r.write,
    cacheWriteLong: r.writeLong,
    output: r.output,
  },
  units: { ...r.units },
  upTo: r.upTo,
  steps: r.steps.map(({ above, input, cached, write, output }) => ({
    ...{ above, input, cachedRead: cached, cacheWrite: write, output },
  })),
});

export function mountRoutes({ clock, profiles, catalogue, prices, audit }: Parts): void {
  mount<{ provider: string; spaces: string }, { models: ModelInfo[]; suggested: JsonObject[] }>(
    'GET /models',
    {
      async prepare({ provider }) {
        const own = profiles.read().profiles.filter((p) => p.provider === provider && !p.paused);
        if (own.length === 0) throw new XinuError('not_found', `there is no profile in use for ${provider}`);
        const tries = await Promise.allSettled(own.map((p) => catalogue.refresh(p)));
        const failed = tries.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
        if (failed.length < own.length) return;
        const why = failed[0] instanceof XinuError ? failed[0].message : 'its catalogue could not be read';
        throw new XinuError('provider_error', `${provider}: ${why}`);
      },
      handle(_t, { provider, spaces }) {
        const asked = [...new Set(spaces.split(',').map((s) => s.trim()))];
        if (asked.some((s) => !SLUG.test(s)))
          throw new XinuError('invalid_argument', 'a space is not named rightly');
        const models = catalogue.models(provider);
        const suggested = asked.map((space) => suggestEntry({ provider, space, models }, prices));
        return { status: 200, response: { models, suggested } };
      },
    },
  );

  mount<unknown, JsonObject>('GET /prices', {
    handle() {
      const all = new Map(prices.rows().map((r) => [JSON.stringify([r.provider, r.model]), r]));
      const inForce = [...all.values()].map((r) => prices.current(r)).filter((r) => r !== null);
      const missing = catalogue.models().filter((m) => !m.priced);
      return {
        status: 200,
        response: {
          prices: inForce.map(shown),
          missing: missing.map(({ provider, model }) => ({ provider, model })),
          credits: prices.credits().map((c) => ({ ...c })),
        },
      };
    },
  });

  mount<{ entry: JsonObject }, JsonObject>('POST /prices', {
    handle(t, q, c) {
      const sink = audit();
      if (sink === null)
        throw new XinuError('unsupported', 'a price is not taken while nothing keeps the audit log');
      const e = readPriceEntry(q.entry);
      const now = clock.now();
      sink.append(t, { kind: 'price.set', body: { ...q.entry, by: c.deviceId } });
      if (e.kind === 'credit') {
        t.prepare(
          'INSERT INTO credits (provider, profile, loaded_micro, loaded_at, created_at) VALUES (?, ?, ?, ?, ?)',
        ).run([e.provider, e.profile, e.loadedMicro, now, now]);
        return { status: 200, response: { provider: e.provider, loadedMicro: e.loadedMicro } };
      }
      const listed = prices.from('catalogue', e);
      const units = e.kind === 'price' ? Object.keys(e.set.units) : [e.unit];
      const known =
        (e.kind === 'price' && e.set.input !== null && listed !== null && listed.input !== null) ||
        units.some((u) => listed !== null && u in listed.units);
      if (known) throw new XinuError('conflict', `the catalogue has a price for ${e.model} at ${e.provider}`);
      prices.put(t, {
        ...merged(prices.from('owner', e), e.kind === 'price' ? e.set : { [e.unit]: e.upToMicro }),
        ...{ provider: e.provider, model: e.model, source: 'owner', validFrom: now },
      });
      const row = prices.current(e);
      return { status: 200, response: row === null ? {} : shown(row) };
    },
  });
}

/** The owner's row before it with what is new. A stated price for a unit ends an accepted "up to". */
function merged(before: PriceRow | null, now: PriceSet | PriceSet['units']): PriceSet {
  const none = { input: null, cached: null, write: null, writeLong: null, output: null, steps: [] };
  const { units = {}, upTo = [], ...rates } = before ?? {};
  if (!('steps' in now)) {
    const names = Object.keys(now) as PriceSet['upTo'];
    return { ...none, ...rates, units: { ...units, ...now }, upTo: [...new Set([...upTo, ...names])] };
  }
  const kept = upTo.filter((u) => !(u in now.units));
  return { ...none, ...(now.input === null ? rates : now), units: { ...units, ...now.units }, upTo: kept };
}
