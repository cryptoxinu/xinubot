import type { Got } from '../../src/web/http.ts';

/** GitHub says of each row of which repository it is. `id`: that repository, where the row does not say another. */
export function ofRepository(got: Got, id: number): Got {
  if (got.status !== 200) return got;
  const stamp = (row: unknown): unknown =>
    typeof row === 'object' && row !== null
      ? { repository: { id }, base: { repo: { id } }, head: { repo: { id } }, ...row }
      : row;
  const body = JSON.parse(got.body.toString()) as unknown;
  const all = (rows: unknown): unknown => (Array.isArray(rows) ? rows.map(stamp) : stamp(rows));
  const isRuns = typeof body === 'object' && body !== null && 'workflow_runs' in body;
  const stamped = isRuns ? { ...body, workflow_runs: all(body.workflow_runs) } : all(body);
  return { ...got, body: Buffer.from(JSON.stringify(stamped)) };
}
