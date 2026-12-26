import { registerHooks } from 'node:module';
import type { ProviderSpec } from '../../../live/models/lab.ts';
import type { Ledger } from '../../../live/models/ledger.ts';

// Loaded with `--import` before a live suite, it stands in the place of `models/lab.ts`: a provider that takes all that it
// may spend and then breaks off. Nothing leaves this machine.
registerHooks({
  resolve: (name, context, next) => next(name.endsWith('/models/lab.ts') ? import.meta.url : name, context),
});

export function liveLab(_: unknown, { spec, ledger }: { spec: ProviderSpec; ledger: Ledger }): unknown {
  return {
    ...{ spec, ledger, roles: { main: { model: 'main', efforts: [] } } },
    rested(): never {
      ledger.settle(ledger.reserve(ledger.capMicro), ledger.capMicro);
      console.log(`spent ${spec.slug} ${ledger.capMicro}`);
      throw new TypeError('it broke off');
    },
  };
}
