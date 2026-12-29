import { XinuError } from '../../errors.ts';

/** One page before the oldest mail already read. A vanished boundary leaves the answer unknown. */
export function threadPage<T extends { id: string }>(
  ordered: readonly T[],
  limit: number,
  before?: string,
): T[] {
  const end = before === undefined ? ordered.length : ordered.findIndex((m) => m.id === before);
  if (end < 0) throw new XinuError('provider_error', 'The conversation changed while it was being read.');
  return ordered.slice(Math.max(0, end - limit), end);
}
