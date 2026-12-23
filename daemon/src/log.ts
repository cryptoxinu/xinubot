import { errorFields } from './errors.ts';
import type { Clock, Redactor } from './ports.ts';

export type LogFields = Record<string, string | number | boolean | null | undefined>;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  /** Logs the code of what was thrown. A message goes along only when this program wrote it. */
  error(event: string, thrown: unknown, fields?: LogFields): void;
}

/**
 * The only way to log: one JSON object a line, with named fields. Fields hold ids, names, sizes and digests, never
 * content; each text passes the redactor all the same.
 */
export function createLogger(o: { write: (line: string) => void; clock: Clock; redactor: Redactor }): Logger {
  const clean = (v: LogFields[string]): LogFields[string] => {
    if (typeof v !== 'string') return v;
    try {
      return o.redactor.redact(v, 'log').text;
    } catch {
      return '[not logged]';
    }
  };
  const line = (level: 'info' | 'error', event: string, fields: LogFields): void => {
    const cleaned = Object.entries(fields).map(([k, v]) => [k, clean(v)] as const);
    const at = new Date(o.clock.now()).toISOString();
    o.write(`${JSON.stringify({ at, level, event, ...Object.fromEntries(cleaned) })}\n`);
  };
  return {
    info: (event, fields = {}) => line('info', event, fields),
    error: (event, thrown, fields = {}) => line('error', event, { ...fields, ...errorFields(thrown) }),
  };
}
