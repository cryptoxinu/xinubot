import { appendFileSync } from 'node:fs';
import { ClientDocument } from '../../daemon/src/connections/client-metadata.ts';
import { type Directory, type LeftOut, readDirectory } from '../../daemon/src/connections/directory.ts';
import { expectedOf, probe } from '../../daemon/src/connections/probe.ts';
import type { Http } from '../../daemon/src/web/http.ts';
import { isMain } from '../src/lib.ts';
import { withWayOut } from './way-out.ts';

export interface Row {
  id: string;
  /** Nothing: all is as our list says. */
  faults: string[];
}

/** Each service of the list, looked at from outside without a secret (rule 32). It reports and changes nothing. */
export async function probeAll({ entries, faults }: Directory, http: Http, own?: string): Promise<Row[]> {
  const rows: Row[] = faults.length === 0 ? [] : [{ id: 'directory.json', faults }];
  const { signal } = new AbortController();
  for (const e of entries) {
    const met = await probe(expectedOf(e), { http, server: e.id, signal }).then(
      (p) => p.faults.map((f) => f.why),
      (x: unknown) => [x instanceof Error ? x.message : 'it could not be asked'],
    );
    rows.push({ id: e.id, faults: met });
  }
  const document = new ClientDocument(http, own);
  if (document.address !== null) {
    const isThere = await document.isPublished(document.address);
    rows.push({
      id: 'client document',
      faults: isThere ? [] : ['what is published is not the document of this build'],
    });
  }
  return rows;
}

export function tableOf(rows: readonly Row[], leftOut: readonly LeftOut[] = []): string {
  if (rows.length + leftOut.length === 0)
    return 'directory:probe: the list is empty, so there is nothing to look at';
  const lines = rows.map(
    ({ id, faults }) => `| ${id} | ${faults.length === 0 ? 'as recorded' : faults.join('; ')} |`,
  );
  lines.push(...leftOut.map(({ id, reason }) => `| ${id} | left out of this build: ${reason} |`));
  return ['| Service | Today |', '| --- | --- |', ...lines].join('\n');
}

if (isMain(import.meta.url)) {
  const directory = readDirectory();
  const rows = await withWayOut((http) => probeAll(directory, http));
  const table = tableOf(rows, directory.leftOut);
  console.log(table);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined && summary !== '') appendFileSync(summary, `${table}\n`);
  if (rows.some((r) => r.faults.length > 0)) process.exitCode = 1;
}
