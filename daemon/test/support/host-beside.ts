import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { JsonObject, PolicyRule, ToldRule } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import type { Host } from '../../src/host.ts';
import type { PolicyHost } from '../../src/policy/host-rules.ts';
import { HostMemory } from './host-memory.ts';
import type { PolicyTest } from './policy-start.ts';

/** A Xinu Host beside the real policy, that checks and remembers as the real one does. */
export function hostBeside() {
  const memory = new HostMemory();
  /**
   * `down`: nothing is answered. `once`: only this many of the next calls are not. `late`: what is answered arrives after
   * this. `lost`: this many are heard, and their answers never come. `spoilt`: a message of many has something in it that nobody can read, so nothing of it is taken.
   */
  const mac = { down: false, once: 0, lost: 0, asked: 0, late: null as Promise<void> | null, spoilt: false };
  const answer = <T>(give: () => T): Promise<T> => {
    mac.asked += 1;
    if (mac.down || mac.once-- > 0) return Promise.reject(new Error('no answer'));
    mac.once = 0;
    let said: T;
    try {
      said = give();
    } catch (e) {
      return Promise.reject(e as Error);
    }
    if (mac.lost > 0) {
      mac.lost -= 1;
      return Promise.reject(new Error('the answer is lost'));
    }
    return mac.late === null ? Promise.resolve(said) : mac.late.then(() => said);
  };
  const policyHost: PolicyHost = {
    known: () => answer(() => memory.known()),
    // Over the channel it is JSON.
    seen: (rule) => answer(() => memory.seen(JSON.parse(JSON.stringify(rule)) as PolicyRule)),
    closed: (what) => answer(() => memory.closed(what)),
    told: (all) =>
      answer(() => {
        if (mac.spoilt) throw new XinuError('invalid_argument', 'a wrong argument');
        return memory.told(JSON.parse(JSON.stringify(all)) as ToldRule[]);
      }),
  };
  return {
    ...{ memory, mac },
    wire: (h: Host): void => h.provide('policyHost', policyHost),
    /** From here on it knows the phone of the test, and the daemon has asked it. */
    meets: async (p: PolicyTest) => {
      memory.now = () => p.clock.now();
      const row = p.read((r) => r.prepare("SELECT value FROM meta WHERE key = 'epoch'").get());
      memory.trust(p.phone, Number(row?.['value']));
      const ask = (): Promise<void> => p.port('hostRules').ask();
      await ask();
      return {
        ask,
        /** A kill, a hand in the database, and a start. The new daemon has asked before anything else of it works. */
        restart: async (meanwhile?: (db: DatabaseSync) => void): Promise<void> => {
          await p.crash(meanwhile);
          await ask();
        },
        refused: (): JsonObject[] =>
          p.auditRows('policy').flatMap(({ body }) => ('refused' in body ? [body] : [])),
      };
    },
  };
}

type Kept = Record<string, SQLInputValue>[];
export const rowsOf = (p: PolicyTest, table = 'policy_items'): Kept =>
  p.read((r) => r.prepare(`SELECT * FROM ${table}`).all([]));
/** Puts the rows of an old copy in the place of those that are there. */
export const putBack =
  (rows: Kept, table = 'policy_items') =>
  (db: DatabaseSync): void => {
    db.exec(`DELETE FROM ${table}`);
    for (const row of rows) {
      const names = Object.keys(row);
      db.prepare(`INSERT INTO ${table} (${names.join()}) VALUES (${names.map(() => '?').join()})`).run(
        ...Object.values(row),
      );
    }
  };
