export const EXIT = { done: 0, failed: 1, usage: 2, unreachable: 3 } as const;

/** Ends the program with this exit code and these words. */
export class Failure extends Error {
  readonly exit: number;
  /** The code of the contracts, when the daemon refused. */
  readonly code: string | undefined;
  readonly details: Record<string, unknown>;

  constructor(exit: number, message: string, o: { code?: string; details?: Record<string, unknown> } = {}) {
    super(message);
    this.exit = exit;
    this.code = o.code;
    this.details = o.details ?? {};
  }
}

export const usage = (message: string): Failure => new Failure(EXIT.usage, message);
export const failed = (message: string): Failure => new Failure(EXIT.failed, message);
export const unreachable = (): Failure => new Failure(EXIT.unreachable, 'Xinu Bot does not answer');
export const isUnreachable = (e: unknown): boolean => e instanceof Failure && e.exit === EXIT.unreachable;
