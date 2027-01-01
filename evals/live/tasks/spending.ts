import { createHmac } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROUND } from '../../src/task-round.ts';

interface RecordOfRun {
  round: string;
  first: number;
  run: string;
  limit: number;
  prior: number;
  exposure: number;
}
interface Paid {
  directory: string;
  approval: string;
  round: string;
  run: string;
  number: number;
  attempt: string;
}
export const REQUEST_LIMIT = 2_000_000;

/** One signed cumulative record per paid invocation. An unanswered request remains charged at its full hold. */
export function startPaid(o: Paid) {
  const [id, total, from, key, ...extra] = o.approval.split(':');
  const first = Number(from);
  if (
    id !== o.round ||
    !/^[a-z0-9_-]{8,64}$/i.test(id) ||
    total !== String(ROUND) ||
    !key ||
    !/^[a-f0-9]{64}$/i.test(key) ||
    extra.length ||
    !Number.isSafeInteger(first) ||
    first < 1
  )
    throw Error('Invalid sitting approval');
  if (o.attempt !== '1' || !/^\d+$/.test(o.run) || !Number.isSafeInteger(o.number) || o.number < first)
    throw Error('Invalid or repeated paid run');
  const sign = (body: RecordOfRun) => createHmac('sha256', key).update(JSON.stringify(body)).digest('hex');
  let prior = 0;
  // The approval pins the first workflow number. A deleted run or an incomplete history leaves a gap.
  const seen = new Set<string>();
  let next = first;
  for (const row of readFileSync(join(o.directory, 'history.tsv'), 'utf8').trim().split('\n')) {
    const [n, run, title] = row.split('\t');
    if (Number(n) < first || Number(n) > o.number) continue;
    if (Number(n) !== next++ || !run || !/^\d+$/.test(run) || seen.has(run) || !title)
      throw Error('Incomplete paid history');
    seen.add(run);
    if (Number(n) === o.number) {
      if (run !== o.run || title !== 'tasks ' + id) throw Error('Wrong current run');
      continue;
    }
    if (title !== 'tasks ' + id) continue;
    const { body, signature } = JSON.parse(
      readFileSync(join(o.directory, 'previous', run, 'ledger.json'), 'utf8'),
    ) as { body: RecordOfRun; signature: string };
    if (
      sign(body) !== signature ||
      body.run !== run ||
      body.round !== id ||
      body.limit !== ROUND ||
      body.first !== first ||
      body.prior !== prior ||
      !Number.isSafeInteger(body.exposure) ||
      body.exposure < prior ||
      body.exposure > ROUND
    )
      throw Error('Invalid signed ledger');
    prior = body.exposure;
  }
  if (next !== o.number + 1) throw Error('Incomplete paid history');
  const path = join(o.directory, 'ledger.json');
  const body: RecordOfRun = { round: id, run: o.run, first, limit: ROUND, prior, exposure: prior };
  let broken = false;
  function save(exposure: number, initial = false) {
    if (broken) throw Error('Ledger unavailable');
    broken = true;
    body.exposure = exposure;
    const target = initial ? path : path + '.new';
    writeFileSync(target, JSON.stringify({ body, signature: sign(body) }), {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    if (!initial) renameSync(target, path);
    const dir = openSync(o.directory, 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
    broken = false;
  }
  save(prior, true);
  return {
    get exposure() {
      return body.exposure;
    },
    reserve(amount: number) {
      if (
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        amount > REQUEST_LIMIT ||
        body.exposure + amount > ROUND
      )
        throw Error('Request exceeds the case or sitting limit');
      save(body.exposure + amount);
      let open = true;
      return (bill: number) => {
        if (!open || !Number.isSafeInteger(bill) || bill < 0 || bill > amount) {
          save(ROUND);
          throw Error('Invalid signed settlement');
        }
        open = false;
        save(body.exposure - amount + bill);
      };
    },
  };
}
export type Spending = ReturnType<typeof startPaid>;
