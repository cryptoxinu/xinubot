import type { Json } from '@xinu/proto';

/** What is wrong with a view. The code and the path are for the bot and for the record of the run, never for a screen. */
export type FaultCode =
  | 'too_big'
  | 'wrong_type'
  | 'unknown_kind'
  | 'unknown_field'
  | 'missing'
  | 'not_one_of'
  | 'bad_form'
  | 'out_of_range'
  | 'too_long'
  | 'too_many'
  | 'markup'
  | 'same_id'
  | 'no_such_file'
  | 'stale'
  | 'no_such_block'
  | 'no_such_action'
  | 'no_such_rows'
  | 'no_such_source'
  | 'no_such_field'
  | 'no_such_value'
  | 'no_numbers'
  | 'unclear_number'
  | 'too_large'
  | 'no_dates'
  | 'other_unit'
  | 'nothing_reads'
  | 'speaks_as_app'
  | 'mixed_units'
  | 'mixed_zones'
  | 'going_round'
  | 'uneven'
  | 'signed_act'
  | 'asks_secret'
  | 'wrong_number'
  | 'unclear_total'
  | 'two_copies'
  | 'same_name'
  | 'word_in_sum'
  | 'not_checkable';

export type MendCode =
  | 'read_as'
  | 'empty_field'
  | 'plain_text'
  | 'cut_text'
  | 'cut_rows'
  | 'lead'
  | 'lifted'
  | 'named'
  | 'look'
  | 'filled'
  | 'marks'
  | 'in_order'
  | 'plain'
  | 'one_main'
  | 'warned'
  | 'asks'
  | 'age'
  | 'fault_talk'
  | 'fixed_note'
  | 'form_of_row'
  | 'from_source'
  | 'total_row'
  | 'told_apart'
  | 'no_picture'
  | 'not_yet';

export interface Fault {
  /** "blocks.pumps.rows[2].end": a block by its id. */
  path: string;
  code: FaultCode;
  /** One sentence for the bot that says how to put it right. */
  says: string;
}

/** The faults that ask about something and do not say that it is wrong. Sent again as it was, it stands. */
export type Question = 'wrong_number' | 'two_copies' | 'same_name' | 'word_in_sum';
const QUESTIONS: ReadonlySet<FaultCode> = new Set<Question>([
  'wrong_number',
  'two_copies',
  'same_name',
  'word_in_sum',
]);
export const isQuestion = (f: Fault): boolean => QUESTIONS.has(f.code);

/** A figure that the bot typed though code can work it out: where it is, and both numbers where they are not the same. */
export interface Typed {
  path: string;
  sent?: Json;
  is?: Json;
}

export interface Mend {
  path: string;
  code: MendCode;
  /** What stands there now, where the bot has to know it: the new names of rows. */
  now?: string;
}

/** What a check found, gathered as it goes. */
export class Report {
  readonly faults: Fault[] = [];
  readonly mends: Mend[] = [];
  readonly #typed = new Map<string, Typed>();
  #look: string | undefined;
  readonly #stands: (question: Fault) => boolean;

  constructor(stands: (question: Fault) => boolean = () => false) {
    this.#stands = stands;
  }

  get count(): number {
    return this.faults.length;
  }

  fault(path: string, code: FaultCode, says: string): undefined {
    this.faults.push({ path, code, says });
    return undefined;
  }

  /** Asks about something once. What has been asked stands, and is at most named. */
  ask(path: string, code: Question, says: string, how: string): void {
    const f: Fault = {
      path,
      code,
      says: `${says}. ${how}. If it is right as it is, send it again and it stands`,
    };
    if (this.#stands(f)) this.lookAt(`${path}: ${says}.`);
    else this.faults.push(f);
  }

  get typedAt(): Typed[] {
    return [...this.#typed.values()];
  }
  typed(path: string, both: Omit<Typed, 'path'> = {}): void {
    if (!this.#typed.has(path) || 'is' in both) this.#typed.set(path, { path, ...both });
  }

  /** The one line about two numbers that may not agree (R-405). The first stands for all. */
  get look(): string | undefined {
    return this.#look;
  }
  lookAt(says: string): void {
    this.#look ??= says;
  }

  /** Notes a mend and gives back what now stands there. */
  mended<T>(path: string, code: MendCode, now: T, says?: string): T {
    this.mends.push({ path, code, ...(says === undefined ? {} : { now: says }) });
    return now;
  }
}

/** The block a path lies in, or null for the view itself. */
export const blockOf = (path: string): string | null => /^blocks\.([^.[]+)/.exec(path)?.[1] ?? null;
