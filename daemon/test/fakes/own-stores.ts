import type { JsonObject } from '@xinu/proto';
import type { Host } from '../../src/host.ts';
import { registerFacts, registerStoreAccess } from '../../src/policy/index.ts';
import type { StoreAccess } from '../../src/policy/types.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import type { Tool } from '../../src/tools/types.ts';
import { factsOf, fakeTool, words } from '../support/tool-start.ts';

/**
 * The operations of R-155 that go to a store, by tool. `respond` is one that is not on the list, and `trash` one that only
 * full access does unasked.
 */
const TOOLS: Readonly<Record<string, readonly string[]>> = {
  mail: ['label', 'archive', 'trash'],
  calendar: ['create', 'respond'],
  reminders: ['create'],
  notes: ['create', 'append'],
};
/** Those that the real core tools bring themselves. */
const SHIPPED: readonly string[] = ['notes'];
const SCHEMA = {
  type: 'object',
  properties: {
    store: { type: 'string' },
    title: { type: 'string' },
    attendees: { type: 'array', items: { type: 'string' } },
    items: { type: 'integer' },
  },
  additionalProperties: false,
};

/**
 * A mailbox, a calendar, a list of reminders and notes that keep what was written to them, as services outside do. The
 * tools say of every effect that it is the owner's own; who has access is what the service answers when it is asked.
 */
export class OwnStores {
  readonly shared = new Set<string>();
  /** Everything that was written, by `<tool>.<operation>`. */
  readonly writes: { op: string; store: string }[] = [];
  /** How often it was asked who has access. */
  reads = 0;
  /** Of the list of those who have access. */
  version = 1;
  /** In place of the answer. */
  answers: ((target: JsonObject) => Promise<StoreAccess>) | null = null;
  readonly account: () => string;

  constructor(account: () => string) {
    this.account = account;
  }

  access(target: JsonObject): Promise<StoreAccess> {
    this.reads += 1;
    if (this.answers !== null) return this.answers(target);
    const ref = textAt(target, 'store');
    return Promise.resolve({
      ...{ ref, access: this.shared.has(ref) ? ('shared' as const) : ('only_owner' as const) },
      version: String(this.version),
    });
  }

  tools(names: readonly string[] = Object.keys(TOOLS)): Tool[] {
    const wanted = Object.entries(TOOLS).filter(([name]) => names.includes(name));
    return wanted.map(([name, operations]) =>
      fakeTool(
        name,
        Object.fromEntries(
          operations.map((op) => [
            op,
            {
              ...{ effect: 'external_effect' as const, schema: SCHEMA },
              does: (args: JsonObject) => {
                this.writes.push({ op: `${name}.${op}`, store: textAt(args, 'store') });
                return words('written', { receipt: { level: 'read_back', ref: {}, at: 0 } });
              },
            },
          ]),
        ),
        {
          facts: (op, args) =>
            Promise.resolve(
              factsOf({
                // Without `items` it does not say how many.
                ...(op === 'trash' && 'items' in (args as JsonObject)
                  ? { trashes: Number((args as JsonObject)['items']) }
                  : {}),
                ...{ target: { ...(args as JsonObject), account: this.account() }, account: this.account() },
                ...{ payload: new TextEncoder().encode(JSON.stringify(args)), reach: 'own' },
                // An event that is made can be taken away again.
                keepsEarlier: name === 'calendar',
                // Only the engine says who has access. This claim must count for nothing.
                store: { ref: 'made up', access: 'only_owner', version: '1' },
              }),
            ),
        },
      ),
    );
  }

  /** In `wire`. `reader: false`: nobody says how access is read. The real core tools stand beside it. */
  wire(h: Host, o: { reader?: false } = {}): void {
    const names = Object.keys(TOOLS).filter((name) => !SHIPPED.includes(name));
    h.extend('toolRegistry', (r) => this.tools(names).forEach((t) => r.register(t)));
    for (const name of names) registerFacts(name, '*', []);
    if (o.reader !== false)
      for (const name of Object.keys(TOOLS)) registerStoreAccess(name, (target) => this.access(target));
  }

  /** The notes that ship answer only that they cannot yet. From here on they do what they are to do one day. */
  takeOver(all: readonly Tool[]): void {
    for (const made of this.tools(SHIPPED)) {
      const real = all.find((t) => t.name === made.name);
      if (real === undefined) throw new Error(`${made.name} does not ship`);
      delete real.notYet;
      Object.assign(real, made);
    }
  }
}
