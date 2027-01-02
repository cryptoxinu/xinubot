// A provider made up for the tests: it answers from a table and keeps what it was asked. Nothing here reaches a network.
import type { Fetch } from './common.ts';

export interface Asked {
  origin: string;
  operation: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}
type Reply = readonly [status: number, body: unknown];

/** `answers` go by method and path. A function gives the answer for the call it gets and for how often it came. */
export function provider(answers: Record<string, Reply | ((asked: Asked, times: number) => Reply)>): {
  fetcher: Fetch;
  asked: Asked[];
  operations: () => string[];
} {
  const asked: Asked[] = [];
  const fetcher: Fetch = (address, init) => {
    const url = new URL(address);
    const operation = `${init.method} ${url.pathname}`;
    const one: Asked = {
      origin: url.origin,
      operation,
      query: Object.fromEntries(url.searchParams),
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    };
    asked.push(one);
    const answer = answers[operation];
    if (answer === undefined) return Promise.reject(new Error(`nothing made up for ${operation}`));
    const times = asked.filter((a) => a.operation === operation).length;
    const [status, body] = typeof answer === 'function' ? answer(one, times) : answer;
    return Promise.resolve(Response.json(body, { status }));
  };
  return { fetcher, asked, operations: () => asked.map((a) => a.operation) };
}
