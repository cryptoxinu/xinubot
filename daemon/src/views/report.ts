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
  | 'typed_count'
  | 'wrong_shares'
  | 'cut_unsaid'
  | 'two_copies'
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
  | 'counted'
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
  | 'no_picture'
  | 'not_yet';

export interface Fault {
  /** "blocks.pumps.rows[2].end": a block by its id. */
  path: string;
  code: FaultCode;
  /** One sentence for the bot that says how to put it right. */
  says: string;
  /** For the repair by code, never sent: the sentence, the column or the row that it is about. */
  sentence?: string;
  key?: string;
  row?: string;
}
type About = Pick<Fault, 'sentence' | 'key' | 'row'>;

export interface Mend {
  path: string;
  code: MendCode;
}

/** What a check found, gathered as it goes. */
export class Report {
  readonly faults: Fault[] = [];
  readonly mends: Mend[] = [];
  /** Where the bot typed a number that is right and that code could have worked out (R-405). */
  readonly #typed = new Set<string>();

  get count(): number {
    return this.faults.length;
  }

  fault(path: string, code: FaultCode, says: string, about: About = {}): undefined {
    this.faults.push({ path, code, says, ...about });
    return undefined;
  }

  get typedAt(): string[] {
    return [...this.#typed];
  }
  typed(path: string): void {
    this.#typed.add(path);
  }

  /** Notes a mend and gives back what now stands there. */
  mended<T>(path: string, code: MendCode, now: T): T {
    this.mends.push({ path, code });
    return now;
  }
}

/** The block a path lies in, or null for the view itself. */
export const blockOf = (path: string): string | null => /^blocks\.([^.[]+)/.exec(path)?.[1] ?? null;
