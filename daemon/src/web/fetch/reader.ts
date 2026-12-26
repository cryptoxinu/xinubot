import type { CircuitBreaker } from '../breaker.ts';
import { type SourceParts, failureOf, fields, textOf } from '../providers/source.ts';
import { XinuError } from '../../errors.ts';
import type { Read } from './extract-job.ts';

export const READER = 'jina';
const PLACE = 'https://r.jina.ai/';
const TOTAL_MS = 30_000;
const MOST_BYTES = 10_000_000;

/**
 * A service that opens a page with its scripts and gives back its text (rule 22). It gets the address and nothing else:
 * no cookie, no key of the site, and not who asks. Null when it has nothing.
 */
export async function askReader(
  p: Pick<SourceParts, 'http' | 'clock'> & { breaker: CircuitBreaker },
  url: string,
  o: { signal: AbortSignal; runId?: string },
): Promise<Pick<Read, 'title' | 'text'> | null> {
  const name = `reader:${READER}`;
  // It works without a key, only slower. With one it costs money, for which nothing is reserved here.
  if (!p.breaker.allow(name, '').ok) return null;
  try {
    const got = await p.http.ask({
      ...{ url: new URL(PLACE + url), signal: o.signal, totalMs: TOTAL_MS, maxBytes: MOST_BYTES },
      headers: { accept: 'application/json' },
      asker: { credentialId: name, ...(o.runId === undefined ? {} : { runId: o.runId }) },
    });
    const failure = failureOf(got.status, got.headers, p.clock.now());
    if (failure !== null) {
      const { outcome, retryAfterMs } = failure;
      if (outcome === null) p.breaker.unused(name);
      else
        p.breaker.report(name, outcome, {
          ...{ key: '' },
          ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        });
      return null;
    }
    p.breaker.report(name, 'ok');
    const data = fields(fields(JSON.parse(got.body.toString('utf8')))['data']);
    const text = textOf(data['content']).trim();
    return text === '' ? null : { title: textOf(data['title']).slice(0, 300), text };
  } catch (e) {
    if (o.signal.aborted) {
      p.breaker.unused(name);
      throw e;
    }
    if (e instanceof XinuError && e.code === 'timeout') p.breaker.report(name, 'timeout');
    else p.breaker.unused(name);
    return null;
  }
}
