import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import type { ModelControl } from '../../src/models/types.ts';
import type { DaemonModule, Host } from '../../src/host.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import { webModule } from '../../src/web/module.ts';
import { type CoreTools, coreTools, said } from './core-tools.ts';
import type { Engine } from '../../src/engine/engine.ts';
import { type AtWork, signed } from './engine-start.ts';
import { FakeSearch } from './fake-search.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import { type PolicyTest, accountId } from './policy-start.ts';

export interface WebLab extends CoreTools {
  web: FixtureWeb;
  search: FakeSearch;
  /** The Keychain: `provider.<slug>` to its key. */
  keys: Map<string, string>;
  /** Puts a service on the owner's signed list of the space of the tests. */
  list(name: string, more?: JsonObject): void;
  /** Lets the run look as if this model had answered last. */
  speaks(w: AtWork, provider: 'anthropic' | 'openai', model: string): void;
  /** What the owner lets it cost: ten dollars a day. */
  limits(dollars?: number): void;
  /** The facts of an answer to a question. */
  ask(w: AtWork, query: string, more?: JsonObject): Promise<JsonObject>;
}

export const SPACE = 'work';

/** The real tools on the real module `web`, on an internet of the test. */
export async function webLab(
  t: TestContext,
  o: {
    wire?: (h: Host) => void;
    /** More modules on the same internet. */
    more?: (root: string, web: FixtureWeb) => DaemonModule[];
    readOwner?: ReadOwner;
  } = {},
): Promise<WebLab> {
  const web = await startFixtureWeb(t);
  const keys = new Map<string, string>();
  const native = new Set<string>();
  const x = (await coreTools(t, {
    ...(o.readOwner === undefined ? {} : { readOwner: o.readOwner }),
    wire(h) {
      const store = () => h.store;
      h.provide('prices', new PriceBook(store, h.clock));
      h.provide('secretSource', {
        get: (name) => {
          const key = keys.get(name);
          return key === undefined
            ? Promise.reject(new XinuError('not_found', 'no such key'))
            : Promise.resolve(key);
        },
      });
      h.provide('modelControl', {
        models: () =>
          [...native].map((model) => ({
            ...{ provider: '', model, contextTokens: 1, maxOutputTokens: 1, priced: true, efforts: [] },
            capabilities: ['native_search'],
          })),
      } as unknown as ModelControl);
      o.wire?.(h);
    },
    more: (root) => [webModule({ folder: root, net: web.net, ca: web.ca }), ...(o.more?.(root, web) ?? [])],
  })) as WebLab;
  Object.assign(x, { web, search: new FakeSearch(web), keys });
  x.list = (name, more = {}) => {
    x.p.item('provider_entry', `${SPACE}/${name}`, { kind: 'search', ...more });
    if (!name.endsWith('-search') || name.startsWith('xai')) keys.set(`provider.${name}`, `key-of-${name}`);
  };
  x.speaks = (w, provider, model) => {
    native.add(model);
    speaks(x.p, w, provider, model);
    keys.set(`provider.${provider}`, `key-of-${provider}`);
    x.p.tx((tx) =>
      new PriceBook(() => x.p.f.store!, x.p.clock).put(tx, {
        ...{
          ...NO_PRICE,
          provider,
          model,
          source: 'owner',
          validFrom: 0,
          input: 5_000_000,
          output: 25_000_000,
        },
      }),
    );
  };
  x.limits = (dollars = 10) => {
    x.p.tx((tx) => {
      for (const key of ['day', 'month'])
        signed(tx, { kind: 'limit', key, value: { ceilingMicro: dollars * 1_000_000 }, at: x.p.clock.now() });
    });
    (x.p.port('engine') as Engine).signals.limitChanged();
  };
  x.limits();
  x.ask = async (w, query, more = {}) => {
    const r = await x.call(w, 'web_search', { op: 'search', query, ...more });
    return r.isError === true ? { error: r.content, code: r.code ?? null } : said(r);
  };
  return x;
}

/** An account that stands in the store as a connector would have put it there. */
export function account(p: PolicyTest, id: string, kind: string, more: JsonObject = {}): void {
  const row = { space: SPACE, state: 'ok', paused: 0, config: {}, ...more };
  p.tx((t) =>
    t
      .prepare(
        `INSERT OR IGNORE INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1, ?, 0)`,
      )
      .run([id, row.space, kind, id, row.state, row.paused, JSON.stringify(row.config)]),
  );
}

function speaks(p: PolicyTest, w: AtWork, provider: string, model: string): void {
  const profile = accountId(provider);
  account(p, profile, 'provider', {
    config: { provider: { slug: provider, wire: provider, keyName: `provider.${provider}` } },
  });
  const { id } = w.ctx.beginStep({ kind: 'model' });
  const budget = p.port('budget');
  const about = { provider, model, profile, requestBytes: 1 };
  const held = budget.reserve({
    ...{ runId: w.run.id, stepId: id, attempt: 1, amountMicro: 1, priceVersion: 1, ...about },
  });
  if (!held.ok) throw new Error('no budget');
  budget.settle(held.id, {
    ...{ ...about, input: 1, cachedRead: 0, cacheWrite: 0, output: 1 },
    ...{ units: {}, costMicro: 1, estimated: false },
  });
  w.ctx.endStep(id, { status: 'done' });
}
