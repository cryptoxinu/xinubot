import type { ReaderPlace } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { RELEASED } from '../../models/adapters/index.ts';
import { vendorName } from '../../models/names.ts';
import { Profiles } from '../../models/profiles.ts';
import type { Redactor } from '../../ports.ts';
import { type Store, type Tx, openOf } from '../../store/index.ts';

/** How a model that runs on this Mac stands among the places of an item. No model elsewhere may be called so. */
const LOCAL = 'local';
/** A word of a longer text that is taken for a secret of its own, when the model says that one alone. */
const SECRET_WORD = /[^\s,;:"'()]*\d[^\s,;:"'()]*/g;
const LEAST_LETTERS = 4;

/** Who is about to get a text. */
export interface ReadBy {
  thread: string;
  provider: string;
  /** It answers on a socket of this Mac, and nothing of it goes elsewhere. */
  isLocal: boolean;
}
interface Read {
  root: string;
  thread: string;
  provider: string;
  /** What stands in the place of the value everywhere but in that one request. */
  closed: string;
  open: string;
  release: () => void;
}

/**
 * The provider that this run was answered by last: the one that wants to read. A request is written down before it leaves,
 * so this also holds in the middle of the turn of a plan.
 */
export function readerOf(store: () => Store, runId: string): ReaderPlace {
  const row = store().readTx((r) =>
    r
      .prepare(
        `SELECT v.provider, v.profile, v.model FROM reservations v JOIN steps s ON s.id = v.step_id
         WHERE v.run_id = ? AND s.kind = 'model' AND v.provider IS NOT NULL ORDER BY v.rowid DESC LIMIT 1`,
      )
      .get([runId]),
  );
  const provider = String(row?.['provider'] ?? '');
  const profile = row?.['profile'];
  const at = new Profiles(store, RELEASED).find({
    ...{ provider, model: String(row?.['model'] ?? '') },
    ...(typeof profile === 'string' ? { profile } : {}),
  });
  if (at === null) throw new XinuError('unsupported', 'nobody can say which model would read this');
  if (at.kind === 'endpoint' && at.socket !== undefined)
    return { kind: 'reader', provider: LOCAL, name: 'A model on this Mac' };
  if (provider === LOCAL)
    throw new XinuError(
      'unsupported',
      'this provider has the name of the models on this Mac: give it another',
    );
  return { kind: 'reader', provider, name: vendorName(provider) };
}

/** The value, and what of it is a secret when it is said alone: each line, and each word with a digit in it. */
function partsOf(value: string): string[] {
  const lines = value
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= LEAST_LETTERS);
  const words = (value.match(SECRET_WORD) ?? []).filter((w) => w.length >= LEAST_LETTERS);
  return [...new Set([value.trim(), ...lines, ...words])];
}

/**
 * Values that a model of the owner's choice reads (L84, rules 22 to 26). They are in memory alone and until the work ends.
 * What is stored, and what any other model gets, has the name of the item in their place.
 */
export class Reads {
  readonly #all = new Map<string, Read>();
  readonly #redactor: () => Pick<Redactor, 'withhold'>;

  constructor(redactor: () => Pick<Redactor, 'withhold'>) {
    this.#redactor = redactor;
  }

  /** Gives the text that is stored as the answer of the call. */
  add(o: {
    id: string;
    root: string;
    thread: string;
    place: ReaderPlace;
    item: string;
    /** The stand-in of the item. */
    name: string;
    value: string;
  }): string {
    const { id, root, thread, place, item, name, value } = o;
    this.#drop(id);
    const closed = `${name} was given to ${place.name} for this one answer (${id}). It is not kept, and no other model has it. If its value does not stand here, you do not have it.`;
    const open = `${name}, for this one answer:\n${value}\nDo not repeat it: in the chat the name of the item stands in its place, and the owner reads the value with \`show\`.`;
    const release = this.#redactor().withhold({
      threads: [thread],
      swaps: partsOf(value).map((words) => ({ words, standIn: name, item })),
    });
    this.#all.set(id, { root, thread, provider: place.provider, closed, open, release });
    return closed;
  }

  /** The text for this one, right before it leaves. For anybody but the chosen one it stays as it is. */
  fill(text: string, by: ReadBy): string {
    let out = text;
    for (const r of this.#all.values()) {
      const isTheirs = r.provider === LOCAL ? by.isLocal : !by.isLocal && r.provider === by.provider;
      if (isTheirs && r.thread === by.thread) out = out.split(r.closed).join(r.open);
    }
    return out;
  }

  isRead = (thread: string): boolean => [...this.#all.values()].some((r) => r.thread === thread);

  /** In the transaction in which a work ends: all that was said in it is written by then. */
  over(t: Tx, root: string): void {
    const ids = [...this.#all].filter(([, r]) => r.root === root).map(([id]) => id);
    if (ids.length > 0) openOf(t).afterCommit.push(() => ids.forEach((id) => this.#drop(id)));
  }
  #drop(id: string): void {
    this.#all.get(id)?.release();
    this.#all.delete(id);
  }
}
