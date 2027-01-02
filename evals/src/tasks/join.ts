import { existsSync, readFileSync } from 'node:fs';
/** Watch the implementing module (or an addition to an existing module) in this checkout. */
export function waiting(path: string, why: string, addition?: string) {
  const url = new URL('../../../daemon/' + path, import.meta.url);
  return existsSync(url) && (!addition || readFileSync(url, 'utf8').includes(addition))
    ? {}
    : { waitingFor: why };
}
