import type { JsonObject, Labels } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { NotPlain } from '../../plain-yaml.ts';
import type { Clock } from '../../ports.ts';
import { reading } from '../../redact/remembered.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { ProposalDraft, Proposals } from '../proposals.ts';
import { hasOddCharacters } from './convert/memory.ts';
import { Keys } from './keys.ts';
import type { Clean, Sealing } from './sealing.ts';
import type { ReportItem, SkipReason } from './types.ts';

/** An entry of the report before it is known what became of it. */
export type About = Omit<ReportItem, 'outcome' | 'reason' | 'proposalId'>;
/** What was asked for. `target`: the name that it has now. */
export interface Asked {
  id: string;
  target?: string;
  notes?: string[];
}
interface Identity {
  text: string;
  target: string;
  /** Older imports keyed work by its source bot or space. Only reuse it under the same destination. */
  previous?: { target: string; root: string };
}
export interface AskingParts {
  store: () => Store;
  proposals: () => Proposals;
  clock: Clock;
  sealing: Sealing;
  importId: string;
  space: string;
  isDry: boolean;
}

export const skip = (item: About, reason: SkipReason, note?: string): ReportItem => ({
  ...item,
  ...{ outcome: 'skipped', reason, notes: note === undefined ? item.notes : [...item.notes, note] },
});

/** One text after the other becomes a proposal, at most once whatever stops the import and however often it is run. */
export class Asking {
  readonly #o: AskingParts;
  readonly keys: Keys;
  /** What this run has met. The same text again beside it is the same thing. */
  readonly #met = new Set<string>();

  constructor(o: AskingParts) {
    this.#o = o;
    this.keys = new Keys(o.importId, () => o.clock.now());
  }

  /** Imported words are of the space of the import, and somebody else may have written them. */
  get labels(): Labels {
    return { spaces: [this.#o.space], private: true, untrusted: true, privateSources: [] };
  }

  /** The answer for a text that is no news, else its key. */
  known(r: Reader, item: About, what: Identity): ReportItem | string {
    const key = this.keys.of(r, item.source, what.text, what.target);
    if (this.#met.has(key)) return skip(item, 'duplicate', 'it stands there twice');
    this.#met.add(key);
    let before = this.keys.before(r, key);
    if (before.was === 'new' && what.previous !== undefined) {
      const old = this.keys.of(r, item.source, what.text, what.previous.target);
      before = this.keys.before(r, old, what.previous.root);
    }
    const id =
      'proposalId' in before && before.proposalId !== undefined ? { proposalId: before.proposalId } : {};
    if (before.was === 'new') return key;
    if (before.was === 'gone') return { ...skip(item, before.reason), ...id };
    return { ...item, outcome: before.was === 'asked' ? 'proposed' : 'unchanged', ...id };
  }

  /**
   * Asks for one thing. `texts`: what of it goes through the vault first; `make` gets them clean, in the transaction that
   * also keeps the key.
   */
  async one(
    item: About,
    what: Identity,
    texts: readonly { path: string; text: string }[],
    make: (t: Tx, texts: string[]) => Asked,
  ): Promise<ReportItem> {
    const { store, sealing, isDry } = this.#o;
    const odd = texts.some((x) => hasOddCharacters(x.text)) ? [ODD] : [];
    const said = { ...item, notes: [...item.notes, ...odd] };
    const key = store().readTx((r) => this.known(r, said, what));
    if (typeof key !== 'string') return key;
    const clean: Clean[] = [];
    try {
      for (const { path, text } of texts) clean.push(await sealing.of(path, text));
      const notes = [...said.notes, ...new Set(clean.flatMap((c) => c.notes))];
      if (isDry) return { ...said, notes, outcome: 'proposed' };
      return store().tx((t) => {
        // Home validation and proposal validation both inspect the same note. Share only this synchronous reading.
        const made = reading(() =>
          make(
            t,
            clean.map((c) => c.text),
          ),
        );
        sealing.write(t, clean);
        this.keys.put(t, key, made.id);
        return {
          ...{ ...said, outcome: 'proposed', proposalId: made.id, notes: [...notes, ...(made.notes ?? [])] },
          ...(made.target === undefined ? {} : { target: made.target }),
        };
      });
    } catch (e) {
      await sealing.undo(clean);
      return refused(said, e);
    }
  }

  /** The draft of anything that this import brings: tainted, of its space, and with no card in any chat. */
  queue(
    t: Tx,
    source: string,
    d: Pick<ProposalDraft, 'kind' | 'target' | 'diff' | 'short' | 'change' | 'same'>,
    more: JsonObject = {},
  ): string {
    return this.#o.proposals().queue(t, {
      ...d,
      ...{ origin: 'imported', tainted: true, labels: this.labels, spaces: [] },
      source: { importId: this.#o.importId, path: source, space: this.#o.space, ...more },
    });
  }

  /**
   * What this import had asked for before the program stopped, without those in `told`. One that ends before it is there
   * again would otherwise leave them on no list. `name`: of what was handed over, for a thing that names no file.
   */
  askedBefore(name: string, told: readonly ReportItem[]): ReportItem[] {
    const { store, importId } = this.#o;
    const there = new Set(told.map((i) => i.proposalId));
    return store()
      .readTx((r) =>
        r
          .prepare(
            `SELECT p.id, p.kind, p.target, p.source ->> '$.path' AS path
             FROM import_items i JOIN proposals p ON p.id = i.proposal_id
             WHERE i.import_id = ? AND p.state = 'open' ORDER BY p.id`,
          )
          .all([importId]),
      )
      .flatMap((x): ReportItem[] => {
        const as = ASKED_AS[String(x['kind'])];
        const proposalId = String(x['id']);
        if (as === undefined || there.has(proposalId)) return [];
        const source = typeof x['path'] === 'string' ? x['path'] : name;
        const target = String(x['target']);
        return [{ source, ...as, outcome: 'proposed', target, proposalId, notes: [] }];
      });
  }

  /** Those that wait on a path or below it, with the file that each came from. */
  waitingOn(r: Reader, target: string): { id: string; source: string | null }[] {
    return r
      .prepare(
        `SELECT id, json_extract(source, '$.path') AS path FROM proposals WHERE state = 'open' AND target = ?1
         UNION ALL
         SELECT id, json_extract(source, '$.path') AS path FROM proposals WHERE state = 'open'
           AND target >= ?1 || '/' AND target < ?1 || '0' ORDER BY id`,
      )
      .all([target])
      .map((x) => ({ id: String(x['id']), source: typeof x['path'] === 'string' ? x['path'] : null }));
  }
}
/** What a proposal of an import is on its list. */
const ASKED_AS: Readonly<Partial<Record<string, Pick<ReportItem, 'kind' | 'as'>>>> = {
  bot: { kind: 'identity', as: 'bot' },
  soul: { kind: 'identity', as: 'bot' },
  fact: { kind: 'core_memory', as: 'fact' },
  memory_file: { kind: 'note', as: 'note' },
  skill: { kind: 'skill', as: 'task' },
  automation: { kind: 'schedule', as: 'routine' },
  audience: { kind: 'people', as: 'person' },
};
const ODD = 'it holds characters that nobody sees or that turn the line around; read it with care';

/** What a text that cannot be taken says in the report. What stops the whole import goes on. */
export function refused(item: About, e: unknown): ReportItem {
  if (e instanceof NotPlain) return skip(item, 'invalid', 'its first lines cannot be read');
  if (!(e instanceof XinuError) || e.code === 'disk_low') throw e;
  if (e.details?.['reason'] === 'rejected_before') return skip(item, 'previously_rejected');
  return skip(item, 'invalid', e.message);
}
