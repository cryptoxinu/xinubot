import { XinuError } from '../errors.ts';
import { isHealthOn } from '../health-days/kinds.ts';
import { isOffered } from '../installation/offered.ts';
import { isHosted, isPaidFor } from '../installation/payer.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { onPolicyChange, onPolicyConfirm } from '../policy/registries.ts';
import type { AuditSink } from '../ports.ts';
import { planLanes } from '../runtime/runtimes.ts';
import { type Store, openOf } from '../store/index.ts';
import { RELEASED, loadAdapter } from './adapters/index.ts';
import { Breakers } from './breakers.ts';
import { Catalogue } from './catalogue.ts';
import { Chain } from './chain.ts';
import { FallbackClient } from './client.ts';
import { control } from './control.ts';
import { calledInEntry, checkEntry, entryWords, noteKey } from './entry.ts';
import { Covering } from './every-model.ts';
import { Health, modelFaults } from './health.ts';
import { type ModelFacts, modelFacts } from './facts.ts';
import { pictureMakers } from './makers.ts';
import { PolicyFilter, ownModelsOf } from './policy-filter.ts';
import { PriceBook } from './prices.ts';
import { Profiles, onThisMachine } from './profiles.ts';
import { quietLog } from './quiet-log.ts';
import { mountRoutes } from './routes.ts';
import { switchMode } from './switch-policy.ts';
import type {
  AllowedChain,
  ModelClient,
  ModelControl,
  ModelRef,
  PictureMakers,
  Prices,
  SecretSource,
  Wire,
} from './types.ts';
import { type KeptSecret, type KeyDoor, vendorKeys } from './vendor-keys.ts';
import { SHIPPED, type VendorList } from './vendor-list.ts';
import type { AdapterLoader } from './wire.ts';

declare module '../host.ts' {
  interface PortMap {
    modelClient: ModelClient;
    prices: Prices;
    /** The one filter (R-114). */
    allowedChain: AllowedChain;
    /** The models that run on this host itself, whether or not the owner has put one into a chain (R-642). */
    ownModels: () => ModelRef[];
    modelControl: ModelControl;
    /** What kind of model each is, for the part that chooses between them (R-563). */
    modelFacts: ModelFacts;
    /** The models that make pictures (X57). */
    pictureMakers: PictureMakers;
    secretSource: SecretSource;
    keptSecret: KeptSecret;
    /** Optional: the part that makes the sign-ins (L40). */
    keyDoor: KeyDoor;
    /** Optional here: without it prices cannot be entered, and redactions are counted in the log alone. */
    audit: AuditSink;
  }
}

export interface ModelsOptions {
  load?: AdapterLoader;
  list?: VendorList;
  wires?: readonly Wire[];
  /** An address on this Mac that stands for a vendor. The daemon that ships has none. */
  vendorHere?: (address: string) => boolean;
  /** Of a try-out (L95), which has no key: every question goes this way, and no list of a vendor is read. */
  through?: (models: ModelClient['catalogue']) => ModelClient;
}

/** Every bot's way to a model, on any provider. Tests give a loader, a list and a server of their own. */
export function modelsModule(o: ModelsOptions = {}): DaemonModule {
  let catalogue: Catalogue;
  let keys: KeptSecret;
  return {
    name: 'models',
    core: false,
    requires: ['secretSource'],
    wire(h: Host) {
      const { clock } = h;
      // The filter reads the entry where it stands, at every request. Without this the owner could sign none.
      onPolicyConfirm('provider_entry', '', () => undefined);
      const store = (): Store => h.store;
      const log = quietLog(() => h.log);
      const audit = (): AuditSink | null => h.optional('audit');
      const list = o.list ?? SHIPPED;
      const wires = o.wires ?? RELEASED;
      const local = (): boolean => !isHosted(h) && isOffered(h, 'local_model');
      const profiles = new Profiles(store, wires, list, (p) => {
        if (local()) return true;
        return p.socket === undefined && (!onThisMachine(p.baseUrl) || o.vendorHere?.(p.baseUrl) === true);
      });
      onPolicyChange('provider_entry', {
        check: (_, { value }) => checkEntry(value),
        words: (r, item) => entryWords(r, item, { profiles, list }),
        called: (_, key) => calledInEntry(key, { profiles, list }),
      });
      const breakers = new Breakers(store, clock);
      const prices = new PriceBook(store, clock, profiles.endpoint);
      const covering = new Covering({ profiles, prices, list });
      const filter = new PolicyFilter(
        ...([store, profiles, o.vendorHere, covering] as const),
        (r, entry, profile) => !isHosted(h) || (entry.signed && isPaidFor(r, entry, profile)),
        local,
        isHealthOn,
        profiles.isSecondPlan,
      );
      const health = new Health(store, log);
      const secrets = (): SecretSource => h.port('secretSource');
      const parts = { clock, profiles, breakers, prices, filter, health };
      catalogue = new Catalogue({
        ...parts,
        store,
        log,
        list,
        key: (p) => chain.key(p),
        onRead: (p) => (p.signInLost ? noteKey(h.store, p.profile) : undefined),
      });
      const chain: Chain = new Chain({
        ...{ ...parts, catalogue, secrets },
        // The lane that would run it answers this, by what it holds each turn to.
        isPlanOnly: ({ runtime, profile }) => planLanes.get(runtime)?.billingSafe(profile) ?? true,
        switching: () => store().readTx(switchMode),
      });
      const client = new FallbackClient({
        ...{ ...parts, list, catalogue, chain, load: o.load ?? loadAdapter, log },
        redactor: () => h.port('redactor'),
        picture: (blob) => {
          const pictures = h.optional('pictures');
          if (pictures === null) throw new XinuError('unsupported', 'nothing here reads pictures now');
          return pictures.open(blob);
        },
        fill: (text, by) => h.optional('vaultUse')?.fill(text, by) ?? text,
        dated: (who, date, askedAt) => h.optional('timeSaid')?.heard(who, date, askedAt),
        redacted: (hits) => {
          const counts = Object.fromEntries(hits.map((r) => [r.kind, r.count]));
          log().info('models.redacted', counts);
          const sink = audit();
          if (sink !== null)
            h.store.tx((t) => sink.append(t, { kind: 'redaction', body: { place: 'provider', counts } }));
        },
      });
      h.provide('modelClient', o.through?.(() => client.catalogue()) ?? client);
      h.provide('prices', prices);
      h.extend('healthParts', (parts) =>
        parts.also(() => modelFaults(health.list(), profiles.read()), ['models']),
      );
      h.provide('allowedChain', filter.allowed);
      h.provide('ownModels', () => ownModelsOf(profiles));
      h.provide('modelControl', control({ ...parts, catalogue, chain, client }));
      h.provide('pictureMakers', pictureMakers({ profiles, prices, list }));
      h.provide('modelFacts', modelFacts({ store, profiles, catalogue, prices, covering, list, wires }));
      const released = o.wires ?? RELEASED;
      keys = vendorKeys({
        ...{ released, newId: idMaker(clock), now: () => clock.now(), profiles, store, audit },
        secret: (name) => secrets().get(name),
        door: () => h.optional('keyDoor'),
        list: (p, key) => catalogue.look(p, key),
        renewed: (t, ids, found) => {
          if (found !== null) for (const id of ids) breakers.accepted(t, id);
          openOf(t).afterCommit.push(() => {
            for (const id of ids) catalogue.renewed(id, found);
          });
        },
      });
      h.provide('keptSecret', keys);
      h.extend('hostAnswers', (host) =>
        host.handle('daemon.secret_typed', ({ name }) => {
          // The vendor is asked about it, and nobody at the Mac waits for that.
          void keys.typed(name).catch((e: unknown) => log().error('models.typed_key', e));
          return { ok: true };
        }),
      );
      mountRoutes({ clock, profiles, catalogue, prices, audit });
    },
    work(h, t) {
      // A try-out has no key, and asks no vendor.
      if (o.through !== undefined) return Promise.resolve();
      catalogue.begin(t.signal);
      void keys.found().catch((e: unknown) => h.log.error('models.typed_key', e));
      return Promise.resolve();
    },
  };
}
